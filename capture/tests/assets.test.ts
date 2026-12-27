import { test } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import type { Page as PwPage, Response as PwResponse } from "playwright"
import sharp from "sharp"
import { ASSET_LIMITS, UNSAFE_SVG, buildPageAssets, parseDataUrl, roleOf, sanitizeSvg, sniffAsset, uploadPageAssets, watchAssets, type DomAssets, type DomUse } from "../src/assets"
import { createShotPixelSource } from "../src/pixel-source"
import { JobGoneError } from "../src/api"
import { validAssets } from "../../web/worker/assets"

// The collector's rules without a browser: what a file is, what an SVG keeps, which role an asset plays, which files are dropped,
// and what is stored once the library's budget runs out.

const png = (w: number, h: number, alpha = 255) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 200, g: 40, b: 40, alpha: alpha / 255 } } }).png().toBuffer()
const use = (o: Partial<DomUse> = {}): DomUse => ({ kind: "img", url: null, rect: [0, 0, 200, 120], visible: true, section: 0, alt: null, chrome: 0, home: 0, words: "", ...o })

test("files are known by their bytes, never their name or type", async () => {
  assert.equal(sniffAsset(await png(2, 2))?.ext, "png")
  assert.equal(sniffAsset(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.ext, "jpg")
  assert.equal(sniffAsset(Buffer.from("GIF89a...."))?.ext, "gif")
  assert.equal(sniffAsset(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))?.ext, "webp")
  assert.equal(sniffAsset(Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from("ftypavif\0\0\0\0avifmif1")]))?.ext, "avif")
  assert.equal(sniffAsset(Buffer.from([0xff, 0x0a, 0xfa, 0x7f]))?.ext, "jxl", "JPEG XL, which sharp can't read, is still kept")
  assert.equal(sniffAsset(Buffer.concat([Buffer.from([0, 0, 0, 0x0c]), Buffer.from("JXL \r\n\x87\n")]))?.ext, "jxl")
  assert.equal(sniffAsset(Buffer.from("RIVE\x07\x00"))?.ext, "riv")
  assert.equal(sniffAsset(Buffer.from('{"v":"5.7.4","fr":30,"ip":0,"op":60,"w":100,"h":100,"layers":[]}'))?.ext, "json", "Lottie")
  assert.equal(sniffAsset(Buffer.from('{"user":"x","layers":"no frame rate"}')), null, "other JSON is not an animation")
  assert.equal(sniffAsset(Buffer.from("PK\x03\x04..."), "https://x.test/a.lottie")?.ext, "lottie")
  assert.equal(sniffAsset(Buffer.from("PK\x03\x04..."), "https://x.test/a.zip"), null)
  assert.equal(sniffAsset(Buffer.from('<?xml version="1.0"?>\n<!-- made by hand --><svg xmlns="http://www.w3.org/2000/svg"/>'))?.ext, "svg")
  assert.equal(sniffAsset(Buffer.from("<html><body>not an image</body></html>")), null)
})

test("an SVG keeps its drawing and loses everything active", () => {
  const evil = `<?xml-stylesheet href="x.css"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" ONCLICK='x'>
    <script>alert(1)</script><script/><foreignObject><iframe src="https://evil.test"></iframe></foreignObject>
    <a href="javascript:alert(1)"><path d="M0 0h1"/></a><a xlink:href = "&#106;avascript:x">y</a><image href="https://tracker.test/p.gif"/>
    <use href="#icon"/><image href="data:image/png;base64,AAAA"/><embed src="x"/><g onmouseover="x"/></svg>`
  const clean = sanitizeSvg(evil)!
  assert.ok(clean, "a drawing is left")
  assert.ok(!UNSAFE_SVG.test(clean), clean)
  assert.ok(!/tracker\.test|javascript|<script|onload|onclick|onmouseover|foreignObject|iframe|embed|ENTITY|stylesheet/i.test(clean), clean)
  assert.match(clean, /<path d="M0 0h1"\/>/)
  assert.match(clean, /href="#icon"/, "references inside the drawing stay")
  assert.match(clean, /href="data:image\/png;base64,AAAA"/, "embedded rasters stay")
  assert.equal(sanitizeSvg("<div>no drawing</div>"), null)
  // Taking out one handler must not leave another stitched together from the pieces.
  assert.ok(!UNSAFE_SVG.test(sanitizeSvg('<svg o onclick="x"nload="y"/>') ?? ""))
  // What hides behind a namespace prefix or an @import is not taken apart: the drawing is dropped, as the Worker would refuse it.
  assert.equal(sanitizeSvg('<svg><s:script xmlns:s="http://www.w3.org/2000/svg">x</s:script></svg>'), null)
  assert.equal(sanitizeSvg("<svg><style>@import url(https://evil.test/a.css);</style></svg>"), null)
})

