import sharp from "sharp"
import type { Browser, BrowserContext, Page } from "playwright"
import type { AnimationFrame, AnimationMeta } from "../../web/shared/types"
import type { SnipApi } from "./api"
import { within } from "./deadline"
import { imageSize, type Frame } from "./gif"
import { createShotPixelSource, MAX_SHOT_PIXELS, type Band, type ShotPixelSourceOptions } from "./pixel-source"

// Still representations of an animation, for models that can't watch a GIF (many only read the first frame).
// Frames are sampled uniformly; the count and sheet width are settings to evaluate, not a proven recipe.
const SHEET_FRAMES = Math.min(16, Math.max(2, Number(process.env.SHEET_FRAMES ?? 9)))
const SHEET_WIDTH = Math.max(600, Number(process.env.SHEET_WIDTH ?? 1536))
const SHEET_COLUMNS = 3
const DEFAULT_TEARDOWN_MS = 10_000

/** Evenly spaced indexes that always include the first and last frame. */
export function sampleIndexes(n: number, k = SHEET_FRAMES) {
  if (n <= k) return [...Array(n).keys()]
  return [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / (k - 1))))]
}

/** Frames to make stills from. Recordings with full-size stills only have them where a sample was planned: use the nearest. */
export function pickStills(frames: Frame[]) {
  const withStill = frames.flatMap((f, i) => (f.still ? [i] : []))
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
  /** Open or reuse this owner's helper page for this lease's generation. */
  open(): Promise<Page>
  /** True while this lease's generation is current and the owner is not disposed or aborted. */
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
  /** Open or reuse this owner's helper page (single-flight, generation-fenced). */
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

/** Create an isolated helper-page owner bound to one browser and optional cancellation signal. */
export function createSheetRenderer(browser: Browser, options: SheetRendererOptions = {}): SheetRenderer {
  const signal = options.signal
  const teardownMs = options.teardownMs ?? DEFAULT_TEARDOWN_MS
  let disposed = false
  let generation = 0
  let activePage: Page | null = null
  let activeContext: BrowserContext | null = null
  let opening: { gen: number; promise: Promise<Page> } | null = null
  let pendingContext: { gen: number; ctx: BrowserContext | null } | null = null
  let abortClose: Promise<void> | null = null
  let disposing: Promise<void> | null = null

  // Lease queue serializes multi-step stages (such as a recording from first add() through finish()/abort())
  // on one owner while keeping separate owners completely concurrent.
  type LeaseState = { gen: number; released: boolean }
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
    if (disposed) throw new SheetRendererDisposedError()
    if (expectedGen !== undefined && expectedGen !== generation) throw new SheetRendererReleasedError()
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
      active: () => !leaseState.released && !disposed && !signal?.aborted && leaseState.gen === generation,
      open: () => openForGeneration(leaseState.gen),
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
      if (signal?.aborted || disposed) {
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

  const resetCurrentGeneration = (terminal: boolean): Promise<void> => {
    generation++
    if (terminal) disposed = true
    const page = activePage
    const ctx = activeContext
    const pendingCtx = pendingContext?.ctx ?? null
    activePage = null
    activeContext = null
    opening = null
    pendingContext = null
    if (activeLease) {
      activeLease.released = true
      activeLease = null
    }
    const closes: Promise<void>[] = []
    if (page && ctx) closes.push(closeContextOnce(ctx))
    else if (ctx) closes.push(closeContextOnce(ctx))
    if (pendingCtx && pendingCtx !== ctx) closes.push(closeContextOnce(pendingCtx))
    if (terminal) cancelWaiters(signal?.aborted ? abortReason(signal) : new SheetRendererDisposedError())
    else wakeNextWaiter()
    return closes.length ? within(teardownMs, Promise.allSettled(closes)) : Promise.resolve()
  }

  const onAbort = () => {
    abortClose = resetCurrentGeneration(false)
    cancelWaiters(abortReason(signal!))
  }
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  }

  const openForGeneration = async (expectedGen?: number): Promise<Page> => {
    throwIfUnavailable(expectedGen)
    if (activePage && !activePage.isClosed() && activeContext && activePage.context().browser() === browser && browser.isConnected()) {
      return activePage
    }
    // Discard a dead page/context before opening a replacement.
    if (activePage || activeContext) {
      const staleCtx = activeContext
      activePage = null
      activeContext = null
      if (staleCtx) void closeContextBounded(staleCtx)
    }
    if (!browser.isConnected()) throw new Error("The capture browser closed")
    const gen = generation
    if (opening && opening.gen === gen) return opening.promise

    const pending = { gen, ctx: null as BrowserContext | null }
    pendingContext = pending

    const promise = (async () => {
      let ctx: BrowserContext | null = null
      try {
        throwIfUnavailable(gen)
        ctx = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 })
        if (gen !== generation || disposed || signal?.aborted) {
          await closeContextBounded(ctx)
          throwIfUnavailable(gen)
        }
        pending.ctx = ctx
        const page = await ctx.newPage()
        throwIfUnavailable(gen)
        await page.route(HELPER_URL, (route) => {
          void route.fulfill({ contentType: "text/html", body: "<!doctype html><title>snip</title>" }).catch(() => {})
        })
        throwIfUnavailable(gen)
        await page.goto(HELPER_URL)
        throwIfUnavailable(gen)
        activeContext = ctx
        activePage = page
        return page
      } catch (error) {
        if (ctx) await closeContextBounded(ctx)
        throw error
      } finally {
        if (opening?.gen === gen) opening = null
        if (pendingContext?.gen === gen) pendingContext = null
      }
    })()
    opening = { gen, promise }
    return promise
  }

  owner = {
    browser,
    get disposed() { return disposed },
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
        if (signal?.aborted || disposed || lease.generation !== generation) {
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
      if (disposed) {
        await disposing
        return
      }
      const pending = abortClose
      await Promise.allSettled([pending, resetCurrentGeneration(false)])
    },

    dispose: async () => {
      if (disposing) return disposing
      if (signal) signal.removeEventListener("abort", onAbort)
      const pending = abortClose
      disposing = Promise.allSettled([pending, resetCurrentGeneration(true)]).then(() => {})
      return disposing
    },
  }
  return owner
}

