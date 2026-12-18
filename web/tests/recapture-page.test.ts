import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import type { JobComplete, PageUpload, PageWarning, Reference } from "../shared/types"
import { diagnoseCaptureError, PARTIAL_KEPT } from "../shared/capture-errors"

// Re-capture page (the inspector's button on a page marked incomplete or partial) saves that one page again into its own
// website: no second website, and the page keeps its place. A complete result replaces it; one cut short again is refused, and
// the earlier page stays with its warning while the website says plainly that this try couldn't finish.

const done: JobComplete = { title: null, description: null, favicon: null, coverKey: null, tokens: null }

function page(id: string, attempt: string, ord: number, path: string, extra: Partial<PageUpload> = {}): PageUpload {
  const dir = `refs/${id}/${attempt}/p${ord}/`
  return { url: `https://site.example${path}`, path, title: `Page ${path}`, ord,
    desktopKey: `${dir}desktop.jpg`, desktopThumbKey: `${dir}desktop-thumb.jpg`, desktopWidth: 100, desktopHeight: 100,
    mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: `${dir}page.html`, stylesKey: null, tokens: null, animations: [], ...extra }
}

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = (await mf.getD1Database("DB")) as unknown as D1Database
  await applyMigrations(database)
  const env = { DB: database, SESSION_SECRET: "test-secret", DEV_LOGIN: "max" } as unknown as Env
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  /** What the inspector's Re-capture page sends (item-inspector.tsx). */
  const recapturePage = async (url: string) => {
    const res = await app.request("http://localhost/api/references", { method: "POST", body: JSON.stringify({ url, mode: "single", allowDuplicate: true, options: null }), headers: { "content-type": "application/json" } }, env, ctx)
    assert.equal(res.status, 201)
    return (await res.json()) as Reference & { run: number; pageUrl: string }
  }
  const websites = async () => (await database.prepare("SELECT id FROM refs").all<{ id: string }>()).results.map((r) => r.id)
  const slow = async (id: string) => (await database.prepare("SELECT p.id, p.warnings_json, b.x, b.y FROM pages p LEFT JOIN board_items b ON b.item_id = p.reference_id AND b.page_path = p.path WHERE p.reference_id = ? AND p.path = '/slow'").bind(id).first<{ id: string; warnings_json: string | null; x: number; y: number }>())!
  /** A two-page website whose /slow page was cut short (marked partial) and is placed on a board. */
  const savedSite = async (warnings: PageWarning[]) => {
    const ref = await db.createReference(database, { url: "https://site.example", mode: "crawl", maxPages: 2 })
    const job = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 0, "/")))
    assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 1, "/slow", { partial: true, warnings, snapshotKey: null })))
    assert.ok(await db.completeJob(database, ref.id, job.lease, done))
    const board = await db.createCollection(database, "Board")
    await database.prepare("INSERT INTO board_items (collection_id, kind, item_id, page_path, x, y, updated_at) VALUES (?, 'page', ?, '/slow', 10, 20, ?)").bind(board, ref.id, new Date().toISOString()).run()
    return ref
  }
  return { mf, database, recapturePage, websites, slow, savedSite }
}

test("Re-capture page saves that one page into its own website, and a complete result replaces it in place, warning gone", async () => {
  const { mf, database, recapturePage, websites, slow, savedSite } = await setup()
  try {
    const ref = await savedSite(["partial"])
    const before = await slow(ref.id)
    const queued = await recapturePage("https://site.example/slow")
    assert.equal(queued.id, ref.id, "the page's own website runs it")
    assert.deepEqual(await websites(), [ref.id], "no second website")
    const job = (await db.claimJob(database))!
    assert.deepEqual([job.id, job.url, job.mode, job.maxPages], [ref.id, "https://site.example/slow", "single", 1], "only that page, no crawl")
    const id = await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 0, "/slow"))
    assert.equal(typeof id, "string")
    assert.ok(await db.completeJob(database, job.id, job.lease, done))
    assert.deepEqual(await slow(ref.id), { id, warnings_json: null, x: 10, y: 20 }, "replaced, its warning gone, its board place kept")
    assert.notEqual(id, before.id)
    const r = (await db.getReference(database, ref.id))!.reference
    assert.deepEqual([r.status, r.error, r.pageCount], ["ready", null, 2])
  } finally { await mf.dispose() }
})

test("Re-capture page cut short again keeps the earlier page with its warning, and says plainly it couldn't finish this time", async () => {
  const { mf, database, recapturePage, websites, slow, savedSite } = await setup()
  try {
    const ref = await savedSite(["partial"])
    const before = await slow(ref.id)
    await recapturePage("https://site.example/slow")
    const job = (await db.claimJob(database))!
    assert.equal(await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 0, "/slow", { partial: true, warnings: ["partial"], snapshotKey: null })), db.KEPT_EARLIER_PAGE)
    // The agent fails the one page it was asked for with PARTIAL_KEPT (capture.ts).
    assert.ok(await db.failJob(database, job.id, job.lease, PARTIAL_KEPT))
    assert.deepEqual(await slow(ref.id), before, "the earlier page stays, warning and board place included")
    assert.deepEqual(await websites(), [ref.id])
    const r = (await db.getReference(database, ref.id))!.reference
    assert.deepEqual([r.status, r.pageCount, r.runUrl], ["ready", 2, "https://site.example/slow"], "the website keeps its pages")
    assert.deepEqual(diagnoseCaptureError(r.error), {
      summary: "Snip couldn't finish this page this time.",
      fix: "The copy saved before is kept. Retry in a few minutes; slow pages can take a second try.",
      retry: true,
    })
  } finally { await mf.dispose() }
})

test("Re-capture page whose hero is blank again replaces the page and keeps the incomplete warning", async () => {
  const { mf, database, recapturePage, slow, savedSite } = await setup()
  try {
    const ref = await savedSite(["incomplete"])
    await recapturePage("https://site.example/slow")
    const job = (await db.claimJob(database))!
    const id = await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 0, "/slow", { warnings: ["incomplete"] }))
    assert.ok(await db.completeJob(database, job.id, job.lease, done))
    assert.deepEqual(await slow(ref.id), { id, warnings_json: JSON.stringify(["incomplete"]), x: 10, y: 20 })
  } finally { await mf.dispose() }
})
