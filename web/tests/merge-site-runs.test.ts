import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import { mcpApiHandler } from "../worker/mcp"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import type { JobComplete, PageAssetUpload, PageUpload } from "../shared/types"

// Libraries saved before one website per site hold a website per capture: w3.org saved twice is two websites both named W3C.
// Migration 0035 merges each site's captures into one website without losing or moving anything a person sees, and the
// merged ids keep answering for that website.

const MERGE = "0035_merge_site_runs.sql"
const done: JobComplete = { title: null, description: null, favicon: null, coverKey: null, tokens: null }

function page(id: string, attempt: string, ord: number, url: string, extra: Partial<PageUpload> = {}): PageUpload {
  const dir = `refs/${id}/${attempt}/p${ord}/`
  return { url, path: new URL(url).pathname, title: `Page ${new URL(url).pathname}`, ord,
    desktopKey: `${dir}desktop.jpg`, desktopThumbKey: `${dir}desktop-thumb.jpg`, desktopWidth: 100, desktopHeight: 100,
    mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: `${dir}page.html`, stylesKey: null, tokens: null,
    animations: [{ kind: "scroll", label: "Scroll", selector: null, viewport: "desktop", gifKey: `${dir}scroll.webm`, width: 100, height: 100, sheetKey: null, meta: null }],
    text: { body: `text of ${url}`, headings: [], siteName: "W3C" }, ...extra }
}
const asset = (id: string, attempt: string, name: string): PageAssetUpload => ({
  sha256: name.padEnd(64, "0"), key: `refs/${id}/${attempt}/assets/${name}.png`, thumbKey: null, mime: "image/png", bytes: 10, thumbBytes: 0,
  width: 10, height: 10, role: "image", source: "img", url: `https://w3.org/${name}.png`, alt: null, section: null, rect: null, visible: true, uses: 1,
})

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = (await mf.getD1Database("DB")) as unknown as D1Database
  const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
  // The library is migrated, then saved into the way Snip saved before (db.createReference makes a website per capture), and
  // the merge applied to it: applying the migration again is how a restart after an interruption runs it too.
  await applyMigrations(database)
  const ts = new Date().toISOString()
  const sql = (q: string, ...args: unknown[]) => database.prepare(q).bind(...args).run()
  const all = async (q: string, ...args: unknown[]) => (await database.prepare(q).bind(...args).all<Record<string, unknown>>()).results

  /** One capture the way Snip saved it before: its own website, its pages, recordings, assets and files. */
  async function capture(url: string, paths: string[], opts: { notes?: string; signedIn?: boolean; title?: string; shared?: string } = {}) {
    const ref = await db.createReference(database, { url, mode: paths.length > 1 ? "crawl" : "single", maxPages: paths.length, notes: opts.notes, options: opts.signedIn ? { signedIn: true } : null })
    const job = (await db.claimJob(database))!
    const ids: string[] = []
    for (const [ord, path] of paths.entries()) {
      const p = page(ref.id, job.attempt, ord, new URL(path, url).href)
      const assets = [asset(ref.id, job.attempt, opts.shared ?? `a${ord}`)]
      for (const key of [p.desktopKey, p.desktopThumbKey, p.snapshotKey, ...p.animations.map((a) => a.gifKey), ...assets.map((a) => a.key)]) await files.put(key!, key!)
      ids.push((await db.addPage(database, ref.id, job.lease, p, { list: assets, status: "collected" }))!)
    }
    const favicon = `refs/${ref.id}/${job.attempt}/icon.png`
    await files.put(favicon, "icon")
    assert.ok(await db.completeJob(database, ref.id, job.lease, { ...done, title: opts.title ?? "W3C", favicon }))
    return { id: ref.id, attempt: job.attempt, pages: ids }
  }

  /** Everything a person can see of the library, keyed by what does not change: page ids and paths, recording and asset ids, files. */
  async function seen() {
    return {
      pages: await all("SELECT p.id, p.path, p.url, p.desktop_key, p.signed_in, (SELECT count(*) FROM page_text t WHERE t.page_id = p.id) AS text FROM pages p ORDER BY p.id"),
      recordings: await all("SELECT id, page_id, gif_key FROM animations ORDER BY id"),
      assets: await all("SELECT id, page_id, file_key FROM page_assets ORDER BY id"),
      pageBoards: await all("SELECT pc.collection_id, p.id FROM page_collections pc JOIN pages p ON p.reference_id = pc.reference_id AND p.path = pc.page_path ORDER BY 1, 2"),
      pageTiles: await all("SELECT b.collection_id, p.id, b.x, b.y FROM board_items b JOIN pages p ON p.reference_id = b.item_id AND p.path = b.page_path WHERE b.kind = 'page' ORDER BY 1, 2"),
      positions: await all("SELECT kind, id, x, y FROM library_positions WHERE kind != 'website' ORDER BY kind, id"),
      backLinks: await all("SELECT i.id, a.id AS asset, p.id AS page FROM images i JOIN page_assets a ON a.id = json_extract(i.source_json, '$.assetId') JOIN pages p ON p.id = json_extract(i.source_json, '$.pageId') ORDER BY i.id"),
      files: (await files.list()).objects.map((o) => o.key).sort(),
    }
  }
  const merge = () => applyMigrations(database, (f) => f === MERGE)
  return { mf, database, files, sql, all, ts, capture, seen, merge }
}