test("data URLs decode, base64 or percent-encoded", () => {
  assert.equal(parseDataUrl("data:image/svg+xml,%3Csvg%2F%3E")?.toString(), "<svg/>")
  assert.equal(parseDataUrl("data:image/svg+xml;charset=utf-8,<svg xmlns='http://www.w3.org/2000/svg'/>")?.toString(), "<svg xmlns='http://www.w3.org/2000/svg'/>")
  assert.equal(parseDataUrl("data:image/png;base64,iVBORw==")?.[0], 0x89)
  assert.equal(parseDataUrl("not data"), null)
})

test("roles come from the file and how the page used it", () => {
  const vp: [number, number] = [1440, 900]
  const info = (o: Record<string, unknown> = {}) => ({ sha256: "x", bytes: Buffer.alloc(5000), ext: "png", mime: "image/png", url: "https://cdn.test/a.png", width: 800, height: 600, frames: 1, transparent: false, ...o })
  const role = (i: ReturnType<typeof info>, uses: DomUse[], meta: string[] = []) => roleOf({ info: i, video: null, uses, meta }, vp)
  assert.equal(role(info(), [use()]), "image")
  assert.equal(role(info({ url: "https://cdn.test/brand/logo-dark.svg", ext: "svg" }), [use({ rect: [0, 0, 120, 32] })]), "logo")
  assert.equal(role(info(), [use({ chrome: 1, home: 1, rect: [0, 0, 140, 40] })]), "logo", "the home link in the header")
  assert.equal(role(info({ width: 48, height: 48 }), [use({ rect: [0, 0, 24, 24] })]), "icon")
  assert.equal(role(info({ ext: "svg", width: 24, height: 24 }), [use({ kind: "svg", rect: [0, 0, 80, 80] })]), "icon")
  assert.equal(role(info({ width: 600, height: 20 }), [use({ rect: [0, 0, 60, 2.5] })]), "image", "a thin rule is not an icon")
  assert.equal(role(info(), [use({ kind: "css", rect: [0, 0, 1440, 700] })]), "background")
  assert.equal(role(info(), [use({ kind: "css", mask: true, rect: [0, 0, 20, 20] })]), "icon")
  assert.equal(role(info({ frames: 12 }), [use()]), "animation")
  assert.equal(role(info({ ext: "json" }), []), "animation")
  assert.equal(role(info({ ext: "riv" }), []), "animation")
  assert.equal(role(info(), [], ["apple-touch-icon"]), "icon")
  assert.equal(roleOf({ info: null, video: { url: "https://v.test/a.mp4" }, uses: [use({ kind: "video" })], meta: [] }, vp), "video")
  // Junk: tracking pixels, spacers and empty files.
  assert.equal(role(info({ width: 1, height: 1 }), [use({ rect: [0, 0, 1, 1] })]), null)
  assert.equal(role(info({ transparent: true, width: 10, height: 10 }), [use()]), null)
  assert.equal(role(info({ bytes: Buffer.alloc(60) }), [use()]), null)
  assert.equal(role(info({ url: "https://ad.doubleclick.net/pixel?x=1", width: 40, height: 40, bytes: Buffer.alloc(800) }), []), null)
  assert.equal(role(info({ url: "https://ad.doubleclick.net/pixel?x=1", width: 40, height: 40, bytes: Buffer.alloc(800) }), [use({ rect: [0, 0, 40, 40] })]), "icon", "shown on the page, it stays")
})

