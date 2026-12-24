import { readFileSync } from "node:fs"
import type { Browser, Page } from "playwright"
import sharp from "sharp"
import type { KeyFrames, MotionBox } from "../../web/shared/types"
import { JobGoneError, type PendingKeyFrames, type SnipApi } from "./api"
import { analyzeHover, analyzeScroll, KEY_FRAMES_VERSION, type GrayFrames } from "./keyframes"
import { within } from "./deadline"
import { createSheetRenderer, escapeHtml, imageDataUrl, renderJpegDocument, type SheetRenderer } from "./sheet"
import { demuxWebm } from "./webm"

// Works out key frames for recordings that lack them, while the agent has no capture to do: new captures within
// moments of finishing, older ones as a backfill. Each recording is read, analysed and saved on its own, and the
// Worker only lists recordings still missing them, so stopping at any point and starting again picks up where it was.

const DECODER_JS = readFileSync(new URL("./inpage/video-decoder.js", import.meta.url), "utf8")
const SHEET_MAX_WIDTH = 1456 // a model's native long edge (Claude's standard tier is 1,568 px), with room for borders
const SCROLL_CELL = 364 // a quarter of the 1440 CSS px viewport: three frames side by side
/** Longest a recording's download, or its analysis, may take; past it the recording is left for the next session. */
const ITEM_MS = 60_000
const TEARDOWN_MS = 10_000

export type KeyFrameResult = { keyFrames: KeyFrames; sheet: Buffer | null }

/** The recording itself can't be read, so working it out again would fail the same way. */
export class UnreadableRecordingError extends Error {}

interface Decoded { gray: GrayFrames; recWidth: number; recHeight: number; frames: number; durationMs: number; images: Map<number, Buffer> }

const codecOf = (id: string) => (id === "V_VP9" ? "vp09.00.10.08" : id === "V_VP8" ? "vp8" : id === "V_AV1" ? "av01.0.04M.08" : null)

/** Analysis size: scroll recordings at half their size (a quarter of CSS px), hovers as recorded up to 480 px wide. */
const smallSize = (kind: PendingKeyFrames["kind"], width: number, height: number) => {
  const k = kind === "scroll" ? (width >= 600 ? 2 : 1) : Math.max(1, width / 480)
  return { width: Math.max(8, Math.round(width / k)), height: Math.max(8, Math.round(height / k)) }
}

async function decodeWebm(owner: SheetRenderer, bytes: Buffer, kind: PendingKeyFrames["kind"], keep: number[], wantGray: boolean, signal?: AbortSignal): Promise<Decoded> {
  let demuxed: ReturnType<typeof demuxWebm>
  try {
    demuxed = demuxWebm(bytes)
  } catch (error) {
    throw new UnreadableRecordingError((error as Error).message)
  }
  const codec = codecOf(demuxed.codec)
  if (!codec || !demuxed.frames.length || !demuxed.width) throw new UnreadableRecordingError(`can't read this recording (${demuxed.codec || "no video track"})`)
  const lease = await owner.acquire(signal)
  let page: Page | null = null
  let installed = false
  try {
    page = await lease.open()
    if (!(await page.evaluate(() => "snipDecode" in window))) await page.evaluate(`(${DECODER_JS})()`)
    installed = true
    let offset = 0
    const chunks = demuxed.frames.map((f) => { const c = { offset, size: f.data.length, ms: f.ms, key: f.key }; offset += f.data.length; return c })
    const small = wantGray ? smallSize(kind, demuxed.width, demuxed.height) : null
    const result = await page.evaluate((o) => (window as unknown as { snipDecode: { decode(o: unknown): Promise<{ frames: number; kept: Record<string, string> }> } }).snipDecode.decode(o)
      .catch((e: unknown) => ({ failure: String((e as Error)?.message ?? e), name: String((e as Error)?.name) })), {
      data: Buffer.concat(demuxed.frames.map((f) => f.data)).toString("base64"), chunks, codec, width: demuxed.width, height: demuxed.height, small, keep,
    })
    if ("failure" in result) throw result.name === "DataError" || result.name === "EncodingError" ? new UnreadableRecordingError(result.failure) : new Error(result.failure)
    const frames: Uint8Array[] = []
    if (small) {
      const per = small.width * small.height
      for (let from = 0; from < result.frames; from += 40) {
        signal?.throwIfAborted()
        const part = Buffer.from(await page.evaluate((r) => (window as unknown as { snipDecode: { gray(r: unknown): string } }).snipDecode.gray(r), { from, to: from + 40 }), "base64")
        for (let at = 0; at + per <= part.length; at += per) frames.push(new Uint8Array(part.subarray(at, at + per)))
      }
    }
    const last = demuxed.frames.at(-1)!.ms
    return {
      gray: { width: small?.width ?? 0, height: small?.height ?? 0, frames, ms: demuxed.frames.map((f) => f.ms) },
      recWidth: demuxed.width,
      recHeight: demuxed.height,
      frames: result.frames,
      durationMs: Math.round(demuxed.durationMs ?? last),
      images: new Map(Object.entries(result.kept).map(([i, b64]) => [Number(i), Buffer.from(b64, "base64")])),
    }
  } finally {
    if (installed && page && !page.isClosed() && lease.active()) {
      await page.evaluate(() => (window as unknown as { snipDecode?: { clear(): void } }).snipDecode?.clear()).catch(() => {})
    }
    lease.release()
  }
}

