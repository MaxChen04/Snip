import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import http from "node:http"
import http2 from "node:http2"
import https from "node:https"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import zlib from "node:zlib"
import { chromium } from "playwright"
import type { Job, PageUpload } from "../../web/shared/types"
import { JobGoneError } from "../src/api"
import { CAPTURE_ARGS, FULL_CAPTURE_IGNORED_ARGS } from "../src/browser"
import { captureJob } from "../src/capture"
import { createCaptureNetwork } from "../src/network-guard"
import {
  classifyDocumentResponse,
  createDocumentBodyBudget,
  createPopupGuard,
  MAX_DOCUMENT_BYTES,
  POPUP_SANDBOX_CSP,
  PopupGuardError,
  prepareFulfillHeaders,
} from "../src/popup-guard"
import { testBrowserArms } from "./browser-launcher"

const attempt = "a".repeat(32)
const previousAllow = process.env.ALLOW_PRIVATE_URLS
before(() => { process.env.ALLOW_PRIVATE_URLS = "true" })
after(() => {
  if (previousAllow === undefined) delete process.env.ALLOW_PRIVATE_URLS
  else process.env.ALLOW_PRIVATE_URLS = previousAllow
})

const html = (res: http.ServerResponse, body: string, headers: Record<string, string | string[]> = {}, status = 200) => {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers })
  res.end(`<!doctype html>${body}`)
}