test("one asset per file: srcset siblings, posters and duplicates fold, caps hold, order follows the page", async () => {
  const big = await sharp({ create: { width: 1600, height: 900, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 60 } } }).jpeg().toBuffer()
  const small = await png(40, 40)
  const variant = await sharp({ create: { width: 800, height: 450, channels: 3, noise: { type: "gaussian", mean: 120, sigma: 50 } } }).jpeg().toBuffer()
  const poster = await sharp({ create: { width: 640, height: 360, channels: 3, background: "#222" } }).jpeg().toBuffer()
  const pixel = await png(1, 1)
  const log = new Map([
    ["https://cdn.test/hero-1600.jpg", { url: "https://cdn.test/hero-1600.jpg", status: 200, type: "image/jpeg", video: false, body: big }],
    ["https://cdn.test/hero-800.jpg", { url: "https://cdn.test/hero-800.jpg", status: 200, type: "image/jpeg", video: false, body: variant }],
    ["https://cdn.test/icon.png", { url: "https://cdn.test/icon.png", status: 200, type: "image/png", video: false, body: small }],
    ["https://cdn.test/copy-of-icon.png", { url: "https://cdn.test/copy-of-icon.png", status: 200, type: "image/png", video: false, body: small }],
    ["https://cdn.test/poster.jpg", { url: "https://cdn.test/poster.jpg", status: 200, type: "image/jpeg", video: false, body: poster }],
    ["https://cdn.test/clip.mp4", { url: "https://cdn.test/clip.mp4", status: 206, type: "video/mp4", video: true }],
    ["https://track.test/pixel.gif", { url: "https://track.test/pixel.gif", status: 200, type: "image/png", video: false, body: pixel }],
    ["https://cdn.test/huge.png", { url: "https://cdn.test/huge.png", status: 200, type: "image/png", video: false, tooBig: true }],
  ])
  const dom: DomAssets = {
    items: [
      use({ url: "https://cdn.test/icon.png", rect: [10, 2000, 24, 24], section: 2 }),
      use({ url: "https://cdn.test/hero-1600.jpg", candidates: ["https://cdn.test/hero-800.jpg", "https://cdn.test/hero-1600.jpg"], rect: [0, 80, 1440, 700], section: 1, alt: "Our team" }),
      use({ url: "https://cdn.test/copy-of-icon.png", rect: [40, 2000, 24, 24], section: 2 }),
      use({ kind: "video", url: "https://cdn.test/clip.mp4", poster: "https://cdn.test/poster.jpg", rect: [0, 900, 1280, 720], section: 1 }),
      use({ url: "https://cdn.test/huge.png", rect: [0, 3000, 400, 400], section: 3 }),
      use({ url: "https://cdn.test/lazy-never-loaded.jpg", visible: false, rect: [0, 9000, 400, 300], section: 4 }),
      use({ kind: "svg", markup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="x"><path d="M0 0h10v10H0z"/></svg>', rect: [0, 10, 120, 30], chrome: 1, home: 1, section: 0 }),
      use({ kind: "css", url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M1 1h22'/%3E%3C/svg%3E", mask: true, rect: [1300, 20, 20, 20], section: 0 }),
    ],
    links: [],
    viewport: [1440, 900],
    scanned: 100,
    shadowRoots: 0,
  }
  const shotBuf = await sharp({ create: { width: 1440, height: 4000, channels: 3, background: "#eee" } }).jpeg().toBuffer()
  const shot = createShotPixelSource(shotBuf)
  const assets = await buildPageAssets({ log }, { dom, blobs: new Map() }, shot).finally(() => shot.release())
  assert.deepEqual(assets.map((a) => [a.role, a.source, a.section]), [
    ["logo", "svg", 0],
    ["icon", "css", 0],
    ["image", "img", 1],
    ["video", "video", 1],
    ["icon", "img", 2],
  ], "the srcset sibling, the poster, the duplicate icon, the pixel, the oversized and the never-loaded file are not separate assets")
  const icon = assets.find((a) => a.role === "icon" && a.source === "img")!
  assert.equal(icon.uses, 2, "the same bytes shown twice are one asset used twice")
  assert.equal(icon.thumb, null, "a small raster is its own preview")
  const hero = assets.find((a) => a.role === "image")!
  assert.deepEqual([hero.width, hero.height, hero.alt, hero.url, hero.rect], [1600, 900, "Our team", "https://cdn.test/hero-1600.jpg", [0, 80, 1440, 700]])
  assert.equal(hero.thumb?.ext, "webp")
  assert.ok((await sharp(hero.thumb!.bytes).metadata()).width! <= 320)
  const video = assets.find((a) => a.role === "video")!
  assert.deepEqual([video.file, video.sha256, video.url, video.mime], [null, null, "https://cdn.test/clip.mp4", "video/mp4"], "a video is kept as its URL")
  assert.equal((await sharp(video.thumb!.bytes).metadata()).width, 320, "with its poster as its preview")
  const logo = assets.find((a) => a.role === "logo")!
  assert.ok(!/onload/.test(logo.file!.toString()), "inline SVG is stored sanitised")
  assert.equal(logo.thumb?.ext, "png", "and previewed as a raster")
  assert.ok(assets.every((a) => (a.file?.length ?? 0) <= ASSET_LIMITS.fileBytes))
})

test("a JPEG XL the page showed is kept as it is, previewed from the screenshot where it was drawn", async () => {
  const jxl = Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.alloc(3000, 7)])
  const log = new Map([["https://cdn.test/a.jxl", { url: "https://cdn.test/a.jxl", status: 200, type: "image/jxl", video: false, body: jxl }]])
  const dom: DomAssets = { items: [use({ url: "https://cdn.test/a.jxl", natural: [640, 400], rect: [100, 100, 320, 200] })], links: [], viewport: [1440, 900], scanned: 1, shadowRoots: 0 }
  const shotBuf = await sharp({ create: { width: 1440, height: 900, channels: 3, background: "#c33" } }).jpeg().toBuffer()
  const shot = createShotPixelSource(shotBuf)
  const [a] = await buildPageAssets({ log }, { dom, blobs: new Map() }, shot).finally(() => shot.release())
  assert.deepEqual([a!.mime, a!.width, a!.height, a!.file?.equals(jxl)], ["image/jxl", 640, 400, true])
  const thumb = await sharp(a!.thumb!.bytes).metadata()
  assert.deepEqual([thumb.format, thumb.width, thumb.height], ["webp", 320, 200], "the rendered element, cropped")
})

test("storing stops at the library's budget, never stores a file twice in one capture, and loses only what fails", async () => {
  const file = (n: number, size: number) => ({ sha256: String(n).repeat(64).slice(0, 64), ext: "png", file: Buffer.alloc(size, n), thumb: null, mime: "image/png", width: 10, height: 10, role: "image" as const, source: "img" as const, url: null, alt: null, section: 0, rect: null, visible: true, uses: 1 })
  const stored: string[] = []
  const api = { upload: async (key: string) => { if (key.includes("3333")) throw new Error("storage said no"); stored.push(key); return key } }
  const budget = { uploaded: new Set<string>(), remaining: 250 }
  const first = await uploadPageAssets(api, "refs/r/a/", [file(1, 100), file(2, 100), file(3, 10)], budget)
  assert.deepEqual(first.assets.map((a) => a.sha256![0]), ["1", "2"], "the file that failed to upload is left out")
  assert.equal(first.status, "collected")
  // The next page shows file 1 again (free) and two more; only one fits what is left.
  const second = await uploadPageAssets(api, "refs/r/a/", [file(1, 100), file(4, 30), file(5, 30)], budget)
  assert.deepEqual(second.assets.map((a) => a.sha256![0]), ["1", "4"])
  assert.equal(second.status, "limit", "the page says the library ran out of room")
  assert.equal(stored.filter((k) => k.includes("1111")).length, 1, "a file is stored once per capture")
  assert.ok(stored.every((k) => /^refs\/r\/a\/assets\/[0-9]{64}\.png$/.test(k)))
  await assert.rejects(uploadPageAssets({ upload: async () => { throw new JobGoneError() } }, "refs/r/a/", [file(6, 1)], { uploaded: new Set(), remaining: 10 }), JobGoneError)
})

test("a failed upload gives its budget back and stores no preview of a file that isn't there", async () => {
  const thumb = { bytes: Buffer.alloc(20, 9), ext: "webp" as const, name: "7".repeat(64) }
  const asset = (n: number, size: number, withThumb = false) => ({ sha256: String(n).repeat(64).slice(0, 64), ext: "png", file: Buffer.alloc(size, n), thumb: withThumb ? { ...thumb, name: String(n).repeat(64).slice(0, 64) } : null, mime: "image/png", width: 10, height: 10, role: "image" as const, source: "img" as const, url: null, alt: null, section: 0, rect: null, visible: true, uses: 1 })
  const stored: string[] = []
  const api = { upload: async (key: string) => { if (key.includes("1111")) throw new Error("storage said no"); stored.push(key); return key } }
  const budget = { uploaded: new Set<string>(), remaining: 1000 }
  const { assets } = await uploadPageAssets(api, "refs/r/a/", [asset(1, 300, true), asset(2, 100)], budget)
  assert.deepEqual(assets.map((a) => a.sha256![0]), ["2"])
  assert.deepEqual(stored, [`refs/r/a/assets/${"2".repeat(64)}.png`], "no preview stored for the file that failed")
  assert.equal(budget.remaining, 900, "only what was stored is spent")
  // A job that is gone stops every upload still queued, not just the one that saw it.
  let calls = 0
  const gone = { upload: async () => { calls++; await new Promise((r) => setTimeout(r, 5)); throw new JobGoneError() } }
  await assert.rejects(uploadPageAssets(gone, "refs/r/a/", Array.from({ length: 40 }, (_, i) => asset(i + 10, 1)).map((a, i) => ({ ...a, sha256: i.toString(16).padStart(64, "0") })), { uploaded: new Set(), remaining: 1000 }), JobGoneError)
  assert.ok(calls <= 6, `${calls} uploads tried after the job was gone`)
  // A stop aborts with its own reason, not an AbortError: it still stops every queued upload.
  const stop = new AbortController()
  const reason = new Error("stopped")
  let tried = 0
  const stopping = { upload: async () => { tried++; stop.abort(reason); throw reason } }
  await assert.rejects(uploadPageAssets(stopping, "refs/r/a/", Array.from({ length: 40 }, (_, i) => ({ ...asset(1, 1), sha256: (i + 100).toString(16).padStart(64, "0") })), { uploaded: new Set(), remaining: 1000 }, () => {}, stop.signal), /stopped/)
  assert.ok(tried <= 6, `${tried} uploads tried after the stop`)
})

test("whatever values a site hands the collector, the Worker accepts every asset it sends", async () => {
  const sha = (n: number) => n.toString(16).padStart(64, "0")
  const odd = (n: number, o: object) => ({ sha256: sha(n), ext: "png", file: Buffer.alloc(10, n), thumb: null, mime: "image/png", width: 10, height: 10, role: "image" as const, source: "img" as const, url: "https://cdn.test/a.png", alt: null, section: 0, rect: [0, 0, 10, 10] as [number, number, number, number], visible: true, uses: 1, ...o })
  const built = [
    odd(1, { width: 200_000, height: 10 }),
    odd(2, { rect: [0, 2_000_000, 10, 10] }),
    odd(3, { uses: 250_000 }),
    odd(4, { url: `https://cdn.test/${"a".repeat(3000)}.png`, alt: "x".repeat(500) }),
    odd(5, { mime: "image/png; charset=" + "x".repeat(120) }),
    { ...odd(6, {}), sha256: null, ext: null, file: null, role: "video" as const, source: "video" as const, mime: "video/mp4; codecs=" + "y".repeat(200), url: "https://cdn.test/v.mp4" },
    odd(7, { section: 99, rect: [0, NaN, 10, 10] }),
  ]
  const { assets } = await uploadPageAssets({ upload: async (k: string) => k }, "refs/r/a/", built, { uploaded: new Set(), remaining: 1e9 })
  assert.equal(assets.length, built.length, "no asset dropped for an odd value")
  for (const a of assets) assert.ok(validAssets([a], "refs/r/a/"), JSON.stringify(a).slice(0, 300))
  assert.ok(validAssets(assets, "refs/r/a/"), "the page as a whole")
  assert.deepEqual([assets[0]!.width, assets[1]!.rect, assets[2]!.uses, assets[3]!.url, assets[5]!.mime], [null, null, 100_000, null, "video/mp4"])
})

function makeFakePage() {
  const emitter = new EventEmitter()
  const mainFrame = {}
  const page = {
    mainFrame: () => mainFrame,
    on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
    off: (event: string, listener: (...args: unknown[]) => void) => emitter.off(event, listener),
  } as unknown as PwPage
  return {
    page,
    emitResponse: (res: PwResponse) => emitter.emit("response", res),
    listenerCount: () => emitter.listenerCount("response"),
    mainFrame,
  }
}

function makeAssetResponse(
  mainFrame: unknown,
  url: string,
  opts: { status?: number; headers?: Record<string, string>; body?: () => Promise<Buffer> } = {},
) {
  return {
    frame: () => mainFrame,
    url: () => url,
    status: () => opts.status ?? 200,
    headers: () => opts.headers ?? { "content-type": "image/png" },
    request: () => ({ resourceType: () => "image", sizes: async () => ({ responseBodySize: 0 }) }),
    body: opts.body ?? (async () => Buffer.alloc(16)),
  } as unknown as PwResponse
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 10))

