import { readFileSync } from "node:fs"
import type { Page } from "playwright"
import { gifWriter, imageSize, type ImageFrame } from "./gif"
import type { SheetLease, SheetRenderer } from "./sheet"
import { muxWebm, type ColorSpace } from "./webm"

// Scroll and hover recordings are WebM (VP9), encoded with WebCodecs in the browser the agent already runs:
// usually several times smaller than the same GIF, at full colour. A browser that can't encode VP9 falls back to
// GIFs. Callers must opt in to WebM only when the destination Worker advertises support; an older Worker accepts
// uploads but can only display GIF recordings.
const ENCODER_JS = readFileSync(new URL("./inpage/video-encoder.js", import.meta.url), "utf8")
const CODEC = "vp09.00.10.08" // VP9 profile 0, 8-bit 4:2:0
// Constant quality on Chromium WebCodecs' VP9 base_q_idx scale (0 best, 255 smallest; mapped as ceil(q/4)*4).
// Out-of-range values wrap modulo 256 in Chromium (-1 -> 255, 256 -> 0), so parseQuantizer enforces 0..255.
export const DEFAULT_VIDEO_QUANTIZER = 34
export const DEFAULT_SCROLL_QUANTIZER = 72
const KEYFRAME_MS = 5000 // seek points; every frame of a scroll changes, so keyframes cost little extra
const MIN_FRAME_MS = 20 // as GIF players do, and as buildStills counts playback time

/** Parse an integer VP9 quantizer in 0..255 (0 best, 255 smallest). Empty or invalid values are ignored. */
export function parseQuantizer(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const n = Number(trimmed)
  return Number.isInteger(n) && n >= 0 && n <= 255 ? n : undefined
}

/** Resolve the default WebM quantizer from SNIP_VIDEO_QUANTIZER (falling back to DEFAULT_VIDEO_QUANTIZER). */
export function resolveVideoQuantizer(env: NodeJS.ProcessEnv = process.env): number {
  return parseQuantizer(env.SNIP_VIDEO_QUANTIZER) ?? DEFAULT_VIDEO_QUANTIZER
}

/** Resolve the scroll WebM quantizer: SNIP_SCROLL_QUANTIZER -> SNIP_VIDEO_QUANTIZER -> DEFAULT_SCROLL_QUANTIZER. */
export function resolveScrollQuantizer(env: NodeJS.ProcessEnv = process.env): number {
  return parseQuantizer(env.SNIP_SCROLL_QUANTIZER) ?? parseQuantizer(env.SNIP_VIDEO_QUANTIZER) ?? DEFAULT_SCROLL_QUANTIZER
}

export interface Recording {
  bytes: Buffer
  width: number
  height: number
  ext: "webm" | "gif"
  contentType: string
}

/** Part of a frame, in the frame's pixels. */
export type Crop = { x: number; y: number; width: number; height: number }

export interface RecordingWriter {
  /** "webm" takes PNG or JPEG frames; "gif" keeps its palette best from PNG. */
  format: Recording["ext"]
  /** Await each add() before the next. `delay` is how long the frame stays on screen. `crop` is WebM only. */
  add(image: Buffer, delay: number, crop?: Crop): Promise<void>
  finish(): Promise<Recording>
  /** Close any in-progress encoder and release the underlying SheetRenderer lease. Idempotent. */
  abort(): Promise<void>
}

declare global {
  interface Window {
    snipVideo: {
      supported(config: object): Promise<boolean>
      start(opts: { config: object; q: number | null }): Promise<void>
      add(opts: { image: string; mime: string; timestamp: number; key: boolean; crop?: Crop }): Promise<void>
      finish(): Promise<{ data: string; chunks: { t: number; k: boolean; n: number }[]; colorSpace: ColorSpace | null }>
      abort?(): void
    }
  }
}

async function ensureEncoder(page: Page) {
  // Stills replace the helper page's document between recordings, so install the encoder when missing.
  if (!(await page.evaluate(() => "snipVideo" in window))) await page.evaluate(`(${ENCODER_JS})()`)
}

const config = (width: number, height: number) => ({ codec: CODEC, width, height, bitrateMode: "quantizer", latencyMode: "quality" })