async function withSite<T>(opener: string, fn: (base: string, popups: () => number) => Promise<T>, frameDelayMs = 300) {
  let popups = 0
  const server = http.createServer((req, res) => {
    const port = (server.address() as { port: number }).port
    const sendHtml = (body: string) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`<!doctype html>${body}`) }
    if (req.url === "/") return sendHtml(`<title>Popup page</title><body><h1>Popup page</h1><p>One screen of copy.</p><iframe src="http://localhost:${port}/frame"></iframe><script>${opener}</script></body>`)
    if (req.url === "/frame") return void setTimeout(() => sendHtml("<p>frame</p>"), frameDelayMs)
    if (req.url === "/hung") return sendHtml(`<title>Hung frame</title><body><h1>Hung frame</h1><img src="/pic.svg"><iframe src="http://localhost:${port}/never"></iframe></body>`)
    if (req.url === "/pic.svg") { res.writeHead(200, { "content-type": "image/svg+xml" }); return void res.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>') }
    if (req.url === "/never") return
    if (req.url === "/popup") { popups++; return sendHtml("<title>Popup</title><p>popup</p>") }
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

async function withAdversarialServers<T>(fn: (s: {
  mainPort: number
  otherPort: number
  mainOrigin: string
  otherOrigin: string
  setOrigins: (main: string, other: string) => void
  popupHits: { method: string; url: string }[]
  nestedHits: { method: string; url: string }[]
  sameFrameHits: { method: string; url: string }[]
  beacons: string[]
  reset: () => void
}) => Promise<T>) {
  const popupHits: { method: string; url: string }[] = []
  const nestedHits: { method: string; url: string }[] = []
  const sameFrameHits: { method: string; url: string }[] = []
  const beacons: string[] = []
  let mainOrigin = ""
  let otherOrigin = ""
  let cacheHits = 0
  let etagHits = 0

  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const u = new URL(req.url ?? "/", mainOrigin || "http://127.0.0.1")
    const p = u.pathname
    if (p.startsWith("/popup/")) {
      popupHits.push({ method: req.method ?? "GET", url: req.url ?? "" })
      if (p === "/popup/302-src") {
        res.writeHead(302, { location: `${otherOrigin}/popup/302-dest`, "cache-control": "no-store" })
        return res.end()
      }
      return html(res, `<title>Popup</title><script>fetch("/nested/from-popup")</script><p>popup ${p}</p>`)
    }
    if (p.startsWith("/nested/")) {
      nestedHits.push({ method: req.method ?? "GET", url: req.url ?? "" })
      return html(res, "<p>nested</p>")
    }
    if (p === "/same-frame-blob-loc") {
      sameFrameHits.push({ method: req.method ?? "GET", url: req.url ?? "" })
      return html(res, `<p>same-frame</p><script>window.open("${otherOrigin}/popup/from-blob-iframe"); fetch("${mainOrigin}/beacon?k=blob-ifr-nav")</script>`)
    }
    if (p === "/beacon") {
      beacons.push(u.searchParams.get("k") ?? "")
      res.writeHead(204, { "access-control-allow-origin": "*", "cache-control": "no-store" })
      return res.end()
    }
    if (p === "/echo-form") {
      let body = ""
      req.on("data", (c) => (body += c))
      req.on("end", () => html(res, `<title>FormEcho</title><pre id="echo">${req.method}:${body}</pre>`))
      return
    }
    if (p === "/child-frame") {
      return html(
        res,
        `<p>child</p><script>
          try { window.open("${otherOrigin}/popup/iframe-open?n=1") } catch {}
          setTimeout(() => {
            try { window.open("${otherOrigin}/popup/iframe-delayed?n=1") } catch {}
            const a = document.createElement("a"); a.href = "${otherOrigin}/popup/iframe-link"; a.target = "_blank"; document.body.append(a); a.click();
            fetch("${mainOrigin}/beacon?k=iframe-done");
          }, 150);
        </script>`,
        { "content-security-policy": "sandbox allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" },
      )
    }
    if (p === "/existing-csp") {
      return html(
        res,
        `<title>ExistingCSP</title><p id="ok">ok</p><script>window.open("${otherOrigin}/popup/existing-csp"); fetch("/beacon?k=existing-csp")</script>`,
        { "content-security-policy": "default-src 'self' 'unsafe-inline'; sandbox allow-same-origin allow-scripts allow-popups" },
      )
    }
    if (p === "/302-page") {
      res.writeHead(302, { location: "/page-after-302", "set-cookie": "redir=1; Path=/", "cache-control": "no-store" })
      return res.end()
    }
    if (p === "/page-after-302") {
      return html(res, `<title>After302</title><script>window.open("${otherOrigin}/popup/after-302"); fetch("/beacon?k=after302")</script>`)
    }
    if (p === "/cookies") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "set-cookie": ["a=1; Path=/", "b=2; Path=/; HttpOnly"],
      })
      return res.end(`<!doctype html><title>Cookies</title><script>localStorage.setItem("k","v"); window.open("${otherOrigin}/popup/cookies")</script>`)
    }
    if (p === "/cached") {
      cacheHits++
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600" })
      return res.end(`<!doctype html><title>Cached</title><script>window.__open=String(window.open("${otherOrigin}/popup/cached?h=${cacheHits}")); fetch("/beacon?k=cached-${cacheHits}")</script>`)
    }
    if (p === "/etag") {
      if (req.headers["if-none-match"] === '"v1"') {
        res.writeHead(304, { etag: '"v1"', "cache-control": "no-cache" })
        return res.end()
      }
      etagHits++
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", etag: '"v1"', "cache-control": "no-cache" })
      return res.end(`<!doctype html><title>Etag</title><script>window.__open=String(window.open("${otherOrigin}/popup/etag?h=${etagHits}")); fetch("/beacon?k=etag-${etagHits}")</script>`)
    }
    if (p === "/gzip") {
      const b = zlib.gzipSync(`<!doctype html><title>Gzip</title><p id="p">gzip-ok</p><script>window.__open=String(window.open("${otherOrigin}/popup/gzip"))</script>`)
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip", "content-length": String(b.length) })
      return res.end(b)
    }
    if (p === "/br") {
      const b = zlib.brotliCompressSync(`<!doctype html><title>Br</title><p id="p">br-ok</p><script>window.__open=String(window.open("${otherOrigin}/popup/br"))</script>`)
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "br", "content-length": String(b.length) })
      return res.end(b)
    }
    if (p === "/deflate") {
      const b = zlib.deflateSync(`<!doctype html><title>Deflate</title><p id="p">deflate-ok</p><script>window.__open=String(window.open("${otherOrigin}/popup/deflate"))</script>`)
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "deflate", "content-length": String(b.length) })
      return res.end(b)
    }
    if (p === "/zstd") {
      const b = zlib.zstdCompressSync(`<!doctype html><title>Zstd</title><p id="p">zstd-ok</p><script>window.__open=String(window.open("${otherOrigin}/popup/zstd"))</script>`)
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "zstd", "content-length": String(b.length) })
      return res.end(b)
    }
    if (p === "/latin1") {
      const b = Buffer.from(`<!doctype html><title>Latin1</title><p id="l">caf\xe9</p><script>window.__open=String(window.open("${otherOrigin}/popup/latin1"))</script>`, "latin1")
      res.writeHead(200, { "content-type": "text/html; charset=iso-8859-1", "content-length": String(b.length) })
      return res.end(b)
    }
    if (p === "/svg-doc") {
      res.writeHead(200, { "content-type": "image/svg+xml" })
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg"><script>try{window.__open=String(window.open("${otherOrigin}/popup/svg"))}catch(e){window.__open="err"}</script></svg>`)
    }
    if (p === "/empty") {
      res.writeHead(200, { "content-type": "text/html" })
      return res.end("")
    }
    if (p === "/err-404") {
      return html(res, `<title>404</title><script>window.__open=String(window.open("${otherOrigin}/popup/404"))</script>`, {}, 404)
    }
    if (p === "/attachment") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=file.bin" })
      return res.end(Buffer.from([1, 2, 3, 4]))
    }
    if (p === "/206") {
      res.writeHead(206, { "content-type": "text/html", "content-range": "bytes 0-3/10" })
      return res.end("<h1>")
    }
    if (p === "/exact-cap") {
      const size = Number(u.searchParams.get("bytes") ?? 0)
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      const prefix = "<!doctype html><p id=\"ok\">cap</p><!--"
      const suffix = "-->"
      const pad = Math.max(0, size - prefix.length - suffix.length)
      return res.end(prefix + "x".repeat(pad) + suffix)
    }
    if (p === "/bomb") {
      const b = zlib.gzipSync("<!doctype html>" + "a".repeat(2 * 1024 * 1024))
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip", "content-length": String(b.length) })
      return res.end(b)
    }
    if (p === "/endless") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      const iv = setInterval(() => {
        if (res.destroyed) return clearInterval(iv)
        res.write("x".repeat(65_536))
      }, 10)
      res.on("close", () => clearInterval(iv))
      return
    }
    if (p === "/matrix") {
      const nonce = u.searchParams.get("n") ?? "0"
      return html(res, `<title>Matrix</title>
        <a id="lnk" href="${otherOrigin}/popup/link-trusted?n=${nonce}" target="_blank">open</a>
        <a id="lnk-no" href="${otherOrigin}/popup/link-noopener?n=${nonce}" target="_blank" rel="noopener noreferrer">open2</a>
        <form id="fget" method="GET" action="${otherOrigin}/popup/form-get" target="_blank"><input name="q" value="${nonce}"></form>
        <form id="fpost" method="POST" action="${otherOrigin}/popup/form-post" target="_blank"><input name="q" value="${nonce}"></form>
        <form id="fformtarget" method="POST" action="/echo-form"><button id="fbtn" type="submit" formtarget="_blank" formaction="${otherOrigin}/popup/formtarget?n=${nonce}">go</button></form>
        <form id="fown" method="POST" action="/echo-form"><input name="x" value="ok"><button id="fownbtn" type="submit">own</button></form>
        <iframe id="cross" src="${otherOrigin}/child-frame"></iframe>
        <iframe id="srcdoc" srcdoc="<script>window.open('${otherOrigin}/popup/srcdoc?n=${nonce}'); fetch('${mainOrigin}/beacon?k=srcdoc')</script>"></iframe>
        <iframe id="blankifr" src="about:blank"></iframe>
        <script>
          window.open("${otherOrigin}/popup/parser-open?n=${nonce}");
          window.open("${otherOrigin}/popup/parser-noopener?n=${nonce}", "_blank", "noopener");
          window.open("${otherOrigin}/popup/parser-noreferrer?n=${nonce}", "_blank", "noreferrer");
          window.open("${otherOrigin}/popup/parser-named?n=${nonce}", "namedWin");
          const w = window.open("", "blankWin");
          if (w) w.document.write("<script>location.href='${otherOrigin}/popup/blank-write?n=${nonce}'</" + "script>");
          const w2 = window.open("about:blank");
          if (w2) w2.location.href = "${otherOrigin}/popup/blank-loc?n=${nonce}";
          window.open("${otherOrigin}/popup/302-src?n=${nonce}");
          const a = document.createElement("a"); a.href = "${otherOrigin}/popup/link-js?n=${nonce}"; a.target = "_blank"; document.body.append(a); a.click();
          const bPopup = new Blob(["<script>window.open('${otherOrigin}/popup/blob-open?n=${nonce}'); location.href='${otherOrigin}/popup/blob-loc?n=${nonce}'</" + "script>"], { type: "text/html" });
          window.open(URL.createObjectURL(bPopup));
          const bIfr = new Blob(["<script>window.open('${otherOrigin}/popup/blob-ifr-open?n=${nonce}'); location.href='${otherOrigin}/same-frame-blob-loc'</" + "script>"], { type: "text/html" });
          const ifr = document.createElement("iframe"); ifr.src = URL.createObjectURL(bIfr); document.body.append(ifr);
          document.getElementById("blankifr").contentDocument.write("<script>window.open('${otherOrigin}/popup/about-blank-ifr?n=${nonce}')</" + "script>");
          document.getElementById("fget").submit();
          document.getElementById("fpost").submit();
          setTimeout(() => { window.open("${otherOrigin}/popup/delayed?n=${nonce}"); fetch("${mainOrigin}/beacon?k=matrix-done"); }, 250);
        </script>`)
    }
    return html(res, "<title>Home</title><p>home</p>")
  }

  const s1 = http.createServer(handler)
  const s2 = http.createServer(handler)
  await Promise.all([
    new Promise<void>((r) => s1.listen(0, "127.0.0.1", r)),
    new Promise<void>((r) => s2.listen(0, "127.0.0.1", r)),
  ])
  const mainPort = (s1.address() as { port: number }).port
  const otherPort = (s2.address() as { port: number }).port
  mainOrigin = `http://127.0.0.1:${mainPort}`
  otherOrigin = `http://127.0.0.1:${otherPort}`
  try {
    return await fn({
      mainPort,
      otherPort,
      mainOrigin,
      otherOrigin,
      setOrigins: (m, o) => { mainOrigin = m; otherOrigin = o },
      popupHits,
      nestedHits,
      sameFrameHits,
      beacons,
      reset: () => { popupHits.length = 0; nestedHits.length = 0; sameFrameHits.length = 0; beacons.length = 0; cacheHits = 0; etagHits = 0 },
    })
  } finally {
    s1.closeAllConnections()
    s2.closeAllConnections()
    await Promise.all([new Promise<void>((r) => s1.close(() => r())), new Promise<void>((r) => s2.close(() => r()))])
  }
}

