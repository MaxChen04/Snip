import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import type { CrawlState, JobComplete, PageAssetUpload, PageUpload } from "../shared/types"
import { ABANDONED, STOPPED_EMPTY } from "../shared/capture-errors"

// The rule: a recapture never costs what the website already has. Until a new page is saved, the page it replaces, its files,
// assets, recordings, board placements, collections, positions, notes and saved-image back-links stay exactly as they were.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")
const done: JobComplete = { title: null, description: null, favicon: null, coverKey: null, tokens: null }

function sitePage(id: string, attempt: string, ord: number, path: string, extra: Partial<PageUpload> = {}): PageUpload {
  const dir = `refs/${id}/${attempt}/p${ord}/`
  return { url: `https://site.example${path}`, path, title: `Page ${path}`, ord,
    desktopKey: `${dir}desktop.jpg`, desktopThumbKey: `${dir}desktop-thumb.jpg`, desktopWidth: 100, desktopHeight: 100,
    mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: `${dir}page.html`, stylesKey: null, tokens: null,
    animations: [{ kind: "scroll", label: "Scroll", selector: null, viewport: "desktop", gifKey: `${dir}scroll.webm`, width: 100, height: 100, sheetKey: null, meta: null }],
    state: { version: 1, queue: [], visited: Array.from({ length: ord + 1 }, (_, n) => `https://site.example/${n}`), captured: ord + 1, failures: 0, navLinksQueued: true, hoverSeen: [], meta: null, tokens: null } satisfies CrawlState,
    ...extra }
}

