import sharp from "sharp"
import type { Browser, BrowserContext, Page } from "playwright"
import type { AnimationFrame, AnimationMeta } from "../../web/shared/types"
import type { SnipApi } from "./api"
import { within } from "./deadline"
import { imageSize, type ImageFrame, type ScrollFrame } from "./gif"
import { encodeTerminalImage, uploadTerminalImage, WEBP_MAX_DIMENSION, type EncodedTerminalImage } from "./image-output"
import { MAX_SHOT_PIXELS, type Band } from "./pixel-source"

// Still representations of an animation, for models that can't watch a GIF (many only read the first frame).
// Frames are sampled uniformly; the count and sheet width are settings to evaluate, not a proven recipe.
const sheetFrames = () => Math.min(16, Math.max(2, Number(process.env.SHEET_FRAMES ?? 9)))
const sheetWidth = () => Math.max(600, Number(process.env.SHEET_WIDTH ?? 1536))
const SHEET_COLUMNS = 3
const SHEET_JPEG_QUALITY = 80
const DEFAULT_TEARDOWN_MS = 10_000

export type StillSourceFrame = ImageFrame | ScrollFrame

const frameStill = (f: StillSourceFrame) => ("still" in f ? f.still : undefined)

/** Evenly spaced indexes that always include the first and last frame. */
export function sampleIndexes(n: number, k = sheetFrames()) {
  if (n <= k) return [...Array(n).keys()]
  return [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / (k - 1))))]
}

/** Frames to make stills from. Recordings with full-size stills only have them where a sample was planned: use the nearest. */
export function pickStills(frames: readonly ImageFrame[] | readonly ScrollFrame[]) {
  const withStill = frames.flatMap((f, i) => (frameStill(f) ? [i] : []))
  const nearest = (i: number) => (withStill.length ? withStill.reduce((a, b) => (Math.abs(b - i) < Math.abs(a - i) ? b : a)) : i)
  return [...new Set(sampleIndexes(frames.length).map(nearest))]
}

// Each owner's helper page renders its stills and contact sheets and encodes its recordings (video.ts). It is served at
// http://localhost/ (answered here, never fetched) so it is a secure context, which WebCodecs needs.
const HELPER_URL = "http://localhost/snip-helper"

export interface SheetRendererOptions {
  /** Cancellation signal tied to this owner (e.g. a job's cancel signal or an idle analysis deadline). */
  signal?: AbortSignal
  /** Max time to wait when closing a helper context during release/dispose. Defaults to 10 s. */
  teardownMs?: number
}

export interface SheetLease {
  readonly generation: number
  readonly owner: SheetRenderer
  /** Open or reuse this owner's helper page while this lease remains the active lease. */
  open(): Promise<Page>
  /** True while this lease is the active lease for the current generation and the owner is not disposed or aborted. */
  active(): boolean
  /** Release exclusive access to the helper page. Idempotent and safe if superseded by release/dispose. */
  release(): void
}

export interface SheetRenderer {
  readonly browser: Browser
  readonly disposed: boolean
  readonly signal: AbortSignal | undefined
  readonly generation: number
  /** Acquire exclusive sequential access to this owner's helper page (e.g. a full recording or document render). */
  acquire(signal?: AbortSignal): Promise<SheetLease>
  /** Test-only unleased helper inspection. Production callers must use acquire() and lease.open(). */
  open(): Promise<Page>
  /**
   * Release/reset the helper context so later work on this owner opens a fresh page.
   * Advances the generation fence so timed-out work cannot reopen a helper or close the next generation.
   */
  release(): Promise<void>
  /**
   * Terminal, idempotent dispose. Prevents future opens, wakes queued leases, and closes active/pending contexts
   * bounded by teardownMs. Late completions are closed and quarantined.
   */
  dispose(): Promise<void>
}

export class SheetRendererDisposedError extends Error {
  constructor() {
    super("SheetRenderer has been disposed")
    this.name = "SheetRendererDisposedError"
  }
}

class SheetRendererReleasedError extends Error {
  constructor() {
    super("SheetRenderer was released while opening")
    this.name = "SheetRendererReleasedError"
  }
}

const abortReason = (signal: AbortSignal) => signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" })

type HelperState =
  | { kind: "empty" }
  | { kind: "opening"; promise: Promise<Page>; context?: BrowserContext }
  | { kind: "ready"; page: Page; context: BrowserContext }
  | { kind: "disposed"; done: Promise<void> }