const single = (url: string) => ({ id: "popup", url, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: [] }) as unknown as Job

test("prepareFulfillHeaders and classifyDocumentResponse enforce strict header and status rules", () => {
  const prep = prepareFulfillHeaders([
    { name: "Content-Encoding", value: "gzip" },
    { name: "Content-Length", value: "12" },
    { name: "Transfer-Encoding", value: "chunked" },
    { name: "Connection", value: "keep-alive, x-hop" },
    { name: "X-Hop", value: "drop" },
    { name: "Set-Cookie", value: "a=1" },
    { name: "Set-Cookie", value: "b=2" },
    { name: "Content-Security-Policy", value: "default-src 'self'" },
  ])
  assert.equal(prep.ok, true)
  if (prep.ok) {
    assert.deepEqual(prep.headers, [
      { name: "Set-Cookie", value: "a=1" },
      { name: "Set-Cookie", value: "b=2" },
      { name: "Content-Security-Policy", value: "default-src 'self'" },
      { name: "Content-Security-Policy", value: POPUP_SANDBOX_CSP },
    ])
  }
  const bad = prepareFulfillHeaders([{ name: "Connection", value: "content-security-policy" }])
  assert.equal(bad.ok, false)

  assert.equal(classifyDocumentResponse({ request: { url: "https://example.com/" } as never, responseStatusCode: 304, responseHeaders: [] }).action, "fail")
  assert.equal(classifyDocumentResponse({ request: { url: "https://example.com/" } as never, responseStatusCode: 206, responseHeaders: [] }).action, "fail")
  assert.equal(classifyDocumentResponse({ request: { url: "https://example.com/" } as never, responseStatusCode: 302, responseHeaders: [{ name: "Location", value: "/next" }] }).action, "continue-request")
  assert.equal(classifyDocumentResponse({ request: { url: "https://example.com/" } as never, responseStatusCode: 302, responseHeaders: [] }).action, "fulfill")
  assert.equal(classifyDocumentResponse({ request: { url: "https://example.com/" } as never, responseStatusCode: 204, responseHeaders: [] }).action, "continue-request")
  assert.equal(classifyDocumentResponse({ request: { url: "https://example.com/" } as never, responseStatusCode: 200, responseHeaders: [{ name: "Content-Disposition", value: "attachment" }] }).action, "fulfill")
  for (const statusText of ["", "   ", "\t ", "OK\r\n", "OK\0", "OK\x01", "OK\x7f", "OK\u00e9"]) {
    const decision = classifyDocumentResponse({ request: { url: "https://example.com/" } as never, responseStatusCode: 200, responseStatusText: statusText, responseHeaders: [] })
    assert.equal(decision.action, "fulfill", `statusText=${JSON.stringify(statusText)}`)
    if (decision.action === "fulfill") assert.equal("responsePhrase" in decision, false, `must omit responsePhrase for ${JSON.stringify(statusText)}`)
  }
  const okDecision = classifyDocumentResponse({ request: { url: "https://example.com/" } as never, responseStatusCode: 200, responseStatusText: "OK", responseHeaders: [] })
  assert.equal(okDecision.action, "fulfill")
  if (okDecision.action === "fulfill") assert.equal(okDecision.responsePhrase, "OK")
})

