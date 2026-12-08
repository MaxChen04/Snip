#!/usr/bin/env node
// Rehearse the pending migrations, the merge of one website per site (0035) included, on a copy of a library.
//
//   node scripts/rehearse-site-merge.mjs <library>
//
// <library> is the library's data folder (the one holding .snip, web/.wrangler/state and backups), its web/.wrangler/state
// folder, or the D1 .sqlite file in it. The library is found by its layout alone: no file in it is opened. Its D1 folder
// (web/.wrangler/state/v3/d1) and the storage identity the app migrates it by (.snip/storage-identities.json, else the web/
// wrangler config) are copied to a temporary folder, and only the copy is opened and migrated. Its backups are never read.
//
// The copy is migrated by the app's own code (storageConfig and migrate in desktop/local-server.cjs): `wrangler d1 migrations
// apply --local` with this checkout's migrations, on wrangler's local D1, the engine Snip migrates a real library with. The
// script prints table counts before and after, every website it merges (with what each held), every board tile, membership
// and library position that collapsed into the kept website's, and checks that every page, recording, asset, page text,
// board page tile and saved-image back-link is still there and that every merged id resolves. It exits 1 when a check fails.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { DatabaseSync } from "node:sqlite"

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")
const MIGRATIONS = path.join(ROOT, "web/migrations")
const require = createRequire(import.meta.url)
const { storageConfig, migrate } = require(path.join(ROOT, "desktop/local-server.cjs"))
const { unstable_readConfig } = createRequire(path.join(ROOT, "package.json"))("wrangler")
const STATE = path.join("web", ".wrangler", "state")
const D1 = path.join(STATE, "v3", "d1")

/** The library's data folder and, when a .sqlite was named, that file inside its D1 folder: from the path alone. */
function findLibrary(input) {
  const at = input.lastIndexOf(`${path.sep}${STATE}`)
  const root = at >= 0 ? input.slice(0, at) : input
  const named = fs.statSync(input).isFile() ? path.relative(path.join(root, D1), input) : null
  if (!fs.existsSync(path.join(root, D1)) || (named && (named.startsWith("..") || !named.endsWith(".sqlite"))))
    throw new Error(`${input} is not a Snip library: expected its data folder, its ${STATE} folder or the .sqlite in ${D1}`)
  return { root, named }
}

/** Copies what migrating the library reads, and nothing else, into a temporary data folder. */
function copyLibrary(root) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "snip-rehearsal-"))
  for (const file of [".snip/storage-identities.json", "web/wrangler.local.jsonc", "web/wrangler.jsonc"])
    if (fs.existsSync(path.join(root, file))) fs.cpSync(path.join(root, file), path.join(copy, file))
  fs.cpSync(path.join(root, D1), path.join(copy, D1), { recursive: true })
  return copy
}

/** The library's database in the copy: the one named, else the only one holding Snip's tables. */
function copiedDatabase(copy, named) {
  const dir = path.join(copy, D1)
  if (named) return path.join(dir, named)
  const found = []
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true }))
      if (entry.isDirectory()) walk(path.join(at, entry.name))
      else if (entry.name.endsWith(".sqlite") && entry.name !== "metadata.sqlite") found.push(path.join(at, entry.name))
  }
  walk(dir)
  const libraries = found.filter((file) => {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return table(db, "refs")
    } finally {
      db.close()
    }
  })
  if (libraries.length !== 1) throw new Error(`Expected one Snip database in ${D1}, found ${libraries.length}: ${libraries.map((f) => path.relative(dir, f)).join(", ") || "none"}. Name its .sqlite file instead.`)
  return libraries[0]
}

const COUNTS = {
  websites: "SELECT count(*) AS n FROM refs",
  pages: "SELECT count(*) AS n FROM pages",
  recordings: "SELECT count(*) AS n FROM animations",
  assets: "SELECT count(*) AS n FROM page_assets",
  "page text": "SELECT count(*) AS n FROM page_text",
  boards: "SELECT count(*) AS n FROM collections",
  "board websites": "SELECT count(*) AS n FROM reference_collections",
  "board pages": "SELECT count(*) AS n FROM page_collections",
  "board tiles (website)": "SELECT count(*) AS n FROM board_items WHERE kind = 'reference'",
  "board tiles (page)": "SELECT count(*) AS n FROM board_items WHERE kind = 'page'",
  "board tiles (image, note)": "SELECT count(*) AS n FROM board_items WHERE kind IN ('image', 'note')",
  "library positions (website)": "SELECT count(*) AS n FROM library_positions WHERE kind = 'website'",
  "library positions (other)": "SELECT count(*) AS n FROM library_positions WHERE kind != 'website'",
  images: "SELECT count(*) AS n FROM images",
  "merged ids": "SELECT count(*) AS n FROM ref_aliases",
}