/** Older captures are GIFs: sharp reads every frame and its delay. */
async function decodeGif(bytes: Buffer, kind: PendingKeyFrames["kind"], keep: number[]): Promise<Decoded> {
  const read = <T>(p: Promise<T>) => p.catch((error: Error) => { throw new UnreadableRecordingError(error.message) })
  const meta = await read(sharp(bytes, { animated: true }).metadata())
  const pages = meta.pages ?? 1
  const width = meta.width!
  const height = meta.pageHeight ?? meta.height!
  const small = smallSize(kind, width, height)
  const raw = await read(sharp(bytes, { animated: true }).removeAlpha().raw().toBuffer())
  const frames: Uint8Array[] = []
  const ms: number[] = []
  let t = 0
  const kx = width / small.width
  const ky = height / small.height
  for (let i = 0; i < pages; i++) {
    const base = i * width * height * 3
    const g = new Uint8Array(small.width * small.height)
    for (let y = 0; y < small.height; y++) {
      const sy = Math.min(height - 1, Math.floor(y * ky))
      for (let x = 0; x < small.width; x++) {
        const q = base + (sy * width + Math.min(width - 1, Math.floor(x * kx))) * 3
        g[y * small.width + x] = (raw[q]! * 77 + raw[q + 1]! * 150 + raw[q + 2]! * 29) >> 8
      }
    }
    frames.push(g)
    ms.push(t)
    t += Math.max(20, meta.delay?.[i] ?? 100)
  }
  const images = new Map<number, Buffer>()
  for (const i of keep) {
    if (i >= pages) continue
    images.set(i, await sharp(raw.subarray(i * width * height * 3, (i + 1) * width * height * 3), { raw: { width, height, channels: 3 } }).jpeg({ quality: 85 }).toBuffer())
  }
  return { gray: { width: small.width, height: small.height, frames, ms }, recWidth: width, recHeight: height, frames: pages, durationMs: t, images }
}

