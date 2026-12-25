import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import sharp from "sharp"
import type { Page as PwPage, Response as PwResponse } from "playwright"
import type { AssetRole, AssetSource, AssetsStatus, PageAssetUpload } from "../../web/shared/types"
import { JobGoneError, type SnipApi } from "./api"
import { createShotPixelSource, isShotPixelSource, type ShotPixelSource } from "./pixel-source"

// A page's images, icons, videos and animations, taken from the browser's own responses while the page loads (never fetched again)
// and tied to the elements that showed them by one pass over the rendered DOM. Each file is stored once per capture, named by its
// SHA-256 under the capture's assets/ folder, and classified by deterministic rules into a role (logo, icon, image, background,
// animation, video). Nothing here decides photo from illustration: that needs a model.

// Copies of web/shared/types.ts ASSET_LIMITS and web/worker/assets.ts UNSAFE_SVG and unsafeSvg: released apps ship capture/src without
// web/, and web/tests/capture-protocol-copies.test.ts keeps them equal.
export const ASSET_LIMITS = { fileBytes: 4 * 1024 * 1024, pageBytes: 8 * 1024 * 1024, thumbBytes: 256 * 1024, perPage: 400 } as const
export const UNSAFE_SVG = /<\s*([\w-]+:)?(script|foreignObject|iframe|embed|object|meta|link|handler)\b|\son[a-z]+\s*=|(java|vb)script\s*:|<!ENTITY|<\?xml-stylesheet|@import|\s([\w-]+:)?href\s*=\s*(?!["']?\s*(#|data:image\/(png|jpe?g|gif|webp|avif);))|attributeName\s*=\s*["']?\s*([\w-]+:)?(href|on[a-z]+)\b|url\(\s*["']?\s*(?!#|data:image\/(png|jpe?g|gif|webp|avif);)/i

export function unsafeSvg(text: string) {
  const spelled = text
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&(colon|tab|newline);/gi, (_, n: string) => ({ colon: ":", tab: "\t", newline: "\n" })[n.toLowerCase()]!)
  return UNSAFE_SVG.test(spelled) || UNSAFE_SVG.test(spelled.replace(/[\t\n\r]/g, ""))
}

const ASSETS_JS = readFileSync(new URL("./inpage/assets.js", import.meta.url), "utf8")
/** Response bodies held in memory for one page at most; past it, later responses are left alone. */
const MEMORY_BYTES = 96 * 1024 * 1024
const DOM_ELEMENTS = 8000
const SVG_MARKUP_BYTES = 256 * 1024
const DRAWN_PER_PAGE = 24
const UPLOADS_AT_ONCE = 6
/** One blob read in the page, and all of a page's together. */
const BLOB_READ_MS = 2000
const BLOB_READS_MS = 5000
/** Response bodies read over CDP at once: each can be up to the file cap before it is checked. */
const BODY_READS_AT_ONCE = 4
/** How long a response without a declared length may take to finish before its body is given up on. */
const SIZE_WAIT_MS = 3000
/** A raster smaller than this, and at most this wide, is its own preview. */
const OWN_PREVIEW = { bytes: 64 * 1024, px: 640 }
const THUMB_PX = 320

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
  ico: "image/x-icon", bmp: "image/bmp", jxl: "image/jxl", json: "application/json", lottie: "application/zip", riv: "application/octet-stream",
}
/** Formats sharp decodes; the rest get a preview cropped from the screenshot where the page showed them. */
const DECODABLE = new Set(["png", "jpg", "gif", "webp", "avif", "svg"])