const assetOf = (attempt: string, id: string, name: string): PageAssetUpload => ({
  sha256: name.padEnd(64, "0"), key: `refs/${id}/${attempt}/assets/${name}.png`, thumbKey: null, mime: "image/png", bytes: 10, thumbBytes: 0,
  width: 10, height: 10, role: "image", source: "img", url: `https://site.example/${name}.png`, alt: null, section: null, rect: null, visible: true, uses: 1,
})

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = await mf.getD1Database("DB") as unknown as D1Database
  const files = await mf.getR2Bucket("FILES") as unknown as R2Bucket
  await applyMigrations(database)
  const putPage = async (p: PageUpload, assets: PageAssetUpload[]) => {
    for (const key of [p.desktopKey, p.desktopThumbKey, p.snapshotKey, ...p.animations.map((a) => a.gifKey), ...assets.map((a) => a.key)]) await files.put(key!, key!)
  }
  /** Saves a two-page website, with an asset on its home page only (the other page met a full library), on a board, in a collection, placed and noted. */
  async function savedSite() {
    const ref = await db.createReference(database, { url: "https://site.example", mode: "crawl", maxPages: 2, notes: "keep me" })
    const job = (await db.claimJob(database))!
    const home = sitePage(ref.id, job.attempt, 0, "/")
    const about = sitePage(ref.id, job.attempt, 1, "/about")
    const homeAssets = [assetOf(job.attempt, ref.id, "a")]
    await putPage(home, homeAssets)
    await putPage(about, [])
    const favicon = `refs/${ref.id}/${job.attempt}/favicon.png`
    await files.put(favicon, "icon")
    assert.ok(await db.addPage(database, ref.id, job.lease, home, { list: homeAssets, status: "collected" }))
    assert.ok(await db.addPage(database, ref.id, job.lease, about, { list: [], status: "limit" }))
    assert.ok(await db.completeJob(database, ref.id, job.lease, { ...done, favicon, coverKey: home.desktopThumbKey, tokens: { colors: [{ value: "#123456", count: 1 }], fonts: [], fontSizes: [], spacing: [], radii: [], shadows: [], transitions: [], keyframes: [], cssVariables: {} } }))
    const board = await db.createCollection(database, "Board")
    const pages = (await db.getReference(database, ref.id))!.pages
    await db.setPageCollection(database, board, pages.map((p) => p.id), true)
    const ts = new Date().toISOString()
    for (const p of pages) {
      await database.prepare("INSERT INTO board_items (collection_id, kind, item_id, page_path, x, y, updated_at) VALUES (?, 'page', ?, ?, 10, 20, ?)").bind(board, ref.id, p.path, ts).run()
      await database.prepare("INSERT INTO library_positions (kind, id, x, y) VALUES ('page', ?, 1, 2)").bind(p.id).run()
    }
    const assetId = (await database.prepare("SELECT id FROM page_assets WHERE reference_id = ?").bind(ref.id).first<{ id: string }>())!.id
    await database.prepare("INSERT INTO images (id, title, file_key, thumb_key, width, height, mime, created_at, source_json) VALUES ('img1', 'Saved', 'uploads/img1/f.png', 'uploads/img1/t.png', 1, 1, 'image/png', ?, ?)")
      .bind(ts, JSON.stringify({ assetId, pageId: pages[0]!.id, referenceId: ref.id, section: null, url: "https://site.example/a.png" })).run()
    return { ref, job, board }
  }
  /** Everything a person has of a website: its rows, what points at them, and its stored files. */
  async function library(id: string) {
    const rows = async (sql: string) => (await database.prepare(sql).bind(id).all()).results
    return {
      ref: (await database.prepare("SELECT status, error, notes, page_count, animation_count, cover_key, favicon, tokens_json, title FROM refs WHERE id = ?").bind(id).first()),
      pages: await rows("SELECT id, path, ord, desktop_key, snapshot_key, assets_status, asset_count FROM pages WHERE reference_id = ? ORDER BY path"),
      recordings: await rows("SELECT id, page_id, gif_key FROM animations WHERE reference_id = ? ORDER BY id"),
      assets: await rows("SELECT id, page_id, file_key FROM page_assets WHERE reference_id = ? ORDER BY id"),
      collections: await rows("SELECT collection_id, page_path FROM page_collections WHERE reference_id = ? ORDER BY page_path"),
      board: await rows("SELECT collection_id, page_path, x, y FROM board_items WHERE item_id = ? ORDER BY page_path"),
      positions: await rows("SELECT p.id, p.x, p.y FROM library_positions p JOIN pages g ON g.id = p.id WHERE g.reference_id = ? ORDER BY p.id"),
      backLinks: await rows("SELECT i.id FROM images i JOIN page_assets a ON a.id = json_extract(i.source_json, '$.assetId') JOIN pages p ON p.id = json_extract(i.source_json, '$.pageId') WHERE p.reference_id = ?"),
      files: (await files.list({ prefix: `refs/${id}/` })).objects.map((o) => o.key).sort(),
    }
  }
  /** Runs every pending file sweep now. */
  const sweep = async () => {
    await database.prepare("UPDATE capture_cleanup SET next_attempt = NULL").run()
    await db.cleanupRetiredFiles(database, files)
  }
  const run = async (id: string) => (await database.prepare("SELECT capture_run FROM refs WHERE id = ?").bind(id).first<{ capture_run: number }>())!.capture_run
  const makeStale = (id: string) => database.prepare("UPDATE refs SET claimed_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").bind(id).run()
  return { mf, database, files, putPage, savedSite, library, sweep, run, makeStale }
}

test("cancelling a recapture before any page lands leaves the website exactly as it was, files included", async () => {
  const t = await setup()
  try {
    const { ref } = await t.savedSite()
    const before = await t.library(ref.id)
    assert.equal(await db.requeueReference(t.database, ref.id), true)
    // Queued: nothing is gone yet.
    assert.deepEqual({ ...(await t.library(ref.id)), ref: null }, { ...before, ref: null })
    assert.equal((await db.getReference(t.database, ref.id))!.pages.length, 2)
    // Claimed, a file of the new attempt uploaded but no page saved, then cancelled.
    const job = (await db.claimJob(t.database))!
    assert.equal(job.resume, null)
    await t.files.put(`refs/${ref.id}/${job.attempt}/p0/desktop.jpg`, "unfinished")
    assert.ok(await db.cancelReference(t.database, ref.id, await t.run(ref.id)))
    await t.sweep()
    assert.deepEqual(await t.library(ref.id), before)
  } finally { await t.mf.dispose() }
})