/** Tile the key frames with what moves outlined. Hovers stay at their own size; scroll frames take a third of the sheet. */
export async function keyFrameSheet(owner: SheetRenderer, kind: PendingKeyFrames["kind"], frames: { image: Buffer; label: string; boxes: MotionBox[] }[], frameW: number, frameH: number) {
  const columns = kind === "scroll"
    ? Math.min(3, frames.length)
    : Math.max(1, Math.min(4, frames.length, Math.floor(SHEET_MAX_WIDTH / frameW)))
  const cellW = Math.max(1, Math.min(frameW, kind === "scroll" ? SCROLL_CELL : Math.floor(SHEET_MAX_WIDTH / columns)))
  const k = cellW / frameW
  const cellH = Math.round(frameH * k)
  const labelH = 20
  const rows = Math.ceil(frames.length / columns)
  const width = cellW * columns
  const height = rows * (cellH + labelH)
  const cells = frames.map((f) => {
    const boxes = f.boxes.map((b) => `<i style="left:${Math.round(b[0] * k)}px;top:${Math.round(b[1] * k)}px;width:${Math.max(2, Math.round(b[2] * k))}px;height:${Math.max(2, Math.round(b[3] * k))}px"></i>`).join("")
    return `<figure><figcaption>${escapeHtml(f.label)}</figcaption><div><img src="${imageDataUrl(f.image)}" width="${cellW}" height="${cellH}">${boxes}</div></figure>`
  }).join("")
  const html = `<style>*{margin:0;box-sizing:border-box}body{display:grid;grid-template-columns:repeat(${columns},${cellW}px);background:#fff}
    figcaption{height:${labelH}px;font:11px/${labelH}px ui-monospace,Menlo,monospace;padding:0 5px;color:#111;background:#fafafa;white-space:nowrap;overflow:hidden}
    div{position:relative;height:${cellH}px}img{display:block}i{position:absolute;border:2px solid #ff2d2d;box-shadow:0 0 0 1px #fff}</style>${cells}`
  const buf = await renderJpegDocument(owner, { width, height, html, quality: 80 })
  return { buf, width, height, columns }
}

/** Key frames for one recording: decode, analyse, then decode again keeping just the chosen frames for the sheet. */
export async function keyFramesFor(owner: SheetRenderer, item: PendingKeyFrames, bytes: Buffer, signal?: AbortSignal): Promise<KeyFrameResult> {
  const gif = bytes.subarray(0, 3).toString("latin1") === "GIF"
  const decode = (keep: number[], gray: boolean) => {
    signal?.throwIfAborted()
    return gif ? decodeGif(bytes, item.kind, keep) : decodeWebm(owner, bytes, item.kind, keep, gray, signal)
  }
  const first = await decode([], true)
  const { gray } = first
  if (gray.frames.length < 2) throw new UnreadableRecordingError("the recording has fewer than two frames")
  const recPerPx = first.recWidth / gray.width
  const cssPerRec = (item.frames[0]?.width ?? first.recWidth) / first.recWidth
  const options = { cssPerPx: cssPerRec * recPerPx, recPerPx, stills: item.frames, motion: item.motion.length ? item.motion : null }
  const { keyFrames } = item.kind === "scroll" ? analyzeScroll(gray, options) : analyzeHover(gray, options)
  const chosen = keyFrames.frames.map((f) => f.index)
  const { images } = await decode(chosen, false)
  const tiles = keyFrames.frames.flatMap((f) => {
    const image = images.get(f.index)
    const where = f.scrollY != null ? ` y=${f.scrollY}` : ""
    return image ? [{ image, label: `#${f.index} ${f.ms}ms${where} · ${f.role}`, boxes: f.boxes }] : []
  })
  signal?.throwIfAborted()
  const sheet = tiles.length ? await keyFrameSheet(owner, item.kind, tiles, first.recWidth, first.recHeight) : null
  return {
    keyFrames: {
      version: KEY_FRAMES_VERSION,
      ...keyFrames,
      probe: { width: first.recWidth, height: first.recHeight, frames: first.frames, durationMs: first.durationMs, bytes: bytes.length },
      sheet: sheet && { key: "", width: sheet.width, height: sheet.height, columns: sheet.columns },
    },
    sheet: sheet?.buf ?? null,
  }
}

/**
 * The idle-time worker. `run` works out at most one recording and returns, so the agent looks for a capture between
 * recordings; the agent calls it whenever it finds no capture to do. It checks for work again soon after a capture
 * (`nudge`), otherwise every few minutes.
 */
export type KeyFramesWorker = ReturnType<typeof keyFramesWorker>

