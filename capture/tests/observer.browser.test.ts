import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { chromium, type BrowserContextOptions } from "playwright"
import type { Job, PageUpload } from "../../web/shared/types"
import { captureJob } from "../src/capture"
import type { CaptureEvent, CaptureObserver, SpanInput, SpanOutcome } from "../src/observer"

const launch = () => chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
const attempt = "b".repeat(32)

async function withServer(html: string, run: (base: string) => Promise<void>) {
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const server = http.createServer((req, res) => {
    if (req.url === "/favicon.svg") {
      res.writeHead(200, { "content-type": "image/svg+xml" })
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#000"/></svg>')
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(html)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as { port: number }
  try {
    await run(`http://127.0.0.1:${addr.port}/`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  }
}

type RecordedSpan = SpanInput & { outcome?: SpanOutcome; meta?: Record<string, unknown> }

function makeObserver() {
  const spans: RecordedSpan[] = []
  const events: CaptureEvent[] = []
  const observer: CaptureObserver = {
    startSpan: (input) => {
      const entry: RecordedSpan = { ...input }
      spans.push(entry)
      return {
        id: spans.length,
        end: (outcome, meta) => {
          entry.outcome = outcome ?? "ok"
          entry.meta = meta
        },
      }
    },
    onEvent: (event) => { events.push(event) },
  }
  return { observer, spans, events }
}

const makeApi = (onUpload?: (key: string, body: Buffer | string) => Promise<string> | string) => ({
  control: async () => null,
  progress: async () => {},
  upload: async (key: string, body: Buffer | string) => (onUpload ? await onUpload(key, body) : key),
  addPage: async (_id: string, _page: PageUpload) => ({ kept: false }),
  complete: async () => {},
})

const htmlWithMotion = `<!doctype html>
<title>Observer Test</title>
<link rel="icon" href="/favicon.svg">
<style>
  body { margin: 0; font-family: sans-serif; }
  section { height: 760px; padding: 24px; box-sizing: border-box; }
  #mover {
    width: 240px;
    height: 240px;
    background: #1d4ed8;
    animation: sweep 2.5s linear infinite alternate;
    will-change: transform, background-color;
  }
  @keyframes sweep {
    0% { transform: translateX(0px); background-color: #1d4ed8; }
    50% { transform: translateX(260px); background-color: #16a34a; }
    100% { transform: translateX(520px); background-color: #dc2626; }
  }
</style>
<body>
  <section id="s0"><h1>Section One</h1><div id="mover"></div></section>
  <section id="s1"><h2>Section Two</h2><p>Static copy here.</p></section>
</body>`

test("SM-14 & AB-6: mobile uploads use mobile viewport, failed live clip upload does not inflate coverage, and failed section upload ends error", { timeout: 60_000 }, async () => {
  await withServer(htmlWithMotion, async (base) => {
    const browser = await launch()
    try {
      const obs1 = makeObserver()
      const api1 = makeApi(async (key) => {
        if (key.includes("-live.")) throw new Error("live clip upload failed")
        return key
      })
      await captureJob(
        browser,
        api1 as never,
        { id: "obs-live", url: base, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: ["sections", "live", "icon"], recordingFormats: ["webm"] } as unknown as Job,
        undefined,
        undefined,
        { observer: obs1.observer },
      )
      const mobileSpans = obs1.spans.filter((s) => s.phase === "upload_mobile" || s.phase === "upload_mobile_thumb")
      assert.ok(mobileSpans.length >= 1, "expected mobile upload spans")
      for (const s of mobileSpans) assert.equal(s.viewport, "mobile", `${s.phase} must report mobile viewport`)
      const iconSpan = obs1.spans.find((s) => s.phase === "upload_icon")
      if (iconSpan) assert.equal(iconSpan.viewport, "job")
      const cov1 = obs1.events.find((e) => e.type === "page_coverage")
      assert.ok(cov1 && cov1.type === "page_coverage")
      assert.equal(cov1.liveClips, 0, "failed live clip upload must not inflate stored liveClips")
      assert.ok((cov1.liveClipsAttempted ?? 0) >= 1, `expected liveClipsAttempted >= 1, got ${cov1.liveClipsAttempted}`)

      // Failing section image upload must end upload_sections with error alongside optional_loss.
      const obs2 = makeObserver()
      const api2 = makeApi(async (key) => {
        if (/\/section-0\.jpg$/.test(key)) throw new Error("section upload failed")
        return key
      })
      await captureJob(
        browser,
        api2 as never,
        { id: "obs-sec", url: base, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: ["sections"] } as unknown as Job,
        undefined,
        undefined,
        { observer: obs2.observer },
      )
      const upSecSpan = obs2.spans.find((s) => s.phase === "upload_sections")
      assert.equal(upSecSpan?.outcome, "error", "failed section upload must not end ok")
      assert.ok(obs2.events.some((e) => e.type === "optional_loss" && e.what === "sections"))
      const cov2 = obs2.events.find((e) => e.type === "page_coverage")
      assert.ok(cov2 && cov2.type === "page_coverage" && cov2.sections === 0 && cov2.liveClips === 0)
    } finally {
      await browser.close()
    }
  })
})

test("SM-14: throwing mobile_full_shot and desktop_full_shot emit error span outcomes instead of ok", { timeout: 60_000 }, async () => {
  await withServer(`<!doctype html><title>Fail Shot</title><body><h1>Hello</h1><p>Content</p></body>`, async (base) => {
    const browser = await launch()
    try {
      const wrapBrowser = (fail: "mobile" | "desktop") => {
        const newContext = browser.newContext.bind(browser)
        return new Proxy(browser, {
          get(target, prop, receiver) {
            if (prop !== "newContext") return Reflect.get(target, prop, receiver)
            return async (opts?: BrowserContextOptions) => {
              const ctx = await newContext(opts)
              const isMobile = Boolean(opts?.isMobile)
              const isDesktop = opts?.viewport?.width === 1440 && !isMobile
              if ((fail === "mobile" && !isMobile) || (fail === "desktop" && !isDesktop)) return ctx
              const origNewPage = ctx.newPage.bind(ctx)
              ctx.newPage = async () => {
                const pwPage = await origNewPage()
                const origShot = pwPage.screenshot.bind(pwPage)
                pwPage.screenshot = (async (shotOpts?: Parameters<typeof pwPage.screenshot>[0]) => {
                  if (shotOpts?.fullPage) throw new Error(`${fail} screenshot failed`)
                  return origShot(shotOpts)
                }) as typeof pwPage.screenshot
                return pwPage
              }
              return ctx
            }
          },
        })
      }

      const obsMobile = makeObserver()
      await captureJob(
        wrapBrowser("mobile"),
        makeApi() as never,
        { id: "fail-mob", url: base, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: [] } as unknown as Job,
        undefined,
        undefined,
        { observer: obsMobile.observer },
      )
      const mShotSpan = obsMobile.spans.find((s) => s.phase === "mobile_full_shot")
      assert.equal(mShotSpan?.outcome, "error", "mobile_full_shot must end error when screenshot throws")

      const obsDesktop = makeObserver()
      await assert.rejects(
        captureJob(
          wrapBrowser("desktop"),
          makeApi() as never,
          { id: "fail-desk", url: base, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: [] } as unknown as Job,
          undefined,
          undefined,
          { observer: obsDesktop.observer },
        ),
        /desktop screenshot failed/,
      )
      const dShotSpan = obsDesktop.spans.find((s) => s.phase === "desktop_full_shot")
      assert.equal(dShotSpan?.outcome, "error", "desktop_full_shot must end error when screenshot throws")
    } finally {
      await browser.close()
    }
  })
})

test("SM-14: failing section crop emits optional_loss and ends postprocess_sections with error", { timeout: 60_000 }, async () => {
  await withServer(`<!doctype html><title>Bad Crop</title><body><h1>Hello</h1><p>Content</p></body>`, async (base) => {
    const browser = await launch()
    try {
      const newContext = browser.newContext.bind(browser)
      const wrappedBrowser = new Proxy(browser, {
        get(target, prop, receiver) {
          if (prop !== "newContext") return Reflect.get(target, prop, receiver)
          return async (opts?: BrowserContextOptions) => {
            const ctx = await newContext(opts)
            const isDesktop = opts?.viewport?.width === 1440 && !opts?.isMobile
            if (!isDesktop) return ctx
            const origNewPage = ctx.newPage.bind(ctx)
            ctx.newPage = async () => {
              const pwPage = await origNewPage()
              const origEval = pwPage.evaluate.bind(pwPage)
              pwPage.evaluate = (async (fn: unknown, arg?: unknown) => {
                if (typeof fn === "string" && fn.includes("splits it into its visual sections")) {
                  return [{ label: "Bad", y: 0, height: -10, kind: "section" }]
                }
                return origEval(fn as never, arg as never)
              }) as typeof pwPage.evaluate
              return pwPage
            }
            return ctx
          }
        },
      })
      const obs = makeObserver()
      await captureJob(
        wrappedBrowser,
        makeApi() as never,
        { id: "bad-crop", url: base, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: ["sections"] } as unknown as Job,
        undefined,
        undefined,
        { observer: obs.observer },
      )
      const cropSpan = obs.spans.find((s) => s.phase === "postprocess_sections")
      assert.equal(cropSpan?.outcome, "error", "failed section crop must not end ok")
      assert.ok(obs.events.some((e) => e.type === "optional_loss" && e.what === "sections"))
      const cov = obs.events.find((e) => e.type === "page_coverage")
      assert.ok(cov && cov.type === "page_coverage" && cov.sections === 0 && cov.liveClips === 0)
    } finally {
      await browser.close()
    }
  })
})