/** Create an isolated helper-page owner bound to one browser and optional cancellation signal. */
export function createSheetRenderer(browser: Browser, options: SheetRendererOptions = {}): SheetRenderer {
  const signal = options.signal
  const teardownMs = options.teardownMs ?? DEFAULT_TEARDOWN_MS
  let generation = 0
  let helper: HelperState = { kind: "empty" }
  let abortClose: Promise<void> | null = null

  // Lease queue serializes multi-step stages (such as a recording from first add() through finish()/abort())
  // on one owner while keeping separate owners completely concurrent.
  type LeaseState = { readonly gen: number; released: boolean }
  let activeLease: LeaseState | null = null
  const waiters: Array<{
    signal?: AbortSignal
    settle: (lease: SheetLease) => void
    cancel: (error: unknown) => void
  }> = []
  const closeCache = new WeakMap<BrowserContext, Promise<void>>()

  const closeContextOnce = (ctx: BrowserContext): Promise<void> => {
    let existing = closeCache.get(ctx)
    if (!existing) {
      existing = ctx.close().catch(() => {})
      closeCache.set(ctx, existing)
    }
    return existing
  }

  const closeContextBounded = (ctx: BrowserContext) => within(teardownMs, closeContextOnce(ctx))

  const throwIfUnavailable = (expectedGen?: number) => {
    if (signal?.aborted) throw abortReason(signal)
    if (helper.kind === "disposed") throw new SheetRendererDisposedError()
    if (expectedGen !== undefined && expectedGen !== generation) throw new SheetRendererReleasedError()
  }

  const assertLeaseActive = (leaseState: LeaseState) => {
    throwIfUnavailable(leaseState.gen)
    if (leaseState.released || activeLease !== leaseState) throw new SheetRendererReleasedError()
  }

  const cancelWaiters = (error: unknown) => {
    while (waiters.length) waiters.shift()!.cancel(error)
  }

  let owner: SheetRenderer
  const makeLease = (): SheetLease => {
    const leaseState: LeaseState = { gen: generation, released: false }
    activeLease = leaseState
    return {
      generation: leaseState.gen,
      owner,
      active: () =>
        !leaseState.released
        && activeLease === leaseState
        && helper.kind !== "disposed"
        && !signal?.aborted
        && leaseState.gen === generation,
      open: async () => {
        assertLeaseActive(leaseState)
        const page = await openForGeneration()
        assertLeaseActive(leaseState)
        return page
      },
      release: () => {
        if (leaseState.released) return
        leaseState.released = true
        if (activeLease === leaseState) {
          activeLease = null
          wakeNextWaiter()
        }
      },
    }
  }

  const wakeNextWaiter = () => {
    while (!activeLease && waiters.length) {
      const next = waiters.shift()!
      if (next.signal?.aborted) {
        next.cancel(abortReason(next.signal))
        continue
      }
      if (signal?.aborted || helper.kind === "disposed") {
        const error = signal?.aborted ? abortReason(signal) : new SheetRendererDisposedError()
        next.cancel(error)
        cancelWaiters(error)
        return
      }
      // Reserve ownership synchronously during handoff so an acquire() called before the woken
      // waiter's continuation runs queues behind it instead of breaking exclusivity.
      next.settle(makeLease())
      return
    }
  }

  const resetHelper = (terminal: boolean, waitFirst?: Promise<void> | null): Promise<void> => {
    generation++
    const prev = helper
    const closes: Promise<void>[] = []
    if (prev.kind === "ready") closes.push(closeContextOnce(prev.context))
    else if (prev.kind === "opening" && prev.context) closes.push(closeContextOnce(prev.context))
    const ownClose = closes.length ? within(teardownMs, Promise.allSettled(closes)) : Promise.resolve()
    const done = waitFirst ? Promise.allSettled([waitFirst, ownClose]).then(() => {}) : ownClose
    helper = terminal ? { kind: "disposed", done } : { kind: "empty" }
    if (activeLease) {
      activeLease.released = true
      activeLease = null
    }
    if (terminal) cancelWaiters(signal?.aborted ? abortReason(signal) : new SheetRendererDisposedError())
    else wakeNextWaiter()
    return done
  }

  const onAbort = () => {
    abortClose = resetHelper(false)
    cancelWaiters(abortReason(signal!))
  }
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  }

  const openForGeneration = async (): Promise<Page> => {
    throwIfUnavailable()
    const current = helper
    if (current.kind === "ready") {
      if (!current.page.isClosed() && current.page.context().browser() === browser && browser.isConnected()) {
        return current.page
      }
      // Discard a dead page/context before opening a replacement.
      const staleCtx = current.context
      helper = { kind: "empty" }
      void closeContextBounded(staleCtx)
    } else if (current.kind === "opening") {
      return current.promise
    }
    if (!browser.isConnected()) throw new Error("The capture browser closed")

    const gen = generation
    let currentOpening!: Extract<HelperState, { kind: "opening" }>
    const assertCurrent = () => {
      throwIfUnavailable(gen)
      if (helper !== currentOpening) throw new SheetRendererReleasedError()
    }
    const promise = (async () => {
      let ctx: BrowserContext | null = null
      try {
        ctx = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 })
        assertCurrent()
        currentOpening.context = ctx
        const page = await ctx.newPage()
        assertCurrent()
        await page.route(HELPER_URL, (route) => {
          void route.fulfill({ contentType: "text/html", body: "<!doctype html><title>snip</title>" }).catch(() => {})
        })
        assertCurrent()
        await page.goto(HELPER_URL)
        assertCurrent()
        helper = { kind: "ready", page, context: ctx }
        return page
      } catch (error) {
        if (ctx) await closeContextBounded(ctx)
        throw error
      } finally {
        if (helper === currentOpening) helper = { kind: "empty" }
      }
    })()
    currentOpening = { kind: "opening", promise }
    helper = currentOpening
    return promise
  }

  owner = {
    browser,
    get disposed() { return helper.kind === "disposed" },
    signal,
    get generation() { return generation },

    async acquire(waitSignal?: AbortSignal): Promise<SheetLease> {
      waitSignal?.throwIfAborted()
      throwIfUnavailable()
      if (activeLease) {
        const lease = await new Promise<SheetLease>((resolve, reject) => {
          const entry = {
            signal: waitSignal,
            settle: (granted: SheetLease) => {
              cleanup()
              resolve(granted)
            },
            cancel: (error: unknown) => {
              cleanup()
              reject(error)
            },
          }
          const onWaitAbort = () => {
            const idx = waiters.indexOf(entry)
            if (idx >= 0) waiters.splice(idx, 1)
            cleanup()
            reject(abortReason(waitSignal!))
          }
          const cleanup = () => {
            waitSignal?.removeEventListener("abort", onWaitAbort)
          }
          if (waitSignal) {
            if (waitSignal.aborted) { onWaitAbort(); return }
            waitSignal.addEventListener("abort", onWaitAbort, { once: true })
          }
          waiters.push(entry)
        })
        if (waitSignal?.aborted) {
          lease.release()
          throw abortReason(waitSignal)
        }
        if (signal?.aborted || helper.kind === "disposed" || lease.generation !== generation) {
          lease.release()
          throwIfUnavailable(lease.generation)
        }
        return lease
      }
      waitSignal?.throwIfAborted()
      throwIfUnavailable()
      return makeLease()
    },

    open: () => openForGeneration(),

    release: async () => {
      if (helper.kind === "disposed") {
        await helper.done
        return
      }
      await resetHelper(false, abortClose)
    },

    dispose: (): Promise<void> => {
      if (helper.kind === "disposed") return helper.done
      if (signal) signal.removeEventListener("abort", onAbort)
      return resetHelper(true, abortClose)
    },
  }
  return owner
}

