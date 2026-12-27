import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { chromium } from "playwright"
import sharp from "sharp"
import type { Job, PageUpload } from "../../web/shared/types"
import type { SnipApi } from "../src/api"
import { captureJob } from "../src/capture"
import type { ImageFrame, ScrollFrame } from "../src/gif"
import { createShotDecodeDiagnostics, createShotPixelSource, type Band } from "../src/pixel-source"
import { buildStills, createSheetRenderer, cropBandsWithCanvas, sampleIndexes } from "../src/sheet"
import { launchTestBrowser } from "./browser-launcher"

const rawRgb = async (buf: Buffer) => {
  const { data, info } = await sharp(buf).toColorspace("srgb").removeAlpha().raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

const compareRgb = (a: { data: Buffer; width: number; height: number }, b: { data: Buffer; width: number; height: number }) => {
  assert.deepEqual([a.width, a.height], [b.width, b.height], "exact dimensions match")
  let sumAbs = 0
  let maxAbs = 0
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i]! - b.data[i]!)
    sumAbs += d
    if (d > maxAbs) maxAbs = d
  }
  return { meanAbs: sumAbs / a.data.length, maxAbs }
}

const makeColoredBandImage = (width: number, bands: Band[], alphaMode: "opaque" | "rgba" = "opaque") => {
  const height = bands.at(-1)!.y + bands.at(-1)!.height
  const ch = alphaMode === "rgba" ? 4 : 3
  const data = Buffer.alloc(width * height * ch)
  for (const [idx, band] of bands.entries()) {
    const r = (idx * 53 + 30) % 256
    const g = (idx * 97 + 60) % 256
    const b = (idx * 149 + 90) % 256
    const topEdge = [255 - r, 255 - g, 255 - b]
    const botEdge = [b, r, g]
    for (let y = band.y; y < band.y + band.height; y++) {
      const isTop = y === band.y
      const isBot = band.height > 1 && y === band.y + band.height - 1
      const alpha = alphaMode === "rgba" ? (idx % 3 === 0 ? 128 : idx % 3 === 1 ? 0 : 255) : 255
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * ch
        const c = isTop ? topEdge : isBot ? botEdge : [r, g, b]
        data[i] = c[0]!
        data[i + 1] = c[1]!
        data[i + 2] = c[2]!
        if (ch === 4) data[i + 3] = alpha
      }
    }
  }
  return { data, width, height, channels: ch as 3 | 4 }
}