test("watchAssets.finish stops admission first, settles admitted work within bound, and freezes the snapshot", async () => {
  const fake = makeFakePage()
  const watch = watchAssets(fake.page)
  assert.equal("log" in watch, false)
  assert.equal("settle" in watch, false)
  assert.equal("stop" in watch, false)
  assert.equal(fake.listenerCount(), 1)

  const admitted = deferred<Buffer>()
  const late = deferred<Buffer>()
  const bufAdmitted = Buffer.from("admitted")
  fake.emitResponse(makeAssetResponse(fake.mainFrame, "https://cdn.test/admitted.png", {
    headers: { "content-type": "image/png", "content-length": String(bufAdmitted.length) },
    body: () => admitted.promise,
  }))
  fake.emitResponse(makeAssetResponse(fake.mainFrame, "https://cdn.test/slow.png", {
    headers: { "content-type": "image/png", "content-length": "4" },
    body: () => late.promise,
  }))

  const finishing = watch.finish(80)
  assert.equal(fake.listenerCount(), 0, "listener removed immediately before awaiting reads")
  fake.emitResponse(makeAssetResponse(fake.mainFrame, "https://cdn.test/after-finish.png", {
    headers: { "content-type": "image/png", "content-length": "4" },
  }))
  admitted.resolve(bufAdmitted)

  const snap = await finishing
  assert.equal(snap.log.has("https://cdn.test/after-finish.png"), false, "responses after finish are ignored")
  assert.deepEqual(snap.log.get("https://cdn.test/admitted.png")?.body, bufAdmitted)
  assert.equal(snap.log.get("https://cdn.test/slow.png")?.body, undefined)

  // A read resolving after timeout cannot mutate the frozen snapshot.
  late.resolve(Buffer.from("late"))
  await flush()
  assert.equal(snap.log.get("https://cdn.test/slow.png")?.body, undefined)
  assert.equal(await watch.finish(500), snap, "finish is idempotent and returns the same snapshot")

  // finish(0) shortens an in-flight finish(5000) wait and resolves immediately to the same snapshot.
  const fake2 = makeFakePage()
  const watch2 = watchAssets(fake2.page)
  const stuck = deferred<Buffer>()
  fake2.emitResponse(makeAssetResponse(fake2.mainFrame, "https://cdn.test/stuck.png", {
    headers: { "content-type": "image/png", "content-length": "4" },
    body: () => stuck.promise,
  }))
  const startedAt = Date.now()
  const slowFinish = watch2.finish(5000)
  const immediateFinish = watch2.finish(0)
  const [s1, s2] = await Promise.all([slowFinish, immediateFinish])
  assert.ok(Date.now() - startedAt < 500, "finish(0) cancels the remaining settle timer")
  assert.equal(s1, s2)
  assert.equal(s1.log.get("https://cdn.test/stuck.png")?.body, undefined)
  stuck.resolve(Buffer.from("done"))
  await flush()
  assert.equal(s1.log.get("https://cdn.test/stuck.png")?.body, undefined)
})

