import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { chromium } from "playwright"
import sharp from "sharp"
import type { Job, PageUpload } from "../../web/shared/types"
import type { SnipApi } from "../src/api"
import { captureJob, fullPageShotAtForTest, HOLD_RESIZE_FOR_TEST, patchInView } from "../src/capture"
import { isPngBuffer } from "../src/frame-geometry"
import type { CaptureObserver, SpanInput } from "../src/observer"
import { createShotDecodeDiagnostics } from "../src/pixel-source"

const ATTEMPT = "a".repeat(32)
const LEASE = "b".repeat(32)

const RICH_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>WebP Family 1</title>
<style>
  body { margin: 0; font: 14px/1.5 sans-serif; background: #fff; color: #111; }
  header { height: 90px; background: #0f172a; color: #fff; padding: 24px; box-sizing: border-box; }
  section { height: 700px; padding: 32px; box-sizing: border-box; border-bottom: 1px solid #cbd5e1; }
  footer { height: 220px; background: #1e293b; color: #e2e8f0; padding: 24px; box-sizing: border-box; }
  @media (prefers-color-scheme: dark) {
    body { background: #09090b; color: #fafafa; }
    section { background: #18181b; border-color: #27272a; }
  }
</style></head>
<body>
  <header><h1>Acme Reference</h1></header>
  <section id="s1"><h2>Section One</h2><p>Crisp 14px UI copy for Family 1 WebP verification.</p></section>
  <section id="s2"><h2>Section Two</h2><p>Second section keeps JPEG crop in PR 3c-1.</p></section>
  <footer><p>Footer</p></footer>
</body></html>`

const REVEAL_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Patched WebP</title>
<style>
  body { margin: 0; }
  header, section, footer { display: block; }
  .cv { content-visibility: auto; contain-intrinsic-size: 200px; height: 200px; background: #334155; }
</style></head>
<body>
  <header style="height:100px;background:#111"></header>
  <section style="height:900px;background:#e2e8f0"><h1>Top</h1></section>
  <section id="reveal" style="height:700px;background:#dc2626"><h2>Reveal</h2></section>
  <div class="cv" id="cv-block">Content visibility block</div>
  <footer style="height:200px;background:#111"></footer>
  <script>
    window.__resizes = 0;
    window.addEventListener("resize", () => { window.__resizes++; });
    const el = document.getElementById("reveal");
    new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) el.style.background = "#16a34a";
    }).observe(el);
  </script>
</body></html>`

const TALL_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Tall</title>
<style>body{margin:0;padding:12px;font:14px/1.4 monospace;color:#111;background:#fff}p{margin:0 0 6px}</style></head>
<body>${Array.from({ length: 680 }, (_, i) => `<p>${String(i + 1).padStart(4, "0")}: dense monospace line for tall fresh-CDP WebP capture</p>`).join("\n")}</body></html>`

const PARTIAL_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Partial WebP</title>
<style>body{margin:0;height:1400px;background:linear-gradient(#0b5fff,#ffffff)}h1{padding:32px;color:#fff}</style></head>
<body><h1>Partial Save</h1><script>document.documentElement.cloneNode = () => { throw Error("snapshot boom") }</script></body></html>`

async function withServer(fn: (base: string) => Promise<void>) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    if (req.url === "/reveal") return void res.end(REVEAL_HTML)
    if (req.url === "/tall") return void res.end(TALL_HTML)
    if (req.url === "/partial") return void res.end(PARTIAL_HTML)
    res.end(RICH_HTML)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as { port: number }).port
  const prev = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    if (prev === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = prev
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
  }
}

async function runJob(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  url: string,
  features: Job["features"],
  options: Job["options"] = null,
  failThumbOn?: "desktop" | "mobile",
) {
  const uploads = new Map<string, { bytes: Buffer; contentType: string }>()
  const pages: PageUpload[] = []
  const spans: SpanInput[] = []
  const diag = createShotDecodeDiagnostics()
  const observer: CaptureObserver = {
    startSpan: (input) => {
      spans.push(input)
      return { id: spans.length, end() {} }
    },
  }
  const wrappedBrowser = failThumbOn
    ? new Proxy(browser, {
        get(target, prop, receiver) {
          if (prop !== "newContext") return Reflect.get(target, prop, receiver)
          return async (ctxOpts?: Parameters<typeof browser.newContext>[0]) => {
            const ctx = await target.newContext(ctxOpts)
            const kind = ctxOpts?.isMobile ? "mobile" : "desktop"
            if (kind !== failThumbOn) return ctx
            return new Proxy(ctx, {
              get(ctxTarget, ctxProp, ctxReceiver) {
                if (ctxProp !== "newPage") return Reflect.get(ctxTarget, ctxProp, ctxReceiver)
                return async () => {
                  const pwPage = await ctxTarget.newPage()
                  let sawFullShot = false
                  const origScreenshot = pwPage.screenshot.bind(pwPage)
                  pwPage.screenshot = (async (shotOpts?: Parameters<typeof pwPage.screenshot>[0]) => {
                    if (sawFullShot && !shotOpts?.fullPage) {
                      throw new Error(`forced ${kind} viewportThumb failure`)
                    }
                    const buf = await origScreenshot(shotOpts)
                    if (shotOpts?.fullPage) sawFullShot = true
                    return buf
                  }) as typeof pwPage.screenshot
                  return pwPage
                }
              },
            })
          }
        },
      })
    : browser
  const api = {
    control: async () => null,
    progress: async () => {},
    upload: async (key: string, body: Buffer | string, contentType: string) => {
      uploads.set(key, { bytes: Buffer.isBuffer(body) ? body : Buffer.from(body), contentType })
      return key
    },
    addPage: async (_id: string, page: PageUpload) => { pages.push(page) },
    complete: async () => {},
  } as unknown as SnipApi
  const job: Job = {
    id: "webp3c1",
    url,
    mode: "single",
    maxPages: 1,
    attempt: ATTEMPT,
    lease: LEASE,
    resume: null,
    options,
    recordingFormats: ["gif", "webm"],
    features,
    assetBudget: 0,
  }
  await captureJob(wrappedBrowser, api, job, undefined, undefined, { decodeDiagnostics: diag, observer })
  return { uploads, page: pages[0]!, diag, spans }
}

test("Family 1 negotiated WebP vs legacy JPEG, exclusions, widths 1280/1440/1920, DPR 1.5, tall CDP, patch/cv/holdResize, and partial fallback", { timeout: 240_000 }, async (t) => {
  await withServer(async (base) => {
    const browser = await chromium.launch({ headless: true })
    try {
      await t.test("negotiated webp writes Family 1, Family 2, and Family 3 as WebP with exact decoded dims", async () => {
        const { uploads, page, diag } = await runJob(browser, `${base}/`, ["sections", "schemes", "sectionThumbs", "webp"])
        assert.match(page.desktopKey!, /\/desktop\.webp$/)
        assert.match(page.desktopThumbKey!, /\/desktop-thumb\.webp$/)
        assert.match(page.mobileKey!, /\/mobile\.webp$/)
        assert.match(page.mobileThumbKey!, /\/mobile-thumb\.webp$/)

        for (const key of [page.desktopKey!, page.desktopThumbKey!, page.mobileKey!, page.mobileThumbKey!]) {
          const entry = uploads.get(key)!
          assert.equal(entry.contentType, "image/webp", key)
          const meta = await sharp(entry.bytes).metadata()
          assert.equal(meta.format, "webp", key)
        }

        const dMeta = await sharp(uploads.get(page.desktopKey!)!.bytes).metadata()
        assert.equal(dMeta.width, page.desktopWidth)
        assert.equal(dMeta.height, page.desktopHeight)
        const mMeta = await sharp(uploads.get(page.mobileKey!)!.bytes).metadata()
        assert.equal(mMeta.width, page.mobileWidth)
        assert.equal(mMeta.height, page.mobileHeight)
        assert.equal(page.mobileWidth, 585, "mobile DPR 1.5 width")

        // Base and alt working buffers decoded by pixel-source are lossless PNG, not WebP, and fully released.
        const baseEvent = diag.events.find((e) => e.scheme === "base")
        assert.ok(baseEvent && isPngBuffer(baseEvent.bytes), "base pixel-source decoded lossless PNG working buffer")
        const altEvent = diag.events.find((e) => e.scheme === "alt")
        assert.ok(altEvent && isPngBuffer(altEvent.bytes), "alt pixel-source decoded lossless PNG working buffer")
        assert.equal(diag.activeRawOwners, 0)
        assert.equal(diag.maxActiveRawOwners, 1)
        const baseReleaseIdx = diag.releaseOrder.indexOf("release:base")
        const altDecodeIdx = diag.releaseOrder.indexOf("decode:alt")
        assert.ok(baseReleaseIdx >= 0 && baseReleaseIdx < altDecodeIdx, `base released before alt decode: ${diag.releaseOrder}`)

        // Family 2 (sections, section thumbs, alt-scheme full/thumb/section crops) are WebP when negotiated.
        assert.ok(page.sections!.length > 0)
        for (const s of page.sections!) {
          assert.match(s.key, /\.webp$/, s.key)
          assert.equal(uploads.get(s.key)!.contentType, "image/webp", s.key)
          const sMeta = await sharp(uploads.get(s.key)!.bytes).metadata()
          assert.equal(sMeta.format, "webp", s.key)
          if (s.thumbKey) {
            assert.match(s.thumbKey, /\.webp$/, s.thumbKey)
            assert.equal(uploads.get(s.thumbKey)!.contentType, "image/webp", s.thumbKey)
            const tMeta = await sharp(uploads.get(s.thumbKey)!.bytes).metadata()
            assert.equal(tMeta.format, "webp", s.thumbKey)
            assert.ok(tMeta.width! < sMeta.width!)
            assert.ok(uploads.get(s.thumbKey)!.bytes.length < uploads.get(s.key)!.bytes.length)
          }
        }
        assert.ok(page.altScheme)
        assert.match(page.altScheme.desktopKey, /\.webp$/)
        assert.match(page.altScheme.desktopThumbKey, /\.webp$/)
        assert.equal(uploads.get(page.altScheme.desktopKey)!.contentType, "image/webp")
        assert.equal(uploads.get(page.altScheme.desktopThumbKey)!.contentType, "image/webp")
        const altMeta = await sharp(uploads.get(page.altScheme.desktopKey)!.bytes).metadata()
        assert.equal(altMeta.format, "webp")
        assert.equal(altMeta.width, page.altScheme.desktopWidth)
        assert.equal(altMeta.height, page.altScheme.desktopHeight)
        const altThumbMeta = await sharp(uploads.get(page.altScheme.desktopThumbKey)!.bytes).metadata()
        assert.equal(altThumbMeta.format, "webp")
        assert.equal(page.altScheme.sectionKeys.length, page.sections!.length)
        for (const k of page.altScheme.sectionKeys) {
          if (k) {
            assert.match(k, /\.webp$/, k)
            assert.equal(uploads.get(k)!.contentType, "image/webp", k)
            assert.equal((await sharp(uploads.get(k)!.bytes).metadata()).format, "webp", k)
          }
        }

        // Family 3 (stills, sheets) are WebP when negotiated with exact decoded dimensions.
        assert.ok(page.animations.length > 0, "expected at least scroll recording with Family 3 stills and sheet")
        for (const a of page.animations) {
          if (a.sheetKey) {
            assert.match(a.sheetKey, /\.webp$/, a.sheetKey)
            const entry = uploads.get(a.sheetKey)!
            assert.equal(entry.contentType, "image/webp", a.sheetKey)
            const meta = await sharp(entry.bytes).metadata()
            assert.equal(meta.format, "webp", a.sheetKey)
            assert.deepEqual([meta.width, meta.height], [a.meta!.sheet!.width, a.meta!.sheet!.height])
          }
          for (const f of a.meta?.frames ?? []) {
            assert.match(f.key, /\.webp$/, f.key)
            const entry = uploads.get(f.key)!
            assert.equal(entry.contentType, "image/webp", f.key)
            const meta = await sharp(entry.bytes).metadata()
            assert.equal(meta.format, "webp", f.key)
            assert.deepEqual([meta.width, meta.height], [f.width, f.height])
          }
        }

        // Compare matched Family 2 + Family 3 bytes against legacy JPEG capture of the same page.
        const legacy = await runJob(browser, `${base}/`, ["sections", "schemes", "sectionThumbs"])
        const family2Bytes = (res: Awaited<ReturnType<typeof runJob>>) => {
          const p = res.page
          const keys = [
            ...(p.sections ?? []).flatMap((s) => (s.thumbKey ? [s.key, s.thumbKey] : [s.key])),
            ...(p.altScheme ? [p.altScheme.desktopKey, p.altScheme.desktopThumbKey, ...p.altScheme.sectionKeys.filter((k): k is string => !!k)] : []),
          ]
          return keys.reduce((sum, k) => sum + res.uploads.get(k)!.bytes.length, 0)
        }
        const family3Bytes = (res: Awaited<ReturnType<typeof runJob>>) =>
          res.page.animations
            .flatMap((a) => [...(a.sheetKey ? [a.sheetKey] : []), ...(a.meta?.frames ?? []).map((f) => f.key)])
            .reduce((sum, k) => sum + res.uploads.get(k)!.bytes.length, 0)
        assert.ok(family2Bytes({ uploads, page, diag, spans: [] }) < family2Bytes(legacy), "WebP Family 2 total bytes should be smaller than matched JPEG")
        assert.ok(family3Bytes({ uploads, page, diag, spans: [] }) < family3Bytes(legacy), "WebP Family 3 total bytes should be smaller than matched JPEG")
      })

      await t.test("unnegotiated legacy job keeps all Family 1, Family 2, and Family 3 outputs as JPEG", async () => {
        const { uploads, page } = await runJob(browser, `${base}/`, ["sections", "schemes", "sectionThumbs"])
        for (const key of [page.desktopKey!, page.desktopThumbKey!, page.mobileKey!, page.mobileThumbKey!]) {
          assert.match(key, /\.jpg$/, key)
          assert.equal(uploads.get(key)!.contentType, "image/jpeg", key)
          assert.equal((await sharp(uploads.get(key)!.bytes).metadata()).format, "jpeg", key)
        }
        for (const s of page.sections!) {
          assert.match(s.key, /\.jpg$/, s.key)
          assert.equal(uploads.get(s.key)!.contentType, "image/jpeg", s.key)
          if (s.thumbKey) {
            assert.match(s.thumbKey, /\.jpg$/, s.thumbKey)
            assert.equal(uploads.get(s.thumbKey)!.contentType, "image/jpeg", s.thumbKey)
          }
        }
        assert.ok(page.altScheme)
        assert.match(page.altScheme.desktopKey, /\.jpg$/)
        assert.match(page.altScheme.desktopThumbKey, /\.jpg$/)
        assert.equal(uploads.get(page.altScheme.desktopKey)!.contentType, "image/jpeg")
        assert.equal(uploads.get(page.altScheme.desktopThumbKey)!.contentType, "image/jpeg")
        for (const k of page.altScheme.sectionKeys) {
          if (k) {
            assert.match(k, /\.jpg$/, k)
            assert.equal(uploads.get(k)!.contentType, "image/jpeg", k)
          }
        }
        for (const a of page.animations) {
          if (a.sheetKey) {
            assert.match(a.sheetKey, /\.jpg$/, a.sheetKey)
            assert.equal(uploads.get(a.sheetKey)!.contentType, "image/jpeg", a.sheetKey)
            assert.equal((await sharp(uploads.get(a.sheetKey)!.bytes).metadata()).format, "jpeg", a.sheetKey)
          }
          for (const f of a.meta?.frames ?? []) {
            assert.match(f.key, /\.jpg$/, f.key)
            assert.equal(uploads.get(f.key)!.contentType, "image/jpeg", f.key)
            assert.equal((await sharp(uploads.get(f.key)!.bytes).metadata()).format, "jpeg", f.key)
          }
        }
      })

      await t.test("widths 1280 and 1920 produce exact WebP dimensions", async () => {
        for (const width of [1280, 1920] as const) {
          const { uploads, page } = await runJob(browser, `${base}/`, ["webp"], { desktopWidth: width })
          assert.match(page.desktopKey!, /\/desktop\.webp$/)
          assert.equal(page.desktopWidth, width)
          const meta = await sharp(uploads.get(page.desktopKey!)!.bytes).metadata()
          assert.equal(meta.format, "webp")
          assert.equal(meta.width, width)
          assert.equal(meta.height, page.desktopHeight)
        }
      })

      await t.test("tall fresh-CDP path clips at 16,000 px and emits valid WebP with truncated warning", async () => {
        const { uploads, page } = await runJob(browser, `${base}/tall`, ["webp"])
        assert.match(page.desktopKey!, /\/desktop\.webp$/)
        assert.ok(page.warnings?.includes("truncated"))
        assert.equal(page.desktopWidth, 1440)
        assert.equal(page.desktopHeight, 16_000)
        const meta = await sharp(uploads.get(page.desktopKey!)!.bytes).metadata()
        assert.equal(meta.format, "webp")
        assert.equal(meta.width, 1440)
        assert.equal(meta.height, 16_000)
      })

      await t.test("lossless fullPageShot keeps HOLD_RESIZE and content-visibility restoration and patchInView stays PNG", async () => {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        await ctx.addInitScript(HOLD_RESIZE_FOR_TEST)
        const pwPage = await ctx.newPage()
        await pwPage.goto(`${base}/reveal`, { waitUntil: "load" })
        const shot = await fullPageShotAtForTest(pwPage, 1, () => {}, true)
        assert.equal(isPngBuffer(shot.buf), true)
        const state = await pwPage.evaluate(() => ({
          resizes: (window as unknown as { __resizes: number }).__resizes,
          holdFlag: (window as unknown as { __snipHoldResize?: boolean }).__snipHoldResize,
          cvStyle: document.getElementById("cv-block")?.style.getPropertyValue("content-visibility") ?? "",
          cvAttr: document.getElementById("cv-block")?.hasAttribute("data-snip-cv") ?? false,
        }))
        assert.equal(state.resizes, 0, "HOLD_RESIZE suppressed synthetic resize events")
        assert.equal(state.holdFlag, false, "HOLD_RESIZE cleared after shot")
        assert.equal(state.cvStyle, "", "inline content-visibility override removed")
        assert.equal(state.cvAttr, false, "data-snip-cv attribute removed")

        const greenPatch = await sharp({ create: { width: 1440, height: 200, channels: 3, background: { r: 22, g: 163, b: 74 } } }).png().toBuffer()
        const patched = await patchInView(shot.buf, [{ y: 1000, height: 200, image: greenPatch }], 1)
        assert.equal(isPngBuffer(patched), true, "patchInView preserves lossless PNG working buffer")
        await ctx.close()

        // End-to-end reveal patch shows green in uploaded desktop.webp.
        const { uploads, page } = await runJob(browser, `${base}/reveal`, ["sections", "webp"])
        const desktopWebp = uploads.get(page.desktopKey!)!.bytes
        const rgb = await sharp(desktopWebp).extract({ left: 700, top: 1300, width: 4, height: 4 }).raw().toBuffer()
        assert.ok(rgb[1]! > rgb[0]! + 40, `expected green patched reveal in desktop.webp, got ${[...rgb.subarray(0, 3)]}`)
      })

      await t.test("partial snapshot failure uploads desktop, mobile, and thumbs as WebP", async () => {
        const { uploads, page } = await runJob(browser, `${base}/partial`, ["partial", "webp"])
        assert.equal(page.partial, true)
        assert.ok(page.warnings?.includes("partial"))
        for (const key of [page.desktopKey!, page.desktopThumbKey!, page.mobileKey!, page.mobileThumbKey!]) {
          assert.match(key, /\.webp$/, key)
          assert.equal(uploads.get(key)!.contentType, "image/webp", key)
          assert.equal((await sharp(uploads.get(key)!.bytes).metadata()).format, "webp", key)
        }
      })

      await t.test("desktop viewportThumb failure exercises shotThumb fallback with configured viewport aspect (1280 and 1920)", async () => {
        for (const [width, expectedHeight] of [[1280, 675], [1920, 450]] as const) {
          const { uploads, page, spans } = await runJob(browser, `${base}/`, ["partial", "webp"], { desktopWidth: width }, "desktop")
          assert.equal(page.partial, true)
          assert.ok(page.warnings?.includes("partial"))
          assert.ok(
            spans.some((s) => s.phase === "postprocess_thumbs" && s.viewport === "desktop"),
            `expected desktop shotThumb fallback span at width ${width}`,
          )
          assert.equal(
            spans.some((s) => s.phase === "postprocess_thumbs" && s.viewport === "mobile"),
            false,
            `did not expect mobile shotThumb fallback span at width ${width}`,
          )
          const thumbEntry = uploads.get(page.desktopThumbKey!)!
          assert.match(page.desktopThumbKey!, /\/desktop-thumb\.webp$/)
          assert.equal(thumbEntry.contentType, "image/webp")
          const meta = await sharp(thumbEntry.bytes).metadata()
          assert.equal(meta.format, "webp")
          assert.equal(meta.width, 960)
          assert.equal(meta.height, expectedHeight)
        }
      })

      await t.test("mobile viewportThumb failure after full shot exercises mobile shotThumb fallback as WebP", async () => {
        const { uploads, page, spans } = await runJob(browser, `${base}/`, ["partial", "webp"], null, "mobile")
        assert.ok(
          spans.some((s) => s.phase === "postprocess_thumbs" && s.viewport === "mobile"),
          "expected mobile shotThumb fallback span",
        )
        assert.equal(
          spans.some((s) => s.phase === "postprocess_thumbs" && s.viewport === "desktop"),
          false,
          "did not expect desktop shotThumb fallback span",
        )
        const thumbEntry = uploads.get(page.mobileThumbKey!)!
        assert.match(page.mobileThumbKey!, /\/mobile-thumb\.webp$/)
        assert.equal(thumbEntry.contentType, "image/webp")
        const meta = await sharp(thumbEntry.bytes).metadata()
        assert.equal(meta.format, "webp")
        assert.equal(meta.width, 320)
        assert.equal(meta.height, Math.round(320 * (844 / 390)))
        assert.match(page.mobileKey!, /\/mobile\.webp$/)
        assert.equal(uploads.get(page.mobileKey!)!.contentType, "image/webp")
      })

      await t.test("dense text section crop keeps high fidelity against lossless PNG and shorter alt scheme emits aligned nullable WebP sectionKeys", async () => {
        const textHtml = `<!doctype html><title>Text</title>
          <style>
            :root { --bg: #fff; --fg: #111; }
            @media (prefers-color-scheme: dark) { :root { --bg: #10151c; --fg: #f1f5f9; } .extra { display: none; } }
            body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.45 system-ui, sans-serif; }
            header, section, footer { display: block; padding: 32px 48px; }
          </style>
          <header style="height: 80px"><strong>Snip</strong> Navigation</header>
          <main>
            <section style="height: 460px" aria-label="Typography">
              <h1 style="margin:0 0 12px;font-size:28px">Crisp section typography</h1>
              <p style="max-width:720px">${"The quick brown fox jumps over the lazy dog 0123456789. ".repeat(14)}</p>
            </section>
            <section class="extra" style="height: 500px" aria-label="Light only"><h2>Only in light</h2><p>Absent in shorter dark theme.</p></section>
          </main>
          <footer style="height: 120px">Footer</footer>`
        const textServer = http.createServer((_req, res) => {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
          res.end(textHtml)
        })
        await new Promise<void>((resolve) => textServer.listen(0, "127.0.0.1", resolve))
        try {
          const textUrl = `http://127.0.0.1:${(textServer.address() as { port: number }).port}/`
          const webpRun = await runJob(browser, textUrl, ["sections", "schemes", "sectionThumbs", "webp"])
          const jpegRun = await runJob(browser, textUrl, ["sections", "schemes", "sectionThumbs"])

          const alt = webpRun.page.altScheme!
          assert.ok(alt && alt.desktopHeight < webpRun.page.desktopHeight)
          assert.equal(alt.sectionKeys.length, webpRun.page.sections!.length)
          assert.ok(alt.sectionKeys.some((k) => k !== null && /\.webp$/.test(k)))
          assert.ok(alt.sectionKeys.some((k) => k === null), "shorter alt scheme keeps null slot for out-of-range section")

          const idx = webpRun.page.sections!.findIndex((s) => s.label === "Crisp section typography" || s.label === "Typography")
          assert.ok(idx >= 0)
          const wSec = webpRun.uploads.get(webpRun.page.sections![idx]!.key)!.bytes
          const jSec = jpegRun.uploads.get(jpegRun.page.sections![idx]!.key)!.bytes
          assert.ok(wSec.length < jSec.length, `expected WebP text section (${wSec.length}B) < JPEG (${jSec.length}B)`)

          // Compare WebP section against the lossless PNG base shot band (mean abs channel error and 3x crop decode).
          const basePng = webpRun.diag.events.find((e) => e.scheme === "base")!.bytes
          const cut = webpRun.page.sections![idx]!
          const pngRaw = await sharp(basePng).extract({ left: 0, top: cut.y, width: 1440, height: cut.height }).toColorspace("srgb").removeAlpha().raw().toBuffer()
          const webpRaw = await sharp(wSec).toColorspace("srgb").removeAlpha().raw().toBuffer()
          const jpegRaw = await sharp(jSec).toColorspace("srgb").removeAlpha().raw().toBuffer()
          const mae = (a: Buffer, b: Buffer) => {
            let sum = 0
            for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!)
            return sum / a.length
          }
          const webpMae = mae(pngRaw, webpRaw)
          const jpegMae = mae(pngRaw, jpegRaw)
          assert.ok(webpMae <= jpegMae + 1.5 && webpMae < 3.0, `WebP text section MAE ${webpMae.toFixed(2)} vs JPEG ${jpegMae.toFixed(2)}`)
        } finally {
          await new Promise<void>((resolve) => { textServer.closeAllConnections(); textServer.close(() => resolve()) })
        }
      })
    } finally {
      await browser.close()
    }
  })
})