test("a page that opens a popup while a cross-site iframe loads is captured promptly, and no popup is opened", { timeout: 120_000 }, async () => {
  for (const arm of testBrowserArms()) {
    for (const [name, opener] of [
      ["window.open", `window.open("/popup")`],
      ["a target=_blank link it clicks", `const a = document.createElement("a"); a.href = "/popup"; a.target = "_blank"; document.body.append(a); a.click()`],
    ] as const) {
      await withSite(opener, async (base, popups) => {
        const browser = await arm.launch()
        try {
          const saved: PageUpload[] = []
          const api = { control: async () => null, progress: async () => {}, upload: async (key: string) => key, addPage: async (_id: string, page: PageUpload) => { saved.push(page) }, complete: async () => {} }
          const started = Date.now()
          const error = await captureJob(browser, api as never, single(base), undefined, undefined, { browserPolicy: arm.policy }).then(() => null, (e: Error) => e)
          const took = Date.now() - started
          assert.equal(error, null, `${arm.label}/${name}: the capture succeeds, got ${error?.message}`)
          assert.deepEqual(saved.map((p) => p.title), ["Popup page"], `${arm.label}/${name}: the page is saved`)
          assert.ok(took < 30_000, `${arm.label}/${name}: took ${took} ms`)
          assert.equal(popups(), 0, `${arm.label}/${name}: no popup was opened`)
        } finally {
          await browser.close()
        }
      })
    }
  }
})

test("a page whose load never fires is captured with what has loaded once the load budget is spent, not failed", { timeout: 120_000 }, async () => {
  for (const arm of testBrowserArms()) {
    await withSite("", async (base) => {
      const browser = await arm.launch()
      try {
        const saved: PageUpload[] = []
        const api = { control: async () => null, progress: async () => {}, upload: async (key: string) => key, addPage: async (_id: string, page: PageUpload) => { saved.push(page) }, complete: async () => {} }
        const started = Date.now()
        const error = await captureJob(browser, api as never, single(`${base}hung`), undefined, undefined, { loadMs: 3_000, browserPolicy: arm.policy }).then(() => null, (e: Error) => e)
        const took = Date.now() - started
        assert.equal(error, null, `${arm.label}: the capture succeeds, got ${error?.message}`)
        assert.deepEqual(saved.map((p) => p.title), ["Hung frame"], `${arm.label}: the page is saved`)
        assert.ok(took < 60_000, `${arm.label}: took ${took} ms`)
      } finally {
        await browser.close()
      }
    })
  }
})

test("positive control: unguarded full Chromium hits popup and nested servers across the adversarial matrix", { timeout: 60_000 }, async () => {
  await withAdversarialServers(async (srv) => {
    const network = await createCaptureNetwork({
      resolve: async () => [{ address: "8.8.8.8", family: 4 }],
      connect: (_a, port) => connect({ host: "127.0.0.1", port }),
    })
    const main = `http://site-a.example:${srv.mainPort}`
    const other = `http://site-b.example:${srv.otherPort}`
    srv.setOrigins(main, other)
    const browser = await chromium.launch({ headless: true, channel: "chromium" })
    try {
      const ctx = await browser.newContext({ proxy: network.proxy, serviceWorkers: "block" })
      let extra = 0
      const page = await ctx.newPage()
      ctx.on("page", (p) => { if (p !== page) extra++ })
      await page.goto(`${main}/matrix?n=ctrl`, { waitUntil: "domcontentloaded" })
      await page.click("#lnk")
      await page.click("#lnk-no")
      await page.click("#fbtn")
      await page.waitForTimeout(500)
      assert.ok(extra > 0, `expected unguarded extra pages, got ${extra}`)
      assert.ok(srv.popupHits.length > 0, `expected unguarded popup hits, got ${srv.popupHits.length}`)
      assert.ok(srv.nestedHits.length > 0, `expected unguarded nested hits, got ${srv.nestedHits.length}`)
      await ctx.close()
    } finally {
      await browser.close()
      await network.close()
    }
  })
})