test("a recapture that fails, is stopped, or whose agent dies for good leaves the website as it was", async () => {
  const t = await setup()
  try {
    const { ref } = await t.savedSite()
    const before = await t.library(ref.id)
    const same = async (status: string, error: string | null) => {
      await t.sweep()
      const now = await t.library(ref.id)
      assert.deepEqual({ ...now, ref: { ...now.ref, error: null } }, before)
      assert.equal(now.ref!.status, status)
      assert.equal(now.ref!.error, error)
    }
    // The agent reports a failure.
    await db.requeueReference(t.database, ref.id)
    let job = (await db.claimJob(t.database))!
    assert.ok(await db.failJob(t.database, ref.id, job.lease, "net::ERR_NAME_NOT_RESOLVED"))
    await same("ready", "net::ERR_NAME_NOT_RESOLVED")
    // Stop while queued.
    await db.requeueReference(t.database, ref.id)
    assert.ok(await db.requestStop(t.database, ref.id))
    await same("ready", null)
    // Stop while running: the agent winds down before its first page.
    await db.requeueReference(t.database, ref.id)
    job = (await db.claimJob(t.database))!
    await db.requestStop(t.database, ref.id)
    await t.makeStale(ref.id)
    await db.requestStop(t.database, ref.id)
    await same("ready", null)
    // An agent that keeps dying before it saves a page is given up on.
    await db.requeueReference(t.database, ref.id)
    for (let i = 0; i < 4; i++) {
      if (!(await db.claimJob(t.database))) break
      await t.makeStale(ref.id)
    }
    await db.sweepAbandoned(t.database)
    await same("ready", ABANDONED)
    // The agent quits mid-capture and keeps quitting: each hand-back goes to the queue, and the last gives up.
    await db.requeueReference(t.database, ref.id)
    for (let i = 0; i < 4; i++) {
      job = (await db.claimJob(t.database))!
      if (!job) break
      await db.pauseJob(t.database, ref.id, job.lease, { version: 1, queue: [], visited: [], captured: 0, failures: 0, navLinksQueued: false, hoverSeen: [], meta: null, tokens: null }, true)
    }
    await same("ready", ABANDONED)
  } finally { await t.mf.dispose() }
})

test("a partly done recapture replaces only the pages it saved again, keeps the rest, and retires replaced files only after", async () => {
  const t = await setup()
  try {
    const { ref, job: first, board } = await t.savedSite()
    const before = await t.library(ref.id)
    const oldHome = before.pages.find((p) => p.path === "/")!
    const oldAbout = before.pages.find((p) => p.path === "/about")!
    await db.requeueReference(t.database, ref.id)
    const job = (await db.claimJob(t.database))!
    assert.notEqual(job.attempt, first.attempt)
    // The new home page is uploaded; the old one is still there until it is saved.
    const home = sitePage(ref.id, job.attempt, 0, "/")
    const assets = [assetOf(job.attempt, ref.id, "b")]
    await t.putPage(home, assets)
    await t.sweep()
    assert.deepEqual((await t.library(ref.id)).pages, before.pages)
    assert.ok(await db.addPage(t.database, ref.id, job.lease, home, { list: assets, status: "collected" }))
    // Quit after the first page: the capture goes back to the queue and resumes in its attempt, from its own pages only.
    assert.equal(await db.pauseJob(t.database, ref.id, job.lease, home.state!, true), "paused")
    const resumed = (await db.claimJob(t.database))!
    assert.equal(resumed.attempt, job.attempt)
    assert.equal(resumed.resume?.captured, 1)
    assert.ok(await db.cancelReference(t.database, ref.id, await t.run(ref.id)))
    await t.sweep()
    const after = await t.library(ref.id)
    assert.equal(after.ref!.status, "ready")
    assert.deepEqual(after.pages.map((p) => p.path), ["/", "/about"])
    assert.notEqual(after.pages[0]!.id, oldHome.id, "the home page is the new one")
    assert.deepEqual(after.pages[1], oldAbout, "the page not saved again is kept as it was")
    assert.equal(after.ref!.page_count, 2)
    assert.equal(after.ref!.notes, "keep me")
    assert.equal(after.ref!.cover_key, home.desktopThumbKey, "a cover that was the replaced page's thumbnail follows the new page")
    assert.equal(after.ref!.favicon, before.ref!.favicon, "the icon stays until a capture saves another")
    assert.deepEqual(after.collections, before.collections)
    assert.deepEqual(after.board, before.board)
    assert.deepEqual(after.recordings.filter((r) => r.page_id === oldAbout.id), before.recordings.filter((r) => r.page_id === oldAbout.id))
    // Files: the replaced home page's are gone, the kept page's, the icon and the new page's stay.
    const oldDir = `refs/${ref.id}/${first.attempt}/`
    assert.deepEqual(after.files.filter((k) => k.startsWith(oldDir)), [`${oldDir}favicon.png`, `${oldDir}p1/desktop-thumb.jpg`, `${oldDir}p1/desktop.jpg`, `${oldDir}p1/page.html`, `${oldDir}p1/scroll.webm`])
    assert.ok(after.files.includes(home.desktopKey!) && after.files.includes(assets[0]!.key!))
    assert.equal((await db.listPages(t.database, { collectionId: board })).items.length, 2)
    // The replaced page's text, search entries, recordings and assets went with it.
    for (const table of ["page_text", "animations", "page_assets", "search_vectors"]) {
      const orphans = await t.database.prepare(`SELECT count(*) AS n FROM ${table} WHERE page_id NOT IN (SELECT id FROM pages)`).first<{ n: number }>()
      assert.equal(orphans!.n, 0, table)
    }
  } finally { await t.mf.dispose() }
})

