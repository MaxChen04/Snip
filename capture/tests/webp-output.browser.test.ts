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
      await t.test("negotiated webp writes Family 1 as WebP with exact decoded dims and keeps Family 2/3 JPEG", async () => {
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

        // Base working buffer decoded by pixel-source is lossless PNG, not WebP, and fully released.
        const baseEvent = diag.events.find((e) => e.scheme === "base")
        assert.ok(baseEvent && isPngBuffer(baseEvent.bytes), "pixel-source decoded lossless PNG working buffer")
        assert.equal(diag.activeRawOwners, 0)
        assert.equal(diag.maxActiveRawOwners, 1)

        // Family 2 (sections, section thumbs, alt-scheme) and Family 3 (stills, sheets) remain JPEG in PR 3c-1.
        assert.ok(page.sections!.length > 0)
        for (const s of page.sections!) {
          assert.match(s.key, /\.jpg$/)
          assert.equal(uploads.get(s.key)!.contentType, "image/jpeg")
          if (s.thumbKey) {
            assert.match(s.thumbKey, /\.jpg$/)
            assert.equal(uploads.get(s.thumbKey)!.contentType, "image/jpeg")
          }
        }
        assert.ok(page.altScheme)
        assert.match(page.altScheme.desktopKey, /\.jpg$/)
        assert.match(page.altScheme.desktopThumbKey, /\.jpg$/)
        assert.equal(uploads.get(page.altScheme.desktopKey)!.contentType, "image/jpeg")
        assert.equal(uploads.get(page.altScheme.desktopThumbKey)!.contentType, "image/jpeg")
        for (const k of page.altScheme.sectionKeys) {
          if (k) {
            assert.match(k, /\.jpg$/)
            assert.equal(uploads.get(k)!.contentType, "image/jpeg")
          }
        }
        for (const a of page.animations) {
          if (a.sheetKey) {
            assert.match(a.sheetKey, /\.jpg$/)
            assert.equal(uploads.get(a.sheetKey)!.contentType, "image/jpeg")
          }
          for (const f of a.meta?.frames ?? []) {
            assert.match(f.key, /\.jpg$/)
            assert.equal(uploads.get(f.key)!.contentType, "image/jpeg")
          }
        }
      })

      await t.test("unnegotiated legacy job keeps all Family 1 outputs as JPEG", async () => {
        const { uploads, page } = await runJob(browser, `${base}/`, ["sections", "schemes"])
        for (const key of [page.desktopKey!, page.desktopThumbKey!, page.mobileKey!, page.mobileThumbKey!]) {
          assert.match(key, /\.jpg$/, key)
          assert.equal(uploads.get(key)!.contentType, "image/jpeg", key)
          assert.equal((await sharp(uploads.get(key)!.bytes).metadata()).format, "jpeg", key)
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
        const patched = await patchInView(shot.buf, [{ y: 1000, height: 200, jpeg: greenPatch }], 1)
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
    } finally {
      await browser.close()
    }
  })
})