test("guarded popup matrix blocks all auxiliary popups on shell and full Chromium (even with --disable-popup-blocking left on)", { timeout: 120_000 }, async () => {
  const configs: { label: string; opts: Parameters<typeof chromium.launch>[0] }[] = [
    ...testBrowserArms().map((arm) => ({ label: `arm:${arm.label}`, opts: arm.policy.launchOptions })),
    // Prove the native document sandbox alone stops popups even when Playwright's default switch is left on.
    { label: "chromium-with-disable-popup-blocking", opts: { headless: true, channel: "chromium", args: CAPTURE_ARGS } },
  ]
  for (const cfg of configs) {
    await withAdversarialServers(async (srv) => {
      const network = await createCaptureNetwork({
        resolve: async () => [{ address: "8.8.8.8", family: 4 }],
        connect: (_a, port) => connect({ host: "127.0.0.1", port }),
      })
      const main = `http://site-a.example:${srv.mainPort}`
      const other = `http://site-b.example:${srv.otherPort}`
      srv.setOrigins(main, other)
      const browser = await chromium.launch(cfg.opts)
      try {
        const ctx = await browser.newContext({ proxy: network.proxy, serviceWorkers: "block" })
        const guard = createPopupGuard(ctx)
        const { page, release } = await guard.createOwnedPage()
        await page.goto(`${main}/matrix?n=${cfg.label}`, { waitUntil: "domcontentloaded" })
        await page.click("#lnk")
        await page.click("#lnk-no")
        await page.click("#fbtn")
        await page.waitForFunction(() => true)
        const deadline = Date.now() + 2_000
        while (Date.now() < deadline && new Set(srv.beacons).size < 4) await page.waitForTimeout(50)
        assert.deepEqual([...new Set(srv.beacons)].sort(), ["blob-ifr-nav", "iframe-done", "matrix-done", "srcdoc"], `${cfg.label}: all legitimate beacons fired`)
        assert.equal(guard.diagnostics.unexpectedPages, 0, `${cfg.label}: zero extra pages`)
        assert.equal(srv.popupHits.length, 0, `${cfg.label}: zero popup hits, got ${JSON.stringify(srv.popupHits)}`)
        assert.equal(srv.nestedHits.length, 0, `${cfg.label}: zero nested hits`)
        assert.equal(guard.fatalError, null, `${cfg.label}: no fatal guard error`)

        // Owned same-tab compatibility checks: encodings, raw bytes, cookies, cache, etag, CSP, 302, SVG, empty, 404, attachment, owned POST.
        await page.goto(`${main}/302-page`)
        assert.match(await page.evaluate(() => document.cookie), /redir=1/, `${cfg.label}: 302 Set-Cookie preserved`)
        await page.goto(`${main}/cookies`)
        assert.deepEqual(await page.evaluate(() => ({ c: document.cookie, ls: localStorage.getItem("k") })), { c: "redir=1; a=1", ls: "v" })
        assert.ok((await ctx.cookies()).some((c) => c.name === "b" && c.httpOnly), `${cfg.label}: HttpOnly cookie preserved`)
        await page.goto(`${main}/existing-csp`)
        assert.equal(await page.textContent("#ok"), "ok")
        for (const enc of ["gzip", "deflate"] as const) {
          await page.goto(`${main}/${enc}`)
          assert.equal(await page.textContent("#p"), `${enc}-ok`, `${cfg.label}: ${enc} decoded`)
          assert.equal(await page.evaluate(() => (window as unknown as { __open: string }).__open), "null", `${cfg.label}: ${enc} sandboxed`)
        }
        // Chromium only decodes br/zstd on potentially trustworthy origins (HTTPS or loopback); test directly without the public-only proxy.
        const loopbackCtx = await browser.newContext({ serviceWorkers: "block" })
        const loopbackGuard = createPopupGuard(loopbackCtx)
        const { page: lPage, release: lRelease } = await loopbackGuard.createOwnedPage()
        for (const enc of ["br", "zstd"] as const) {
          await lPage.goto(`${srv.mainOrigin}/${enc}`)
          assert.equal(await lPage.textContent("#p"), `${enc}-ok`, `${cfg.label}: ${enc} decoded`)
          assert.equal(await lPage.evaluate(() => (window as unknown as { __open: string }).__open), "null", `${cfg.label}: ${enc} sandboxed`)
        }
        await lPage.close()
        await lRelease()
        await loopbackGuard.close()
        await loopbackCtx.close()
        await page.goto(`${main}/latin1`)
        assert.equal(await page.textContent("#l"), "café", `${cfg.label}: iso-8859-1 raw bytes preserved`)
        await page.goto(`${main}/cached`)
        await page.goto(`${main}/home`)
        await page.goto(`${main}/cached`)
        assert.equal(await page.evaluate(() => (window as unknown as { __open: string }).__open), "null", `${cfg.label}: cached visit sandboxed`)
        await page.goto(`${main}/etag`)
        await page.goto(`${main}/home`)
        await page.goto(`${main}/etag`)
        assert.equal(await page.evaluate(() => (window as unknown as { __open: string }).__open), "null", `${cfg.label}: etag/304 visit sandboxed`)
        await page.goto(`${main}/svg-doc`)
        assert.ok(["null", "err"].includes(await page.evaluate(() => (window as unknown as { __open: string }).__open)), `${cfg.label}: SVG document sandboxed`)
        await page.goto(`${main}/empty`)
        assert.equal(await page.evaluate(() => document.body.innerHTML), "", `${cfg.label}: empty 200 ok`)
        const r404 = await page.goto(`${main}/err-404`)
        assert.equal(r404?.status(), 404)
        assert.equal(await page.evaluate(() => (window as unknown as { __open: string }).__open), "null")
        const dlPromise = page.waitForEvent("download")
        await page.goto(`${main}/attachment`).catch(() => {})
        assert.equal((await dlPromise).suggestedFilename(), "file.bin")
        await page.goto(`${main}/matrix?n=form`, { waitUntil: "domcontentloaded" })
        await Promise.all([page.waitForNavigation(), page.click("#fownbtn")])
        assert.equal(await page.textContent("#echo"), "POST:x=ok")
        assert.equal(srv.popupHits.length, 0, `${cfg.label}: still zero popup hits after compatibility suite`)
        await page.close()
        await release()
        await guard.close()
        await ctx.close()
      } finally {
        await browser.close()
        await network.close()
      }
    })
  }
})

