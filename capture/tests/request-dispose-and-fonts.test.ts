import { test } from "node:test"
import assert from "node:assert/strict"
import type { BrowserContext, Page as PwPage } from "playwright"
import type { SnipApi } from "../src/api"
import type { SnapshotStats } from "../src/observer"
import { FONT_BUDGET_FOR_TEST, buildSnapshotForTest, sitemapUrlsForTest, storeIconForTest } from "../src/capture"

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)
const ICON_MAX_BYTES = 256 * 1024

interface FakeResponseOptions {
  ok?: boolean
  headers?: Record<string, string>
  text?: string | (() => Promise<string>)
  body?: Buffer | (() => Promise<Buffer>)
  dispose?: () => Promise<void> | void
}

function makeResponse(opts: FakeResponseOptions = {}) {
  let disposed = 0
  let bodyCalls = 0
  let textCalls = 0
  const res = {
    ok: () => opts.ok ?? true,
    headers: () => opts.headers ?? {},
    text: async () => {
      textCalls++
      if (typeof opts.text === "function") return opts.text()
      return opts.text ?? ""
    },
    body: async () => {
      bodyCalls++
      if (typeof opts.body === "function") return opts.body()
      return opts.body ?? Buffer.alloc(0)
    },
    dispose: async () => {
      disposed++
      if (opts.dispose) return opts.dispose()
    },
  }
  return {
    res,
    get disposed() { return disposed },
    get bodyCalls() { return bodyCalls },
    get textCalls() { return textCalls },
  }
}

function makeContext(handler: (url: string) => ReturnType<typeof makeResponse>["res"] | Promise<ReturnType<typeof makeResponse>["res"]>) {
  return {
    request: {
      get: async (url: string) => handler(url),
    },
  } as unknown as BrowserContext
}

function makeStats(): SnapshotStats {
  return { cssRequests: 0, cssFailed: 0, fontRequests: 0, fontInlined: 0, fontFailed: 0, fontBytes: 0, fontBudgetSkipped: 0 }
}

function makeSnapshotPage(snap: { html: string; sheets: { href: string; inline: string | null }[]; token: string }, url = "https://site.example/dir/page") {
  return {
    evaluate: async () => snap,
    isClosed: () => false,
    url: () => url,
  } as unknown as PwPage
}

test("sitemapUrls disposes responses on OK, non-OK, throwing reads, and tolerates dispose failures", async () => {
  const root = new URL("https://site.example/")

  const ok = makeResponse({ text: "<urlset><url><loc>https://site.example/a</loc></url><url><loc>https://site.example/s.xml</loc></url></urlset>" })
  assert.deepEqual(await sitemapUrlsForTest(makeContext(() => ok.res), root), ["https://site.example/a"])
  assert.equal(ok.disposed, 1)

  const badStatus = makeResponse({ ok: false, text: "<loc>https://site.example/never</loc>" })
  assert.deepEqual(await sitemapUrlsForTest(makeContext(() => badStatus.res), root), [])
  assert.equal(badStatus.textCalls, 0)
  assert.equal(badStatus.disposed, 1)

  const readThrows = makeResponse({ text: async () => { throw new Error("read boom") } })
  assert.deepEqual(await sitemapUrlsForTest(makeContext(() => readThrows.res), root), [])
  assert.equal(readThrows.disposed, 1)

  const disposeThrows = makeResponse({
    text: "<urlset><url><loc>https://site.example/b</loc></url></urlset>",
    dispose: () => { throw new Error("dispose boom") },
  })
  assert.deepEqual(await sitemapUrlsForTest(makeContext(() => disposeThrows.res), root), ["https://site.example/b"])
  assert.equal(disposeThrows.disposed, 1)
})