test("a page saved again with or without a trailing slash replaces the old one and keeps its boards and collections", async () => {
  const t = await setup()
  try {
    const { ref, board } = await t.savedSite()
    await db.requeueReference(t.database, ref.id)
    const job = (await db.claimJob(t.database))!
    const about = sitePage(ref.id, job.attempt, 1, "/about/")
    await t.putPage(about, [])
    assert.ok(await db.addPage(t.database, ref.id, job.lease, about))
    const after = await t.library(ref.id)
    assert.deepEqual(after.pages.map((p) => p.path), ["/", "/about/"])
    assert.deepEqual(after.collections.map((c) => c.page_path), ["/", "/about/"])
    assert.deepEqual(after.board.map((b) => [b.page_path, b.x, b.y]), [["/", 10, 20], ["/about/", 10, 20]])
    assert.equal((await db.listPages(t.database, { collectionId: board })).items.length, 2)
  } finally { await t.mf.dispose() }
})

test("pages whose rows came from a library copy keep their files: what a page owns is read from its stored keys", async () => {
  const t = await setup()
  try {
    // A pull or a move copies rows as they are; nothing but the stored keys says which attempt a page belongs to.
    const { ref } = await t.savedSite()
    const before = await t.library(ref.id)
    await db.requeueReference(t.database, ref.id)
    const job = (await db.claimJob(t.database))!
    assert.ok(await db.failJob(t.database, ref.id, job.lease, "boom"))
    await t.sweep()
    assert.deepEqual((await t.library(ref.id)).files, before.files)
  } finally { await t.mf.dispose() }
})