test("popup guard enforces per-document cap, compression bomb abort, endless stream abort, job budget, 206 rejection, and cancellation", { timeout: 60_000 }, async () => {
  await withAdversarialServers(async (srv) => {
    const browser = await chromium.launch({ headless: true, args: CAPTURE_ARGS, ignoreDefaultArgs: FULL_CAPTURE_IGNORED_ARGS })
    try {
      // Exact cap boundary: <= limit ok, > limit fails closed.
      {
        const ctx = await browser.newContext({ serviceWorkers: "block" })
        const guard = createPopupGuard(ctx, { maxDocumentBytes: 1024 })
        const { page, release } = await guard.createOwnedPage()
        await page.goto(`${srv.mainOrigin}/exact-cap?bytes=1024`)
        assert.equal(await page.textContent("#ok"), "cap")
        assert.equal(guard.fatalError, null)
        await assert.rejects(page.goto(`${srv.mainOrigin}/exact-cap?bytes=1025`))
        assert.equal(guard.fatalError?.reason, "body-too-large")
        await release().catch(() => {})
        await guard.close()
        await ctx.close().catch(() => {})
      }
      // Compression bomb (small gzip > 1 MiB decoded).
      {
        const ctx = await browser.newContext({ serviceWorkers: "block" })
        const guard = createPopupGuard(ctx, { maxDocumentBytes: 256 * 1024 })
        const { page, release } = await guard.createOwnedPage()
        await assert.rejects(page.goto(`${srv.mainOrigin}/bomb`))
        assert.equal(guard.fatalError?.reason, "body-too-large")
        await release().catch(() => {})
        await guard.close()
        await ctx.close().catch(() => {})
      }
      // Endless streaming body aborts promptly.
      {
        const ctx = await browser.newContext({ serviceWorkers: "block" })
        const guard = createPopupGuard(ctx, { maxDocumentBytes: 512 * 1024, streamTimeoutMs: 2_000 })
        const { page, release } = await guard.createOwnedPage()
        const started = Date.now()
        await assert.rejects(page.goto(`${srv.mainOrigin}/endless`))
        assert.ok(Date.now() - started < 10_000)
        assert.ok(guard.fatalError?.reason === "body-too-large" || guard.fatalError?.reason === "stream-failed")
        await release().catch(() => {})
        await guard.close()
        await ctx.close().catch(() => {})
      }
      // Shared aggregate job budget across two concurrent pages.
      {
        const budget = createDocumentBodyBudget(1200)
        const c1 = await browser.newContext({ serviceWorkers: "block" })
        const c2 = await browser.newContext({ serviceWorkers: "block" })
        const g1 = createPopupGuard(c1, { bodyBudget: budget, maxDocumentBytes: 2048 })
        const g2 = createPopupGuard(c2, { bodyBudget: budget, maxDocumentBytes: 2048 })
        assert.equal(budget.reserve(800), true)
        const { page: p2 } = await g2.createOwnedPage()
        await assert.rejects(p2.goto(`${srv.mainOrigin}/exact-cap?bytes=800`))
        assert.equal(g2.fatalError?.reason, "job-body-budget-exceeded")
        budget.release(800)
        await g1.close()
        await g2.close()
        await c1.close().catch(() => {})
        await c2.close().catch(() => {})
      }
      // Bare 206 partial response fails closed.
      {
        const ctx = await browser.newContext({ serviceWorkers: "block" })
        const guard = createPopupGuard(ctx)
        const { page, release } = await guard.createOwnedPage()
        await assert.rejects(page.goto(`${srv.mainOrigin}/206`))
        assert.equal(guard.fatalError?.reason, "partial-response")
        await release().catch(() => {})
        await guard.close()
        await ctx.close().catch(() => {})
      }
      // Cancellation aborts in-flight stream without later fulfilling.
      {
        const ac = new AbortController()
        const ctx = await browser.newContext({ serviceWorkers: "block" })
        const guard = createPopupGuard(ctx, { signal: ac.signal })
        const { page, release } = await guard.createOwnedPage()
        ac.abort(new Error("cancelled"))
        await assert.rejects(page.goto(`${srv.mainOrigin}/home`, { timeout: 3_000 }))
        assert.equal(guard.diagnostics.fulfilledResponses, 0)
        await release().catch(() => {})
        await guard.close()
        await ctx.close().catch(() => {})
      }
      assert.ok(MAX_DOCUMENT_BYTES === 16 * 1024 * 1024)
    } finally {
      await browser.close()
    }
  })
})

test("ALLOW_PRIVATE_URLS loopback LNA caveat: same-origin succeeds and cross-port loopback iframe is blocked", { timeout: 60_000 }, async () => {
  await withAdversarialServers(async (srv) => {
    const browser = await chromium.launch({ headless: true, channel: "chromium", args: CAPTURE_ARGS, ignoreDefaultArgs: FULL_CAPTURE_IGNORED_ARGS })
    try {
      const ctx = await browser.newContext({ serviceWorkers: "block" })
      const guard = createPopupGuard(ctx)
      const { page, release } = await guard.createOwnedPage()
      const failed: string[] = []
      page.on("requestfailed", (r) => failed.push(`${r.url()}:${r.failure()?.errorText}`))
      await page.goto(`${srv.mainOrigin}/matrix?n=lna`, { waitUntil: "domcontentloaded" })
      await page.waitForTimeout(300)
      assert.equal(srv.popupHits.length, 0)
      assert.ok(failed.some((f) => f.includes("ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS")), `expected documented LNA failure, got ${JSON.stringify(failed)}`)
      // Same-origin owned navigation still works.
      await page.goto(`${srv.mainOrigin}/home`)
      assert.equal(await page.textContent("p"), "home")
      await page.close()
      await release()
      await guard.close()
      await ctx.close()
    } finally {
      await browser.close()
    }
  })
})

test("captureJob propagates PopupGuardError, bypasses partial recovery, suppresses uploads, and preserves JobGoneError precedence", { timeout: 90_000 }, async () => {
  await withAdversarialServers(async (srv) => {
    const browser = await chromium.launch({ headless: true, channel: "chromium", args: CAPTURE_ARGS, ignoreDefaultArgs: FULL_CAPTURE_IGNORED_ARGS })
    try {
      // Unexpected page on captureJob fails closed with zero uploads/addPage/complete even with partial enabled.
      let uploads = 0
      let pages = 0
      let completed = 0
      const api = {
        control: async () => null,
        progress: async () => {},
        upload: async (k: string) => { uploads++; return k },
        addPage: async () => { pages++ },
        complete: async () => { completed++ },
      }
      const job = { id: "guard-fail", url: `${srv.mainOrigin}/home`, mode: "single", maxPages: 1, attempt, resume: null, options: null, features: ["partial"] } as unknown as Job
      await assert.rejects(
        captureJob(browser, api as never, job, undefined, undefined, {
          popupGuard: true,
          popupGuardHooks: {
            onResponseEvent: async (ev, session) => {
              await session.send("Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" })
              throw new Error("injected response failure")
            },
          },
        }),
        (err: Error) => err instanceof PopupGuardError && err.reason === "continue-failed",
      )
      assert.equal(uploads, 0)
      assert.equal(pages, 0)
      assert.equal(completed, 0)

      // JobGoneError precedence when lease is lost during capture.
      const goneApi = {
        control: async () => { throw new JobGoneError("gone") },
        progress: async () => {},
        upload: async (k: string) => k,
        addPage: async () => {},
        complete: async () => {},
      }
      await assert.rejects(
        captureJob(browser, goneApi as never, job, undefined, undefined, { popupGuard: true, leaseCheckMs: 100 }),
        JobGoneError,
      )
    } finally {
      await browser.close()
    }
  })
})

