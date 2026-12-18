import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { chromium } from "playwright"
import type { Job } from "../../web/shared/types"
import { diagnoseCaptureError } from "../../web/shared/capture-errors"
import { captureJob } from "../src/capture"
import { closeRenderer } from "../src/sheet"

// An address that is a file starts a download in the browser, not a page. The capture fails saying what it is, in words the app
// explains without offering a Retry that could not help, and nothing is saved.

const attempt = "a".repeat(32)
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"

test("a PDF or other download fails as not a web page, with no Retry", { timeout: 120_000 }, async (t) => {
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const server = http.createServer((req, res) => {
    if (req.url === "/files/report.pdf") {
      res.writeHead(200, { "content-type": "application/pdf" })
      return res.end(PDF)
    }
    if (req.url === "/files/setup") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="setup.dmg"' })
      return res.end(Buffer.alloc(4096))
    }
    res.writeHead(200, { "content-type": "text/html" })
    res.end("<!doctype html><title>Home</title><h1>Home</h1>")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  t.after(() => {
    server.closeAllConnections()
    server.close()
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
  try {
    for (const [path, said, file] of [["files/report.pdf", /PDF file, not a web page/, "report.pdf"], ["files/setup", /downloads a file instead of opening a web page/, "setup.dmg"]] as const) {
      for (const mode of ["single", "crawl"] as const) {
        await t.test(`${mode}: ${path}`, async () => {
          const saved: string[] = []
          const api = { control: async () => null, progress: async () => {}, upload: async (key: string) => (saved.push(key), key), addPage: async () => { saved.push("page") }, complete: async () => { saved.push("complete") } }
          const job = { id: "download", url: `${base}${path}`, mode, maxPages: 3, attempt, resume: null, options: null, features: [] } as unknown as Job
          const error = await captureJob(browser, api as never, job).then(() => null, (e: Error) => e)
          assert.ok(error, "the capture fails")
          assert.match(error.message, said)
          assert.ok(!error.message.includes(file), "the server cannot inject a filename into the receipt")
          assert.deepEqual(saved, [], "nothing is saved")
          const d = diagnoseCaptureError(error.message)
          assert.equal(d.retry, false, "Retry can't make a file a page")
          assert.doesNotMatch(`${d.summary} ${d.fix}`, /page\.goto|Download is starting/)
        })
      }
    }
  } finally {
    await closeRenderer()
    await browser.close()
  }
})
