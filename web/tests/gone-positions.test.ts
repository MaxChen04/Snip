import { after, test } from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { ENGINES, HAS_SQLITE3, applyMigrationWith, applyMigrations, type Engine } from "./helpers/d1"
import type { JobComplete, PageAssetUpload, PageUpload } from "../shared/types"

// Library positions are keyed by kind and id with no foreign key. Deleting a website left the positions of its pages,
// sections and recordings behind; deleting it now takes them, and migration 0036 removes those already left, and only those.

const GONE = "0036_gone_positions.sql"
const folders: string[] = []
after(() => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }) })
const env = (database: D1Database, files: R2Bucket) => ({ DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max" }) as unknown as Env
// What a route leaves running (the file sweep) is awaited before its Miniflare goes away.
const pending: Promise<unknown>[] = []
const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {}, props: { ownerId: "max" } } as unknown as ExecutionContext
const settle = () => Promise.allSettled(pending.splice(0))
const done: JobComplete = { title: "Site", description: null, favicon: null, coverKey: null, tokens: null }
const SECTIONS = 3

function page(id: string, attempt: string, ord: number, url: string): PageUpload {
  const dir = `refs/${id}/${attempt}/p${ord}/`
  return { url, path: new URL(url).pathname, title: `Page ${new URL(url).pathname}`, ord,
    desktopKey: `${dir}desktop.jpg`, desktopThumbKey: `${dir}desktop-thumb.jpg`, desktopWidth: 100, desktopHeight: 300,
    mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: `${dir}page.html`, stylesKey: null, tokens: null,
    sections: Array.from({ length: SECTIONS }, (_, i) => ({ kind: "section" as const, label: `S${i}`, y: i * 100, height: 100, key: `${dir}s${i}.jpg` })),
    animations: [{ kind: "scroll", label: "Scroll", selector: null, viewport: "desktop", gifKey: `${dir}scroll.webm`, width: 100, height: 100, sheetKey: null, meta: null }],
    text: { body: `text of ${url}`, headings: [], siteName: "Site", sections: ["a", "b", "c"] } }
}
const asset = (id: string, attempt: string, ord: number): PageAssetUpload => ({
  sha256: String(ord).padEnd(64, "0"), key: `refs/${id}/${attempt}/assets/a${ord}.png`, thumbKey: null, mime: "image/png", bytes: 10, thumbBytes: 0,
  width: 10, height: 10, role: "image", source: "img", url: `https://x.test/a${ord}.png`, alt: null, section: null, rect: null, visible: true, uses: 1,
})

async function setup(engine: Engine = "D1", migrations = (_: string) => true) {
  const persist = mkdtempSync(join(tmpdir(), "snip-positions-"))
  folders.push(persist)
  const mf = new Miniflare({ ...convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }), resourcePersistencePath: persist })
  const database = (await mf.getD1Database("DB")) as unknown as D1Database
  const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
  await applyMigrations(database, migrations)
  const ts = new Date().toISOString()
  const sql = (q: string, ...args: unknown[]) => database.prepare(q).bind(...args).run()
  const all = async (q: string, ...args: unknown[]) => (await database.prepare(q).bind(...args).all<Record<string, unknown>>()).results

  /** One capture: a website, its pages with sections, recordings, assets and text, and their files. */
  async function capture(url: string, paths: string[], into?: string) {
    const ref = into ? { id: into } : await db.createReference(database, { url, mode: paths.length > 1 ? "crawl" : "single", maxPages: paths.length })
    if (into) assert.ok(await db.requeueReference(database, into))
    const job = (await db.claimJob(database))!
    const ids: string[] = []
    for (const [ord, path] of paths.entries()) {
      const p = page(ref.id, job.attempt, ord, new URL(path, url).href)
      const assets = [asset(ref.id, job.attempt, ord)]
      for (const key of [p.desktopKey, p.desktopThumbKey, p.snapshotKey, ...p.sections!.map((s) => s.key), ...p.animations.map((a) => a.gifKey), ...assets.map((a) => a.key)]) await files.put(key!, key!)
      ids.push((await db.addPage(database, ref.id, job.lease, p, { list: assets, status: "collected" }))!)
    }
    assert.ok(await db.completeJob(database, ref.id, job.lease, done))
    return { id: ref.id, pages: ids }
  }
  /** Everything a website holds that has a place on the canvas, keyed `kind:id`. */
  async function tilesOf(id: string) {
    const pages = (await all("SELECT id FROM pages WHERE reference_id = ? ORDER BY id", id)).map((r) => r.id as string)
    return [
      `website:${id}`,
      ...pages.map((p) => `page:${p}`),
      ...pages.flatMap((p) => Array.from({ length: SECTIONS }, (_, i) => `section:${p}:${i}`)),
      ...(await all("SELECT id FROM animations WHERE reference_id = ? ORDER BY id", id)).map((r) => `animation:${r.id}`),
    ]
  }
  const TABLES = ["library_positions", "library_positions_before_discs", "library_positions_before_tall", "library_positions_tall_added"]
  /** Puts each tile in every positions table: the library's and the copies kept to undo a repack. */
  async function place(tiles: string[]) {
    for (const [n, tile] of tiles.entries()) {
      const at = tile.indexOf(":")
      const [kind, id] = [tile.slice(0, at), tile.slice(at + 1)]
      await sql("INSERT INTO library_positions (kind, id, x, y) VALUES (?, ?, ?, ?)", kind, id, n, n)
      await sql("INSERT INTO library_positions_before_discs (kind, id, x, y) VALUES (?, ?, ?, ?)", kind, id, n, n)
      await sql("INSERT INTO library_positions_before_tall (kind, id, x, y, placed) VALUES (?, ?, ?, ?, 0)", kind, id, n, n)
      await sql("INSERT INTO library_positions_tall_added (kind, id) VALUES (?, ?)", kind, id)
    }
  }
  /** Every positions table's rows, as `kind:id`. */
  async function positions() {
    const out: Record<string, string[]> = {}
    for (const t of TABLES) out[t] = (await all(`SELECT kind || ':' || id AS k FROM ${t} ORDER BY kind, id`)).map((r) => r.k as string)
    return out
  }
  const image = async (id: string, source?: object) => {
    await sql("INSERT INTO images (id, title, file_key, thumb_key, width, height, mime, created_at, source_json) VALUES (?, 'Saved', ?, ?, 1, 1, 'image/png', ?, ?)",
      id, `uploads/${id}/f.png`, `uploads/${id}/t.png`, ts, source ? JSON.stringify(source) : null)
    return `image:${id}`
  }
  return { mf, database, files, persist, ts, sql, all, capture, tilesOf, place, positions, image, TABLES }
}