test("a finished recapture swaps every page it saved, keeps one it could not reach, and sweeps the old icon and files", async () => {
  const t = await setup()
  try {
    const { ref, job: first } = await t.savedSite()
    await db.requeueReference(t.database, ref.id)
    const job = (await db.claimJob(t.database))!
    const home = sitePage(ref.id, job.attempt, 0, "/")
    await t.putPage(home, [])
    assert.ok(await db.addPage(t.database, ref.id, job.lease, home))
    const favicon = `refs/${ref.id}/${job.attempt}/favicon.png`
    await t.files.put(favicon, "icon")
    assert.ok(await db.completeJob(t.database, ref.id, job.lease, { ...done, favicon, coverKey: home.desktopThumbKey }))
    await t.sweep()
    const after = await t.library(ref.id)
    assert.equal(after.ref!.status, "ready")
    assert.equal(after.ref!.favicon, favicon)
    assert.ok(after.ref!.tokens_json, "tokens stay when the capture sent none")
    assert.deepEqual(after.pages.map((p) => p.path), ["/", "/about"])
    const oldDir = `refs/${ref.id}/${first.attempt}/`
    assert.deepEqual(after.files.filter((k) => k.startsWith(oldDir)), [`${oldDir}p1/desktop-thumb.jpg`, `${oldDir}p1/desktop.jpg`, `${oldDir}p1/page.html`, `${oldDir}p1/scroll.webm`])
    // A second recapture that saves /about too leaves nothing of the first attempt.
    await db.requeueReference(t.database, ref.id)
    const next = (await db.claimJob(t.database))!
    const about = sitePage(ref.id, next.attempt, 1, "/about")
    await t.putPage(about, [])
    assert.ok(await db.addPage(t.database, ref.id, next.lease, about))
    assert.ok(await db.completeJob(t.database, ref.id, next.lease, done))
    await t.sweep()
    assert.deepEqual((await t.library(ref.id)).files.filter((k) => k.startsWith(oldDir)), [])
  } finally { await t.mf.dispose() }
})

test("a recapture made to fetch assets a full library left out is not refused them because an earlier page was", async () => {
  const t = await setup()
  try {
    const { ref } = await t.savedSite()
    await db.requeueReference(t.database, ref.id)
    const job = (await db.claimJob(t.database))!
    const about = sitePage(ref.id, job.attempt, 1, "/about")
    await t.putPage(about, [])
    const env = { DB: t.database, FILES: t.files, CAPTURE_TOKEN: "test-token" } as unknown as Env
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
    const headers = { authorization: "Bearer test-token", "x-snip-capture-protocol": "4", "x-snip-capture-lease": job.lease }
    const sha = createHash("sha256").update(PNG).digest("hex")
    const asset = { ...assetOf(job.attempt, ref.id, "c"), sha256: sha, key: `refs/${ref.id}/${job.attempt}/assets/${sha}.png`, bytes: PNG.length, width: 1, height: 1 }
    const put = await app.request(`https://snip.test/agent/files/${asset.key}`, { method: "PUT", body: PNG, headers: { ...headers, "content-type": "image/png" } }, env, ctx)
    assert.equal(put.status, 200)
    const res = await app.request(`https://snip.test/agent/jobs/${ref.id}/pages`, { method: "POST", body: JSON.stringify({ ...about, assets: [asset], assetsStatus: "collected" }),
      headers: { ...headers, "content-type": "application/json" } }, env, ctx)
    assert.equal(res.status, 200)
    const page = (await t.library(ref.id)).pages.find((p) => p.path === "/about")!
    assert.equal(page.assets_status, "collected")
    assert.equal(page.asset_count, 1)
  } finally { await t.mf.dispose() }
})

test("a website saved before attempts keeps its files through a recapture until each page is saved again", async () => {
  const t = await setup()
  try {
    const ref = await db.createReference(t.database, { url: "https://site.example", mode: "single" })
    const legacy = `refs/${ref.id}/p0/desktop.jpg`
    await t.files.put(legacy, "legacy")
    const ts = new Date().toISOString()
    await t.database.prepare("INSERT INTO pages (id, reference_id, url, path, ord, desktop_key, desktop_thumb_key, created_at) VALUES ('legacy', ?, 'https://site.example/', '/', 0, ?, ?, ?)").bind(ref.id, legacy, legacy, ts).run()
    await t.database.prepare("UPDATE refs SET status = 'ready', page_count = 1, cover_key = ? WHERE id = ?").bind(legacy, ref.id).run()
    await db.requeueReference(t.database, ref.id)
    let job = (await db.claimJob(t.database))!
    assert.ok(await db.failJob(t.database, ref.id, job.lease, "boom"))
    await t.sweep()
    assert.ok(await t.files.head(legacy))
    assert.equal((await t.library(ref.id)).pages.length, 1)
    await db.requeueReference(t.database, ref.id)
    job = (await db.claimJob(t.database))!
    const home = sitePage(ref.id, job.attempt, 0, "/")
    await t.putPage(home, [])
    assert.ok(await db.addPage(t.database, ref.id, job.lease, home))
    assert.ok(await db.completeJob(t.database, ref.id, job.lease, { ...done, coverKey: home.desktopThumbKey }))
    await t.sweep()
    assert.equal(await t.files.head(legacy), null)
    assert.ok(await t.files.head(home.desktopKey!))
  } finally { await t.mf.dispose() }
})