// Only settled boolean capability results are cached per owner; failed, aborted, released, or disposed probes
// are never cached so they can never poison future recordings on this owner or browser.
const supportByOwner = new WeakMap<SheetRenderer, boolean>()

/** Whether this owner's browser can encode VP9, probing on the owner's helper page. */
async function canEncode(owner: SheetRenderer): Promise<boolean> {
  if (owner.signal?.aborted) throw owner.signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" })
  if (owner.disposed) throw new Error("SheetRenderer has been disposed")
  const cached = supportByOwner.get(owner)
  if (cached !== undefined) return cached
  const lease = await owner.acquire()
  let page: Page | null = null
  let installed = false
  try {
    page = await lease.open()
    await ensureEncoder(page)
    installed = true
    const ok = await page.evaluate((c) => window.snipVideo.supported(c), config(640, 360))
    if (!lease.active()) {
      if (owner.signal?.aborted) throw owner.signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" })
      if (owner.disposed) throw new Error("SheetRenderer has been disposed")
      throw new Error("SheetRenderer was released while probing video support")
    }
    if (typeof ok === "boolean") {
      supportByOwner.set(owner, ok)
      return ok
    }
    return Boolean(ok)
  } catch (error) {
    // Never turn cancellation, disposal, release, browser loss, or a failed helper open into a false probe.
    if (!installed || !lease.active() || owner.signal?.aborted || owner.disposed || !owner.browser.isConnected() || !page || page.isClosed()) {
      throw error
    }
    return false
  } finally {
    lease.release()
  }
}

type WriterState =
  | { kind: "idle" }
  | { kind: "opening"; cancel: AbortController }
  | { kind: "writing"; lease: SheetLease; page: Page; width: number; height: number }
  | { kind: "closed" }

const closedWriterError = () => new Error("Recording writer is closed")