test("HTTPS security-metadata differential check preserves secure context, cookies, CSP/XFO/COOP, and OOPIF sandbox inheritance", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "snip-tls-"))
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=site-a.example"], { stdio: "ignore" })
  const creds = { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }
  let mainOrigin = ""
  let otherOrigin = ""
  let popupHits = 0
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const u = new URL(req.url ?? "/", mainOrigin || "https://site-a.example")
    if (u.pathname === "/popup") { popupHits++; res.writeHead(200); return res.end("popup") }
    if (u.pathname === "/redir") {
      res.writeHead(302, {
        location: `${mainOrigin}/page`,
        "set-cookie": ["sec=1; Path=/; Secure; HttpOnly; SameSite=Lax", "vis=2; Path=/; Secure; SameSite=Lax"],
      })
      return res.end()
    }
    if (u.pathname === "/frame") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "sandbox allow-scripts allow-same-origin allow-popups",
      })
      return res.end(`<!doctype html><script>window.__frameOpen = String(window.open("${otherOrigin}/popup")); window.__frameOrigin = window.origin;</script><p>ok</p>`)
    }
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-frame-options": "SAMEORIGIN",
      "cross-origin-opener-policy": "same-origin",
      vary: "Accept-Encoding",
      "cache-control": "no-store",
    })
    res.end(`<!doctype html><title>HTTPS</title><iframe id="f" src="${otherOrigin}/frame"></iframe><script>window.__open = String(window.open("${otherOrigin}/popup"));</script>`)
  }
  const s1 = https.createServer(creds, handler)
  const s2 = https.createServer(creds, handler)
  await Promise.all([new Promise<void>((r) => s1.listen(0, "127.0.0.1", r)), new Promise<void>((r) => s2.listen(0, "127.0.0.1", r))])
  mainOrigin = `https://site-a.example:${(s1.address() as { port: number }).port}`
  otherOrigin = `https://site-b.example:${(s2.address() as { port: number }).port}`
  const network = await createCaptureNetwork({
    resolve: async () => [{ address: "8.8.8.8", family: 4 }],
    connect: (_a, port) => connect({ host: "127.0.0.1", port }),
  })
  const browser = await chromium.launch({ headless: true, channel: "chromium", args: [...CAPTURE_ARGS, "--ignore-certificate-errors"], ignoreDefaultArgs: FULL_CAPTURE_IGNORED_ARGS })
  try {
    const read = async (guarded: boolean) => {
      const ctx = await browser.newContext({ proxy: network.proxy, ignoreHTTPSErrors: true, serviceWorkers: "block" })
      const guard = guarded ? createPopupGuard(ctx) : null
      const page = guard ? (await guard.createOwnedPage()).page : await ctx.newPage()
      await page.goto(`${mainOrigin}/redir`, { waitUntil: "load" })
      const info = await page.evaluate(async () => ({
        secure: isSecureContext,
        subtle: Boolean(crypto?.subtle),
        origin: window.origin,
        cookie: document.cookie,
        open: (window as unknown as { __open: string }).__open,
      }))
      const frame = page.frames().find((f) => f.url().includes("site-b.example"))
      const frameInfo = frame ? await frame.evaluate(() => ({ open: (window as unknown as { __frameOpen: string }).__frameOpen, origin: (window as unknown as { __frameOrigin: string }).__frameOrigin })) : null
      const cookies = (await ctx.cookies()).map((c) => ({ name: c.name, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite })).sort((a, b) => a.name.localeCompare(b.name))
      await page.reload({ waitUntil: "load" })
      const afterReloadOpen = await page.evaluate(() => (window as unknown as { __open: string }).__open)
      await guard?.close()
      await ctx.close()
      return { info, frameInfo, cookies, afterReloadOpen }
    }
    const unguarded = await read(false)
    popupHits = 0
    const guarded = await read(true)
    assert.equal(guarded.info.secure, true)
    assert.equal(guarded.info.subtle, true)
    assert.equal(guarded.info.origin, unguarded.info.origin)
    assert.equal(guarded.info.cookie, unguarded.info.cookie)
    assert.deepEqual(guarded.cookies, unguarded.cookies)
    assert.equal(guarded.info.open, "null")
    assert.equal(guarded.frameInfo?.open, "null")
    assert.equal(guarded.afterReloadOpen, "null")
    assert.equal(popupHits, 0)
  } finally {
    await browser.close()
    await network.close()
    s1.closeAllConnections()
    s2.closeAllConnections()
    await Promise.all([new Promise<void>((r) => s1.close(() => r())), new Promise<void>((r) => s2.close(() => r()))])
    rmSync(dir, { recursive: true, force: true })
  }
})