export const imageDataUrl = (image: Buffer) => `data:image/${image[0] === 0xff ? "jpeg" : "png"};base64,${image.toString("base64")}`
export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

const clearDom = async (lease: SheetLease, page: Page | null) => {
  if (!page || page.isClosed() || !lease.active()) return
  await page.setContent("").catch(() => {}) // drop the decoded frames until the next render
}

async function renderDocument(
  owner: SheetRenderer,
  { width, height, html }: { width: number; height: number; html: string },
  type: "jpeg" | "png",
): Promise<Buffer> {
  const lease = await owner.acquire()
  let page: Page | null = null
  try {
    page = await lease.open()
    await page.setViewportSize({ width, height })
    await page.setContent(html)
    await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
    return type === "png"
      ? await page.screenshot({ type: "png" })
      : await page.screenshot({ type: "jpeg", quality: SHEET_JPEG_QUALITY })
  } finally {
    await clearDom(lease, page)
    lease.release()
  }
}

/** Render an HTML document into the owner's helper page, wait for images to decode, capture a JPEG, and clear the DOM. */
export function renderJpegDocument(
  owner: SheetRenderer,
  doc: { width: number; height: number; html: string },
): Promise<Buffer> {
  return renderDocument(owner, doc, "jpeg")
}

async function validateMatchingFrame(frame: Buffer, width: number, height: number) {
  if (!Buffer.isBuffer(frame) || frame.length === 0) throw new Error("Invalid frame buffer")
  const meta = await sharp(frame, { limitInputPixels: MAX_SHOT_PIXELS }).metadata()
  const rawW = meta.width
  const rawH = meta.height
  if (!rawW || !rawH || !Number.isInteger(rawW) || !Number.isInteger(rawH)) throw new Error("Invalid frame dimensions")
  const rotated = (meta.orientation ?? 1) >= 5
  const actualW = rotated ? rawH : rawW
  const actualH = rotated ? rawW : rawH
  if (actualW !== width || actualH !== height) {
    throw new Error(`Frame size ${actualW}x${actualH} did not match expected ${width}x${height}`)
  }
  return meta
}