const sorted = (xs: string[]) => [...xs].sort()
const everywhere = (tables: string[], tiles: string[]) => Object.fromEntries(tables.map((t) => [t, sorted(tiles)]))

for (const engine of ENGINES) {
  test(`0036 removes only positions whose target is gone (${engine})`, { skip: engine === "sqlite3 CLI" && !HAS_SQLITE3 && "no sqlite3 command" }, async () => {
    const { mf, database, persist, sql, capture, tilesOf, place, positions, image, TABLES } = await setup(engine, (f) => f < GONE)
    try {
      const kept = await capture("https://kept.test/", ["/", "/about"])
      const doomed = await capture("https://doomed.test/", ["/", "/pricing"])
      const keptTiles = [...(await tilesOf(kept.id)), await image("img1")]
      const doomedTiles = [...(await tilesOf(doomed.id)), await image("img2")]
      // A section past the end of a page that is still saved, and a section id that names no page.
      const strays = [`section:${kept.pages[0]}:${SECTIONS}`, "section:nocolon"]
      await place([...keptTiles, ...doomedTiles, ...strays])
      // A kind 0036 doesn't know stays as it is.
      await sql("INSERT INTO library_positions_before_discs (kind, id, x, y) VALUES ('later', 'x', 0, 0)")
      // Deleted the way the app did before: the rows go, the positions stay.
      await sql("DELETE FROM refs WHERE id = ?", doomed.id)
      await sql("DELETE FROM images WHERE id = 'img2'")
      const version = await database.prepare("SELECT version FROM library_position_version").first("version")

      await applyMigrationWith(engine, database, persist, GONE)

      const want = everywhere(TABLES, keptTiles)
      want.library_positions_before_discs = sorted([...want.library_positions_before_discs!, "later:x"])
      assert.deepEqual(await positions(), want, "every position of a saved website, page, section, recording or image stays; the rest go")
      assert.equal(await database.prepare("SELECT version FROM library_position_version").first("version"), version, "nothing a client shows moved")
      await applyMigrationWith(engine, database, persist, GONE)
      assert.deepEqual(await positions(), want, "applying it again changes nothing")
    } finally {
      await mf.dispose()
    }
  })
}