/** What a file is, from its first bytes; the server's Content-Type is never trusted. Null for anything that isn't an image or animation. */
export function sniffAsset(b: Buffer, url = ""): { ext: string; mime: string } | null {
  const at = (...bytes: number[]) => bytes.every((v, i) => b[i] === v)
  const ascii = (from: number, to: number) => b.toString("latin1", from, to)
  let ext: string | null = null
  if (at(0x89, 0x50, 0x4e, 0x47)) ext = "png"
  else if (at(0xff, 0xd8, 0xff)) ext = "jpg"
  else if (ascii(0, 4) === "GIF8") ext = "gif"
  else if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") ext = "webp"
  else if (ascii(4, 8) === "ftyp" && /avif|avis/.test(ascii(8, Math.min(b.length, 40)))) ext = "avif"
  else if (at(0xff, 0x0a) || (at(0, 0, 0, 0x0c) && ascii(4, 8) === "JXL ")) ext = "jxl"
  else if (at(0, 0, 1, 0)) ext = "ico"
  else if (ascii(0, 2) === "BM" && b.length > 26) ext = "bmp"
  else if (ascii(0, 4) === "RIVE") ext = "riv"
  else if (at(0x50, 0x4b, 0x03, 0x04) && /\.lottie(?:[?#]|$)/i.test(url)) ext = "lottie"
  else {
    const head = b.toString("utf8", 0, Math.min(b.length, 8192)).replace(/^\uFEFF/, "")
    if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(head)) ext = "svg"
    else if (/^\s*\{/.test(head) && /"layers"\s*:/.test(head) && /"(fr|ip|op)"\s*:/.test(head)) ext = "json"
  }
  return ext ? { ext, mime: MIME[ext]! } : null
}

/**
 * The SVG with everything active taken out: scripts, foreign HTML, event handlers, entities, stylesheet instructions and any
 * reference that leaves the drawing. Null when what is left is not a drawing or still looks active (the Worker refuses those too).
 */
export function sanitizeSvg(text: string): string | null {
  let s = text
    .replace(/<\?xml-stylesheet[^>]*>/gi, "")
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject\s*>/gi, "")
    .replace(/<foreignObject\b[^>]*>/gi, "")
    .replace(/<(iframe|embed|object|meta|link)\b[^>]*>(?:[\s\S]*?<\/\1\s*>)?/gi, "")
  // Repeated until stable: removing one handler can join the pieces of another.
  for (let before = ""; before !== s; ) {
    before = s
    s = s.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "").replace(/\s(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (m, v: string) => (/^["']?\s*(#|data:image\/(png|jpe?g|gif|webp|avif);)/i.test(v) ? m : ""))
  }
  return unsafeSvg(s) || !/<svg[\s>]/i.test(s) ? null : s
}

const TRACKER = /(^|[/.?&=_-])(pixel|beacon|collect|analytics|doubleclick|adsystem|googleads|adservice|bat\.bing|scorecardresearch|quantserve|adsrvr|criteo|hotjar|demdex|omtrdc|facebook\.com\/tr|px\.ads|snap\.licdn|t\.co\/i|clear\.gif|spacer|trackimp|1x1)([/.?&=_-]|$)/i
const LOGO = /(^|[^a-z])(logo|logos|logotype|wordmark|brand-?mark|brandmark)([^a-z]|$)/i

export function parseDataUrl(url: string): Buffer | null {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/s.exec(url)
  if (!m) return null
  try {
    return m[3] ? Buffer.from(m[4]!, "base64") : Buffer.from(decodeURIComponent(m[4]!), "utf8")
  } catch {
    return Buffer.from(m[4]!, "utf8")
  }
}

type Rect = [number, number, number, number]
/** One element's use of a file, as assets.js reports it. */
export interface DomUse {
  kind: "img" | "css" | "svg" | "video" | "embed" | "drawn"
  url?: string | null
  candidates?: string[]
  natural?: [number, number]
  poster?: string | null
  markup?: string
  prop?: string
  mask?: boolean
  pseudo?: boolean
  glyph?: boolean
  rect: Rect
  visible: boolean
  section: number | null
  alt: string | null
  chrome: number
  home: number
  words: string
}
export interface DomAssets {
  items: DomUse[]
  links: { kind: "meta"; url: string; rel: string }[]
  viewport: [number, number]
  scanned: number
  shadowRoots: number
}

interface Logged {
  url: string
  status: number
  type: string
  video: boolean
  body?: Buffer
  tooBig?: boolean
}

export interface AssetSnapshot {
  readonly log: ReadonlyMap<string, Readonly<Logged>>
}

/**
 * Starts keeping the page's image, video and animation responses, before it loads. Bodies are read as they arrive, up to the caps;
 * a video is noted by URL only. `finish(ms)` stops admission immediately, waits at most `ms` for admitted reads, and returns a frozen snapshot.
 */
export function watchAssets(page: PwPage) {
  const log = new Map<string, Logged>()
  const queue: { entry: Logged; run: () => Promise<void> }[] = []
  let held = 0
  let active = 0
  let admissionClosed = false
  let frozen = false
  let snapshot: AssetSnapshot | null = null
  let finished: Promise<AssetSnapshot> | null = null
  let resolveFinished: ((snap: AssetSnapshot) => void) | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let deadlineAt: number | null = null

  const isCurrent = (entry: Logged) => !frozen && log.get(entry.url) === entry

  const freeze = (): AssetSnapshot => {
    if (frozen) return snapshot!
    frozen = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    queue.length = 0
    const entries = new Map<string, Readonly<Logged>>()
    for (const [url, entry] of log) entries.set(url, Object.freeze({ ...entry }))
    snapshot = Object.freeze({ log: entries })
    const resolve = resolveFinished
    resolveFinished = null
    resolve?.(snapshot)
    return snapshot
  }

  const checkIdle = () => {
    if (admissionClosed && !frozen && active === 0 && queue.length === 0) freeze()
  }

  // Transfer each freed worker slot synchronously so queued reads never race past BODY_READS_AT_ONCE.
  const pump = () => {
    while (!frozen && active < BODY_READS_AT_ONCE && queue.length > 0) {
      const task = queue.shift()!
      if (!isCurrent(task.entry)) continue
      active++
      void (async () => {
        try {
          await task.run()
        } catch {
          // A response dropped while it was being read.
        } finally {
          active--
          pump()
          checkIdle()
        }
      })()
    }
  }

  const onResponse = (res: PwResponse) => {
    if (admissionClosed) return
    try {
      if (res.frame() !== page.mainFrame()) return
      const url = res.url()
      if (!/^https?:/i.test(url)) return
      const kind = res.request().resourceType()
      const headers = res.headers()
      const type = (headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase()
      const image = kind === "image" || type.startsWith("image/")
      const video = !image && (kind === "media" || type.startsWith("video/") || /mpegurl|dash\+xml/.test(type) || /\.(mp4|webm|mov|m3u8|mpd)(?:[?#]|$)/i.test(url))
      const animation = /\.(json|lottie|riv)(?:[?#]|$)/i.test(url) && ["fetch", "xhr", "other"].includes(kind)
      if (!image && !video && !animation) return
      const status = res.status()
      const prev = log.get(url)
      if (prev?.body) {
        held -= prev.body.length
        prev.body = undefined
      }
      const entry: Logged = { url, status, type, video }
      log.set(url, entry)
      if (video || status !== 200) return
      const declared = Number(headers["content-length"])
      if (declared > ASSET_LIMITS.fileBytes || held >= MEMORY_BYTES) {
        entry.tooBig = true
        return
      }
      queue.push({
        entry,
        run: async () => {
          if (!isCurrent(entry)) return
          // Without a declared length (chunked or compressed), the size the network saw decides before the body crosses CDP.
          // A response that never finishes (a streamed feed) would hold its slot for the life of the page: past a few seconds it is let go.
          let sizeTimer: ReturnType<typeof setTimeout> | undefined
          const size = Number.isFinite(declared)
            ? declared
            : await Promise.race([
                res.request().sizes().then((s) => s.responseBodySize),
                new Promise<number>((resolve) => { sizeTimer = setTimeout(resolve, SIZE_WAIT_MS, Infinity) }),
              ]).finally(() => { if (sizeTimer) clearTimeout(sizeTimer) })
          if (!isCurrent(entry)) return
          const reserve = Math.max(size, 0) || ASSET_LIMITS.fileBytes
          if (size > ASSET_LIMITS.fileBytes || held + reserve > MEMORY_BYTES) {
            entry.tooBig = true
            return
          }
          held += reserve
          let body: Buffer | null = null
          try {
            body = await res.body().catch(() => null)
          } finally {
            held -= reserve
          }
          if (!body || !isCurrent(entry)) return
          if (body.length > ASSET_LIMITS.fileBytes || held + body.length > MEMORY_BYTES) entry.tooBig = true
          else {
            held += body.length
            entry.body = body
          }
        },
      })
      pump()
    } catch {
      // A response the page dropped as it was read.
    }
  }

  const finish = (ms: number): Promise<AssetSnapshot> => {
    if (!admissionClosed) {
      admissionClosed = true
      page.off("response", onResponse)
    }
    if (frozen) return finished!
    const bound = Number.isFinite(ms) ? Math.max(0, ms) : 0
    if (bound === 0) {
      const snap = freeze()
      return (finished ??= Promise.resolve(snap))
    }
    if (!finished) {
      finished = new Promise<AssetSnapshot>((resolve) => { resolveFinished = resolve })
      pump()
      if (active === 0 && queue.length === 0) {
        freeze()
        return finished
      }
    }
    const nextDeadline = Date.now() + bound
    if (deadlineAt === null || nextDeadline < deadlineAt) {
      deadlineAt = nextDeadline
      if (timer) clearTimeout(timer)
      timer = setTimeout(freeze, bound)
    }
    return finished
  }

  page.on("response", onResponse)
  return { finish }
}
export type AssetWatch = ReturnType<typeof watchAssets>

/**
 * The DOM pass, at the top of the page after the full-page screenshot, so boxes line up with it. blob: URLs the page shows are read
 * in the page (they exist nowhere else); a blob video is not.
 */
export async function readDomAssets(page: PwPage, cuts: { y: number; height: number }[]) {
  const dom = (await page.evaluate(`(${ASSETS_JS})(${JSON.stringify({ cuts: cuts.map((c) => ({ y: c.y, height: c.height })), maxElements: DOM_ELEMENTS, maxSvgBytes: SVG_MARKUP_BYTES, maxDataUrl: Math.ceil((ASSET_LIMITS.fileBytes * 4) / 3) + 1024 })})`)) as DomAssets
  const blobs = new Map<string, Buffer>()
  const wanted = [...new Set(dom.items.filter((i) => i.kind !== "video" && i.url?.startsWith("blob:")).map((i) => i.url!))].slice(0, 40)
  // The page's own fetch reads them, which a site can make hang: each read and all of them together are bounded.
  const until = Date.now() + BLOB_READS_MS
  for (const url of wanted) {
    if (Date.now() >= until) break
    const read = page.evaluate(async ({ url, max }) => {
      try {
        const blob = await (await fetch(url)).blob()
        if (blob.size > max) return null
        const bytes = new Uint8Array(await blob.arrayBuffer())
        let s = ""
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        return btoa(s)
      } catch {
        return null
      }
    }, { url, max: ASSET_LIMITS.fileBytes }).catch(() => null)
    const b64 = await Promise.race([read, new Promise<null>((resolve) => setTimeout(resolve, Math.min(BLOB_READ_MS, until - Date.now()), null))])
    if (typeof b64 === "string") blobs.set(url, Buffer.from(b64, "base64"))
  }
  return { dom, blobs }
}

/** One asset ready to store: its file (none for a video), preview, role and where the page showed it. */
export interface BuiltAsset {
  sha256: string | null
  ext: string | null
  file: Buffer | null
  thumb: { bytes: Buffer; ext: "webp" | "png"; name: string } | null
  mime: string
  width: number | null
  height: number | null
  role: AssetRole
  source: AssetSource
  url: string | null
  alt: string | null
  section: number | null
  rect: Rect | null
  visible: boolean
  uses: number
}

interface FileInfo {
  sha256: string
  bytes: Buffer
  ext: string
  mime: string
  url: string | null
  width: number | null
  height: number | null
  frames: number
  transparent: boolean
}

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex")
const area = (r: Rect | null) => (r ? Math.max(0, r[2]) * Math.max(0, r[3]) : 0)

async function describeFile(bytes: Buffer, url: string | null): Promise<FileInfo | null> {
  const type = sniffAsset(bytes, url ?? "")
  if (!type) return null
  let stored = bytes
  let width: number | null = null
  let height: number | null = null
  let frames = 1
  let transparent = false
  if (type.ext === "svg") {
    // The Worker reads SVG as plain UTF-8 only; one it would refuse is not uploaded.
    const declared = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([^"']*)["']/i.exec(bytes.subarray(0, 200).toString("latin1").replace(/^\uFEFF|^\xEF\xBB\xBF/, ""))?.[1]
    if (bytes.includes(0) || (declared && !/^utf-?8$/i.test(declared))) return null
    const clean = sanitizeSvg(bytes.toString("utf8"))
    if (!clean) return null
    stored = Buffer.from(clean, "utf8")
    const viewBox = /<svg\b[^>]*\bviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(clean)
    const w = /<svg\b[^>]*\swidth\s*=\s*["']?([\d.]+)(px)?["'\s>]/i.exec(clean)
    const h = /<svg\b[^>]*\sheight\s*=\s*["']?([\d.]+)(px)?["'\s>]/i.exec(clean)
    width = w ? Math.round(+w[1]!) : viewBox ? Math.round(+viewBox[1]!) : null
    height = h ? Math.round(+h[1]!) : viewBox ? Math.round(+viewBox[2]!) : null
    if (/<(animate|animateTransform|animateMotion|set)\b|@keyframes/i.test(clean)) frames = 2
  } else if (DECODABLE.has(type.ext)) {
    try {
      const meta = await sharp(bytes, { animated: true, limitInputPixels: 1e8 }).metadata()
      width = meta.width ?? null
      height = meta.pageHeight ?? meta.height ?? null
      frames = meta.pages ?? 1
      if (meta.hasAlpha && bytes.length < 4096) transparent = (await sharp(bytes).stats()).channels[3]?.max === 0
    } catch {
      // Bytes that claim a format and don't decode: kept, with a preview from the screenshot.
    }
  }
  return { sha256: sha(stored), bytes: stored, ext: type.ext, mime: type.mime, url, width, height, frames, transparent }
}

export type AssetShotInput = ShotPixelSource | { buf: Buffer; width: number; height: number } | null

/** A box of the screenshot, where the page showed something, as a preview or a drawn icon. */
async function crop(shot: ShotPixelSource | null, rect: Rect | null, format: "png" | "webp") {
  if (!shot || !rect) return null
  try {
    return await shot.extractBox(rect, format, THUMB_PX)
  } catch {
    return null
  }
}

/** A small raster preview: the first frame of a large raster, an SVG drawn at up to 2x its size, or a box of the screenshot. */
async function preview(info: FileInfo | null, shot: ShotPixelSource | null, rect: Rect | null, always = false) {
  if (info && info.ext === "svg") {
    try {
      const png = await sharp(info.bytes, { density: 144, limitInputPixels: 1e8 }).resize(256, 256, { fit: "inside", withoutEnlargement: true }).png().toBuffer()
      return { bytes: png, ext: "png" as const }
    } catch {
      return null
    }
  }
  if (info && DECODABLE.has(info.ext) && info.width) {
    if (!always && info.bytes.length <= OWN_PREVIEW.bytes && Math.max(info.width, info.height ?? 0) <= OWN_PREVIEW.px && info.frames === 1) return null
    try {
      return { bytes: await sharp(info.bytes, { limitInputPixels: 1e8 }).resize(THUMB_PX, THUMB_PX, { fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer(), ext: "webp" as const }
    } catch {
      // Falls through to the screenshot.
    }
  }
  const box = await crop(shot, rect, "webp")
  return box ? { bytes: box, ext: "webp" as const } : null
}

interface Gathered {
  info: FileInfo | null
  video: { url: string; mime: string; poster: string | null } | null
  uses: DomUse[]
  meta: string[]
  network: boolean
}

/** The role an asset plays, from its file and how the page used it. Null for a tracking pixel, spacer or empty file. */
export function roleOf(g: { info: FileInfo | null; video: unknown; uses: DomUse[]; meta: string[] }, viewport: [number, number]): AssetRole | null {
  const { info, uses } = g
  if (g.video) return "video"
  if (!info) return null
  if (["json", "lottie", "riv"].includes(info.ext) || info.frames > 1) return "animation"
  const shown = uses.filter((u) => u.visible)
  const biggest = shown.reduce<Rect | null>((best, u) => (area(u.rect) > area(best) ? u.rect : best), null)
  const raster = info.ext !== "svg"
  if ((info.width && info.height && info.width * info.height <= 4) || (biggest && biggest[2] <= 2 && biggest[3] <= 2) || (raster && info.bytes.length < 100) || info.transparent) return null
  if (!shown.length && TRACKER.test(info.url ?? "") && info.bytes.length < 4096) return null
  const words = [info.url ?? "", ...uses.map((u) => `${u.alt ?? ""} ${u.words}`)].join(" ")
  const renderedMax = biggest ? Math.max(biggest[2], biggest[3]) : Math.max(info.width ?? 0, info.height ?? 0)
  if (uses.some((u) => u.kind === "drawn")) return "icon"
  if (LOGO.test(words) || uses.some((u) => u.chrome && u.home && u.rect[3] <= 120 && u.rect[3] > 0)) return "logo"
  if (g.meta.some((rel) => /icon/.test(rel))) return "icon"
  const aspect = biggest ? Math.max(biggest[2], biggest[3]) / Math.max(1, Math.min(biggest[2], biggest[3])) : info.width && info.height ? Math.max(info.width, info.height) / Math.max(1, Math.min(info.width, info.height)) : 1
  if (info.ext === "ico" || (renderedMax > 0 && renderedMax <= (info.ext === "svg" ? 96 : 64) && aspect < 3)) return "icon"
  if (uses.some((u) => u.kind === "css" && u.mask) && renderedMax <= 128) return "icon"
  const [vw, vh] = viewport
  if (shown.some((u) => u.kind === "css" && !u.mask && (area(u.rect) >= vw * vh * 0.5 || (u.rect[2] >= vw * 0.75 && u.rect[3] >= vh * 0.4)))) return "background"
  return "image"
}

const sourceOf = (g: Gathered): AssetSource => {
  const kinds = new Set(g.uses.map((u) => u.kind))
  if (g.video) return "video"
  if (kinds.has("img")) return "img"
  if (kinds.has("svg")) return "svg"
  if (kinds.has("css") || kinds.has("drawn")) return "css"
  if (kinds.has("embed")) return "embed"
  if (g.meta.length) return "meta"
  return "network"
}

const httpUrl = (url: string | null | undefined) => (url && /^https?:\/\//i.test(url) && url.length <= 2048 ? url : null)

/**
 * The page's assets from what the browser received and what the DOM showed: one per stored file (or video URL), junk dropped,
 * other srcset candidates of an image dropped in favour of the one it showed, within the per-file and per-page caps.
 */
export async function buildPageAssets(
  watch: AssetSnapshot,
  found: { dom: DomAssets; blobs: Map<string, Buffer> },
  shot: AssetShotInput,
  step = () => {},
): Promise<BuiltAsset[]> {
  const ownsSource = shot !== null && !isShotPixelSource(shot)
  const pixelSource = shot === null ? null : isShotPixelSource(shot) ? shot : createShotPixelSource(shot.buf)
  try {
    const { dom, blobs } = found
    const groups = new Map<string, Gathered>()
    const byUrl = new Map<string, FileInfo | null>()
    const fileFor = async (url: string): Promise<FileInfo | null> => {
      if (byUrl.has(url)) return byUrl.get(url)!
      let bytes: Buffer | null = null
      if (url.startsWith("data:")) bytes = parseDataUrl(url)
      else if (url.startsWith("blob:")) bytes = blobs.get(url) ?? null
      else bytes = watch.log.get(url)?.body ?? null
      const info = bytes && bytes.length <= ASSET_LIMITS.fileBytes ? await describeFile(bytes, httpUrl(url)) : null
      byUrl.set(url, info)
      return info
    }
    const group = (key: string, init: Omit<Gathered, "uses" | "meta" | "network">) => {
      let g = groups.get(key)
      if (!g) groups.set(key, (g = { ...init, uses: [], meta: [], network: false }))
      return g
    }

    const posters = new Set<string>()
    const variants = new Set<string>()
    const shown = new Set<string>()
    let drawn = 0
    for (const use of dom.items) {
      if (use.kind === "video") {
        const url = httpUrl(use.url)
        if (!url && !use.poster) continue
        const logged = url ? watch.log.get(url) : undefined
        const g = group(`video:${url ?? use.poster}`, { info: null, video: { url: url ?? "", mime: logged?.type || mimeOfVideo(url ?? ""), poster: use.poster ?? null } })
        g.uses.push(use)
        if (use.poster) posters.add(use.poster)
        if (url) shown.add(url)
        continue
      }
      if (use.kind === "svg") {
        const info = use.markup ? await describeFile(Buffer.from(use.markup, "utf8"), null) : null
        if (info) group(info.sha256, { info, video: null }).uses.push(use)
        continue
      }
      if (use.kind === "drawn") {
        if (drawn >= DRAWN_PER_PAGE || !use.visible) continue
        const png = await crop(pixelSource, use.rect, "png")
        const info = png ? await describeFile(png, null) : null
        if (info) {
          drawn++
          group(info.sha256, { info, video: null }).uses.push(use)
        }
        continue
      }
      if (!use.url) continue
      shown.add(use.url)
      const info = await fileFor(use.url)
      if (!info) continue
      group(info.sha256, { info, video: null }).uses.push(use)
      // The other sizes of an image that the page also loaded are the same picture: kept only if something else showed them.
      for (const candidate of use.candidates ?? []) if (candidate !== use.url) variants.add(candidate)
    }
    for (const link of dom.links) {
      const info = await fileFor(link.url)
      if (!info) continue
      shown.add(link.url)
      group(info.sha256, { info, video: null }).meta.push(link.rel)
    }
    // Loaded but never shown by an element: carousel slides, hover states, Lottie and Rive files, a video the page fetched itself.
    for (const entry of watch.log.values()) {
      if (shown.has(entry.url) || variants.has(entry.url) || posters.has(entry.url)) continue
      if (entry.video) {
        if (entry.status === 200 || entry.status === 206) group(`video:${entry.url}`, { info: null, video: { url: entry.url, mime: entry.type || mimeOfVideo(entry.url), poster: null } }).network = true
        continue
      }
      const info = await fileFor(entry.url)
      if (!info || (info.ext !== "svg" && info.width !== null && Math.max(info.width, info.height ?? 0) < 16)) continue
      const g = group(info.sha256, { info, video: null })
      if (!g.uses.length && !g.meta.length) g.network = true
    }

    const built: (BuiltAsset & { priority: number; order: [number, number, number, number] })[] = []
    for (const g of groups.values()) {
      step()
      if (g.info && posters.has(g.info.url ?? "") && !g.uses.length) continue
      const role = roleOf(g, dom.viewport)
      if (!role) continue
      const visibleUses = g.uses.filter((u) => u.visible)
      const best = visibleUses.reduce<DomUse | null>((top, u) => (area(u.rect) > area(top?.rect ?? null) ? u : top), null)
      const placed = best ?? g.uses.find((u) => u.section !== null) ?? g.uses[0] ?? null
      const rect = best ? (best.rect.map((n) => Math.round(n)) as Rect) : null
      let thumb: BuiltAsset["thumb"] = null
      if (g.video) {
        const poster = g.video.poster ? await fileFor(g.video.poster) : null
        // The poster is not stored on its own: its preview is the video's.
        const p = await preview(poster, pixelSource, rect, true)
        thumb = p ? { ...p, name: sha(g.video.url || g.video.poster || "") } : null
      } else if (g.info && !g.uses.some((u) => u.kind === "drawn")) {
        const p = await preview(g.info, pixelSource, rect)
        thumb = p ? { ...p, name: g.info.sha256 } : null
      }
      if (thumb && thumb.bytes.length > ASSET_LIMITS.thumbBytes) thumb = null
      const info = g.info
      const natural = g.uses.find((u) => u.natural && u.natural[0] > 0)?.natural
      built.push({
        sha256: info?.sha256 ?? null,
        ext: info?.ext ?? null,
        file: info?.bytes ?? null,
        thumb,
        mime: info?.mime ?? g.video!.mime,
        width: info?.width ?? natural?.[0] ?? null,
        height: info?.height ?? natural?.[1] ?? null,
        role,
        source: sourceOf(g),
        url: httpUrl(g.video?.url) ?? info?.url ?? null,
        alt: g.uses.find((u) => u.alt)?.alt?.slice(0, 300) ?? null,
        section: placed?.section ?? null,
        rect,
        visible: visibleUses.length > 0,
        uses: Math.max(1, g.uses.length),
        // Visible first, then the small ones: logos and icons are never squeezed out by one large photo.
        priority: (visibleUses.length ? 0 : 1) * 1e12 + (info?.bytes.length ?? 0),
        order: [visibleUses.length ? 0 : g.network ? 2 : 1, placed?.section ?? 99, rect?.[1] ?? 1e9, rect?.[0] ?? 0],
      })
    }
    let pageBytes = 0
    const kept = new Set<object>()
    for (const a of [...built].sort((x, y) => x.priority - y.priority)) {
      if (kept.size >= ASSET_LIMITS.perPage) break
      const size = a.file?.length ?? 0
      if (pageBytes + size > ASSET_LIMITS.pageBytes) continue
      pageBytes += size
      kept.add(a)
    }
    const cmp = (x: number[], y: number[]) => x.reduce((r, v, i) => r || v - y[i]!, 0)
    return built.filter((a) => kept.has(a)).sort((x, y) => cmp(x.order, y.order)).map(({ priority: _p, order: _o, ...a }) => a)
  } finally {
    if (ownsSource) pixelSource?.release()
  }
}

function mimeOfVideo(url: string) {
  if (/\.m3u8(?:[?#]|$)/i.test(url)) return "application/vnd.apple.mpegurl"
  if (/\.mpd(?:[?#]|$)/i.test(url)) return "application/dash+xml"
  if (/\.webm(?:[?#]|$)/i.test(url)) return "video/webm"
  if (/\.mov(?:[?#]|$)/i.test(url)) return "video/quicktime"
  return "video/mp4"
}

/** What a capture has stored so far: files already uploaded under its prefix, and what the library's limit still allows. */
export interface AssetBudget {
  uploaded: Set<string>
  remaining: number
}

/**
 * Stores what fits in the library's remaining budget and returns the page's assets with the status to send. A file another page of
 * this capture already stored costs nothing again. A file that fails to upload costs only itself; a job that is gone stops here.
 */
export async function uploadPageAssets(api: Pick<SnipApi, "upload">, prefix: string, built: BuiltAsset[], budget: AssetBudget, step = () => {}, signal?: AbortSignal): Promise<{ assets: PageAssetUpload[]; status: AssetsStatus }> {
  let limited = false
  const chosen: { a: BuiltAsset; key: string | null; thumbKey: string | null }[] = []
  for (const a of built) {
    const key = a.sha256 && a.ext ? `${prefix}assets/${a.sha256}.${a.ext}` : null
    const thumbKey = a.thumb ? `${prefix}assets/${a.thumb.name}-thumb.${a.thumb.ext}` : null
    const cost = (key && !budget.uploaded.has(key) ? a.file!.length : 0) + (thumbKey && !budget.uploaded.has(thumbKey) ? a.thumb!.bytes.length : 0)
    if (cost > budget.remaining) {
      limited = true
      continue
    }
    budget.remaining -= cost
    chosen.push({ a, key, thumbKey })
  }
  const failed = new Set<string>()
  const jobs: (() => Promise<void>)[] = []
  const queued = new Set<string>()
  // One file, then its preview, which is pointless once the file failed. A failed upload gives back what it was charged.
  const put = async (k: string | null, bytes: Buffer | null | undefined, type: string) => {
    if (!k || !bytes || budget.uploaded.has(k)) return true
    try {
      await api.upload(k, bytes, type)
      budget.uploaded.add(k)
      return true
    } catch (error) {
      if (error instanceof JobGoneError || signal?.aborted) throw error
      failed.add(k)
      budget.remaining += bytes.length
      return false
    } finally {
      step()
    }
  }
  for (const { a, key, thumbKey } of chosen) {
    const file = key && !queued.has(key) ? key : null
    const thumb = thumbKey && !queued.has(thumbKey) ? thumbKey : null
    if (!file && !thumb) continue
    if (file) queued.add(file)
    if (thumb) queued.add(thumb)
    jobs.push(async () => {
      if (!(await put(file, a.file, a.mime))) {
        if (thumb) {
          failed.add(thumb)
          budget.remaining += a.thumb!.bytes.length
        }
        return
      }
      await put(thumb, a.thumb?.bytes, a.thumb?.ext === "png" ? "image/png" : "image/webp")
    })
  }
  // A job that is gone or cancelled stops every worker, not just the one that saw it.
  await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, async () => {
    try {
      for (let job = jobs.shift(); job; job = jobs.shift()) await job()
    } catch (error) {
      jobs.length = 0
      throw error
    }
  }))
  const assets: PageAssetUpload[] = []
  for (const { a, key, thumbKey } of chosen) {
    if (key && failed.has(key)) continue
    const thumbStored = thumbKey && !failed.has(thumbKey) ? thumbKey : null
    // Every value a site controls is brought within what the Worker accepts, so one odd asset can't cost the page.
    const size = (n: number | null) => (n !== null && Number.isInteger(n) && n >= 0 && n <= 100_000 ? n : null)
    assets.push({
      sha256: key ? a.sha256 : null,
      key,
      thumbKey: thumbStored,
      mime: /^[\w.+-]{1,40}\/[\w.+-]{1,59}$/.test(a.mime) ? a.mime.toLowerCase() : key ? "application/octet-stream" : mimeOfVideo(a.url ?? ""),
      bytes: key ? a.file!.length : 0,
      thumbBytes: thumbStored ? a.thumb!.bytes.length : 0,
      width: size(a.width),
      height: size(a.height),
      role: a.role,
      source: a.source,
      url: a.url && a.url.length <= 2048 && /^https?:\/\//i.test(a.url) ? a.url : null,
      alt: a.alt?.slice(0, 300) ?? null,
      section: a.section !== null && Number.isInteger(a.section) && a.section >= 0 && a.section <= 63 ? a.section : null,
      rect: a.rect && a.rect.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e6) ? a.rect : null,
      visible: a.visible,
      uses: Math.min(Math.max(1, Math.round(a.uses) || 1), 100_000),
    })
  }
  return { assets, status: limited ? "limit" : "collected" }
}