test("a site saved several times becomes one website holding every page, with nothing a person sees lost", async () => {
  const { mf, database, files, sql, all, ts, capture, seen, merge } = await setup()
  try {
    const home = await capture("https://www.w3.org/", ["/", "/about"], { notes: "Why W3C" })
    const standards = await capture("https://w3.org/standards", ["/standards"], { notes: "Standards list" })
    const again = await capture("https://w3.org/", ["/"], { notes: "Why W3C" })
    const app_ = await capture("https://app.w3.org/", ["/"], { title: "W3C App" })
    const other = await capture("https://example.com/", ["/"], { title: "Example" })
    const board = await db.createCollection(database, "Board")
    // Two of w3.org's websites are tiles on the same board; a page of each too, and the board holds the websites.
    await sql("INSERT INTO board_items (collection_id, kind, item_id, x, y, updated_at) VALUES (?, 'reference', ?, 1, 1, ?), (?, 'reference', ?, 9, 9, ?)", board, home.id, ts, board, standards.id, ts)
    await sql("INSERT INTO board_items (collection_id, kind, item_id, page_path, x, y, updated_at) VALUES (?, 'page', ?, '/about', 2, 2, ?), (?, 'page', ?, '/standards', 3, 3, ?)", board, home.id, ts, board, standards.id, ts)
    await db.setReferenceCollection(database, home.id, board, true)
    await db.setReferenceCollection(database, standards.id, board, true)
    await db.setPageCollection(database, board, [home.pages[1]!, standards.pages[0]!], true)
    await sql("INSERT INTO library_positions (kind, id, x, y) VALUES ('website', ?, 10, 10), ('website', ?, 20, 20), ('page', ?, 5, 5)", home.id, standards.id, standards.pages[0])
    const assetId = (await all("SELECT id FROM page_assets WHERE page_id = ?", standards.pages[0]))[0]!.id
    await sql("INSERT INTO images (id, title, file_key, thumb_key, width, height, mime, created_at, source_json) VALUES ('img1', 'Saved', 'uploads/img1/f.png', 'uploads/img1/t.png', 1, 1, 'image/png', ?, ?)",
      ts, JSON.stringify({ assetId, pageId: standards.pages[0], referenceId: standards.id, section: null, url: "https://w3.org/a0.png" }))
    const was = await seen()

    await merge()

    assert.deepEqual(await seen(), was, "every page, recording, asset, board page, position, back-link and file is still there")
    const sites = await all("SELECT id, domain, page_count, animation_count, notes, name_version FROM refs ORDER BY domain")
    assert.deepEqual(sites.map((s) => s.domain), ["app.w3.org", "example.com", "w3.org"], "one website per site; another host stays its own")
    const w3 = sites.find((s) => s.domain === "w3.org")!
    assert.equal(w3.id, home.id, "the first saved is kept")
    assert.deepEqual([w3.page_count, w3.animation_count], [4, 4])
    assert.equal(w3.notes, "Why W3C\n\nStandards list", "notes joined with a blank line, each once")
    assert.equal(w3.name_version, 0, "labelled again")
    assert.deepEqual((await all("SELECT DISTINCT reference_id FROM pages WHERE id IN (?, ?, ?, ?)", ...home.pages, ...standards.pages, ...again.pages)).map((r) => r.reference_id), [home.id])
    assert.deepEqual((await all("SELECT id FROM pages WHERE reference_id = ? AND ord = 0 AND added = 0", home.id)).map((r) => r.id), [home.pages[0]], "only the kept website's own first page is its start page")
    assert.deepEqual(await all("SELECT kind, x, y FROM board_items WHERE kind = 'reference' AND collection_id = ?", board), [{ kind: "reference", x: 1, y: 1 }], "one tile on the board, where the kept website was")
    assert.deepEqual(await all("SELECT reference_id FROM reference_collections"), [{ reference_id: home.id }])
    assert.deepEqual(await all("SELECT id, x, y FROM library_positions WHERE kind = 'website'"), [{ id: home.id, x: 10, y: 10 }])
    assert.equal(JSON.parse((await all("SELECT source_json FROM images"))[0]!.source_json as string).referenceId, home.id)
    assert.deepEqual(await all("SELECT id, reference_id FROM ref_aliases ORDER BY id"), [standards.id, again.id].sort().map((id) => ({ id, reference_id: home.id })))
    assert.ok(app_.id && other.id)

    // The merged ids keep answering: the app, MCP and the lookup all read the one website for them.
    const merged = (await db.getReference(database, standards.id))!
    assert.equal(merged.reference.id, home.id)
    assert.equal(merged.pages.length, 4)
    const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max" } as unknown as Env
    const ctx = { waitUntil() {}, passThroughOnException() {}, props: { ownerId: "max" } } as unknown as ExecutionContext
    const res = await app.request(`http://localhost/api/references/${standards.id}`, {}, env, ctx)
    assert.equal(res.status, 307)
    assert.equal(new URL(res.headers.get("location")!).pathname, `/api/references/${home.id}`)
    const mcp = await mcpApiHandler.fetch(new Request("http://localhost/mcp", { method: "POST", headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "get_capture_status" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_capture_status", arguments: { reference_id: standards.id }, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "0" }, "io.modelcontextprotocol/clientCapabilities": {} } } }) }), env, ctx)
    const body = await mcp.text()
    const line = body.split("\n").find((l) => l.startsWith("data: "))
    const result = JSON.parse(line ? line.slice(6) : body).result
    assert.equal(result.isError, undefined, JSON.stringify(result))
    assert.equal(JSON.parse(result.content[0].text).referenceId, home.id)
    assert.equal((await db.saveToSite(database, { url: "https://w3.org/team", mode: "single" })).reference.id, home.id, "new pages go to the one website")

    // Applying it again changes nothing.
    const once = { seen: await seen(), refs: await all("SELECT * FROM refs ORDER BY id"), aliases: await all("SELECT * FROM ref_aliases ORDER BY id") }
    await merge()
    assert.deepEqual({ seen: await seen(), refs: await all("SELECT * FROM refs ORDER BY id"), aliases: await all("SELECT * FROM ref_aliases ORDER BY id") }, once)
  } finally {
    await mf.dispose()
  }
})

test("capturing one merged page again removes only that page's old files, never another merged page's, and deleting the website clears every prefix", async () => {
  const { mf, database, files, capture, merge, all } = await setup()
  try {
    const home = await capture("https://w3.org/", ["/"])
    // Two pages of one earlier capture share an asset file.
    const docs = await capture("https://w3.org/docs/", ["/docs/a", "/docs/b"], { shared: "shared" })
    await merge()
    const docsB = (await all("SELECT desktop_key, snapshot_key FROM pages WHERE id = ?", docs.pages[1]))[0]!

    assert.ok(await db.saveToSite(database, { url: "https://w3.org/docs/a", mode: "single" }))
    const job = (await db.claimJob(database))!
    assert.equal(job.id, home.id)
    assert.ok(await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 0, job.url)))
    assert.ok(await db.completeJob(database, job.id, job.lease, done))
    assert.ok((await all("SELECT prefix FROM capture_cleanup")).some((r) => r.prefix === `refs/${docs.id}/${docs.attempt}/`), "the replaced page's capture is swept")
    await db.cleanupRetiredFiles(database, files)

    const left = new Set((await files.list()).objects.map((o) => o.key))
    for (const key of [docsB.desktop_key, docsB.snapshot_key, `refs/${docs.id}/${docs.attempt}/p1/scroll.webm`, `refs/${docs.id}/${docs.attempt}/assets/shared.png`])
      assert.ok(left.has(key as string), `${key} is still used by the other merged page or the website`)
    assert.equal(left.has(`refs/${docs.id}/${docs.attempt}/p0/desktop.jpg`), false, "the replaced page's own files go")
    assert.equal(left.has(`refs/${docs.id}/${docs.attempt}/icon.png`), false, "and so does the merged capture's icon, which the website, keeping its own, never shows")
    assert.deepEqual((await all("SELECT path FROM pages WHERE reference_id = ? ORDER BY path", home.id)).map((r) => r.path), ["/", "/docs/a", "/docs/b"])

    await db.deleteReference(database, home.id)
    await db.cleanupRetiredFiles(database, files)
    assert.deepEqual((await files.list()).objects.map((o) => o.key), [], "the merged capture's files go with the website")
    assert.deepEqual(await all("SELECT * FROM ref_aliases"), [])
  } finally {
    await mf.dispose()
  }
})

test("a capture of a site still running or waiting keeps going; another one is asked for again on the kept website with its pages kept", async () => {
  const { mf, database, capture, merge, all } = await setup()
  try {
    const home = await capture("https://w3.org/", ["/"])
    const waiting = await db.createReference(database, { url: "https://w3.org/blog", mode: "crawl", maxPages: 10 })
    await merge()
    assert.deepEqual((await all("SELECT id FROM refs")).map((r) => r.id), [waiting.id], "the one capture still waiting is the website kept")
    const kept = (await db.getReference(database, waiting.id))!
    assert.deepEqual([kept.reference.status, kept.pages.length, kept.reference.url], ["queued", 1, "https://w3.org/blog"])
    assert.equal((await db.getReferenceRecord(database, home.id))!.id, waiting.id)
  } finally {
    await mf.dispose()
  }
})

test("two captures of a site still waiting: the first saved is kept and the waiting one runs next on it", async () => {
  const { mf, database, capture, merge } = await setup()
  try {
    const home = await capture("https://w3.org/", ["/"])
    await db.requeueReference(database, home.id)
    const blog = await db.createReference(database, { url: "https://w3.org/blog", mode: "crawl", maxPages: 10 })
    await merge()
    const kept = (await db.getReferenceRecord(database, home.id))!
    assert.equal(kept.id, home.id)
    assert.deepEqual(kept.pending, ["https://w3.org/blog"])
    assert.equal((await db.getReferenceRecord(database, blog.id))!.id, home.id)
    const first = (await db.claimJob(database))!
    assert.equal(first.url, "https://w3.org/")
    assert.ok(await db.failJob(database, first.id, first.lease, "x"))
    const next = (await db.claimJob(database))!
    assert.deepEqual([next.id, next.url, next.mode, next.maxPages], [home.id, "https://w3.org/blog", "crawl", 10])
  } finally {
    await mf.dispose()
  }
})

test("signed-in pages stay withheld unless every merged capture holding some allowed agents to read them", async () => {
  const { mf, database, capture, merge, sql } = await setup()
  try {
    const shared = await capture("https://docs.google.com/", ["/"], { signedIn: true })
    await db.setShareSignedIn(database, shared.id, true)
    const pub = await capture("https://docs.google.com/about", ["/about"])
    await merge()
    assert.equal((await db.getReferenceRecord(database, pub.id))!.shareSignedIn, true, "a public capture's default doesn't take away a choice the owner made")

    const a = await capture("https://drive.google.com/", ["/"], { signedIn: true })
    await db.setShareSignedIn(database, a.id, true)
    const b = await capture("https://drive.google.com/x", ["/x"], { signedIn: true })
    await sql("UPDATE refs SET share_signed_in = 0 WHERE id = ?", b.id)
    await merge()
    assert.equal((await db.getReferenceRecord(database, a.id))!.shareSignedIn, false, "the stricter choice wins")
    assert.equal((await db.withheldReferenceIds(database)).has(a.id), true)
  } finally {
    await mf.dispose()
  }
})