test("storeIcon disposes responses on OK, non-OK, oversized headers/body, throwing reads, and tolerates dispose failures", async () => {
  const uploaded: { key: string; bytes: Buffer; type: string }[] = []
  const api = {
    upload: async (key: string, bytes: Buffer, type: string) => {
      uploaded.push({ key, bytes, type })
      return key
    },
  } as unknown as SnipApi

  const ok = makeResponse({ body: ONE_PIXEL_PNG, headers: { "content-length": String(ONE_PIXEL_PNG.length) } })
  assert.equal(await storeIconForTest(makeContext(() => ok.res), api, "https://site.example/icon.png", "p"), "p/icon.png")
  assert.equal(ok.disposed, 1)
  assert.equal(uploaded.length, 1)

  const badStatus = makeResponse({ ok: false, body: ONE_PIXEL_PNG })
  assert.equal(await storeIconForTest(makeContext(() => badStatus.res), api, "https://site.example/icon.png", "p"), null)
  assert.equal(badStatus.bodyCalls, 0)
  assert.equal(badStatus.disposed, 1)

  const oversizedHeader = makeResponse({ headers: { "content-length": String(ICON_MAX_BYTES + 1) }, body: ONE_PIXEL_PNG })
  assert.equal(await storeIconForTest(makeContext(() => oversizedHeader.res), api, "https://site.example/icon.png", "p"), null)
  assert.equal(oversizedHeader.bodyCalls, 0)
  assert.equal(oversizedHeader.disposed, 1)

  const oversizedBody = makeResponse({ body: Buffer.concat([ONE_PIXEL_PNG, Buffer.alloc(ICON_MAX_BYTES)]) })
  assert.equal(await storeIconForTest(makeContext(() => oversizedBody.res), api, "https://site.example/icon.png", "p"), null)
  assert.equal(oversizedBody.bodyCalls, 1)
  assert.equal(oversizedBody.disposed, 1)

  const readThrows = makeResponse({ body: async () => { throw new Error("body boom") } })
  assert.equal(await storeIconForTest(makeContext(() => readThrows.res), api, "https://site.example/icon.png", "p"), null)
  assert.equal(readThrows.disposed, 1)

  const disposeRejects = makeResponse({
    body: ONE_PIXEL_PNG,
    dispose: async () => { throw new Error("dispose boom") },
  })
  assert.equal(await storeIconForTest(makeContext(() => disposeRejects.res), api, "https://site.example/icon.png", "p"), "p/icon.png")
  assert.equal(disposeRejects.disposed, 1)
  assert.equal(uploaded.length, 2)
})

test("buildSnapshot disposes CSS and font responses across OK, non-OK, oversized, and throwing exits", async () => {
  const token = "__SHEET__"
  const cssOk = makeResponse({ text: `@font-face{font-family:A;src:url("/ok.woff2") format("woff2")}` })
  const cssBad = makeResponse({ ok: false, text: "nope" })
  const cssThrow = makeResponse({ text: async () => { throw new Error("css boom") } })
  const cssDisposeThrow = makeResponse({
    text: `@font-face{font-family:B;src:url("/bad.woff2") format("woff2"),url("/big-hdr.woff2") format("woff2")}`,
    dispose: async () => { throw new Error("css dispose boom") },
  })
  const cssMap = new Map([
    ["https://site.example/ok.css", cssOk],
    ["https://site.example/bad.css", cssBad],
    ["https://site.example/throw.css", cssThrow],
    ["https://site.example/dispose.css", cssDisposeThrow],
  ])

  const fontOk = makeResponse({ body: Buffer.from("woff2-ok"), dispose: () => { throw new Error("font dispose boom") } })
  const fontBad = makeResponse({ ok: false, body: Buffer.from("nope") })
  const fontBigHeader = makeResponse({ headers: { "content-length": String(FONT_BUDGET_FOR_TEST + 1) }, body: Buffer.from("unused") })
  const fontBigBody = makeResponse({ body: Buffer.alloc(FONT_BUDGET_FOR_TEST + 1, 7) })
  const fontThrow = makeResponse({ body: async () => { throw new Error("font boom") } })
  const fontMap = new Map([
    ["https://site.example/ok.woff2", fontOk],
    ["https://site.example/bad.woff2", fontBad],
    ["https://site.example/big-hdr.woff2", fontBigHeader],
    ["https://site.example/big-body.woff2", fontBigBody],
    ["https://site.example/throw.woff2", fontThrow],
  ])

  const page = makeSnapshotPage({
    token,
    sheets: [
      { href: "https://site.example/ok.css", inline: null },
      { href: "https://site.example/bad.css", inline: null },
      { href: "https://site.example/throw.css", inline: null },
      { href: "https://site.example/dispose.css", inline: null },
    ],
    html:
      `<style data-rs-href="0">${token}0__</style>` +
      `<style data-rs-href="1">${token}1__</style>` +
      `<style data-rs-href="2">${token}2__</style>` +
      `<style data-rs-href="3">${token}3__</style>` +
      `<style>@font-face{font-family:C;src:url("/big-body.woff2") format("woff2")}</style>` +
      `<style>@font-face{font-family:D;src:url("/throw.woff2") format("woff2")}</style>`,
  })

  const stats = makeStats()
  const html = await buildSnapshotForTest(
    page,
    makeContext((url) => cssMap.get(url)!.res),
    makeContext((url) => fontMap.get(url)!.res),
    () => {},
    undefined,
    stats,
  )

  for (const r of [...cssMap.values(), ...fontMap.values()]) assert.equal(r.disposed, 1)
  assert.equal(cssBad.textCalls, 0)
  assert.equal(fontBad.bodyCalls, 0)
  assert.equal(fontBigHeader.bodyCalls, 0)
  assert.equal(fontBigBody.bodyCalls, 1)
  assert.match(html, /data:font\/woff2;base64,/)
  assert.match(html, /https:\/\/site\.example\/big-body\.woff2/)
  assert.equal(stats.cssRequests, 4)
  assert.equal(stats.cssFailed, 2)
  assert.equal(stats.fontRequests, 5)
  assert.equal(stats.fontInlined, 1)
  assert.equal(stats.fontFailed, 2)
  assert.equal(stats.fontBudgetSkipped, 2)
  assert.equal(stats.fontBytes, Buffer.from("woff2-ok").length)
})