/**
 * Re-encode selected matching frames without an existing still as JPEGs (quality 82) sequentially via sharp.
 * Flattens real alpha onto white to match the helper page background previously used by browser screenshots.
 */
async function encodeMatchingFrames(frames: Buffer[], width: number, height: number): Promise<Buffer[]> {
  const out: Buffer[] = []
  for (const frame of frames) {
    const meta = await validateMatchingFrame(frame, width, height)
    let pipeline = sharp(frame, { limitInputPixels: MAX_SHOT_PIXELS })
    if (meta.orientation && meta.orientation !== 1) pipeline = pipeline.rotate()
    pipeline = pipeline.toColorspace("srgb")
    if (meta.hasAlpha) pipeline = pipeline.flatten({ background: { r: 255, g: 255, b: 255 } })
    out.push(await pipeline.jpeg({ quality: 82 }).toBuffer())
  }
  return out
}

/** Tile frames into a labelled grid. Labels show order and playback time, plus measured offsets or scroll position when known. */
async function contactSheet(
  owner: SheetRenderer,
  frames: readonly { image: Buffer; label: string }[],
  frameW: number,
  frameH: number,
  webp: boolean,
): Promise<{ encoded: EncodedTerminalImage; columns: number }> {
  const columns = Math.min(SHEET_COLUMNS, frames.length)
  const cellW = Math.min(frameW, Math.floor(sheetWidth() / columns)) // never upscale small hover crops
  const cellH = Math.round((cellW * frameH) / frameW)
  const labelH = 22
  const rows = Math.ceil(frames.length / columns)
  const width = cellW * columns
  const height = rows * (cellH + labelH)
  const cells = frames
    .map(
      (f) =>
        `<figure><img src="${imageDataUrl(f.image)}" width="${cellW}" height="${cellH}"><figcaption>${escapeHtml(f.label)}</figcaption></figure>`,
    )
    .join("")
  const html = `<style>*{margin:0;box-sizing:border-box}body{display:grid;grid-template-columns:repeat(${columns},${cellW}px);background:#fff}
    figure{border:1px solid #ddd}img{display:block;object-fit:contain;background:#f4f4f4}
    figcaption{height:${labelH}px;font:12px/${labelH}px ui-monospace,Menlo,monospace;padding:0 6px;color:#111;background:#fafafa;white-space:nowrap;overflow:hidden}</style>${cells}`
  if (webp && width <= WEBP_MAX_DIMENSION && height <= WEBP_MAX_DIMENSION) {
    const png = await renderDocument(owner, { width, height, html }, "png")
    const encoded = await encodeTerminalImage(png, { webp: true, kind: "full" })
    return { encoded, columns }
  }
  const buf = await renderJpegDocument(owner, { width, height, html })
  const actual = imageSize(buf)
  return { encoded: { bytes: buf, ext: "jpg", contentType: "image/jpeg", width: actual.width, height: actual.height }, columns }
}

/**
 * Upload sampled frames and a contact sheet for one animation and return its metadata.
 * `frames` are either full `ImageFrame` inputs (hover) or streamed `ScrollFrame` records whose sampled frames carry `still`.
 * When `opts.webp` is true, encodes stills and contact sheets via the terminal WebP encoder with JPEG fallback on oversize
 * (> 16,383 px on either axis) or encode error, while keeping all working/contact-sheet inputs PNG/JPEG only.
 */
