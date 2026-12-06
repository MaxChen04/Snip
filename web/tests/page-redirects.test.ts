import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import type { Page, PageUpload, Paged, Reference } from "../shared/types"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import { exportPlan } from "../src/lib/export-reference"
import { pageSummary } from "../shared/page-summary"
import { cleanRedirects, recordedUrl } from "../shared/redirects"
import * as agentCopy from "../../capture/src/redirects"

// The capture agent reports where each page's load ended and the redirects on the way; the Worker keeps them, without
// query strings, and says them wherever a page is described.

const upload = (ord: number, extra: Record<string, unknown> = {}) => ({
  url: `https://example.com/${ord}`, path: `/${ord}`, title: `Page ${ord}`, ord,
  desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null, mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
  snapshotKey: null, stylesKey: null, tokens: null, animations: [], ...extra,
}) as PageUpload

test("a recorded URL keeps no query, fragment, credentials or path parameters, in the Worker and in the agent's copy alike", () => {
  const cases: [string, string | null][] = [
    ["https://example.com/login?next=%2Fapp&token=secret#x", "https://example.com/login"],
    ["https://user:pass@example.com/a", "https://example.com/a"],
    ["https://shop.example/login;jsessionid=ABC123DEF?x=1", "https://shop.example/login"],
    ["https://shop.example/a;v=1/b;sid=2", "https://shop.example/a/b"],
    ["http://example.com", "http://example.com/"],
    ["javascript:alert(1)", null],
    ["data:text/html,hi", null],
    ["not a url", null],
    [`https://example.com/${"a".repeat(3000)}`, null],
  ]
  for (const [input, expected] of cases) {
    assert.equal(recordedUrl(input), expected, input)
    assert.equal(agentCopy.recordedUrl(input), expected, `agent: ${input}`)
  }
  assert.equal(agentCopy.MAX_HOPS, 20)
})

test("redirects an agent reports are cleaned, never refused", () => {
  assert.deepEqual(cleanRedirects(undefined, undefined), { finalUrl: null, redirects: [] })
  assert.deepEqual(cleanRedirects("ftp://x", [{ url: "https://a.test/", status: 301 }]), { finalUrl: null, redirects: [] }, "no final URL, no hops")
  assert.deepEqual(
    cleanRedirects("https://a.test/login?state=1", [{ url: "https://a.test/app?x=1", status: 302 }, { url: "javascript:x", status: 302 }, { url: "https://a.test/b", status: 9 }, { url: "https://a.test/c", status: null }, null, "x"]),
    { finalUrl: "https://a.test/login", redirects: [{ url: "https://a.test/app", status: 302 }, { url: "https://a.test/c", status: null }] },
  )
  // A redirect that only changed the query (or other parts Snip drops) is no redirect once they are dropped.
  assert.deepEqual(cleanRedirects("https://a.test/x?lang=en", [{ url: "https://a.test/x", status: 302 }]), { finalUrl: "https://a.test/x", redirects: [] })
  assert.deepEqual(
    cleanRedirects("https://a.test/login", [{ url: "https://a.test/a?x", status: 302 }, { url: "https://a.test/a?y", status: 302 }, { url: "https://a.test/b", status: 301 }]),
    { finalUrl: "https://a.test/login", redirects: [{ url: "https://a.test/a", status: 302 }, { url: "https://a.test/b", status: 301 }] },
  )
  assert.deepEqual(agentCopy.realHops([{ url: "https://a.test/a", status: 302 }, { url: "https://a.test/a", status: 302 }], "https://a.test/a"), [], "the agent's copy agrees")
  const long = Array.from({ length: 30 }, (_, i) => ({ url: `https://a.test/${i}`, status: 302 }))
  assert.equal(cleanRedirects("https://a.test/", long).redirects.length, 20)
})

test("final URLs and redirect hops round-trip from the agent's upload to the page, the feed, MCP's summary and the export", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  try {
    const database = (await mf.getD1Database("DB")) as unknown as D1Database
    await applyMigrations(database)
    const env = { DB: database, SESSION_SECRET: "test-secret", DEV_LOGIN: "max", CAPTURE_TOKEN: "test-token" } as unknown as Env
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 9 })
    const job = (await db.claimJob(database))!
    const send = (body: unknown) => app.request(`https://snip.test/agent/jobs/${ref.id}/pages`, { method: "POST", body: JSON.stringify(body),
      headers: { authorization: "Bearer test-token", "content-type": "application/json", "x-snip-capture-protocol": "4", "x-snip-capture-lease": job.lease } }, env, ctx)
    const read = async <T>(path: string) => (await app.request(`http://localhost${path}`, {}, env, ctx)).json() as Promise<T>

    const hops = [{ url: "https://example.com/1", status: 302 }, { url: "https://app.example.com/", status: null }]
    // An older agent (nothing), a page that loaded where asked, one redirected to a sign-in page with a token in its query,
    // and one whose report is garbage, which still saves the page.
    assert.equal((await send(upload(0))).status, 200)
    assert.equal((await send(upload(1, { finalUrl: "https://example.com/1" }))).status, 200)
    assert.equal((await send(upload(2, { finalUrl: "https://app.example.com/login?next=/1&sid=abc", redirects: [{ url: "https://example.com/1?utm=1", status: 302 }, hops[1]] }))).status, 200)
    assert.equal((await send(upload(3, { finalUrl: 42, redirects: "nope" }))).status, 200)

    const { reference, pages } = await read<{ reference: Reference; pages: Page[] }>(`/api/references/${ref.id}`)
    assert.deepEqual(pages.map((p) => [p.finalUrl, p.redirects]), [
      [null, []],
      ["https://example.com/1", []],
      ["https://app.example.com/login", hops],
      [null, []],
    ])
    const feed = await read<Paged<Page>>(`/api/pages?sort=oldest`)
    assert.deepEqual(feed.items.sort((a, b) => a.ord - b.ord).map((p) => p.finalUrl), pages.map((p) => p.finalUrl), "the pages feed carries them too")
    const stored = await database.prepare("SELECT final_url, redirects_json FROM pages ORDER BY ord").all<{ final_url: string | null; redirects_json: string | null }>()
    assert.ok(stored.results.every((r) => !`${r.final_url}${r.redirects_json}`.includes("sid=") && !`${r.redirects_json}`.includes("utm=")), "no query string is stored")
    assert.equal(stored.results[1]!.redirects_json, null, "a page that went straight there stores no hops")

    // MCP and the export add the two fields only for a redirected page, so every other page reads exactly as before.
    assert.deepEqual(Object.keys(pageSummary(pages[1]!)), ["id", "url", "path", "title", "warnings"])
    assert.deepEqual(pageSummary(pages[2]!), { id: pages[2]!.id, url: "https://example.com/2", path: "/2", title: "Page 2", warnings: [], finalUrl: "https://app.example.com/login", redirects: hops })
    const exported = JSON.parse(JSON.stringify(exportPlan(reference, pages, []).metadata)) as { pages: { finalUrl?: string }[] }
    assert.deepEqual(exported.pages.map((p) => p.finalUrl ?? null), [null, null, "https://app.example.com/login", null])
  } finally {
    await mf.dispose()
  }
})