test("a stopped capture reads as stopped, not finished, and a recapture counts the pages it kept from before", async () => {
  const t = await setup()
  try {
    const { ref } = await t.savedSite()
    const read = async () => (await db.getReference(t.database, ref.id))!.reference
    assert.deepEqual([(await read()).stopped, (await read()).keptPages], [false, 0], "a finished first capture")
    // The agent winds down on Stop after saving the home page again: it completes, and the run reads stopped.
    await db.requeueReference(t.database, ref.id)
    let job = (await db.claimJob(t.database))!
    assert.equal((await read()).keptPages, 2, "every page is from before until one is saved again")
    const home = sitePage(ref.id, job.attempt, 0, "/")
    await t.putPage(home, [])
    assert.ok(await db.addPage(t.database, ref.id, job.lease, home))
    assert.ok(await db.requestStop(t.database, ref.id))
    assert.ok(await db.completeJob(t.database, ref.id, job.lease, done))
    let r = await read()
    assert.deepEqual([r.status, r.stopped, r.cancelled, r.pageCount, r.keptPages, r.error], ["ready", true, false, 2, 1, null])
    assert.match((await db.getCaptureStatus(t.database, r)).advice, /^Stopped before it finished, after 2 pages, which were kept/)
    // Stopped before it saved anything: the agent reports STOPPED_EMPTY, and the website ends stopped with what it had, not failed.
    await db.requeueReference(t.database, ref.id)
    job = (await db.claimJob(t.database))!
    assert.equal((await read()).stopped, false, "a new run is not stopped")
    assert.ok(await db.requestStop(t.database, ref.id))
    assert.ok(await db.failJob(t.database, ref.id, job.lease, STOPPED_EMPTY))
    r = await read()
    assert.deepEqual([r.status, r.stopped, r.pageCount, r.keptPages, r.error], ["ready", true, 2, 2, null])
    // A queued recapture stopped from the app, and a cancelled one, read stopped too.
    await db.requeueReference(t.database, ref.id)
    assert.ok(await db.requestStop(t.database, ref.id))
    assert.equal((await read()).stopped, true)
    await db.requeueReference(t.database, ref.id)
    assert.ok(await db.cancelReference(t.database, ref.id, await t.run(ref.id)))
    r = await read()
    assert.deepEqual([r.stopped, r.cancelled], [true, true])
    // A capture that finishes is not stopped.
    await db.requeueReference(t.database, ref.id)
    job = (await db.claimJob(t.database))!
    for (const [ord, path] of [[0, "/"], [1, "/about"]] as const) {
      const p = sitePage(ref.id, job.attempt, ord, path)
      await t.putPage(p, [])
      assert.ok(await db.addPage(t.database, ref.id, job.lease, p))
    }
    assert.ok(await db.completeJob(t.database, ref.id, job.lease, done))
    r = await read()
    assert.deepEqual([r.stopped, r.keptPages], [false, 0])
  } finally { await t.mf.dispose() }
})

test("an agent's stopped-empty error counts as a stop only when a stop was asked for, and a first capture keeps nothing from before", async () => {
  const t = await setup()
  try {
    const ref = await db.createReference(t.database, { url: "https://site.example", mode: "crawl", maxPages: 2 })
    let job = (await db.claimJob(t.database))!
    const read = async () => (await db.getReference(t.database, ref.id))!.reference
    // A first capture's restart without a checkpoint starts a new attempt; its earlier pages are not "from before".
    const home = sitePage(ref.id, job.attempt, 0, "/")
    await t.putPage(home, [])
    assert.ok(await db.addPage(t.database, ref.id, job.lease, home))
    await t.database.prepare("UPDATE refs SET capture_attempt = 'restarted' WHERE id = ?").bind(ref.id).run()
    assert.equal((await read()).keptPages, 0)
    assert.ok(await db.completeJob(t.database, ref.id, job.lease, done))
    // On a recapture nobody stopped, STOPPED_EMPTY is a failure that keeps the pages, not a quiet stop.
    await db.requeueReference(t.database, ref.id)
    job = (await db.claimJob(t.database))!
    assert.ok(await db.failJob(t.database, ref.id, job.lease, STOPPED_EMPTY))
    const r = await read()
    assert.deepEqual([r.status, r.stopped, r.error, r.pageCount], ["ready", false, STOPPED_EMPTY, 1])
  } finally { await t.mf.dispose() }
})

