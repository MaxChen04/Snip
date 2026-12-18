import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { chromium } from "playwright"
import type { Job, JobComplete, PageUpload } from "../../web/shared/types"
import { BOT_CHECK, diagnoseCaptureError } from "../../web/shared/capture-errors"
import { captureJob } from "../src/capture"
import { closeRenderer } from "../src/sheet"

// A capture that ended on a sign-in page says so on the page it saves, the website is not named after it, and two links that
// both landed on the same sign-in page save it once. One that met a robot check where the page should be saves nothing and says why.

const attempt = "b".repeat(32)
const launch = () => chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
const prose = "Acme helps teams ship. ".repeat(120)

async function withSite(run: (base: string) => Promise<void>) {
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const server = http.createServer((req, res) => {
    const path = req.url!.split("?")[0]
    const send = (body: string) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`<!doctype html>${body}`) }
    if (path === "/app" || path === "/account") { res.writeHead(302, { location: `/login?next=${path}` }); return res.end() }
    if (path === "/login") return send(`<title>Sign in | Acme</title><meta property="og:site_name" content="Okta"><form><input name=email><input type=password name=pw><button>Sign in</button></form>`)
    if (path === "/sitemap.xml") { res.writeHead(200, { "content-type": "application/xml" }); return res.end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>http://${req.headers.host}/about</loc></url></urlset>`) }
    if (path === "/guarded") return send(`<title>Just a moment...</title><p>Performing security verification</p>`)
    // Le Monde's CAPTCHA page as Snip met it (SNIP-64): its visible parts.
    if (path === "/challenge") return send(`<title>Client Challenge</title><div style="width:290px;margin:80px auto;font:12px sans-serif"><p>Enter the characters seen in the image below:</p><div style="height:136px;background:#cde"></div><label>Answer<input></label><button>Submit</button></div>`)
    if (path === "/about") return send(`<title>About | Acme</title><h1>About</h1><p>${prose}</p>`)
    send(`<title>Acme: ship faster</title><h1>Acme</h1><nav><a href="/app">App</a> <a href="/account">Account</a> <a href="/about">About</a> <a href="/login">Log in</a></nav><p>${prose}</p>`)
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

async function capture(browser: import("playwright").Browser, url: string, mode: "single" | "crawl") {
  const saved = { pages: [] as PageUpload[], completed: null as JobComplete | null }
  const api = {
    control: async () => null,
    progress: async () => {},
    upload: async (key: string) => key,
    addPage: async (_id: string, page: PageUpload) => { saved.pages.push(page) },
    complete: async (_id: string, complete: JobComplete) => { saved.completed = complete },
  }
  await captureJob(browser, api as never, { id: "states", url, mode, maxPages: mode === "crawl" ? 6 : 1, attempt, resume: null, options: null, features: ["text"] } as unknown as Job)
  return saved
}

test("pages that landed on a sign-in page are labelled so, saved once, and name nothing; a robot check in place of the page fails it plainly", { timeout: 180_000 }, async () => {
  await withSite(async (base) => {
    const browser = await launch()
    try {
      const crawl = await capture(browser, `${base}/`, "crawl")
      const byPath = Object.fromEntries(crawl.pages.map((p) => [p.path, p.landing ?? null]))
      assert.equal(byPath["/"], null)
      assert.equal(byPath["/about"], null)
      const signIns = crawl.pages.filter((p) => p.landing === "sign-in")
      assert.equal(signIns.length, 1, `one sign-in page, not one per link that led there: ${JSON.stringify(byPath)}`)
      assert.ok(["/app", "/account"].includes(signIns[0]!.path))
      assert.ok(!crawl.pages.some((p) => p.path === "/login"), "the sign-in page is not saved again under its own address")
      assert.equal(crawl.completed?.title, "Acme: ship faster")

      assert.ok(signIns[0]!.text, "the page's text is still sent")
      assert.equal(signIns[0]!.text!.siteName, null, "a sign-in page declares no site name for the website (it said Okta)")

      const walled = await capture(browser, `${base}/app`, "single")
      assert.equal(walled.pages[0]!.landing, "sign-in")
      assert.equal(walled.completed?.title, null, "a website is not named \"Sign in | Acme\"")

      for (const [path, mode] of [["/guarded", "single"], ["/challenge", "single"], ["/challenge", "crawl"]] as const) {
        const error = await capture(browser, `${base}${path}`, mode).then((saved) => saved, (e: Error) => e)
        assert.ok(error instanceof Error, `${path} as a ${mode} capture saves no page: a robot check has nothing of the page to save`)
        assert.equal(error.message, BOT_CHECK)
        assert.equal(diagnoseCaptureError(error.message).summary, "The site asked Snip to prove it isn't a robot, so there was no page to save.")
        assert.equal(diagnoseCaptureError(error.message).retry, true, "a later try may not meet the check")
        // The site's sitemap lists other pages: a crawl that met a robot check at its start doesn't go on to them.
      }
    } finally {
      await closeRenderer()
      await browser.close()
    }
  })
})