test("cropBands matches canvas pixels, seams, alpha flattening, 1px tail, and zero-band at 1440 and 1920 widths", { timeout: 120_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    for (const width of [1440, 1920] as const) {
      // 24 bands with distinct colored 1px seam edges + a 1px tail at the bottom.
      const bands: Band[] = Array.from({ length: 23 }, (_, i) => ({ y: i * 100, height: 100 }))
      bands.push({ y: 2300, height: 1 })
      const img = makeColoredBandImage(width, bands, "opaque")
      const jpeg = await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 3 } }).jpeg({ quality: 80 }).toBuffer()

      const diag = createShotDecodeDiagnostics()
      const source = createShotPixelSource(jpeg, { scheme: "base", diagnostics: diag })
      // Zero-band case performs no decode.
      assert.deepEqual(await source.cropBands([]), [])
      assert.equal(diag.decodes, 0)

      const clippedBands = [...bands.slice(0, 23), { y: 2300, height: 50 }]
      const sharpCrops = await source.cropBands(clippedBands, 80)
      assert.equal(diag.decodes, 1, `width ${width}: 24 bands decode once`)
      source.release()

      const canvasCrops = await cropBandsWithCanvas(owner, jpeg, clippedBands)
      assert.equal(sharpCrops.length, 24)
      assert.equal(canvasCrops.length, 24)
      for (let i = 0; i < 24; i++) {
        const s = await rawRgb(sharpCrops[i]!)
        const c = await rawRgb(canvasCrops[i]!)
        const diff = compareRgb(s, c)
        assert.ok(diff.meanAbs < 2.0, `width ${width} band ${i} meanAbs=${diff.meanAbs.toFixed(3)}`)
      }
      // Last band is clipped to exactly a 1 px tall tail.
      const tailMeta = await sharp(sharpCrops[23]!).metadata()
      assert.deepEqual([tailMeta.width, tailMeta.height], [width, 1])

      // Verify colored seam edge alignment between band 5 bottom row and band 6 top row.
      const b5 = await rawRgb(sharpCrops[5]!)
      const b6 = await rawRgb(sharpCrops[6]!)
      const b5Bot = [...b5.data.subarray((b5.height - 1) * b5.width * 3, (b5.height - 1) * b5.width * 3 + 3)]
      const b6Top = [...b6.data.subarray(0, 3)]
      assert.ok(b5Bot.some((v, ch) => Math.abs(v - b6Top[ch]!) > 50), "colored seam edge stayed sharp with no bleed or 1px shift")
    }

    // Alpha / transparency parity: canvas toDataURL("image/jpeg") flattens onto black.
    const alphaBands: Band[] = [
      { y: 0, height: 60 },
      { y: 60, height: 60 },
      { y: 120, height: 60 },
    ]
    const alphaImg = makeColoredBandImage(1440, alphaBands, "rgba")
    const alphaPng = await sharp(alphaImg.data, { raw: { width: alphaImg.width, height: alphaImg.height, channels: 4 } }).png().toBuffer()
    const diag = createShotDecodeDiagnostics()
    const alphaSrc = createShotPixelSource(alphaPng, { background: { r: 0, g: 0, b: 0 }, diagnostics: diag })
    const sharpAlpha = await alphaSrc.cropBands(alphaBands, 80)
    assert.equal(diag.decodes, 1)
    assert.equal(diag.events[0]!.flattened, true)
    alphaSrc.release()
    const canvasAlpha = await cropBandsWithCanvas(owner, alphaPng, alphaBands)
    for (let i = 0; i < alphaBands.length; i++) {
      const diff = compareRgb(await rawRgb(sharpAlpha[i]!), await rawRgb(canvasAlpha[i]!))
      assert.ok(diff.meanAbs < 2.0, `alpha band ${i} meanAbs=${diff.meanAbs.toFixed(3)}`)
    }
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("buildStills replaces toJpegs only for matching frames without a still and matches Chromium JPEG Q=82 over white", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const semi = await sharp({ create: { width: 120, height: 80, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer()
    const solid = await sharp({ create: { width: 120, height: 80, channels: 3, background: { r: 30, g: 160, b: 60 } } }).png().toBuffer()
    const existingStill = await sharp({ create: { width: 120, height: 80, channels: 3, background: { r: 20, g: 40, b: 220 } } }).jpeg({ quality: 82 }).toBuffer()
    const mismatched = await sharp({ create: { width: 80, height: 80, channels: 3, background: { r: 200, g: 200, b: 20 } } }).png().toBuffer()

    const frames: ImageFrame[] = [
      { image: solid, delay: 33, offsetMs: 0, phase: "rest" },
      { image: semi, delay: 33, offsetMs: 33, phase: "enter" },
      { image: mismatched, delay: 33, offsetMs: 66, phase: "enter" },
    ]
    const uploads = new Map<string, Buffer>()
    const api = { upload: async (key: string, body: Buffer) => { uploads.set(key, body); return key } } as unknown as SnipApi
    const { meta, sheetKey } = await buildStills(owner, api, "t", frames, "measured", null)
    assert.deepEqual(meta.frames.map((f) => f.sourceIndex), [0, 1], "mismatched frame skipped")
    assert.ok(sheetKey && uploads.get(sheetKey)?.[0] === 0xff && meta.sheet, "labelled HTML contact sheet still produced")

    // Frames carrying an existing still keep it untouched without re-encoding.
    const stillFrames: ScrollFrame[] = [
      { delay: 33, offsetMs: 0, phase: "rest", still: { image: existingStill, width: 120, height: 80 } },
      { delay: 33, offsetMs: 33, phase: "hold", still: { image: existingStill, width: 120, height: 80 } },
    ]
    const stillRes = await buildStills(owner, api, "s", stillFrames, "synthetic", null)
    assert.equal(uploads.get(stillRes.meta.frames[0]!.key), existingStill, "existing still kept untouched")

    // Compare semi-transparent PNG encoding directly against Chromium page.screenshot Q=82.
    const page = await owner.open()
    await page.setViewportSize({ width: 120, height: 80 })
    await page.setContent(`<style>*{margin:0}img{display:block}</style><img src="data:image/png;base64,${semi.toString("base64")}" width="120" height="80">`)
    await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
    const browserJpeg = await page.screenshot({ type: "jpeg", quality: 82 })
    const diff = compareRgb(await rawRgb(uploads.get(meta.frames[1]!.key)!), await rawRgb(browserJpeg))
    assert.ok(diff.meanAbs < 2.0, `semi-transparent still meanAbs=${diff.meanAbs.toFixed(3)}`)
    assert.deepEqual(sampleIndexes(3), [0, 1, 2])
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("captureJob shares one decode per scheme on final repaired bytes, releases before network waits and alt scheme, and skips zero-band decodes", { timeout: 180_000 }, async (t) => {
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const PAGE_MULTI = `<!doctype html><title>Decode5b</title>
    <style>
      :root { --bg: #f6f3ee; --fg: #1d2a3a; --hero: #f0d0c0; --mid: #c8dcf0 }
      @media (prefers-color-scheme: dark) {
        :root { --bg: #10151c; --fg: #e8edf4; --hero: #201418; --mid: #102030 }
        .extra { display: none }
      }
      body { margin: 0; background: var(--bg); color: var(--fg); font: 16px system-ui }
      header, section, footer { display: block; box-sizing: border-box; padding: 32px }
      button.chev::after { content: ""; display: inline-block; width: 12px; height: 12px; border-right: 2px solid var(--fg); border-bottom: 2px solid var(--fg); transform: rotate(45deg); margin-left: 8px }
    </style>
    <header style="height: 100px"><button class="chev">Menu</button></header>
    <main>
      <section style="height: 700px; background: var(--hero)"><h1>Hero</h1></section>
      <section style="height: 600px; background: var(--mid)"><h2>Middle</h2></section>
      <section class="extra" style="height: 900px; background: #4a6"><h2>Only light</h2></section>
    </main>
    <footer class="extra" style="height: 200px; background: #333">Footer</footer>`
  const PAGE_ZERO = `<!doctype html><title>Zero</title><body style="margin:0"><div style="height:2400px;background:#357">one block</div></body>`

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(req.url === "/zero" ? PAGE_ZERO : PAGE_MULTI)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as { port: number }).port
  const browser = await chromium.launch()
  try {
    const runCapture = async (path: string, features: Job["features"]) => {
      const uploads = new Map<string, Buffer>()
      const rawRefs = new Map<string, Buffer | string>()
      const pages: PageUpload[] = []
      const diag = createShotDecodeDiagnostics()
      const api = {
        control: async () => null,
        progress: async () => {},
        upload: async (key: string, body: Buffer | string) => {
          diag.releaseOrder.push(`upload:${key.split("/").pop()}`)
          rawRefs.set(key, body)
          uploads.set(key, Buffer.from(body))
          return key
        },
        addPage: async (_id: string, page: PageUpload) => { pages.push(page) },
        complete: async () => {},
      } as unknown as SnipApi
      const job: Job = { id: "decode5b", url: `http://127.0.0.1:${port}${path}`, mode: "single", maxPages: 1, attempt: "a".repeat(32), lease: "b".repeat(32), resume: null, options: null, features, assetBudget: 5 * 1024 ** 3 }
      await captureJob(browser, api, job, undefined, undefined, { decodeDiagnostics: diag })
      return { uploads, rawRefs, page: pages[0]!, diag }
    }

    await t.test("shared base decode, release before uploads and shorter alt scheme", async () => {
      const { uploads, rawRefs, page, diag } = await runCapture("/", ["sections", "schemes", "assets", "sectionThumbs"])
      assert.ok(page.assets!.some((a) => a.source === "css" && a.role === "icon"), "drawn CSS chevron extracted from shared final-shot source")
      assert.equal(diag.maxActiveRawOwners, 1, "at most one raw pixel owner live at once")
      assert.equal(diag.activeRawOwners, 0, "all raw owners released")
      assert.equal(diag.releases, 2, "both base and alt pixel sources released")
      const baseEvents = diag.events.filter((e) => e.scheme === "base")
      const altEvents = diag.events.filter((e) => e.scheme === "alt")
      assert.equal(baseEvents.length, 1, "base scheme decoded exactly once across drawn asset + sections")
      assert.equal(altEvents.length, 1, "shorter alt scheme decoded exactly once")
      assert.equal(baseEvents[0]!.bytes, rawRefs.get(page.desktopKey!), "base decode matches exact final desktop.jpg Buffer")
      assert.equal(altEvents[0]!.bytes, rawRefs.get(page.altScheme!.desktopKey), "alt decode matches exact final alt desktop Buffer")

      const baseReleaseIdx = diag.releaseOrder.indexOf("release:base")
      const baseUploadIdx = diag.releaseOrder.indexOf("upload:styles.json")
      const desktopUploadIdx = diag.releaseOrder.indexOf("upload:desktop.jpg")
      const sectionUploadIdx = diag.releaseOrder.indexOf("upload:section-0.jpg")
      const altDecodeIdx = diag.releaseOrder.indexOf("decode:alt")
      const altReleaseIdx = diag.releaseOrder.indexOf("release:alt")
      const altUploadIdx = diag.releaseOrder.indexOf("upload:desktop-dark.jpg")
      assert.ok(baseReleaseIdx >= 0 && baseReleaseIdx < desktopUploadIdx && baseReleaseIdx < sectionUploadIdx, `release:base before desktop/section uploads: ${diag.releaseOrder}`)
      assert.ok(baseUploadIdx < 0 || baseReleaseIdx < baseUploadIdx, `release:base before styles.json upload: ${diag.releaseOrder}`)
      assert.ok(baseReleaseIdx < altDecodeIdx, `release:base before decode:alt: ${diag.releaseOrder}`)
      assert.ok(altReleaseIdx >= 0 && altReleaseIdx < altUploadIdx, `release:alt before alt upload: ${diag.releaseOrder}`)

      // Shorter dark scheme omits sections that start below its height.
      assert.ok(page.altScheme && page.altScheme.desktopHeight < page.desktopHeight)
      assert.ok(page.altScheme!.sectionKeys.some((k) => k === null), "sections past shorter alt height are null")
      assert.ok(page.altScheme!.sectionKeys.some((k) => k !== null), "sections inside alt height are cropped")
      assert.ok(uploads.get(page.desktopKey!)!.length > 0)
    })

    await t.test("patched page decodes the final repaired bytes, not pre-patch shot", async () => {
      const PAGE_PATCH = `<!doctype html><title>Patched</title>
        <style>body{margin:0}header,section,footer{display:block}</style>
        <header style="height:100px;background:#222"></header>
        <section style="height:900px;background:#eee"><h1>Top</h1></section>
        <section id="reveal" style="height:800px;background:#c22"><h2>Reveal</h2></section>
        <footer style="height:200px;background:#222"></footer>
        <script>
          const el = document.getElementById("reveal");
          new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) el.style.background = "#2a4";
          }).observe(el);
        </script>`
      const patchServer = http.createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
        res.end(PAGE_PATCH)
      })
      await new Promise<void>((resolve) => patchServer.listen(0, "127.0.0.1", resolve))
      try {
        const patchPort = (patchServer.address() as { port: number }).port
        const rawRefs = new Map<string, Buffer | string>()
        const uploads = new Map<string, Buffer>()
        const pages: PageUpload[] = []
        const diag = createShotDecodeDiagnostics()
        const api = {
          control: async () => null,
          progress: async () => {},
          upload: async (key: string, body: Buffer | string) => {
            rawRefs.set(key, body)
            uploads.set(key, Buffer.from(body))
            return key
          },
          addPage: async (_id: string, page: PageUpload) => { pages.push(page) },
          complete: async () => {},
        } as unknown as SnipApi
        const job: Job = { id: "patch5b", url: `http://127.0.0.1:${patchPort}/`, mode: "single", maxPages: 1, attempt: "a".repeat(32), lease: "b".repeat(32), resume: null, options: null, features: ["sections"] }
        await captureJob(browser, api, job, undefined, undefined, { decodeDiagnostics: diag })
        const page = pages[0]!
        const baseEvents = diag.events.filter((e) => e.scheme === "base")
        assert.equal(baseEvents.length, 1)
        assert.equal(baseEvents[0]!.bytes, rawRefs.get(page.desktopKey!), "decoded Buffer is the exact final patched desktop.jpg")
        const revealSection = page.sections!.find((s) => s.label === "Reveal")!
        const crop = uploads.get(revealSection.key)!
        const rgb = await rawRgb(crop)
        const mid = ((rgb.height >> 1) * rgb.width + (rgb.width >> 1)) * 3
        assert.ok(rgb.data[mid + 1]! > rgb.data[mid]! + 40, `patched reveal crop should be green, got ${[...rgb.data.subarray(mid, mid + 3)]}`)
      } finally {
        await new Promise<void>((resolve) => { patchServer.closeAllConnections(); patchServer.close(() => resolve()) })
      }
    })

    await t.test("zero-band page without screenshot-cropped assets performs zero decodes", async () => {
      const { page, diag } = await runCapture("/zero", ["sections", "assets"])
      assert.deepEqual(page.sections, [])
      assert.equal(diag.decodes, 0, "unused final-shot pixel source is never decoded")
      assert.equal(diag.releases, 1, "unused base pixel source still released cleanly")
      assert.equal(diag.activeRawOwners, 0)
    })
  } finally {
    await browser.close()
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  }
})
