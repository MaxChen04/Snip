import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { chromium } from "playwright"
import type { Job, PageUpload } from "../../web/shared/types"
import { captureJob } from "../src/capture"
import { closeRenderer } from "../src/sheet"

// A page that keeps its content in a panel that scrolls, not in the document (docs.stripe.com, SNIP-64), saves only its first
// screen: the page says so. A page that scrolls itself and has small scroll areas (code, a sidebar, a chat pane) does not.

const attempt = "c".repeat(32)
const prose = (n: number) => "<p>Payments, billing and more, explained step by step for every integration.</p>".repeat(n)
const PAGES: Record<string, string> = {
  // The document fits the window; its main pane holds three times what shows.
  "/panel": `<style>html,body{margin:0;height:100%;overflow:hidden}header{height:112px;background:#eee}main{position:absolute;top:112px;bottom:0;left:0;right:0;overflow-y:auto}</style>
    <title>Docs</title><header>Docs</header><main>${prose(90)}</main>`,
  // Scrolls itself, with a sidebar, a code block and a chat pane that scroll on their own.
  "/scrolls": `<style>body{margin:0}aside{position:fixed;top:0;left:0;width:280px;height:100vh;overflow-y:auto}article{margin-left:300px}
    pre{height:300px;overflow:auto}#chat{position:fixed;right:20px;bottom:20px;width:360px;height:480px;overflow-y:auto}</style>
    <title>Guide</title><aside>${prose(80)}</aside><article>${prose(60)}<pre>${"const x = 1\n".repeat(80)}</pre>${prose(60)}</article><div id=chat>${prose(40)}</div>`,
  // The body scrolls instead of the document.
  "/body": `<style>html{height:100%;overflow:hidden}body{margin:0;height:100%;overflow-y:auto}</style><title>Body</title>${prose(90)}`,
  // A window-high page whose only scroll area is a small chat pane.
  "/chat": `<style>html,body{margin:0;height:100%;overflow:hidden}#chat{position:absolute;right:20px;bottom:20px;width:360px;height:300px;overflow-y:auto}</style>
    <title>App</title><h1>App</h1><div id=chat>${prose(40)}</div>`,
  // A dialog left open over a page locked in place (body fixed) scrolls on its own.
  "/dialog": `<style>body{margin:0;position:fixed;top:0;left:0;right:0;height:100%}[role=dialog]{position:fixed;inset:10%;overflow-y:auto;background:#fff}</style>
    <title>Offer</title>${prose(10)}<div role=dialog>${prose(90)}</div>`,
  // Fits the window, nothing more to show.
  "/short": `<style>html,body{margin:0;height:100%;overflow:hidden}main{height:100%;overflow-y:auto}</style><title>Short</title><main>${prose(3)}</main>`,
}

async function withSite(run: (base: string) => Promise<void>) {
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" })
    res.end(`<!doctype html>${PAGES[req.url!.split("?")[0]!] ?? ""}`)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  }
}

test("a page that scrolls inside a panel is saved with a warning; pages that scroll themselves or fit are not, and an older Worker gets none", { timeout: 240_000 }, async () => {
  await withSite(async (base) => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
    try {
      const warnings = async (path: string, features: string[] = ["panel"]) => {
        const saved: PageUpload[] = []
        const api = { control: async () => null, progress: async () => {}, complete: async () => {}, upload: async (key: string) => key, addPage: async (_id: string, page: PageUpload) => { saved.push(page) } }
        await captureJob(browser, api as never, { id: "panel", url: `${base}${path}`, mode: "single", maxPages: 1, attempt, resume: null, options: null, features } as unknown as Job)
        assert.equal(saved.length, 1)
        return saved[0]!.warnings ?? []
      }
      assert.deepEqual(await warnings("/panel"), ["panel"])
      assert.deepEqual(await warnings("/scrolls"), [], "a sidebar, code block and chat pane on a page that scrolls")
      assert.deepEqual(await warnings("/short"), [], "a pane with nothing more to show")
      assert.deepEqual(await warnings("/body"), ["panel"], "the body as the panel")
      assert.deepEqual(await warnings("/chat"), [], "a small chat pane on a page that fits the window")
      assert.deepEqual(await warnings("/dialog"), [], "a dialog left open over a locked page")
      assert.deepEqual(await warnings("/panel", []), [], "a Worker that doesn't show the warning isn't sent it")
    } finally {
      await closeRenderer()
      await browser.close()
    }
  })
})