test("deleting a website leaves no row anywhere that names it, its pages, sections, recordings, assets or merged ids", async () => {
  const { mf, database, files, sql, all, ts, capture, tilesOf, place, positions, image, TABLES } = await setup()
  try {
    const site = await capture("https://gone.test/", ["/", "/about"])
    const other = await capture("https://stays.test/", ["/"])
    // A capture merged into it (migration 0035) is answered by it and keeps its files under its own prefix.
    await sql("INSERT INTO ref_aliases (id, reference_id) VALUES ('merged1', ?)", site.id)
    await files.put("refs/merged1/a/p0/desktop.jpg", "x")
    const board = await db.createCollection(database, "Board")
    for (const ref of [site, other]) {
      await db.setReferenceCollection(database, ref.id, board, true)
      await db.setPageCollection(database, board, ref.pages, true)
      await sql("INSERT INTO board_items (collection_id, kind, item_id, x, y, updated_at) VALUES (?, 'reference', ?, 1, 1, ?)", board, ref.id, ts)
      await sql("INSERT INTO board_items (collection_id, kind, item_id, page_path, x, y, updated_at) VALUES (?, 'page', ?, '/', 2, 2, ?)", board, ref.id, ts)
    }
    // An image saved from one of its assets is the person's own: it stays, on its board and in its place.
    const assetId = (await all("SELECT id FROM page_assets WHERE page_id = ?", site.pages[0]))[0]!.id as string
    const saved = await image("img1", { assetId, pageId: site.pages[0], referenceId: site.id, section: null, url: "https://x.test/a0.png" })
    await sql("INSERT INTO image_collections (collection_id, image_id, added_at) VALUES (?, 'img1', ?)", board, ts)
    const siteTiles = await tilesOf(site.id)
    const stays = [...(await tilesOf(other.id)), saved]
    await place([...siteTiles, ...stays])
    const names = [site.id, "merged1",
      ...siteTiles.map((t) => t.slice(t.indexOf(":") + 1)),
      ...(await all("SELECT id FROM page_assets WHERE reference_id = ?", site.id)).map((r) => r.id as string)]
    const otherRows = async () => ({
      pages: await all("SELECT * FROM pages WHERE reference_id = ? ORDER BY id", other.id),
      boards: await all("SELECT kind, item_id, page_path, x, y FROM board_items WHERE item_id IN (?, 'img1') ORDER BY kind", other.id),
      members: await all("SELECT * FROM page_collections WHERE reference_id = ?", other.id),
    })
    const before = await otherRows()

    const res = await app.request(`http://localhost/api/references/${site.id}`, { method: "DELETE", headers: { origin: "http://localhost" } }, env(database, files), ctx)
    assert.equal(res.status, 200, await res.text())
    await db.cleanupRetiredFiles(database, files)

    const tables = (await all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'")).map((r) => r.name as string)
    for (const table of tables) {
      for (const row of await all(`SELECT * FROM ${table}`)) {
        // The saved image's back-link is how its inspector says "From a page that's no longer saved".
        const text = JSON.stringify(table === "images" ? { ...row, source_json: null } : row)
        for (const name of names) assert.ok(!text.includes(name), `${table} still names ${name}: ${text}`)
      }
    }
    assert.deepEqual(await positions(), everywhere(TABLES, stays), "only the positions of what is still saved remain")
    assert.deepEqual(await otherRows(), before, "the other website, its board tiles and the saved image are untouched")
    assert.equal((await all("SELECT id FROM images")).length, 1)
    assert.deepEqual((await files.list({ prefix: `refs/${site.id}/` })).objects, [], "its files are swept")
    assert.deepEqual((await files.list({ prefix: "refs/merged1/" })).objects, [], "and those of the capture merged into it")
  } finally {
    await settle()
    await mf.dispose()
  }
})

test("a page saved again replaces the old one's positions, its sections' and its recording's, and keeps the rest", async () => {
  const { mf, database, capture, tilesOf, place, positions, TABLES } = await setup()
  try {
    const site = await capture("https://site.test/", ["/", "/about"])
    const first = await tilesOf(site.id)
    await place(first)
    const again = await capture("https://site.test/", ["/"], site.id)
    assert.notEqual(again.pages[0], site.pages[0])
    const living = new Set(await tilesOf(site.id))
    const left = first.filter((t) => living.has(t))
    assert.equal(first.length - left.length, 1 + SECTIONS + 1, "the replaced page, its sections and its recording")
    assert.deepEqual(await positions(), everywhere(TABLES, left))
  } finally {
    await settle()
    await mf.dispose()
  }
})

test("deleting an image takes its positions", async () => {
  const { mf, database, files, image, place, positions, TABLES } = await setup()
  try {
    await place([await image("img1"), await image("img2")])
    const res = await app.request("http://localhost/api/images/img1", { method: "DELETE", headers: { origin: "http://localhost" } }, env(database, files), ctx)
    assert.equal(res.status, 200, await res.text())
    assert.deepEqual(await positions(), everywhere(TABLES, ["image:img2"]))
  } finally {
    await settle()
    await mf.dispose()
  }
})