test("HTTP/2 TLS documents with empty responseStatusText commit cleanly under popup guard and block popups", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "snip-h2-"))
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=h2.example"], { stdio: "ignore" })
  const creds = { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")), allowHTTP1: false }
  const sessions = new Set<http2.ServerHttp2Session>()
  const versions: string[] = []
  let popupHits = 0
  let origin = ""
  const server = http2.createSecureServer(creds, (req, res) => {
    versions.push(req.httpVersion)
    const path = new URL(req.url ?? "/", origin || "https://h2.example").pathname
    if (path === "/popup") {
      popupHits++
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end("<!doctype html><title>Popup</title><p>popup</p>")
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
    res.end(`<!doctype html><title>H2 Domain</title><script>window.__open = String(window.open("${origin}/popup"));</script><p>ok</p>`)
  })
  server.on("session", (s) => {
    sessions.add(s)
    s.on("close", () => sessions.delete(s))
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  origin = `https://h2.example:${(server.address() as { port: number }).port}`
  const network = await createCaptureNetwork({
    resolve: async () => [{ address: "8.8.8.8", family: 4 }],
    connect: (_a, port) => connect({ host: "127.0.0.1", port }),
  })
  try {
    for (const arm of testBrowserArms()) {
      versions.length = 0
      popupHits = 0
      const browser = await chromium.launch({
        headless: true,
        ...(arm.policy.launchOptions.channel ? { channel: arm.policy.launchOptions.channel } : {}),
        ...(arm.policy.launchOptions.executablePath ? { executablePath: arm.policy.launchOptions.executablePath } : {}),
        args: [...CAPTURE_ARGS, "--ignore-certificate-errors"],
        ignoreDefaultArgs: FULL_CAPTURE_IGNORED_ARGS,
      })
      try {
        const ctx = await browser.newContext({ proxy: network.proxy, ignoreHTTPSErrors: true, serviceWorkers: "block" })
        const extraPages: number[] = []
        const statusTexts: (string | undefined)[] = []
        ctx.on("page", () => extraPages.push(1))
        const guard = createPopupGuard(ctx, {
          onResponseEvent: (ev) => {
            statusTexts.push(ev.responseStatusText)
            return false
          },
        })
        const { page } = await guard.createOwnedPage()
        extraPages.length = 0
        await page.goto(`${origin}/`, { waitUntil: "load" })
        const result = await page.evaluate(() => ({ title: document.title, open: (window as unknown as { __open: string }).__open }))
        assert.deepEqual(result, { title: "H2 Domain", open: "null" }, arm.label)
        assert.ok(versions.includes("2.0"), `${arm.label}: expected HTTP/2.0 request, got ${JSON.stringify(versions)}`)
        assert.ok(statusTexts.includes(""), `${arm.label}: expected empty responseStatusText from HTTP/2, got ${JSON.stringify(statusTexts)}`)
        assert.equal(extraPages.length, 0, `${arm.label}: no extra pages`)
        assert.equal(popupHits, 0, `${arm.label}: no popup hits`)
        assert.equal(guard.fatalError, null, `${arm.label}: no fatal guard error`)
        await guard.close()
        await ctx.close()
      } finally {
        await browser.close()
      }
    }
  } finally {
    await network.close()
    for (const s of sessions) s.destroy()
    await new Promise<void>((r) => server.close(() => r()))
    rmSync(dir, { recursive: true, force: true })
  }
})

test("graceful stop signal does not abort in-flight document interception on guarded Chromium", { timeout: 60_000 }, async () => {
  const stop = new AbortController()
  let releasePage: (() => void) | null = null
  const server = http.createServer((req, res) => {
    if (req.url === "/slow") {
      // Trigger graceful stop while the document response is still paused/in flight.
      stop.abort()
      releasePage = () => html(res, "<title>Finished Page</title><body><h1>Finished</h1><p>Done.</p></body>")
      setTimeout(() => releasePage?.(), 150)
      return
    }
    html(res, "<title>Other</title><p>other</p>")
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const browser = await chromium.launch({ headless: true, channel: "chromium", args: CAPTURE_ARGS, ignoreDefaultArgs: FULL_CAPTURE_IGNORED_ARGS })
  try {
    const saved: PageUpload[] = []
    let pausedCount = 0
    const api = {
      control: async () => null,
      progress: async () => {},
      upload: async (key: string) => key,
      addPage: async (_id: string, page: PageUpload) => { saved.push(page) },
      complete: async () => {},
      pause: async () => true,
    }
    const job = {
      id: "graceful-stop",
      url: `http://127.0.0.1:${(server.address() as { port: number }).port}/slow`,
      mode: "crawl",
      maxPages: 2,
      attempt,
      lease: "l1",
      resume: null,
      options: null,
      features: [],
    } as unknown as Job
    await captureJob(browser, api as never, job, stop.signal, undefined, {
      popupGuard: true,
      popupGuardHooks: {
        onResponseEvent: () => {
          pausedCount++
          return false
        },
      },
    })
    assert.ok(pausedCount >= 1, "document interception ran")
    assert.deepEqual(saved.map((p) => p.title), ["Finished Page"], "active page finished loading and saved despite graceful stop")
  } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})

test("popup guard keeps armPage and reconcile private while preserving owned-page containment", { timeout: 60_000 }, async () => {
  let popupHits = 0
  const server = http.createServer((req, res) => {
    if (req.url === "/popup") {
      popupHits++
      return html(res, "<title>Popup</title><p>popup</p>")
    }
    html(res, `<title>Guarded</title><script>window.__open = String(window.open("/popup"));</script><p>ok</p>`)
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const browser = await chromium.launch({ headless: true, args: CAPTURE_ARGS, ignoreDefaultArgs: FULL_CAPTURE_IGNORED_ARGS })
  try {
    const ctx = await browser.newContext({ serviceWorkers: "block" })
    const guard = createPopupGuard(ctx)
    assert.equal("armPage" in guard, false)
    assert.equal("reconcile" in guard, false)
    assert.deepEqual(Object.keys(guard).sort(), ["assertHealthy", "bodyBudget", "close", "createOwnedPage", "diagnostics", "fatalError"])
    const { page, release } = await guard.createOwnedPage()
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`, { waitUntil: "load" })
    assert.equal(await page.evaluate(() => (window as unknown as { __open: string }).__open), "null")
    assert.equal(popupHits, 0)
    assert.equal(guard.fatalError, null)
    await page.close()
    await release()
    await guard.close()
    await ctx.close()
  } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})