test("files are kept for whichever website's rows use them: a page merged into another website keeps its files under its old prefix", async () => {
  const t = await setup()
  try {
    const { ref, job } = await t.savedSite()
    // A file no column names (a section clip) is kept with its page's folder.
    await t.files.put(`refs/${ref.id}/${job.attempt}/p1/section-0-live.webm`, "clip")
    const before = await t.library(ref.id)
    const other = await db.createReference(t.database, { url: "https://site.example/merged", mode: "single" })
    const favicon = `refs/${ref.id}/${job.attempt}/favicon.png`
    // A merge moves the rows and leaves the files where they are.
    await t.database.batch(["pages", "animations", "page_assets"].map((table) =>
      t.database.prepare(`UPDATE ${table} SET reference_id = ?2 WHERE reference_id = ?1`).bind(ref.id, other.id)))
    await t.database.prepare("UPDATE refs SET favicon = ?2, cover_key = ?3 WHERE id = ?1").bind(other.id, favicon, before.ref!.cover_key).run()
    await t.database.prepare("INSERT INTO capture_cleanup (prefix) VALUES (?)").bind(`refs/${ref.id}/${job.attempt}/`).run()
    await t.sweep()
    assert.deepEqual((await t.library(ref.id)).files, before.files)
    await db.deleteReference(t.database, ref.id)
    await t.sweep()
    assert.deepEqual((await t.files.list({ prefix: `refs/${ref.id}/` })).objects.map((o) => o.key).sort(), before.files)
    assert.equal((await t.database.prepare("SELECT count(*) AS n FROM capture_cleanup").first<{ n: number }>())!.n, 0)
    // Once the merged website lets go of them, the next sweep of that prefix removes them.
    await t.database.prepare("DELETE FROM refs WHERE id = ?").bind(other.id).run()
    await t.database.prepare("INSERT INTO capture_cleanup (prefix) VALUES (?)").bind(`refs/${ref.id}/`).run()
    await t.sweep()
    assert.deepEqual((await t.files.list({ prefix: `refs/${ref.id}/` })).objects, [])
  } finally { await t.mf.dispose() }
})

test("a partial page never replaces a page an earlier capture saved at its path, and a new path saves it as usual", async () => {
  const t = await setup()
  try {
    const { ref } = await t.savedSite()
    const before = await t.library(ref.id)
    await db.requeueReference(t.database, ref.id)
    const job = (await db.claimJob(t.database))!
    const partialHome = sitePage(ref.id, job.attempt, 0, "/", { partial: true, snapshotKey: null })
    await t.putPage(partialHome, [])
    assert.equal(await db.addPage(t.database, ref.id, job.lease, partialHome), db.KEPT_EARLIER_PAGE)
    await t.sweep()
    const after = await t.library(ref.id)
    assert.deepEqual({ ...after, ref: null, files: after.files.filter((k) => !k.includes(job.attempt)) }, { ...before, ref: null }, "the earlier page, its recordings, assets, placements and files all stay")
    assert.deepEqual({ count: after.ref!.page_count, cover: after.ref!.cover_key }, { count: before.ref!.page_count, cover: before.ref!.cover_key })
    assert.equal((await t.database.prepare("SELECT count(*) AS n FROM capture_cleanup").first<{ n: number }>())!.n, 0, "nothing is scheduled for cleanup")

    const slashed = sitePage(ref.id, job.attempt, 3, "/about/", { partial: true, snapshotKey: null })
    await t.putPage(slashed, [])
    assert.equal(await db.addPage(t.database, ref.id, job.lease, slashed), db.KEPT_EARLIER_PAGE, "a trailing slash is the same path")
    assert.equal(await db.addPage(t.database, ref.id, "another-lease", slashed), null, "a lost lease is gone, not kept")

    const partialNew = sitePage(ref.id, job.attempt, 2, "/new", { partial: true, snapshotKey: null })
    await t.putPage(partialNew, [])
    const id = await db.addPage(t.database, ref.id, job.lease, partialNew)
    assert.equal(typeof id, "string", "a path saved for the first time takes the partial page")
    assert.ok((await t.library(ref.id)).pages.some((p) => p.path === "/new"))
    const again = sitePage(ref.id, job.attempt, 4, "/new", { partial: true, snapshotKey: null })
    await t.putPage(again, [])
    assert.equal(typeof await db.addPage(t.database, ref.id, job.lease, again), "string", "a page this capture saved itself is not one to keep")
  } finally { await t.mf.dispose() }
})

