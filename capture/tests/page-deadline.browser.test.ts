import { after, before, describe, test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import http from "node:http"
import { chromium, type Browser, type BrowserContextOptions } from "playwright"
import sharp from "sharp"
import type { CrawlState, Job, PageUpload } from "../../web/shared/types"
import { diagnoseCaptureError, PARTIAL_KEPT } from "../../web/shared/capture-errors"
import { captureJob, loadForTest, screenshotForTest } from "../src/capture"
import type { CaptureEvent, CaptureObserver, SpanInput } from "../src/observer"
import { CaptureRuntime } from "../src/runtime"

// A page that finishes no step for the stall window is given up on, closed and counted as failed, and the crawl goes on with the
// next page; a page that keeps finishing steps is left alone however long it takes. Each stuck case below is a way a real page
// gets stuck. The stall window is made short so a case takes seconds.

const launch = () => chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
const attempt = "a".repeat(32)
// Longer than the page waits on a network that never goes idle (8 s), far shorter than the stuck ones would hang. A healthy minimal page
// finishes a step every second or two.
const STALL_MS = 12_000

const plain = (title: string) => `<!doctype html><title>${title}</title><body><h1>${title}</h1><p>One screen of copy.</p></body>`
const body = (head: string, sections = 1) => `<!doctype html><title>Stuck</title><style>body{margin:0}section{height:700px}</style>${head}<body>${Array.from({ length: sections }, (_, i) => `<section><h2>Section ${i}</h2></section>`).join("")}</body>`
const lateFont = (origin: string, file = "hang.woff2") => `<script>addEventListener("load",()=>setTimeout(()=>{const s=document.createElement("style");s.textContent='@font-face{font-family:Late;src:url(${origin}${file}) format("woff2")}';document.head.appendChild(s);const p=document.createElement("p");p.style.fontFamily="Late,sans-serif";p.textContent="late text";document.body.appendChild(p)},100))</script>`

/** The ways a page gets stuck, as served at /stuck. `silent` never answers the document request at all. */
const STUCK = {
  // Its script spins as soon as the page has loaded: every call into the page (page.evaluate has no timeout) waits for a thread that never frees up.
  blocked: () => body(`<script>addEventListener("load",()=>setTimeout(()=>{for(;;);},200))</script>`),
  silent: () => null,
  // Twenty stylesheets added after load whose requests are never answered: each is fetched in turn from outside the page, 15 s apiece (5 minutes in all).
  sheets: () => body(`<script>addEventListener("load",()=>setTimeout(()=>{for(let i=0;i<20;i++){const l=document.createElement("link");l.rel="stylesheet";l.href="/hang-"+i+".css";document.head.appendChild(l)}},100))</script>`),
} as const

/** A page that is slow but never stuck: every scroll step costs 400 ms of script, and there are scroll steps for tens of seconds. */
const slowBody = () => body(`<script>addEventListener("scroll",()=>{const end=Date.now()+400;while(Date.now()<end);})</script>`, 6)

async function withServer<T>(handler: (origin: string) => http.RequestListener, fn: (base: string) => Promise<T>) {
  let origin = ""
  const server = http.createServer((req, res) => handler(origin)(req, res))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  try {
    return await fn(origin)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/**
 * `fontLate` is not a way to get stuck: a web font that starts loading after the page has loaded and is never answered (/hang.woff2) is
 * served at /late, and the same page with a font that is not found (404) at /late-404, to show what the page looks like without it.
 */
const site = (kind: keyof typeof STUCK | "slow" | "fontLate") => (origin: string): http.RequestListener => (req, res) => {
  const html = (page: string) => { res.writeHead(200, { "content-type": "text/html" }); res.end(page) }
  if (req.url === "/ok") return html(plain("Healthy"))
  if (req.url === "/slow" && kind === "slow") return html(slowBody())
  if (kind === "fontLate" && req.url === "/late") return html(body(lateFont(origin)))
  if (kind === "fontLate" && req.url === "/late-404") return html(body(lateFont(origin, "gone.woff2")))
  if (req.url === "/stuck" && kind !== "slow" && kind !== "fontLate") {
    const page = STUCK[kind](origin)
    if (page !== null) return html(page)
  }
  // /stuck of `silent`, and every /hang-N.css and the late font: accepted and never answered.
  if (req.url === "/stuck" || req.url?.startsWith("/hang")) return
  res.writeHead(404)
  res.end()
}

// A real web font (Inter, which the Cloud library window ships) so a screenshot with it differs from one with the fallback. Text in it is
// set at a size where every glyph differs from the fallback serif's.
const INTER = readFileSync(new URL("../../web/src/cloud-library/fonts/InterVariable-latin.woff2", import.meta.url))
const fontPage = (file: string) => `<!doctype html><title>Font</title><style>@font-face{font-family:Web;src:url(/${file}) format("woff2")}body{margin:16px;font:48px Web,serif}</style><body><p>Web font 0123</p></body>`
/** The font file `slow.woff2` is answered after `delayMs`, `hung.woff2` never, `fast.woff2` at once; any other file is not found. */
const fontSite = (delayMs: number): http.RequestListener => (req, res) => {
  const font = () => { res.writeHead(200, { "content-type": "font/woff2" }); res.end(INTER) }
  const file = req.url?.match(/^\/(\w+)\.woff2$/)?.[1]
  if (file === "fast") return font()
  if (file === "slow") return void setTimeout(font, delayMs)
  if (file === "hung") return
  if (req.url?.startsWith("/page-")) { res.writeHead(200, { "content-type": "text/html" }); return void res.end(fontPage(`${req.url.slice("/page-".length)}.woff2`)) }
  res.writeHead(404)
  res.end()
}

/** A crawl in progress that has /stuck and then /ok left to capture. */
const resumeAt = (base: string): CrawlState => ({ version: 1, queue: [`${base}stuck`, `${base}ok`], visited: [], captured: 0, failures: 0, navLinksQueued: true, hoverSeen: [], meta: null, tokens: null })
const crawl = (base: string, extra: Partial<Job> = {}) => ({ id: "deadline", url: base, mode: "crawl", maxPages: 5, attempt, resume: resumeAt(base), options: null, features: [], ...extra }) as unknown as Job

// The tests below run side by side. Private addresses are allowed and the agent's log lines are collected for all of them (each
// page has a base URL of its own, so a line says whose it is).
const lines: string[] = []
const log = console.log
const previousAllow = process.env.ALLOW_PRIVATE_URLS
before(() => {
  process.env.ALLOW_PRIVATE_URLS = "true"
  console.log = (...a: unknown[]) => { lines.push(a.join(" ")) }
})
after(() => {
  console.log = log
  if (previousAllow === undefined) delete process.env.ALLOW_PRIVATE_URLS
  else process.env.ALLOW_PRIVATE_URLS = previousAllow
})
const quietly = <T>(fn: () => Promise<T>) => fn()

describe("the page deadline", { concurrency: true }, () => {

  test("a snapshot exception saves the page once with what was captured, marked with the negotiated partial warning", async () => {
    await withServer(() => (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" })
      res.end(body(`<script>document.documentElement.cloneNode = () => { throw Error("snapshot failed") }</script>`))
    }, async (base) => {
      const browser = await launch()
      try {
        const saved: PageUpload[] = []
        const uploads: string[] = []
        const api = {
          control: async () => null, progress: async () => {}, complete: async () => {},
          upload: async (key: string) => { uploads.push(key); return key },
          addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
        }
        await captureJob(browser, api as never, { ...crawl(base), mode: "single", resume: null, features: ["partial", "incomplete"] } as unknown as Job)
        assert.equal(saved.length, 1)
        const page = saved[0]!
        assert.equal(page.partial, true)
        assert.deepEqual(page.warnings, ["partial"])
        assert.equal(uploads.filter((k) => k.endsWith("/desktop.jpg")).length, 1, "the desktop shot is uploaded once")
        assert.ok(page.desktopKey && uploads.includes(page.desktopKey))
        assert.ok(page.mobileKey && uploads.includes(page.mobileKey), "the mobile page still running is waited for")
        assert.equal(page.snapshotKey, null)
        assert.equal(uploads.some((k) => k.includes("snapshot.html")), false)
        assert.ok(page.stylesKey && page.tokens, "the styles read before the snapshot failed are kept")
        assert.equal(page.state?.captured, 1)
      } finally {
        await browser.close()
      }
    })
  })

  test("a snapshot exception with negotiated webp saves partial desktop/mobile and thumbs as WebP", async () => {
    await withServer(() => (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" })
      res.end(body(`<script>document.documentElement.cloneNode = () => { throw Error("snapshot failed") }</script>`))
    }, async (base) => {
      const browser = await launch()
      try {
        const saved: PageUpload[] = []
        const uploads: { key: string; contentType: string }[] = []
        const api = {
          control: async () => null, progress: async () => {}, complete: async () => {},
          upload: async (key: string, _body: Buffer, contentType: string) => { uploads.push({ key, contentType }); return key },
          addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
        }
        await captureJob(browser, api as never, { ...crawl(base), mode: "single", resume: null, features: ["partial", "incomplete", "webp"] } as unknown as Job)
        assert.equal(saved.length, 1)
        const page = saved[0]!
        assert.equal(page.partial, true)
        assert.deepEqual(page.warnings, ["partial"])
        assert.equal(uploads.filter((u) => u.key.endsWith("/desktop.webp")).length, 1, "the desktop shot is uploaded once as WebP")
        for (const key of [page.desktopKey!, page.desktopThumbKey!, page.mobileKey!, page.mobileThumbKey!]) {
          assert.match(key, /\.webp$/, key)
          assert.equal(uploads.find((u) => u.key === key)?.contentType, "image/webp", key)
        }
      } finally {
        await browser.close()
      }
    })
  })

  test("without the Worker's partial feature, or when it keeps the page saved earlier, a late failure fails the page as before", async () => {
    await withServer(() => (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" })
      res.end(body(`<script>document.documentElement.cloneNode = () => { throw Error("snapshot failed") }</script>`))
    }, async (base) => {
      const browser = await launch()
      try {
        const run = async (features: string[], kept: boolean) => {
          const sent: PageUpload[] = []
          const api = {
            control: async () => null, progress: async () => {}, complete: async () => {},
            upload: async (key: string) => key,
            addPage: async (_id: string, page: PageUpload) => { sent.push(page); return { kept } },
          }
          const error = await captureJob(browser, api as never, { ...crawl(base), mode: "single", resume: null, features } as unknown as Job).then(() => null, (e: Error) => e)
          return { sent, error }
        }
        const older = await run(["incomplete"], false)
        assert.deepEqual(older.sent, [], "an older Worker is sent no partial page")
        assert.match(older.error?.message ?? "", /snapshot failed/, "and the page fails with its own error, as on main")
        const keeping = await run(["partial", "incomplete"], true)
        assert.equal(keeping.sent.length, 1, "the partial page was offered")
        assert.equal(keeping.error?.message, PARTIAL_KEPT, "and counts as failed once the Worker keeps the earlier page")
        assert.equal(diagnoseCaptureError(keeping.error.message).summary, "Snip couldn't finish this page this time.", "with the text the app reads plainly")
      } finally {
        await browser.close()
      }
    })
  })

  test("a stop that lands while a late stage fails is not hidden behind a partial save", async () => {
    const stop = new AbortController()
    await withServer(() => (req, res) => {
      if (req.url === "/abort") { stop.abort(); res.writeHead(204); return void res.end() }
      res.writeHead(200, { "content-type": "text/html" })
      res.end(body(`<script>document.documentElement.cloneNode = () => { const x = new XMLHttpRequest(); x.open("GET", "/abort", false); x.send(); throw Error("snapshot failed") }</script>`))
    }, async (base) => {
      const browser = await launch()
      try {
        const saved: PageUpload[] = []
        const api = {
          control: async () => null, progress: async () => {}, complete: async () => {}, pause: async () => true,
          upload: async (key: string) => key,
          addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
        }
        await captureJob(browser, api as never, { ...crawl(base), mode: "single", resume: null, features: ["partial", "incomplete"] } as unknown as Job, stop.signal).catch(() => {})
        assert.equal(stop.signal.aborted, true, "the stop landed during the snapshot")
        assert.deepEqual(saved, [], "nothing was saved")
      } finally {
        await browser.close()
      }
    })
  })

  test("a stuck page is given up on once no step finishes for the stall window, and closed, and the crawl captures the page after it", { timeout: 240_000 }, async () => {
    await quietly(async () => {
      const cases = await Promise.all((Object.keys(STUCK) as (keyof typeof STUCK)[]).map((kind) => withServer(site(kind), async (base) => {
        const browser = await launch()
        try {
          const started: Record<string, number> = {}
          const saved: PageUpload[] = []
          const uploads: string[] = []
          let pagesOpenAtNextPage = -1
          const api = {
            control: async () => null,
            progress: async (_id: string, message: string) => {
              const path = message.split(": ")[1]!
              started[path] = Date.now()
              // The next page starts only once the stuck one is gone: nothing of it may still be open in the browser.
              if (path === "/ok") pagesOpenAtNextPage = browser.contexts().flatMap((context) => context.pages()).length
            },
            upload: async (key: string) => { uploads.push(key); return key },
            addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
            pause: async () => false,
            complete: async () => {},
          }
          await captureJob(browser, api as never, crawl(base, kind === "sheets" ? { features: ["partial"] } : {}), undefined, undefined, { pageStallMs: STALL_MS })
          return { kind, base, started, saved, uploads, pagesOpenAtNextPage }
        } finally {
          await browser.close()
        }
      })))

      for (const { kind, base, started, saved, uploads, pagesOpenAtNextPage } of cases) {
        // The page hangs somewhere on its way: from there, a full window.
        const spent = started["/ok"]! - started["/stuck"]!
        assert.ok(spent >= STALL_MS - 200, `${kind}: the page was given a whole stall window, took ${spent} ms`)
        // A page that hangs has waited out the network-idle wait (8 s) on the way.
        assert.ok(spent < STALL_MS + 45_000, `${kind}: and given up on soon after it, took ${spent} ms`)
        assert.equal(pagesOpenAtNextPage, 0, `${kind}: the stuck page and its mobile page were closed before the next page began`)
        if (kind === "sheets") {
          assert.deepEqual(saved.map((p) => p.path), ["/stuck", "/ok"])
          const partial = saved[0]!
          assert.equal(partial.partial, true, "sheets: the Worker is told the page is partial")
          assert.deepEqual(partial.warnings, ["partial"], "sheets: marked partial, a warning every Worker that takes partial pages shows")
          assert.ok(partial.desktopKey && uploads.includes(partial.desktopKey))
          assert.ok(partial.desktopThumbKey && uploads.includes(partial.desktopThumbKey))
          assert.ok(partial.mobileKey && uploads.includes(partial.mobileKey))
          assert.equal(partial.snapshotKey, null)
          assert.equal(saved[1]!.state!.captured, 2)
          assert.equal(saved[1]!.state!.failures, 0)
          continue
        }
        assert.deepEqual(saved.map((p) => p.path), ["/ok"], `${kind}: the page after it was captured, and the stuck one was not saved`)
        assert.equal(uploads.some((key) => key.includes("/p0/")), false, `${kind}: nothing of the stuck page (ord 0) was uploaded`)
        assert.deepEqual({ captured: saved[0]!.state!.captured, failures: saved[0]!.state!.failures, queue: saved[0]!.state!.queue }, { captured: 1, failures: 1, queue: [] }, `${kind}: the stuck page is counted as failed`)
        assert.deepEqual(saved[0]!.state!.visited, [`${base}stuck`, `${base}ok`], `${kind}: and stays visited, so it is not queued again`)
        const reported = lines.filter((l) => l.includes(`✗ ${base}stuck:`))
        assert.equal(reported.length, 1, `${kind}: the failure is reported once, got ${JSON.stringify(reported)}`)
        assert.ok(reported[0]!.endsWith(`Page stopped making progress: Timeout ${STALL_MS}ms exceeded.`), `${kind}: with a reason a person can read, got ${reported[0]}`)
      }
    })
  })

  test("a slow page that keeps finishing steps is not given up on, however many stall windows it takes", { timeout: 240_000 }, async () => {
    const stall = 10_000
    await quietly(async () => {
      await withServer(site("slow"), async (base) => {
        const browser = await launch()
        try {
          const saved: PageUpload[] = []
          let reported = 0
          const api = { control: async () => null, progress: async () => {}, upload: async (key: string) => key, addPage: async (_id: string, page: PageUpload) => { saved.push(page) }, complete: async () => {} }
          const started = Date.now()
          await captureJob(browser, api as never, { id: "slow", url: `${base}slow`, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: [] } as unknown as Job, undefined, () => { reported++ }, { pageStallMs: stall })
          const took = Date.now() - started
          assert.ok(took >= 3 * stall, `the page took several stall windows, ${took} ms`)
          assert.deepEqual(saved.map((p) => p.path), ["/slow"], "and was captured")
          assert.equal(saved[0]!.state?.failures ?? 0, 0)
          assert.equal(lines.some((l) => l.includes(`✗ ${base}`)), false, "with no failure reported")
          // Each finished step also tells the runtime the capture is moving, so its own watchdog does not take a long page for a hung one.
          assert.ok(reported > 100, `the steps were reported as progress, ${reported} times`)
        } finally {
          await browser.close()
        }
      })
    })
  })

  test("a single page that hangs fails the capture with a reason the app already explains", { timeout: 120_000 }, async () => {
    await quietly(async () => {
      await withServer(site("blocked"), async (base) => {
        const browser = await launch()
        try {
          const saved: string[] = []
          const api = { control: async () => null, progress: async () => {}, upload: async (key: string) => key, addPage: async (_id: string, page: PageUpload) => { saved.push(page.path) }, complete: async () => {} }
          const started = Date.now()
          const error = await captureJob(browser, api as never, { id: "single", url: `${base}stuck`, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: [] } as unknown as Job, undefined, undefined, { pageStallMs: 5_000 }).then(() => null, (e: Error) => e)
          assert.ok(error, "the capture failed")
          assert.ok(Date.now() - started < 5_000 + 12_000, "within a stall window of the page hanging, not the 45 s a load may take or the minutes of the watchdog")
          assert.equal(error.message, "Page stopped making progress: Timeout 5000ms exceeded.")
          assert.match(diagnoseCaptureError(error.message)!.summary, /didn't respond in time/, "the card explains it in its own words")
          assert.deepEqual(saved, [])
        } finally {
          await browser.close()
        }
      })
    })
  })

  test("a font that is never answered after load costs the page seconds in its load, not for ever, and later shots do not wait for it again", { timeout: 120_000 }, async () => {
    await quietly(async () => {
      await withServer(site("fontLate"), async (base) => {
        const browser = await launch()
        try {
          const page = await (await browser.newContext()).newPage()
          const tickedAt: number[] = []
          const started = Date.now()
          // document.fonts.ready never settles while the font loads; the load gives up on it after a few seconds.
          await Promise.race([
            loadForTest(page, `${base}late`, null, () => { tickedAt.push(Date.now()) }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("the load never returned")), 60_000)),
          ])
          const took = Date.now() - started
          assert.ok(took >= 5_000, `it did wait for the font first, ${took} ms`)
          assert.ok(took < 30_000, `and gave up on it, ${took} ms`)
          assert.ok(tickedAt.length > 0, "the steps that did finish were reported")
          // Giving up on the font is not a step that finished: the fonts cap and the pause after it (5.6 s) pass with no tick.
          assert.ok(Date.now() - Math.max(...tickedAt) >= 5_000, "and the wait that timed out was not reported as a step")
          assert.equal(await page.evaluate(() => 1), 1, "the page answers afterwards")
          // The load found the fonts hung, so a screenshot of the page goes ahead at once instead of paying the cap again.
          const shotStarted = Date.now()
          const png = await screenshotForTest(page)
          assert.ok(png.length > 0)
          assert.ok(Date.now() - shotStarted < 3_000, `a shot of that page does not wait for the font again, ${Date.now() - shotStarted} ms`)
        } finally {
          await browser.close()
        }
      })
    })
  })

  test("a page whose font is never answered is captured with the fallback font, not failed, in well under what the screenshot timeout alone used to cost", { timeout: 180_000 }, async () => {
    await quietly(async () => {
      await withServer(site("fontLate"), async (base) => {
        const browser = await launch()
        try {
          // The same page, once with the font never answered and once with it not found: a person's browser shows the fallback for both.
          const run = async (path: string) => {
            const uploads = new Map<string, Buffer>()
            const saved: PageUpload[] = []
            const api = {
              control: async () => null,
              progress: async () => {},
              upload: async (key: string, bytes: Buffer) => { uploads.set(key, bytes); return key },
              addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
              pause: async () => false,
              complete: async () => {},
            }
            const job = { id: "font", url: `${base}${path}`, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: ["sections", "schemes"] } as unknown as Job
            const started = Date.now()
            await captureJob(browser, api as never, job, undefined, undefined, { pageStallMs: STALL_MS })
            return { took: Date.now() - started, saved, desktop: [...uploads].find(([key]) => key.endsWith("/desktop.jpg"))?.[1] }
          }
          const [hung, missing] = await Promise.all([run("late"), run("late-404")])
          assert.deepEqual(hung.saved.map((p) => p.path), ["/late"], "the page was saved")
          assert.equal(hung.saved[0]!.state?.failures ?? 0, 0, "and not counted as failed")
          assert.equal(lines.some((l) => l.includes(`✗ ${base}late`)), false, "with no failure reported")
          // Each of the page's two loads (desktop and mobile) waits out the network-idle wait (8 s) and the fonts cap (5 s).
          assert.ok(hung.took < 45_000, `the page was captured, ${hung.took} ms`)
          assert.ok(hung.desktop && missing.desktop, "both have a full-page shot")
          assert.ok(hung.desktop.equals(missing.desktop), "and the shot shows the fallback font, as it does when the font is not found")
        } finally {
          await browser.close()
        }
      })
    })
  })

  test("Playwright's own screenshot does not wait for fonts in the agent's process, so a font that is never answered cannot hold it for its whole timeout", { timeout: 60_000 }, async () => {
    // capture.ts sets PW_TEST_SCREENSHOT_NO_FONTS_READY, which Playwright's server (in this process) reads at every screenshot. If a
    // Playwright update renames or drops it, this fails: the capture would be back to waiting 30 s on a font nobody answers.
    await quietly(async () => {
      await withServer(site("fontLate"), async (base) => {
        const browser = await launch()
        try {
          const page = await (await browser.newContext()).newPage()
          await page.goto(`${base}late`, { waitUntil: "load" })
          await page.waitForFunction(() => [...document.fonts].some((face) => face.status === "loading"), undefined, { timeout: 10_000 })
          const started = Date.now()
          const png = await page.screenshot({ timeout: 3_000 })
          assert.ok(png.length > 0)
          assert.ok(Date.now() - started < 3_000)
        } finally {
          await browser.close()
        }
      })
    })
  })

  test("a font that is slow but answered within the cap is waited for: the shot has the web font", { timeout: 60_000 }, async () => {
    await quietly(async () => {
      await withServer(() => fontSite(2_000), async (base) => {
        const browser = await launch()
        try {
          const context = await browser.newContext({ viewport: { width: 600, height: 200 } })
          const open = async (path: string) => {
            const page = await context.newPage()
            await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded" })
            return page
          }
          // What the page looks like with the web font, and with the fallback because the font was not found.
          const withFont = await open("page-fast")
          await withFont.evaluate(() => document.fonts.ready)
          const expected = await withFont.screenshot()
          const withoutFont = await open("page-gone")
          await withoutFont.evaluate(() => document.fonts.ready)
          const fallback = await withoutFont.screenshot()
          assert.ok(!expected.equals(fallback), "the fixture shows the web font (or the test proves nothing)")

          // The font is still on its way when the shot is taken.
          const slow = await open("page-slow")
          await slow.waitForFunction(() => [...document.fonts].some((face) => face.status === "loading"), undefined, { timeout: 10_000 })
          const started = Date.now()
          const shot = await screenshotForTest(slow)
          assert.ok(Date.now() - started >= 1_000, "the shot waited for the font")
          assert.ok(shot.equals(expected), "and shows it")
        } finally {
          await browser.close()
        }
      })
    })
  })

  test("a stuck page neither stops the lease heartbeat nor lets it lapse, and the job is not failed", { timeout: 180_000 }, async () => {
    await quietly(async () => {
      await withServer(site("blocked"), async (base) => {
        const beats: number[] = []
        const events: string[] = []
        const saved: string[] = []
        let browser: Browser | undefined
        const job = crawl(base)
        const queue: (Job | null)[] = [job, null]
        const stall = 8_000
        const api = {
          claim: async () => queue.shift() ?? null,
          heartbeat: async () => { beats.push(Date.now()) },
          fail: async (_id: string, error: string) => { events.push(`fail: ${error}`) },
          control: async () => null,
          progress: async (_id: string, message: string) => { events.push(`${Date.now()} ${message}`) },
          upload: async (key: string) => key,
          addPage: async (_id: string, page: PageUpload) => { saved.push(page.path) },
          pause: async () => false,
          complete: async () => { events.push("complete") },
        }
        const HEARTBEAT_MS = 250
        const runtime = new CaptureRuntime({
          api,
          launch: async () => (browser = await launch()),
          capture: (b, j, signal, progress) => captureJob(b as never, api as never, j, signal, progress, { pageStallMs: stall }),
          status: () => {}, pollMs: 50, idleMs: 50, once: true, heartbeatMs: HEARTBEAT_MS,
        })
        try {
          await runtime.run()
        } finally {
          await browser?.close()
        }
        assert.deepEqual(saved, ["/ok"], "the page after the stuck one was captured")
        assert.deepEqual(events.filter((e) => !/^\d+ Capturing/.test(e)), ["complete"], "the job completed: it was not failed")

        // The Worker takes an agent for gone after three missed beats. Through the stuck page and past it, beats kept coming.
        const [stuck, ok] = events.filter((e) => /^\d+ Capturing/.test(e)).map((e) => Number(e.split(" ")[0]))
        assert.ok(ok! - stuck! >= stall - 200, "the stuck page was given a whole stall window")
        const during = beats.filter((t) => t >= stuck! && t <= ok!).length
        assert.ok(during >= ((ok! - stuck!) / HEARTBEAT_MS) * 0.6, `heartbeats kept beating while the page hung, got ${during}`)
        const longestGap = Math.max(...beats.slice(1).map((t, i) => t - beats[i]!))
        assert.ok(longestGap < HEARTBEAT_MS * 8, `no lapse in the beat from the first to the last, longest gap ${longestGap} ms`)

        // And once the capture is over they stop: nothing keeps the lease alive after it.
        const last = beats.length
        await new Promise((resolve) => setTimeout(resolve, HEARTBEAT_MS * 4))
        assert.equal(beats.length, last, "no beats after the job ended")
      })
    })
  })

  test("completed mobile result (patched shot and thumb) is preserved when desktop enrichment hits the deadline", { timeout: 90_000 }, async () => {
    const revealHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mobile Complete</title>
<style>
  body { margin: 0; font: 16px/1.5 sans-serif; }
  header, section, footer { display: block; box-sizing: border-box; }
</style></head>
<body>
  <header style="height:100px;background:#111;color:#fff;padding:16px">Header</header>
  <section style="height:900px;background:#e2e8f0;padding:24px"><h1>Top</h1><p>Initial section.</p></section>
  <section id="reveal" style="height:700px;background:#dc2626;color:#fff;padding:24px"><h2>Reveal</h2><p>In-view section.</p></section>
  <footer style="height:200px;background:#111;color:#fff;padding:16px">Footer</footer>
  <script>
    new IntersectionObserver(() => {}).observe(document.getElementById("reveal"));
  </script>
</body></html>`
    await quietly(async () => {
      await withServer(() => (_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
        res.end(revealHtml)
      }, async (base) => {
        const browser = await launch()
        try {
          const mobileClosed = Promise.withResolvers<void>()
          const newContext = browser.newContext.bind(browser)
          const wrappedBrowser = new Proxy(browser, {
            get(target, prop, receiver) {
              if (prop !== "newContext") return Reflect.get(target, prop, receiver)
              return async (opts?: BrowserContextOptions) => {
                const ctx = await newContext(opts)
                const isMobile = Boolean(opts?.isMobile)
                const isDesktop = opts?.viewport?.width === 1440
                if (!isMobile && !isDesktop) return ctx
                const origNewPage = ctx.newPage.bind(ctx)
                ctx.newPage = async () => {
                  const pwPage = await origNewPage()
                  if (isMobile) {
                    const origShot = pwPage.screenshot.bind(pwPage)
                    pwPage.screenshot = (async (shotOpts?: Parameters<typeof pwPage.screenshot>[0]) => {
                      const buf = await origShot(shotOpts)
                      // Mutate the lower section right after mobile's fullPageShot so recordLiveSections is guaranteed to produce an in-view patch.
                      if (shotOpts?.fullPage) {
                        await pwPage.evaluate(() => {
                          const el = document.getElementById("reveal")
                          if (el) el.style.background = "#16a34a"
                        })
                      }
                      return buf
                    }) as typeof pwPage.screenshot
                    const origClose = pwPage.close.bind(pwPage)
                    pwPage.close = async (closeOpts) => {
                      mobileClosed.resolve()
                      return origClose(closeOpts)
                    }
                  }
                  if (isDesktop) {
                    const origEval = pwPage.evaluate.bind(pwPage)
                    pwPage.evaluate = (async (fn: unknown, arg?: unknown) => {
                      if (typeof fn === "string" && fn.includes("Serializes per-element computed styles")) {
                        await mobileClosed.promise
                        return new Promise(() => {})
                      }
                      return origEval(fn as never, arg as never)
                    }) as typeof pwPage.evaluate
                  }
                  return pwPage
                }
                return ctx
              }
            },
          })

          const uploads = new Map<string, Buffer>()
          const saved: PageUpload[] = []
          const spans: (SpanInput & { meta?: Record<string, unknown> })[] = []
          const events: CaptureEvent[] = []
          const observer: CaptureObserver = {
            startSpan: (input) => {
              const entry: SpanInput & { meta?: Record<string, unknown> } = { ...input }
              spans.push(entry)
              return { id: spans.length, end: (_outcome, meta) => { entry.meta = meta } }
            },
            onEvent: (event) => { events.push(event) },
          }
          const api = {
            control: async () => null,
            progress: async () => {},
            upload: async (key: string, body: Buffer | string) => {
              uploads.set(key, Buffer.isBuffer(body) ? body : Buffer.from(body))
              return key
            },
            addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
            complete: async () => {},
          }
          await captureJob(
            wrappedBrowser,
            api as never,
            { id: "mobile-complete", url: base, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: ["sections", "partial", "incomplete"] } as unknown as Job,
            undefined,
            undefined,
            { pageStallMs: 4_000, observer },
          )

          assert.equal(saved.length, 1)
          const page = saved[0]!
          assert.equal(page.partial, true)
          assert.deepEqual(page.warnings, ["partial"])
          const patchSpan = spans.find((s) => s.phase === "mobile_patches")
          assert.ok(patchSpan && Number(patchSpan.meta?.patches ?? 0) >= 1, "mobile patched at least one revealed section before desktop expired")
          assert.ok(spans.some((s) => s.phase === "mobile_thumb"), "mobile captured its own thumbnail before desktop expired")
          assert.equal(
            spans.some((s) => s.phase === "postprocess_thumbs" && s.viewport === "mobile"),
            false,
            "completed mobile thumbnail was preserved instead of falling back to shotThumb",
          )
          const coverage = events.find((e) => e.type === "page_coverage")
          assert.ok(coverage && coverage.type === "page_coverage" && coverage.mobileInViewPatches >= 1, "coverage preserved mobile patch count")
          const mobileBytes = uploads.get(page.mobileKey!)!
          const rgb = await sharp(mobileBytes).extract({ left: 280, top: 1950, width: 4, height: 4 }).raw().toBuffer()
          assert.ok(rgb[1]! > rgb[0]! + 40, `expected green patched reveal band in mobile shot, got ${[...rgb.subarray(0, 3)]}`)
        } finally {
          await browser.close()
        }
      })
    })
  })

  test("late enrichment motion result after partial snapshot cannot mutate styles.tokens selected for upload", { timeout: 90_000 }, async () => {
    await quietly(async () => {
      await withServer(() => (_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
        res.end(body("", 2))
      }, async (base) => {
        const browser = await launch()
        try {
          const allowTech = Promise.withResolvers<{ libraries: string[]; canvases: []; contexts: Record<string, number>; viewTransitions: boolean; scrollDriven: boolean }>()
          const techDelivered = Promise.withResolvers<void>()
          const newContext = browser.newContext.bind(browser)
          const wrappedBrowser = new Proxy(browser, {
            get(target, prop, receiver) {
              if (prop !== "newContext") return Reflect.get(target, prop, receiver)
              return async (opts?: BrowserContextOptions) => {
                const ctx = await newContext(opts)
                if (opts?.viewport?.width !== 1440) return ctx
                const origNewPage = ctx.newPage.bind(ctx)
                ctx.newPage = async () => {
                  const pwPage = await origNewPage()
                  const origEval = pwPage.evaluate.bind(pwPage)
                  pwPage.evaluate = (async (fn: unknown, arg?: unknown) => {
                    if (typeof fn === "string" && fn.includes('({"op":"tech"})')) {
                      const result = await allowTech.promise
                      techDelivered.resolve()
                      return result
                    }
                    return origEval(fn as never, arg as never)
                  }) as typeof pwPage.evaluate
                  return pwPage
                }
                return ctx
              }
            },
          })

          const uploads = new Map<string, Buffer>()
          const saved: PageUpload[] = []
          const api = {
            control: async () => null,
            progress: async () => {},
            upload: async (key: string, payload: Buffer | string) => {
              uploads.set(key, Buffer.isBuffer(payload) ? payload : Buffer.from(payload))
              if (key.endsWith("/styles.json")) {
                allowTech.resolve({ libraries: ["GSAP"], canvases: [], contexts: {}, viewTransitions: true, scrollDriven: false })
                await techDelivered.promise
                await new Promise((resolve) => setTimeout(resolve, 100))
              }
              return key
            },
            addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
            complete: async () => {},
          }
          await captureJob(
            wrappedBrowser,
            api as never,
            { id: "styles-immutable", url: base, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: ["partial", "incomplete"] } as unknown as Job,
            undefined,
            undefined,
            { pageStallMs: 2_500 },
          )

          assert.equal(saved.length, 1)
          const page = saved[0]!
          assert.equal(page.partial, true)
          assert.ok(page.stylesKey, "styles captured before deadline were uploaded")
          const parsedStyles = JSON.parse(uploads.get(page.stylesKey!)!.toString("utf8")) as { tokens: { motion?: unknown } }
          assert.equal(parsedStyles.tokens.motion, undefined, "uploaded styles.json kept pre-expiry tokens without late motion")
          assert.equal(page.tokens?.motion, undefined, "saved page tokens were not mutated by late motion enrichment")
          assert.equal(page.state?.tokens?.motion, undefined, "checkpoint tokens were not mutated by late motion enrichment")
        } finally {
          await browser.close()
        }
      })
    })
  })

  test("non-deadline desktop failure closes a late-resolving mobile newPage immediately without contaminating the next crawl page", { timeout: 180_000 }, async (t) => {
    for (const popupGuard of [false, true]) {
      await t.test(popupGuard ? "guarded" : "unguarded", async () => {
        await quietly(async () => {
          await withServer(() => (req, res) => {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
            res.end(plain(req.url === "/ok" ? "Page OK" : "Page Fail"))
          }, async (base) => {
            const browser = await launch()
            try {
              const releaseMobileOpen = Promise.withResolvers<void>()
              const mobileOpenStarted = Promise.withResolvers<void>()
              const lateClosed = Promise.withResolvers<void>()
              let lateGotoCalled = false
              let latePageIsClosed = false
              let mobileOpenCount = 0
              let desktopFailPending = true

              const newContext = browser.newContext.bind(browser)
              const wrappedBrowser = new Proxy(browser, {
                get(target, prop, receiver) {
                  if (prop !== "newContext") return Reflect.get(target, prop, receiver)
                  return async (opts?: BrowserContextOptions) => {
                    const ctx = await newContext(opts)
                    const isMobile = Boolean(opts?.isMobile)
                    const isDesktop = opts?.viewport?.width === 1440
                    if (!isMobile && !isDesktop) return ctx
                    const origNewPage = ctx.newPage.bind(ctx)
                    ctx.newPage = async () => {
                      if (isMobile && mobileOpenCount++ === 0) {
                        mobileOpenStarted.resolve()
                        await releaseMobileOpen.promise
                        const latePage = await origNewPage()
                        const origGoto = latePage.goto.bind(latePage)
                        latePage.goto = (async (...args: Parameters<typeof latePage.goto>) => {
                          lateGotoCalled = true
                          return origGoto(...args)
                        }) as typeof latePage.goto
                        const origClose = latePage.close.bind(latePage)
                        latePage.close = async (closeOpts) => {
                          const res = await origClose(closeOpts)
                          latePageIsClosed = true
                          lateClosed.resolve()
                          return res
                        }
                        return latePage
                      }
                      const pwPage = await origNewPage()
                      if (isDesktop && desktopFailPending) {
                        const origEval = pwPage.evaluate.bind(pwPage)
                        pwPage.evaluate = (async (fn: unknown, arg?: unknown) => {
                          if (typeof fn === "string" && fn.includes('({"op":"install"})') && desktopFailPending) {
                            desktopFailPending = false
                            await mobileOpenStarted.promise
                            throw new Error("simulated non-deadline desktop failure")
                          }
                          return origEval(fn as never, arg as never)
                        }) as typeof pwPage.evaluate
                      }
                      return pwPage
                    }
                    return ctx
                  }
                },
              })

              const saved: PageUpload[] = []
              let released = false
              const releaseLate = () => {
                if (released) return
                released = true
                releaseMobileOpen.resolve()
              }
              const observer: CaptureObserver = {
                startSpan: (input) => {
                  // On the guarded lane, wait until teardown has closed pageScope admission before releasing the pending createOwnedPage.
                  if (popupGuard && input.phase === "teardown" && input.ord === 0) releaseLate()
                  return { id: 1, end() {} }
                },
              }
              const api = {
                control: async () => null,
                progress: async (_id: string, message: string) => {
                  // On the unguarded lane, release after the next crawl page has already started.
                  if (!popupGuard && message.endsWith(": /ok")) releaseLate()
                },
                upload: async (key: string) => key,
                addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
                pause: async () => false,
                complete: async () => {},
              }
              const job = {
                id: `sm3-${popupGuard ? "guarded" : "unguarded"}`,
                url: base,
                mode: "crawl",
                maxPages: 5,
                attempt,
                resume: { version: 1, queue: [`${base}fail`, `${base}ok`], visited: [], captured: 0, failures: 0, navLinksQueued: true, hoverSeen: [], meta: null, tokens: null },
                options: null,
                features: [],
              } as unknown as Job
              await captureJob(wrappedBrowser, api as never, job, undefined, undefined, { popupGuard, observer, pageStallMs: 30_000 })

              releaseLate()
              await Promise.race([
                lateClosed.promise,
                new Promise((_, reject) => setTimeout(() => reject(new Error("late-resolving mobile page was not closed")), 5_000)),
              ])
              assert.equal(lateGotoCalled, false, "late-resolving mobile page must never navigate")
              assert.equal(latePageIsClosed, true, "late-resolving mobile page was closed immediately")
              assert.deepEqual(saved.map((p) => p.path), ["/ok"], "next crawl page completed cleanly")
              assert.equal(browser.contexts().flatMap((c) => c.pages()).length, 0, "no leaked pages remain")
            } finally {
              await browser.close()
            }
          })
        })
      })
    }
  })

})
