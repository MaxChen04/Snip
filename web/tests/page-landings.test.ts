import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import type { Page, PageUpload, Reference } from "../shared/types"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import { exportPlan } from "../src/lib/export-reference"
import { pageSummary } from "../shared/page-summary"
import { hasWarning, warningText } from "../src/lib/page-warnings"

// A page that is not the one asked for (it landed on a sign-in page, a bot check...) keeps that from the agent's upload to the
// page, MCP's summary, the export and the words on its tile; every other page reads exactly as before.

const upload = (ord: number, extra: Record<string, unknown> = {}) => ({
  url: `https://example.com/${ord}`, path: `/${ord}`, title: `Page ${ord}`, ord,
  desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null, mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
  snapshotKey: null, stylesKey: null, tokens: null, animations: [], ...extra,
}) as PageUpload

test("a page's landing round-trips, an unknown one is refused, and it is said only when there is one", async () => {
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

    assert.equal((await send(upload(0))).status, 200)
    assert.equal((await send(upload(1, { landing: "sign-in", finalUrl: "https://example.com/login" }))).status, 200)
    assert.equal((await send(upload(2, { landing: "bot-wall", warnings: ["blank"] }))).status, 200)
    assert.equal((await send(upload(3, { landing: "homepage" }))).status, 400)
    assert.equal((await send(upload(4, { landing: ["sign-in"] }))).status, 400)

    const { reference, pages } = await read<{ reference: Reference; pages: Page[] }>(`/api/references/${ref.id}`)
    assert.deepEqual(pages.map((p) => p.landing), [null, "sign-in", "bot-wall"])

    assert.deepEqual(Object.keys(pageSummary(pages[0]!)), ["id", "url", "path", "title", "warnings"], "an ordinary page reads as before")
    assert.equal(pageSummary(pages[1]!).landing, "sign-in")
    const exported = JSON.parse(JSON.stringify(exportPlan(reference, pages, []).metadata)) as { pages: { landing?: string }[] }
    assert.deepEqual(exported.pages.map((p) => p.landing ?? null), [null, "sign-in", "bot-wall"])

    assert.equal(hasWarning(pages[0]!), false)
    assert.equal(warningText(pages[0]!), "")
    assert.equal(warningText(pages[1]!), "The site showed a sign-in page instead of this page.")
    assert.equal(warningText(pages[2]!), "The site showed a bot check instead of this page. It looks blank: the site may not have loaded.")
  } finally {
    await mf.dispose()
  }
})

test("a landing page names neither the site nor its organisation, and the first real page still does", async () => {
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
    const names = () => database.prepare(`SELECT site_name, org_name FROM refs WHERE id = ?`).bind(ref.id).first<{ site_name: string | null; org_name: string | null }>()

    assert.equal((await send(upload(0, { landing: "sign-in", text: { body: "", siteName: "Auth Wall", orgName: "Auth Wall Inc" } }))).status, 200)
    assert.deepEqual(await names(), { site_name: null, org_name: null })
    assert.equal((await send(upload(1, { text: { body: "", siteName: "Example", orgName: "Example Corp" } }))).status, 200)
    assert.deepEqual(await names(), { site_name: "Example", org_name: "Example Corp" })
  } finally {
    await mf.dispose()
  }
})

test("a page the site sent to another website names where it was saved from, as a note rather than a fault", () => {
  assert.equal(warningText({ landing: "other-site", finalUrl: "https://www.rfc-editor.org/rfc/rfc9110.txt" }), "Saved from rfc-editor.org, where the site sent Snip.")
  assert.equal(warningText({ landing: "other-site", finalUrl: null }), "Saved from another website, where the site sent Snip.", "a page from before Snip kept where it ended")
})