test("buildSnapshot processes inline styles sequentially, deduplicates fonts, and enforces remaining FONT_BUDGET before admission", async () => {
  const events: string[] = []
  const bodyA = Buffer.alloc(2_500_000, 1)
  const bodyB = Buffer.alloc(2_000_000, 2)
  const bodyC = Buffer.alloc(1_000_000, 3)
  let releaseFirst!: () => void
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
  const responses: Record<string, ReturnType<typeof makeResponse>> = {}
  const counts: Record<string, number> = {}
  let ticks = 0

  const sidecar = makeContext(async (url) => {
    counts[url] = (counts[url] ?? 0) + 1
    events.push(`start:${url}`)
    if (url.endsWith("/a.woff2")) {
      await firstGate
      events.push(`end:${url}`)
      return (responses[url] = makeResponse({ body: bodyA })).res
    }
    if (url.endsWith("/b.woff2")) {
      events.push(`end:${url}`)
      return (responses[url] = makeResponse({ body: bodyB })).res
    }
    if (url.endsWith("/c.woff2")) {
      events.push(`end:${url}`)
      return (responses[url] = makeResponse({ body: bodyC })).res
    }
    throw new Error(`unexpected font request: ${url}`)
  })

  const dataUrl = "data:font/woff2;base64,QUJD"
  const page = makeSnapshotPage({
    token: "__S__",
    sheets: [],
    html:
      `<style>@font-face{font-family:A;src:url("../a.woff2") format("woff2"),url("../a.woff") format("woff")}</style>` +
      `<style>@font-face{font-family:A2;src:url("../a.woff2") format("woff2")}</style>` +
      `<style>@font-face{font-family:B;src:url("../b.woff2") format("woff2")}</style>` +
      `<style>@font-face{font-family:C;src:url("../c.woff2") format("woff2")}</style>` +
      `<style>@font-face{font-family:Inline;src:url("${dataUrl}") format("woff2")}</style>`,
  })

  const stats = makeStats()
  const promise = buildSnapshotForTest(page, makeContext(() => makeResponse().res), sidecar, () => { ticks++ }, undefined, stats)
  // Yield long enough that a concurrent replaceAsync would have fired the later style requests already.
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.deepEqual(events, ["start:https://site.example/a.woff2"])
  releaseFirst()
  const html = await promise

  assert.deepEqual(events, [
    "start:https://site.example/a.woff2",
    "end:https://site.example/a.woff2",
    "start:https://site.example/b.woff2",
    "end:https://site.example/b.woff2",
    "start:https://site.example/c.woff2",
    "end:https://site.example/c.woff2",
  ])
  assert.equal(counts["https://site.example/a.woff2"], 1, "duplicate font URL downloaded once")
  assert.equal(counts["https://site.example/a.woff"], undefined, "WOFF2 preference preserved")
  assert.equal(stats.fontRequests, 3)
  assert.equal(stats.fontInlined, 2)
  assert.equal(stats.fontBudgetSkipped, 1)
  assert.equal(stats.fontBytes, bodyA.length + bodyC.length)
  assert.ok(stats.fontBytes <= FONT_BUDGET_FOR_TEST)
  assert.ok(ticks >= 4, "heartbeat ticks emitted for serialize and answered font requests")
  assert.match(html, new RegExp(`url\\("${dataUrl}"\\)`), "existing data URL preserved")
  assert.match(html, /url\("https:\/\/site\.example\/b\.woff2"\)/, "oversized font left absolutized and remote")
  assert.equal((html.match(/data:font\/woff2;base64,/g) ?? []).length, 4, "A inlined twice, C once, original data URL once")
  for (const r of Object.values(responses)) assert.equal(r.disposed, 1)
})
