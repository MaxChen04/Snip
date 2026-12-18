import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import sharp from "sharp"
import { chromium } from "playwright"
import type { Job, PageUpload } from "../../web/shared/types"
import { captureJob, isFlat } from "../src/capture"
import { closeRenderer } from "../src/sheet"

// A long plain-text document (an RFC as .txt, ~160,000 px tall) is saved like any page: its top 16,000 px, marked cut off. The
// full-page screenshot of it used to never finish, so the page stalled and the capture failed after 90 s (ietf.org in SNIP-59).

const attempt = "a".repeat(32)
const LINE = "   This document defines the semantics of the protocol, its messages and the words it uses throughout.\n"

test("a very long plain-text page is captured, cut off at the shot's limit, in reasonable time", { timeout: 180_000 }, async (t) => {
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
    res.end(LINE.repeat(11_000))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
  try {
    const files = new Map<string, Buffer>()
    const pages: PageUpload[] = []
    const api = {
      control: async () => null,
      progress: async () => {},
      upload: async (key: string, body: Buffer | string) => (files.set(key, Buffer.isBuffer(body) ? body : Buffer.from(body)), key),
      addPage: async (_id: string, page: PageUpload) => { pages.push(page) },
      complete: async () => {},
    }
    const job = { id: "tall-text", url: `http://127.0.0.1:${(server.address() as { port: number }).port}/rfc.txt`, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: [] } as unknown as Job
    const started = Date.now()
    // A stall window shorter than the screenshot's own 30 s limit: a shot that hangs fails the page here.
    await captureJob(browser, api as never, job, undefined, undefined, { pageStallMs: 25_000 })
    assert.equal(pages.length, 1, "the page is saved")
    const [page] = pages
    assert.equal(page!.desktopHeight, 16_000)
    assert.ok(page!.warnings?.includes("truncated"), "it says the page was cut off")
    const shot = files.get(page!.desktopKey!)!
    assert.equal((await sharp(shot).metadata()).height, 16_000)
    const bottom = await sharp(shot).extract({ left: 0, top: 15_000, width: 1440, height: 1000 }).jpeg().toBuffer()
    assert.equal(await isFlat(bottom), false, "text is painted all the way down the shot")
    assert.ok(Date.now() - started < 120_000, `took ${Date.now() - started} ms`)
  } finally {
    await closeRenderer()
    await browser.close()
  }
})