test("the Worker advertises partial pages and answers a kept one with { kept: true }", async () => {
  const t = await setup()
  try {
    const { ref } = await t.savedSite()
    await db.requeueReference(t.database, ref.id)
    const env = { DB: t.database, FILES: t.files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max", CAPTURE_TOKEN: "test-token" } as unknown as Env
    const pending: Promise<unknown>[] = []
    const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p.catch(() => {})) }, passThroughOnException() {} } as unknown as ExecutionContext
    const claim = await app.request("https://snip.test/agent/jobs/claim", { method: "POST", headers: { authorization: "Bearer test-token", "x-snip-capture-protocol": "4" } }, env, ctx)
    const job = await claim.json() as { attempt: string; lease: string; features: string[] }
    assert.ok(job.features.includes("partial"))
    const res = await app.request(`https://snip.test/agent/jobs/${ref.id}/pages`, { method: "POST", body: JSON.stringify(sitePage(ref.id, job.attempt, 0, "/about", { partial: true })),
      headers: { authorization: "Bearer test-token", "content-type": "application/json", "x-snip-capture-protocol": "4", "x-snip-capture-lease": job.lease } }, env, ctx)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { kept: true })
    await Promise.all(pending)
  } finally { await t.mf.dispose() }
})

test("a partial page is saved marked incomplete; re-captured, another partial keeps it and a complete page replaces it", async () => {
  const t = await setup()
  try {
    const { ref } = await t.savedSite()
    const warnings = async () => (await t.database.prepare("SELECT id, warnings_json FROM pages WHERE reference_id = ? AND path = '/new'").bind(ref.id).first<{ id: string; warnings_json: string | null }>())
    await db.requeueReference(t.database, ref.id)
    let job = (await db.claimJob(t.database))!
    const first = sitePage(ref.id, job.attempt, 2, "/new", { partial: true, snapshotKey: null, warnings: ["incomplete"] })
    await t.putPage(first, [])
    const id = await db.addPage(t.database, ref.id, job.lease, first)
    assert.equal(typeof id, "string")
    assert.deepEqual(await warnings(), { id, warnings_json: JSON.stringify(["incomplete"]) })
    assert.ok(await db.completeJob(t.database, ref.id, job.lease, done))

    await db.requeueReference(t.database, ref.id)
    job = (await db.claimJob(t.database))!
    const second = sitePage(ref.id, job.attempt, 2, "/new", { partial: true, snapshotKey: null, warnings: ["incomplete"] })
    await t.putPage(second, [])
    assert.equal(await db.addPage(t.database, ref.id, job.lease, second), db.KEPT_EARLIER_PAGE, "a second partial page does not replace the first")
    assert.deepEqual(await warnings(), { id, warnings_json: JSON.stringify(["incomplete"]) })

    const complete = sitePage(ref.id, job.attempt, 3, "/new")
    await t.putPage(complete, [])
    const replaced = await db.addPage(t.database, ref.id, job.lease, complete)
    assert.equal(typeof replaced, "string")
    assert.deepEqual(await warnings(), { id: replaced, warnings_json: null }, "a complete page replaces the partial one and its warning")
  } finally { await t.mf.dispose() }
})