function webmWriter(owner: SheetRenderer, scale: number, quantizer = resolveVideoQuantizer()): RecordingWriter {
  let state: WriterState = { kind: "idle" }
  let busy = false
  let closing: Promise<void> | null = null
  let t = 0 // ms
  let lastKey = -Infinity
  const releaseWriting = (active: Extract<WriterState, { kind: "writing" }>): Promise<void> => (async () => {
    try {
      if (!active.page.isClosed() && active.lease.active()) {
        await active.page.evaluate(() => window.snipVideo?.abort?.()).catch(() => {})
      }
    } finally {
      active.lease.release()
    }
  })()
  const abort = (): Promise<void> => {
    const prev = state
    if (prev.kind === "closed") return closing ?? Promise.resolve()
    state = { kind: "closed" }
    if (prev.kind === "opening") {
      prev.cancel.abort(closedWriterError())
      return Promise.resolve()
    }
    if (prev.kind === "writing") {
      closing = releaseWriting(prev)
      return closing
    }
    return Promise.resolve()
  }
  return {
    format: "webm",
    async add(png, delay, crop) {
      if (state.kind === "closed") throw closedWriterError()
      if (state.kind === "opening" || busy) throw new Error("Recording writer is busy")
      const size = crop ?? imageSize(png)
      // Even sizes: 4:2:0 video stores colour per 2x2 pixels.
      const w = Math.max(2, Math.floor(size.width / scale / 2) * 2)
      const h = Math.max(2, Math.floor(size.height / scale / 2) * 2)
      let active: Extract<WriterState, { kind: "writing" }>
      if (state.kind === "idle") {
        const cancel = new AbortController()
        const openingState: Extract<WriterState, { kind: "opening" }> = { kind: "opening", cancel }
        state = openingState
        const assertOpening = () => {
          if (state !== openingState || cancel.signal.aborted) throw cancel.signal.reason ?? closedWriterError()
        }
        let localLease: SheetLease | null = null
        let localPage: Page | null = null
        let localStarted = false
        try {
          localLease = await owner.acquire(cancel.signal)
          assertOpening()
          localPage = await localLease.open()
          assertOpening()
          await ensureEncoder(localPage)
          assertOpening()
          await localPage.evaluate((o) => window.snipVideo.start(o), { config: config(w, h), q: quantizer })
          localStarted = true
          assertOpening()
          active = { kind: "writing", lease: localLease, page: localPage, width: w, height: h }
          state = active
        } catch (error) {
          try {
            if (localStarted && localPage && !localPage.isClosed() && localLease?.active()) {
              await localPage.evaluate(() => window.snipVideo?.abort?.()).catch(() => {})
            }
          } finally {
            localLease?.release()
          }
          if (state === openingState) state = { kind: "closed" }
          throw error
        }
      } else {
        if (w !== state.width || h !== state.height) return // as with GIFs, a frame of another size is skipped
        active = state
      }
      busy = true
      const key = t - lastKey >= KEYFRAME_MS
      if (key) lastKey = t
      try {
        await active.page.evaluate((o) => window.snipVideo.add(o), { image: png.toString("base64"), mime: png[0] === 0xff ? "image/jpeg" : "image/png", timestamp: t * 1000, key, crop })
      } catch (error) {
        await abort()
        throw error
      } finally {
        busy = false
      }
      t += Math.max(MIN_FRAME_MS, Math.round(delay))
    },
    async finish() {
      if (state.kind === "closed") throw closedWriterError()
      if (state.kind !== "writing") {
        await abort()
        throw new Error("No frames were recorded")
      }
      if (busy) throw new Error("Recording writer is busy")
      const active = state
      state = { kind: "closed" }
      let resolveClosing!: () => void
      closing = new Promise<void>((resolve) => { resolveClosing = resolve })
      try {
        const out = await active.page.evaluate(() => window.snipVideo.finish())
        const data = Buffer.from(out.data, "base64")
        let at = 0
        const frames = out.chunks.map((c) => {
          const frame = { data: data.subarray(at, at + c.n), timestamp: c.t, key: c.k }
          at += c.n
          return frame
        })
        const bytes = muxWebm({ width: active.width, height: active.height, frames, durationMs: t, colorSpace: out.colorSpace })
        return { bytes, width: active.width, height: active.height, ext: "webm", contentType: "video/webm" }
      } catch (error) {
        if (!active.page.isClosed() && active.lease.active()) {
          await active.page.evaluate(() => window.snipVideo?.abort?.()).catch(() => {})
        }
        throw error
      } finally {
        active.lease.release()
        resolveClosing()
      }
    },
    abort,
  }
}

function gifRecording(scale: number): RecordingWriter {
  const gif = gifWriter({ scale })
  let closed = false
  return {
    format: "gif",
    add: (png, delay) => (closed ? Promise.reject(new Error("Recording writer is closed")) : gif.add(png, delay)),
    finish: async () => {
      if (closed) throw new Error("Recording writer is closed")
      closed = true
      return { ...gif.finish(), ext: "gif", contentType: "image/gif" }
    },
    abort: async () => {
      closed = true
    },
  }
}

let warned = false
/** `quantizer` overrides SNIP_VIDEO_QUANTIZER (or SNIP_SCROLL_QUANTIZER for scroll recordings) for one WebM recording (0 best, 255 smallest). */
type RecordingOptions = { scale?: number; format?: Recording["ext"]; quantizer?: number }
/** A writer for one recording. GIF unless the caller requests WebM for a destination that supports it. */
export async function recordingWriter(owner: SheetRenderer, opts: RecordingOptions = {}): Promise<RecordingWriter> {
  const scale = Math.max(1, opts.scale ?? 1)
  if (opts.format === "webm") {
    if (await canEncode(owner)) return webmWriter(owner, scale, opts.quantizer)
    if (!warned) console.log("  this browser can't encode VP9 video; recording GIFs instead")
    warned = true
  }
  return gifRecording(scale)
}

/** Encode finished PNG/JPEG frames into one recording. */
export async function encodeRecording(owner: SheetRenderer, frames: readonly ImageFrame[], opts: RecordingOptions = {}) {
  const writer = await recordingWriter(owner, opts)
  try {
    for (const f of frames) await writer.add(f.image, f.delay)
    return await writer.finish()
  } catch (error) {
    await writer.abort().catch(() => {})
    throw error
  }
}