export const imageDataUrl = (image: Buffer) => `data:image/${image[0] === 0xff ? "jpeg" : "png"};base64,${image.toString("base64")}`
export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

export async function decodeImages(page: Page) {
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
}

const clearDom = async (lease: SheetLease, page: Page | null) => {
  if (!page || page.isClosed() || !lease.active()) return
  await page.setContent("").catch(() => {}) // drop the decoded frames until the next render
}

/** Render an HTML document into the owner's helper page, wait for images to decode, capture a JPEG, and clear the DOM. */
export async function renderJpegDocument(
  owner: SheetRenderer,
  { width, height, html, quality = 80 }: { width: number; height: number; html: string; quality?: number },
): Promise<Buffer> {
  const lease = await owner.acquire()
  let page: Page | null = null
  try {
    page = await lease.open()
    await page.setViewportSize({ width, height })
    await page.setContent(html)
    await decodeImages(page)
    return await page.screenshot({ type: "jpeg", quality })
  } finally {
    await clearDom(lease, page)
    lease.release()
  }
}

/**
 * Re-encode selected matching frames without an existing still as JPEGs (quality 82) sequentially via sharp.
 * Flattens real alpha onto white to match the helper page background previously used by browser screenshots.
 */
async function encodeMatchingFrames(frames: Buffer[], width: number, height: number): Promise<Buffer[]> {
  const out: Buffer[] = []
  for (const frame of frames) {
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
    let pipeline = sharp(frame, { limitInputPixels: MAX_SHOT_PIXELS })
    if (meta.orientation && meta.orientation !== 1) pipeline = pipeline.rotate()
    pipeline = pipeline.toColorspace("srgb")
    if (meta.hasAlpha) pipeline = pipeline.flatten({ background: { r: 255, g: 255, b: 255 } })
    out.push(await pipeline.jpeg({ quality: 82 }).toBuffer())
  }
  return out
}