test("watchAssets reclaims replaced entry bytes and ignores superseded pending reads", async () => {
  const fourMb = Buffer.alloc(ASSET_LIMITS.fileBytes, 1)
  const fake = makeFakePage()
  const watch = watchAssets(fake.page)

  // Fill 24 * 4 MiB = 96 MiB (MEMORY_BYTES).
  for (let i = 0; i < 24; i++) {
    fake.emitResponse(makeAssetResponse(fake.mainFrame, `https://cdn.test/f${i}.png`, {
      headers: { "content-type": "image/png", "content-length": String(fourMb.length) },
      body: async () => fourMb,
    }))
    if ((i + 1) % 4 === 0) await flush()
  }
  await flush()

  // Replace f0 (4 MiB) with 100 bytes; held must drop to 92 MiB + 100 B.
  const small = Buffer.alloc(100, 2)
  fake.emitResponse(makeAssetResponse(fake.mainFrame, "https://cdn.test/f0.png", {
    headers: { "content-type": "image/png", "content-length": String(small.length) },
    body: async () => small,
  }))
  await flush()

  const fit = fourMb.subarray(0, fourMb.length - small.length)
  fake.emitResponse(makeAssetResponse(fake.mainFrame, "https://cdn.test/fit.png", {
    headers: { "content-type": "image/png", "content-length": String(fit.length) },
    body: async () => fit,
  }))
  await flush()

  // Exact cap reached (96 MiB): a 1-byte response is now rejected as tooBig.
  fake.emitResponse(makeAssetResponse(fake.mainFrame, "https://cdn.test/over.png", {
    headers: { "content-type": "image/png", "content-length": "1" },
  }))

  const snap = await watch.finish(1000)
  assert.equal(snap.log.get("https://cdn.test/f0.png")?.body?.length, small.length)
  assert.equal(snap.log.get("https://cdn.test/fit.png")?.body?.length, fit.length)
  assert.equal(snap.log.get("https://cdn.test/over.png")?.tooBig, true)

  // Superseded pending read must not publish into its replaced URL entry or leak its reservation.
  const fake2 = makeFakePage()
  const watch2 = watchAssets(fake2.page)
  for (let i = 0; i < 23; i++) {
    fake2.emitResponse(makeAssetResponse(fake2.mainFrame, `https://cdn.test/p${i}.png`, {
      headers: { "content-type": "image/png", "content-length": String(fourMb.length) },
      body: async () => fourMb,
    }))
    if ((i + 1) % 4 === 0) await flush()
  }
  await flush()

  const staleStarted = deferred<void>()
  const staleBody = deferred<Buffer>()
  fake2.emitResponse(makeAssetResponse(fake2.mainFrame, "https://cdn.test/replaced.png", {
    headers: { "content-type": "image/png", "content-length": String(fourMb.length) },
    body: () => {
      staleStarted.resolve()
      return staleBody.promise
    },
  }))
  await staleStarted.promise

  // Replace the in-flight entry with a 404, then resolve the stale read.
  fake2.emitResponse(makeAssetResponse(fake2.mainFrame, "https://cdn.test/replaced.png", { status: 404 }))
  staleBody.resolve(fourMb)
  await flush()

  // Because the stale read released its 4 MiB reservation and did not charge held, a new 4 MiB entry fits.
  fake2.emitResponse(makeAssetResponse(fake2.mainFrame, "https://cdn.test/after.png", {
    headers: { "content-type": "image/png", "content-length": String(fourMb.length) },
    body: async () => fourMb,
  }))
  const snap2 = await watch2.finish(1000)
  assert.equal(snap2.log.get("https://cdn.test/replaced.png")?.status, 404)
  assert.equal(snap2.log.get("https://cdn.test/replaced.png")?.body, undefined)
  assert.equal(snap2.log.get("https://cdn.test/after.png")?.body?.length, fourMb.length)
})

