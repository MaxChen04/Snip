import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { chromium } from "playwright"
import type { Job, JobComplete, PageUpload } from "../../web/shared/types"
import { captureJob } from "../src/capture"
import { closeRenderer } from "../src/sheet"

// Each saved page says where its load ended and the redirects on the way (HTTP ones with their status, a script's with null),
// without query strings.

const attempt = "a".repeat(32)
const launch = () => chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
const html = (title: string, head = "") => `<!doctype html><title>${title}</title>${head}<body><h1>${title}</h1></body>`

async function withSite(run: (base: string) => Promise<void>) {
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const server = http.createServer((req, res) => {
    const path = req.url!.split("?")[0]
    const go = (status: number, location: string) => { res.writeHead(status, { location }); res.end() }
    if (path === "/app") return go(302, "/account?session=secret")
    if (path === "/pricing" && !req.url!.includes("lang=")) return go(302, "/pricing?lang=en")
    if (path === "/account") return go(301, "/login?next=%2Fapp")
    if (path === "/scripted") { res.writeHead(200, { "content-type": "text/html" }); return res.end(html("Moving", `<script>location.replace("/login?from=script")</script>`)) }
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html(path === "/login" ? "Sign in" : "Home"))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  try {
    await run(base)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  }
}

async function capture(browser: import("playwright").Browser, url: string) {
  const saved = { pages: [] as PageUpload[], completed: null as JobComplete | null }
  const api = {
    control: async () => null,
    progress: async () => {},
    upload: async (key: string) => key,
    addPage: async (_id: string, page: PageUpload) => { saved.pages.push(page) },
    complete: async (_id: string, complete: JobComplete) => { saved.completed = complete },
  }
  await captureJob(browser, api as never, { id: "redirects", url, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: [] } as unknown as Job)
  return saved.pages[0]!
}

test("a saved page reports its final URL and every redirect on the way, without query strings", { timeout: 120_000 }, async () => {
  await withSite(async (base) => {
    const browser = await launch()
    try {
      const straight = await capture(browser, `${base}/`)
      assert.equal(straight.finalUrl, `${base}/`)
      assert.equal(straight.redirects, undefined, "no hops, nothing sent")

      const relang = await capture(browser, `${base}/pricing`)
      assert.equal(relang.finalUrl, `${base}/pricing`)
      assert.equal(relang.redirects, undefined, "a redirect that only added a query is no redirect")

      const chained = await capture(browser, `${base}/app`)
      assert.equal(chained.url, `${base}/app`, "the page is still the URL that was asked for")
      assert.equal(chained.finalUrl, `${base}/login`)
      assert.deepEqual(chained.redirects, [{ url: `${base}/app`, status: 302 }, { url: `${base}/account`, status: 301 }])

      const scripted = await capture(browser, `${base}/scripted`)
      assert.equal(scripted.finalUrl, `${base}/login`)
      assert.deepEqual(scripted.redirects, [{ url: `${base}/scripted`, status: null }])
      assert.ok(!JSON.stringify([straight, chained, scripted].map((p) => [p.finalUrl, p.redirects])).match(/session|next=|from=/))
    } finally {
      await closeRenderer()
      await browser.close()
    }
  })
})