export function keyFramesWorker(api: Pick<SnipApi, "keyFramesPending" | "recording" | "saveKeyFrames">, log: (message: string) => void = console.log) {
  let nextCheck = 0
  const skipped = new Set<string>() // failed to save this session; the Worker would only list them again
  const QUIET_MS = 5 * 60_000
  const UNSUPPORTED_MS = 60 * 60_000
  return {
    nudge() { nextCheck = 0 },
    /** True when it did some work, so the caller can look for more without waiting. */
    async run(browser: () => Promise<Browser>, signal: AbortSignal, itemMs = ITEM_MS): Promise<boolean> {
      if (Date.now() < nextCheck) return false
      const pending = await api.keyFramesPending(KEY_FRAMES_VERSION, 1 + skipped.size).catch(() => undefined)
      if (pending === undefined) { nextCheck = Date.now() + QUIET_MS; return false }
      if (pending === null) { nextCheck = Date.now() + UNSUPPORTED_MS; return false }
      const item = pending.find((p) => !skipped.has(p.id))
      if (!item) { nextCheck = Date.now() + QUIET_MS; return false }
      if (signal.aborted) return false
      const t0 = Date.now()
      const limited = async <T>(work: (stop: AbortSignal, owner: SheetRenderer | null) => Promise<T>, createOwner?: (stop: AbortSignal) => SheetRenderer) => {
        const limit = new AbortController()
        const timer = setTimeout(() => limit.abort(new Error(`it took longer than ${Math.round(itemMs / 1000)} s`)), itemMs)
        const stop = AbortSignal.any([signal, limit.signal])
        const owner = createOwner ? createOwner(stop) : null
        let onAbort: (() => void) | undefined
        try {
          const running = work(stop, owner)
          running.catch(() => {})
          const aborted = new Promise<never>((_, reject) => {
            if (stop.aborted) { reject(stop.reason); return }
            onAbort = () => reject(stop.reason)
            stop.addEventListener("abort", onAbort, { once: true })
          })
          return await Promise.race([running, aborted])
        } finally {
          clearTimeout(timer)
          if (onAbort) stop.removeEventListener("abort", onAbort)
          if (owner) await within(TEARDOWN_MS, owner.dispose())
        }
      }
      try {
        const bytes = await limited(() => api.recording(item.id))
        const unavailable = (reason: string): KeyFrameResult => ({
          keyFrames: { version: KEY_FRAMES_VERSION, summary: "", tags: [], frames: [], sheet: null, probe: { width: item.width, height: item.height, frames: 0, durationMs: 0, bytes: bytes?.length ?? 0 }, unavailable: reason },
          sheet: null,
        })
        let result: KeyFrameResult
        if (!bytes) result = unavailable("The recording file is missing from storage.")
        else {
          let open: Browser
          try {
            open = await browser()
          } catch (error) {
            log(`  key frames paused: the browser didn't start: ${(error as Error).message.split("\n")[0]}`)
            nextCheck = Date.now() + QUIET_MS
            return false
          }
          signal.throwIfAborted()
          // Allocate an independent owner only after download and browser acquisition succeeded.
          result = await limited(
            (stop, owner) => keyFramesFor(owner!, item, bytes, stop).catch((error: unknown) => {
              if (error instanceof UnreadableRecordingError) return unavailable(`Key frames couldn't be worked out: ${error.message.split("\n")[0]}`)
              throw error
            }),
            (stop) => createSheetRenderer(open, { signal: stop, teardownMs: TEARDOWN_MS }),
          )
        }
        // False when the recording was deleted or recaptured meanwhile; the Worker no longer lists it then.
        if (!(await api.saveKeyFrames(item.id, { recordingKey: item.recordingKey, ...result }))) skipped.add(item.id)
        else log(`  key frames: ${item.kind} ${item.id} in ${Date.now() - t0} ms${result.keyFrames.unavailable ? ` (${result.keyFrames.unavailable})` : ""}`)
      } catch (error) {
        if (signal.aborted || error instanceof JobGoneError) return true
        skipped.add(item.id)
        log(`  key frames not saved for ${item.id}: ${(error as Error).message.split("\n")[0]}`)
      }
      return true
    },
  }
}