/** Tile frames into a labelled grid. Labels show order and playback time, plus measured offsets or scroll position when known. */
async function contactSheet(owner: SheetRenderer, frames: { image: Buffer; label: string }[], frameW: number, frameH: number) {
  const columns = Math.min(SHEET_COLUMNS, frames.length)
  const cellW = Math.min(frameW, Math.floor(SHEET_WIDTH / columns)) // never upscale small hover crops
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
  const buf = await renderJpegDocument(owner, { width, height, html, quality: 80 })
  return { buf, width, height, columns }
}

/**
 * Upload sampled frames and a contact sheet for one animation and return its metadata.
 * `frames` are the GIF's source frames; a frame's `still`, when present, is its full-size image.
 */
export async function buildStills(
  owner: SheetRenderer,
  api: SnipApi,
  keyPrefix: string,
  frames: Frame[],
  timing: AnimationMeta["timing"],
  observedStyles: Record<string, string> | null,
): Promise<{ sheetKey: string | null; meta: AnimationMeta }> {
  const starts: number[] = []
  let t = 0
  for (const f of frames) {
    starts.push(t)
    t += Math.max(20, Math.round(f.delay))
  }
  const picked = pickStills(frames)
  const sizeOf = (f: Frame) => f.still ?? imageSize(f.png!) // frames without a png always carry a still
  const size = sizeOf(frames[picked[0]!]!)
  const fits = (f: Frame) => sizeOf(f).width === size.width && sizeOf(f).height === size.height
  const convert = picked.filter((i) => fits(frames[i]!) && !frames[i]!.still)
  const converted = convert.length ? await encodeMatchingFrames(convert.map((i) => frames[i]!.png!), size.width, size.height) : []
  const jpegs = new Map(convert.map((i, k) => [i, converted[k]!]))
  const out: AnimationFrame[] = []
  const labelled: { image: Buffer; label: string }[] = []
  for (const [n, i] of picked.entries()) {
    const f = frames[i]!
    const fi = { captureOffsetMs: f.offsetMs ?? null, scrollY: f.scrollY ?? null, phase: f.phase ?? ("scroll" as const) }
    if (!fits(f)) continue
    const jpeg = f.still?.jpeg ?? jpegs.get(i)!
    const key = await api.upload(`${keyPrefix}-f${n}.jpg`, jpeg, "image/jpeg")
    out.push({ key, width: size.width, height: size.height, sourceIndex: i, playbackMs: starts[i]!, ...fi })
    const where = fi.scrollY != null ? ` y=${fi.scrollY}` : fi.captureOffsetMs != null ? ` +${fi.captureOffsetMs}ms` : ""
    labelled.push({ image: f.still?.jpeg ?? f.png!, label: `#${n} ${fi.phase} play ${(starts[i]! / 1000).toFixed(2)}s${where}` })
  }
  let sheetKey: string | null = null
  let sheet: AnimationMeta["sheet"] = null
  if (labelled.length > 1) {
    const s = await contactSheet(owner, labelled, size.width, size.height)
    sheetKey = await api.upload(`${keyPrefix}-sheet.jpg`, s.buf, "image/jpeg")
    sheet = { width: s.width, height: s.height, columns: s.columns }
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

/**
 * Cut a screenshot into horizontal bands (page sections), as JPEGs (quality 80), using one bounded sRGB RGB8
 * decode with the owner's helper canvas kept as the low-memory fallback.
 */
export async function cropBands(
  owner: SheetRenderer,
  jpeg: Buffer,
  bands: Band[],
  options: Omit<ShotPixelSourceOptions, "fallbackCropBands"> = {},
): Promise<Buffer[]> {
  if (!bands.length) return []
  const source = createShotPixelSource(jpeg, {
    ...options,
    fallbackCropBands: (buf, b) => cropBandsWithCanvas(owner, buf, b),
  })
  try {
    return await source.cropBands(bands, 80)
  } finally {
    source.release()
  }
}