function counts(db) {
  const out = {}
  for (const [label, sql] of Object.entries(COUNTS)) {
    try {
      out[label] = db.prepare(sql).get().n
    } catch {
      out[label] = "-"
    }
  }
  return out
}

const rows = (db, sql, ...args) => db.prepare(sql).all(...args)
const table = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)

/** What a person sees, by what doesn't change across the merge. */
function seen(db) {
  return {
    pages: rows(db, "SELECT id, path, url, desktop_key, mobile_key, snapshot_key, signed_in FROM pages ORDER BY id"),
    recordings: rows(db, "SELECT id, page_id, gif_key FROM animations ORDER BY id"),
    assets: rows(db, "SELECT id, page_id, file_key FROM page_assets ORDER BY id"),
    pageText: rows(db, "SELECT page_id FROM page_text ORDER BY page_id"),
    // Where a tile sits is compared below, as a collapse: two captures' tiles of one path become the kept website's one tile.
    pageTiles: rows(db, "SELECT DISTINCT b.collection_id, p.id FROM board_items b JOIN pages p ON p.reference_id = b.item_id AND p.path = b.page_path WHERE b.kind = 'page' ORDER BY 1, 2"),
    otherTiles: rows(db, "SELECT collection_id, kind, item_id, x, y FROM board_items WHERE kind IN ('image', 'note') ORDER BY 1, 2, 3"),
    positions: rows(db, "SELECT kind, id, x, y FROM library_positions WHERE kind != 'website' ORDER BY 1, 2"),
    backLinks: rows(db, "SELECT i.id, json_extract(i.source_json, '$.assetId') AS asset, json_extract(i.source_json, '$.pageId') AS page FROM images i WHERE json_valid(i.source_json) ORDER BY i.id"),
  }
}

