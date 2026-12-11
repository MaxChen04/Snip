import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { chromium } from "playwright"
import type { Job, PageUpload } from "../../web/shared/types"
import { CAPTURE_ARGS } from "../src/browser"
import { captureJob } from "../src/capture"
import { closeRenderer } from "../src/sheet"

// A page that opens a popup while a cross-site iframe on it is still loading. In Chromium's headless shell, under the
// debugger attachment Playwright uses, that iframe can stay loading for good (microsoft/playwright#43629), so the page's
// load event never fires. A capture never needs a popup: the page is captured as usual, without one.

const attempt = "a".repeat(32)
const previousAllow = process.env.ALLOW_PRIVATE_URLS
before(() => { process.env.ALLOW_PRIVATE_URLS = "true" })
after(() => {
  if (previousAllow === undefined) delete process.env.ALLOW_PRIVATE_URLS
  else process.env.ALLOW_PRIVATE_URLS = previousAllow
})

/** The page at 127.0.0.1 holds an iframe from localhost (another site), answered after `frameDelayMs`, and opens `opener` while it loads. */
async function withSite<T>(opener: string, fn: (base: string, popups: () => number) => Promise<T>, frameDelayMs = 300) {
  let popups = 0
  const server = http.createServer((req, res) => {
    const port = (server.address() as { port: number }).port
    const html = (body: string) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`<!doctype html>${body}`) }
    if (req.url === "/") return html(`<title>Popup page</title><body><h1>Popup page</h1><p>One screen of copy.</p><iframe src="http://localhost:${port}/frame"></iframe><script>${opener}</script></body>`)
    if (req.url === "/frame") return void setTimeout(() => html("<p>frame</p>"), frameDelayMs)
    // A frame that is never answered: the page's load never fires.
    if (req.url === "/hung") return html(`<title>Hung frame</title><body><h1>Hung frame</h1><img src="/pic.svg"><iframe src="http://localhost:${port}/never"></iframe></body>`)
    if (req.url === "/pic.svg") { res.writeHead(200, { "content-type": "image/svg+xml" }); return void res.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>') }
    if (req.url === "/never") return
    if (req.url === "/popup") { popups++; return html("<title>Popup</title><p>popup</p>") }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    return await fn(`http://127.0.0.1:${(server.address() as { port: number }).port}/`, () => popups)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const single = (url: string) => ({ id: "popup", url, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: [] }) as unknown as Job

test("a page that opens a popup while a cross-site iframe loads is captured promptly, and no popup is opened", { timeout: 120_000 }, async () => {
  for (const [name, opener] of [
    ["window.open", `window.open("/popup")`],
    ["a target=_blank link it clicks", `const a = document.createElement("a"); a.href = "/popup"; a.target = "_blank"; document.body.append(a); a.click()`],
  ] as const) {
    await withSite(opener, async (base, popups) => {
      const browser = await chromium.launch({ headless: true, args: CAPTURE_ARGS, executablePath: process.env.CHROMIUM_PATH || undefined })
      try {
        const saved: PageUpload[] = []
        const api = { control: async () => null, progress: async () => {}, upload: async (key: string) => key, addPage: async (_id: string, page: PageUpload) => { saved.push(page) }, complete: async () => {} }
        const started = Date.now()
        const error = await captureJob(browser, api as never, single(base), undefined, undefined).then(() => null, (e: Error) => e)
        const took = Date.now() - started
        assert.equal(error, null, `${name}: the capture succeeds, got ${error?.message}`)
        assert.deepEqual(saved.map((p) => p.title), ["Popup page"], `${name}: the page is saved`)
        assert.ok(took < 30_000, `${name}: in the time an ordinary page takes, not the 45 s load timeout: ${took} ms`)
        // The headless shell blocks them; full Chrome (CHROMIUM_PATH) ignores the switch, and is not affected by the bug.
        if (!process.env.CHROMIUM_PATH) assert.equal(popups(), 0, `${name}: no popup was opened`)
      } finally {
        await closeRenderer()
        await browser.close()
      }
    })
  }
})

test("a page whose load never fires is captured with what has loaded once the load budget is spent, not failed", { timeout: 120_000 }, async () => {
  await withSite("", async (base) => {
    const browser = await chromium.launch({ headless: true, args: CAPTURE_ARGS, executablePath: process.env.CHROMIUM_PATH || undefined })
    try {
      const saved: PageUpload[] = []
      const api = { control: async () => null, progress: async () => {}, upload: async (key: string) => key, addPage: async (_id: string, page: PageUpload) => { saved.push(page) }, complete: async () => {} }
      const started = Date.now()
      const error = await captureJob(browser, api as never, single(`${base}hung`), undefined, undefined, { loadMs: 3_000 }).then(() => null, (e: Error) => e)
      const took = Date.now() - started
      assert.equal(error, null, `the capture succeeds, got ${error?.message}`)
      assert.deepEqual(saved.map((p) => p.title), ["Hung frame"], "the page is saved")
      assert.ok(took < 60_000, `without waiting on the frame for the page deadline: ${took} ms`)
    } finally {
      await closeRenderer()
      await browser.close()
    }
  })
})