test("watchAssets transfers worker slots synchronously and never exceeds 4 concurrent body reads", async () => {
  const fake = makeFakePage()
  const watch = watchAssets(fake.page)
  const gates = Array.from({ length: 10 }, () => deferred<Buffer>())
  let inFlight = 0
  let maxInFlight = 0
  let completed = 0

  for (let i = 0; i < 6; i++) {
    fake.emitResponse(makeAssetResponse(fake.mainFrame, `https://cdn.test/c${i}.png`, {
      headers: { "content-type": "image/png", "content-length": "4" },
      body: async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        try {
          return await gates[i]!.promise
        } finally {
          inFlight--
          completed++
        }
      },
    }))
  }
  await flush()
  assert.equal(maxInFlight, 4)

  // Resolve one active read and synchronously emit more responses before yielding microtasks.
  gates[0]!.resolve(Buffer.alloc(4))
  for (let i = 6; i < 10; i++) {
    fake.emitResponse(makeAssetResponse(fake.mainFrame, `https://cdn.test/c${i}.png`, {
      headers: { "content-type": "image/png", "content-length": "4" },
      body: async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        try {
          return await gates[i]!.promise
        } finally {
          inFlight--
          completed++
        }
      },
    }))
  }
  await flush()
  assert.equal(maxInFlight, 4, "no caller can steal a freed slot past the 4-reader limit")

  for (let i = 1; i < 10; i++) gates[i]!.resolve(Buffer.alloc(4))
  const snap = await watch.finish(2000)
  assert.equal(completed, 10)
  assert.equal(maxInFlight, 4)
  assert.equal(snap.log.size, 10)
})