async function main(argv) {
  if (argv.length !== 1 || argv[0].startsWith("-")) {
    console.error("Usage: node scripts/rehearse-site-merge.mjs <library data folder, .wrangler/state folder or D1 .sqlite file>")
    process.exit(2)
  }
  const { root, named } = findLibrary(path.resolve(argv[0]))
  const dataCopy = copyLibrary(root)
  const copy = copiedDatabase(dataCopy, named)
  console.log(`Library: ${root}\nCopy:    ${dataCopy} (only the copy is opened and migrated)\n`)

  let db = new DatabaseSync(copy)
  const applied = new Set(table(db, "d1_migrations") ? rows(db, "SELECT name FROM d1_migrations").map((r) => r.name) : [])
  const pending = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && !applied.has(f)).sort()

  const countsBefore = counts(db)
  const before = seen(db)
  const refsBefore = new Map(rows(db, "SELECT id, domain, url, title, name, status, capture_control, page_count, created_at FROM refs").map((r) => [r.id, r]))
  // Which page each board page tile shows: the newest saved at its website and path (db.NEWEST_AT_PATH).
  const TILE_PAGES = `SELECT b.collection_id, b.item_id, b.page_path, (SELECT n.id FROM pages n WHERE n.reference_id = b.item_id AND n.path = b.page_path ORDER BY n.created_at DESC, n.id DESC LIMIT 1) AS page_id
    FROM board_items b WHERE b.kind = 'page'`
  const tilePagesBefore = rows(db, TILE_PAGES)
  const keyed = (sql) => rows(db, sql)
  const tilesBefore = keyed("SELECT collection_id, kind, item_id, page_path, x, y FROM board_items WHERE kind IN ('reference', 'page')")
  const boardsBefore = keyed("SELECT collection_id, reference_id FROM reference_collections")
  const boardPagesBefore = keyed("SELECT collection_id, reference_id, page_path FROM page_collections")
  const placesBefore = keyed("SELECT id, x, y FROM library_positions WHERE kind = 'website'")
  const aliasesBefore = new Set(table(db, "ref_aliases") ? rows(db, "SELECT id FROM ref_aliases").map((r) => r.id) : [])

  db.close()

  console.log(pending.length ? `Applying ${pending.length} pending migration(s) the way Snip does (wrangler's local D1): ${pending.join(", ")}` : "No pending migrations.")
  const runtime = unstable_readConfig({ config: path.join(ROOT, "web/wrangler.jsonc") })
  const migrationConfig = await storageConfig(ROOT, dataCopy, unstable_readConfig, runtime)
  try {
    await migrate(ROOT, dataCopy, new AbortController().signal, migrationConfig)
  } catch (error) {
    // migrate only says it failed; the same command again shows wrangler's error.
    const again = spawnSync(process.execPath, [path.join(ROOT, "node_modules/wrangler/bin/wrangler.js"), "d1", "migrations", "apply", "DB", "--local", "--config", migrationConfig, "--persist-to", path.join(dataCopy, STATE)],
      { cwd: ROOT, env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false", WRANGLER_WRITE_LOGS: "false" }, encoding: "utf8" })
    console.error(`\nThe migration failed on the copy: ${error.message}\n${again.stdout}${again.stderr}`)
    process.exit(1)
  }
  db = new DatabaseSync(copy)
  const unapplied = pending.filter((name) => !db.prepare("SELECT 1 FROM d1_migrations WHERE name = ?").get(name))
  if (unapplied.length) {
    console.error(`\nWrangler migrated another database than ${path.relative(dataCopy, copy)}: ${unapplied.join(", ")} not applied to it.`)
    process.exit(1)
  }

  const merged = rows(db, "SELECT id, reference_id FROM ref_aliases").filter((a) => !aliasesBefore.has(a.id))
  const survivorOf = new Map(merged.map((a) => [a.id, a.reference_id]))
  const groups = new Map()
  for (const { id, reference_id } of merged) groups.set(reference_id, [...(groups.get(reference_id) ?? []), id])
  const describe = (r) => `${r.id}  ${r.name ?? r.title ?? r.domain}  ${r.url}  ${r.capture_control === "paused" ? "paused (its pages move; a merged one is not started again)" : r.status}, ${r.page_count} page(s), saved ${r.created_at}`

  console.log(`\nWebsites merged: ${groups.size} site(s), ${merged.length} capture(s) folded in`)
  for (const [survivor, ids] of groups) {
    const kept = refsBefore.get(survivor)
    const after = db.prepare("SELECT page_count, status, pending_json FROM refs WHERE id = ?").get(survivor)
    console.log(`\n  ${kept.domain}: now one website with ${after.page_count} page(s), ${after.status}${after.pending_json ? `, waiting to run: ${JSON.parse(after.pending_json).map((p) => `${p.mode} ${p.url}`).join(", ")}` : ""}`)
    console.log(`    kept    ${describe(kept)}`)
    for (const id of ids) console.log(`    merged  ${describe(refsBefore.get(id))}`)
  }

  const collapsed = []
  const exists = (sql, ...args) => !!db.prepare(sql).get(...args)
  for (const t of tilesBefore.filter((t) => survivorOf.has(t.item_id))) {
    const into = survivorOf.get(t.item_id)
    const own = db.prepare("SELECT x, y FROM board_items WHERE collection_id = ? AND kind = ? AND item_id = ? AND page_path = ?").get(t.collection_id, t.kind, into, t.page_path)
    if (own && (own.x !== t.x || own.y !== t.y || tilesBefore.some((b) => b.item_id === into && b.collection_id === t.collection_id && b.kind === t.kind && b.page_path === t.page_path)))
      collapsed.push(`board ${t.collection_id}: ${t.kind} tile${t.page_path ? ` ${t.page_path}` : ""} of ${t.item_id} at (${t.x}, ${t.y}) collapsed into ${into}'s at (${own.x}, ${own.y})`)
  }
  for (const m of boardsBefore.filter((m) => survivorOf.has(m.reference_id)))
    if (boardsBefore.some((b) => b.collection_id === m.collection_id && b.reference_id === survivorOf.get(m.reference_id)))
      collapsed.push(`board ${m.collection_id}: website membership of ${m.reference_id} collapsed into ${survivorOf.get(m.reference_id)}'s`)
  for (const m of boardPagesBefore.filter((m) => survivorOf.has(m.reference_id)))
    if (boardPagesBefore.some((b) => b.collection_id === m.collection_id && b.reference_id === survivorOf.get(m.reference_id) && b.page_path === m.page_path))
      collapsed.push(`board ${m.collection_id}: page membership ${m.page_path} of ${m.reference_id} collapsed into ${survivorOf.get(m.reference_id)}'s`)
  for (const p of placesBefore.filter((p) => survivorOf.has(p.id))) {
    const own = db.prepare("SELECT x, y FROM library_positions WHERE kind = 'website' AND id = ?").get(survivorOf.get(p.id))
    if (own && (own.x !== p.x || own.y !== p.y)) collapsed.push(`library: website position of ${p.id} at (${p.x}, ${p.y}) collapsed into ${survivorOf.get(p.id)}'s at (${own.x}, ${own.y})`)
  }
  console.log(`\nCollapsed tiles, memberships and positions: ${collapsed.length}`)
  for (const line of collapsed) console.log(`  ${line}`)

  const kept = [...new Set(survivorOf.values())]
  // The same page by addPage's rule: a trailing slash doesn't make another page.
  const twice = kept.flatMap((id) => rows(db, "SELECT reference_id, coalesce(nullif(rtrim(path, '/'), ''), '/') AS path, count(*) AS n, group_concat(path, ' ') AS paths FROM pages WHERE reference_id = ? GROUP BY 2 HAVING count(*) > 1 ORDER BY 2", id))
  console.log(`\nPages now saved more than once in one website (all kept; board tiles show the newest): ${twice.length}`)
  for (const t of twice) console.log(`  ${t.reference_id} ${t.path} x${t.n} (${t.paths})`)

  const tilesNow = new Map(rows(db, TILE_PAGES).map((t) => [`${t.collection_id} ${t.item_id} ${t.page_path}`, t.page_id]))
  const reshown = tilePagesBefore
    .map((t) => ({ ...t, into: survivorOf.get(t.item_id) ?? t.item_id }))
    .filter((t) => tilesNow.has(`${t.collection_id} ${t.into} ${t.page_path}`) && tilesNow.get(`${t.collection_id} ${t.into} ${t.page_path}`) !== t.page_id)
  console.log(`\nBoard page tiles now showing another save of their page: ${reshown.length}`)
  for (const t of reshown) console.log(`  board ${t.collection_id}: ${t.page_path} of ${t.item_id} showed page ${t.page_id}, now ${tilesNow.get(`${t.collection_id} ${t.into} ${t.page_path}`)}`)

  const countsAfter = counts(db)
  console.log("\nCounts            before    after")
  for (const label of Object.keys(COUNTS)) console.log(`  ${label.padEnd(28)} ${String(countsBefore[label]).padStart(7)} ${String(countsAfter[label]).padStart(8)}`)

  const after = seen(db)
  const failures = []
  for (const key of Object.keys(before)) {
    const was = new Set(before[key].map((r) => JSON.stringify(r)))
    const now = new Set(after[key].map((r) => JSON.stringify(r)))
    const lost = [...was].filter((r) => !now.has(r))
    if (lost.length) failures.push(`${key}: ${lost.length} no longer as they were, e.g. ${lost.slice(0, 3).join(" ")}`)
  }
  for (const { id, reference_id } of merged)
    if (!exists("SELECT 1 FROM refs WHERE id = (SELECT reference_id FROM ref_aliases WHERE id = ?)", id)) failures.push(`merged id ${id} does not resolve (expected ${reference_id})`)
  const orphans = rows(db, "PRAGMA foreign_key_check")
  if (orphans.length) failures.push(`${orphans.length} row(s) point at nothing: ${JSON.stringify(orphans.slice(0, 3))}`)
  if (exists("SELECT 1 FROM refs GROUP BY domain HAVING count(*) > 1")) failures.push("a site still has more than one website")

  console.log(failures.length ? `\nCHECKS FAILED:\n  ${failures.join("\n  ")}` : "\nAll checks passed: nothing a person sees was lost, and every merged id resolves.")
  db.close()
  process.exit(failures.length ? 1 : 0)
}

await main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exit(1)
})