export async function buildStills(
  owner: SheetRenderer,
  api: SnipApi,
  keyPrefix: string,
  frames: readonly ImageFrame[] | readonly ScrollFrame[],
  timing: AnimationMeta["timing"],
  observedStyles: Record<string, string> | null,
  opts: { webp?: boolean } = {},
): Promise<{ sheetKey: string | null; meta: AnimationMeta }> {
  const webp = !!opts.webp
  const starts: number[] = []
  let t = 0
  for (const f of frames) {
    starts.push(t)
    t += Math.max(20, Math.round(f.delay))
  }
  const picked = pickStills(frames)
  const frameImage = (f: StillSourceFrame) => ("image" in f ? f.image : undefined)
  const sizeOf = (f: StillSourceFrame) => {
    const still = frameStill(f)
    if (still) return still
    const image = frameImage(f)
    if (!image) throw new Error("Frame has neither image nor still")
    return imageSize(image)
  }
  const size = sizeOf(frames[picked[0]!]!)
  const fits = (f: StillSourceFrame) => sizeOf(f).width === size.width && sizeOf(f).height === size.height
  const legacyConvert = webp ? [] : picked.filter((i) => fits(frames[i]!) && !frameStill(frames[i]!))
  const converted = legacyConvert.length
    ? await encodeMatchingFrames(legacyConvert.map((i) => frameImage(frames[i]!)!), size.width, size.height)
    : []
  const legacyJpegs = new Map(legacyConvert.map((i, k) => [i, converted[k]!]))
  const out: AnimationFrame[] = []
  const labelled: { image: Buffer; label: string }[] = []
  for (const [n, i] of picked.entries()) {
    const f = frames[i]!
    const fi = { captureOffsetMs: f.offsetMs ?? null, scrollY: f.scrollY ?? null, phase: f.phase ?? ("scroll" as const) }
    if (!fits(f)) continue
    const still = frameStill(f)
    const workingImage = still?.image ?? frameImage(f)!
    let key: string
    let width = size.width
    let height = size.height
    if (webp) {
      if (!still) await validateMatchingFrame(workingImage, size.width, size.height)
      const encoded = await encodeTerminalImage(workingImage, { webp: true, kind: "full" })
      key = await uploadTerminalImage(api, `${keyPrefix}-f${n}`, encoded)
      width = encoded.width
      height = encoded.height
    } else {
      const jpeg = still?.image ?? legacyJpegs.get(i)!
      key = await api.upload(`${keyPrefix}-f${n}.jpg`, jpeg, "image/jpeg")
    }
    out.push({ key, width, height, sourceIndex: i, playbackMs: starts[i]!, ...fi })
    const where = fi.scrollY != null ? ` y=${fi.scrollY}` : fi.captureOffsetMs != null ? ` +${fi.captureOffsetMs}ms` : ""
    labelled.push({ image: workingImage, label: `#${n} ${fi.phase} play ${(starts[i]! / 1000).toFixed(2)}s${where}` })
  }
  let sheetKey: string | null = null
  let sheet: AnimationMeta["sheet"] = null
  if (labelled.length > 1) {
    const s = await contactSheet(owner, labelled, size.width, size.height, webp)
    sheetKey = await uploadTerminalImage(api, `${keyPrefix}-sheet`, s.encoded)
    sheet = { width: s.encoded.width, height: s.encoded.height, columns: s.columns }
  }
  return {
    sheetKey,
    meta: { version: 1, frameCount: frames.length, playbackMs: t, timing, frames: out, sheet, observedStyles },
  }
}

/**
 * Single-decode browser-canvas fallback for horizontal band cropping when raw RGB8 allocation is refused.
 * Decodes the screenshot once in the owner's helper page and draws each band from it at JPEG quality 80.
 */
export async function cropBandsWithCanvas(owner: SheetRenderer, jpeg: Buffer, bands: Band[]): Promise<Buffer[]> {
  if (!bands.length) return []
  const lease = await owner.acquire()
  let page: Page | null = null
  try {
    page = await lease.open()
    const out = await page.evaluate(async ({ src, bands }) => {
      const img = new Image()
      img.src = src
      await img.decode()
      const canvas = document.createElement("canvas")
      const ctx = canvas.getContext("2d")!
      const parts: string[] = []
      for (const b of bands) {
        const top = Math.min(img.naturalHeight - 1, Math.max(0, Math.round(b.y)))
        const bottom = Math.min(img.naturalHeight, Math.max(top + 1, Math.round(b.y + b.height)))
        const h = bottom - top
        canvas.width = img.naturalWidth
        canvas.height = h
        ctx.drawImage(img, 0, top, img.naturalWidth, h, 0, 0, img.naturalWidth, h)
        parts.push(canvas.toDataURL("image/jpeg", 0.8).slice("data:image/jpeg;base64,".length))
      }
      return parts
    }, { src: imageDataUrl(jpeg), bands })
    return out.map((b64) => Buffer.from(b64, "base64"))
  } finally {
    await clearDom(lease, page)
    lease.release()
  }
}
