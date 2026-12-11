import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import type { LibraryPosition, LibraryPositionsSnapshot } from "../shared/types"
import { app } from "../worker/app"
import { COLUMN, GAP, onColumnGrid, PLAZA, repackIntoDiscs, SITE_GAP, type HomeItem, type Rect } from "../src/components/canvas/home-layout"
import { layoutHome as columnLayout } from "./fixtures/column-layout"
import { applyMigrations } from "./helpers/d1"

// These libraries' tiles are made up, with no page or image saved behind them, and 0036 removes positions whose target
// is gone (gone-positions.test.ts): each repack is tested on a library migrated without it.
const GONE_POSITIONS = "0036_gone_positions.sql"

const base = "/api/library-positions"

async function setup(t: TestContext) {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  t.after(() => mf.dispose())
  const db = (await mf.getD1Database("DB")) as unknown as D1Database
  const env = { DB: db, FILES: await mf.getR2Bucket("FILES"), DEV_LOGIN: "fixture-owner", SESSION_SECRET: "fixture-session-secret", TRANSFER_TOKEN: "fixture-transfer-token" } as unknown as Env
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`http://localhost${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env, ctx)
  const request = async (method = "GET", path = base, body?: unknown): Promise<LibraryPositionsSnapshot> => {
    const res = await call(method, path, body)
    assert.equal(res.status, 200, await res.clone().text())
    return res.json()
  }
  return { db, call, request }
}

const keyOf = (p: LibraryPosition) => `${p.kind}:${p.id}`
// Rows as the app wrote them before migration 0022, straight into the table.
async function write(db: D1Database, positions: readonly LibraryPosition[], version: number) {
  await db.batch([
    ...positions.map((p) => db.prepare("INSERT INTO library_positions (kind, id, x, y) VALUES (?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET x = excluded.x, y = excluded.y").bind(p.kind, p.id, p.x, p.y)),
    db.prepare("INSERT INTO library_position_version (id, version) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version").bind(version),
  ])
}
const toPosition = (key: string, p: { x: number; y: number }): LibraryPosition => {
  const i = key.indexOf(":")
  return { kind: key.slice(0, i) as LibraryPosition["kind"], id: key.slice(i + 1), x: p.x, y: p.y }
}
const overlap = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.01 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.01

// Chebbers' library, roughly: 6 sites with 40 pages and about 300 sections between them, a few uploads. Recordings
// (165 of them) never show in All saves, so they have no saved position.
function realistic(): HomeItem[] {
  let seed = 11
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const sites = [["linear", 12], ["stripe", 9], ["vercel", 7], ["ando", 5], ["hone", 4], ["raycast", 3]] as const
  const items: HomeItem[] = []
  for (const [site, pages] of sites) {
    for (let p = 0; p < pages; p++) {
      items.push({ key: `page:${site}-${p}`, site, aspect: 1.6 })
      for (let s = 0; s < 7 + (p % 3); s++) items.push({ key: `section:${site}-${p}-${s}`, site, parent: `page:${site}-${p}`, aspect: 0.8 + random() * 3 })
    }
  }
  for (let i = 0; i < 6; i++) items.push({ key: `image:upload-${i}`, aspect: 0.7 + random() })
  return items.sort(() => random() - 0.5)
}

test("the repack keeps hand-moved tiles exactly, packs the rest around them, and places tiles that had no position", () => {
  const items = realistic()
  const columns = columnLayout(items, PLAZA)
  const stored = new Map([...columns.slots].map(([key, s]) => [key, { x: s.x, y: s.y }]))
  const moved = [items[0]!, items[1]!, items[2]!].map((it, i) => it.key)
  moved.forEach((key, i) => stored.set(key, { x: 3000.5 + i * 300, y: -1800.25 }))
  stored.delete(items[3]!.key)
  const layout = repackIntoDiscs(items, PLAZA, stored)
  assert.equal(layout.tiles.length, items.length, "every save has exactly one tile")
  for (const key of moved) assert.deepEqual({ x: layout.slots.get(key)!.x, y: layout.slots.get(key)!.y }, stored.get(key))
  for (const t of layout.tiles) if (!moved.includes(t.key)) assert.ok(onColumnGrid(t.x), `${t.key} is packed on the column grid`)
  for (let i = 0; i < layout.tiles.length; i++) for (let j = i + 1; j < layout.tiles.length; j++) {
    assert.ok(!overlap(layout.tiles[i]!, layout.tiles[j]!), `${layout.tiles[i]!.key} overlaps ${layout.tiles[j]!.key}`)
  }
  const plaza = { x: -PLAZA.w / 2, y: -PLAZA.h / 2, w: PLAZA.w, h: PLAZA.h }
  assert.ok(layout.tiles.every((t) => !overlap(t, plaza)), "the capture card stays clear")
  assert.ok(layout.slots.has(items[3]!.key), "a save with no position gets one in its disc")
})

test("migration 0022 marks only libraries that already have positions for a repack", async (t) => {
  const { db, request } = await setup(t)
  await applyMigrations(db)
  assert.deepEqual(await request(), { version: 0, positions: [] }, "a new library never repacks")
  const second = await setup(t)
  await applyMigrations(second.db, (f) => f < "0022")
  await write(second.db, [{ kind: "page", id: "p", x: -120, y: 0 }], 1)
  await applyMigrations(second.db, (f) => f >= "0022" && f !== GONE_POSITIONS)
  assert.equal((await second.request()).repack, "discs")
})

test("the repack is atomic, never changes an off-grid row, backs up every row first, and runs once", async (t) => {
  const { db, call, request } = await setup(t)
  await applyMigrations(db, (f) => f < "0022")
  const seeded = { kind: "page", id: "seeded", x: 136, y: 40 } as const
  const unloaded = { kind: "page", id: "unloaded", x: 392, y: 900 } as const
  const handMoved = { kind: "image", id: "moved", x: 1234.5, y: -77.25 } as const
  await write(db, [seeded, unloaded, { ...handMoved, x: -120 }], 1)
  await write(db, [handMoved], 2)
  await applyMigrations(db, (f) => f >= "0022" && f !== GONE_POSITIONS)
  const before = await request()
  assert.equal(before.repack, "discs")

  const fresh = { kind: "section", id: "new", x: -376, y: 600 } as const
  const body = { version: before.version, positions: [{ ...seeded, x: -632, y: 300 }, { ...handMoved, x: 0, y: 0 }, fresh] }
  assert.equal((await call("POST", `${base}/repack`, { ...body, version: before.version - 1 })).status, 409)
  assert.deepEqual(await request(), before, "a stale repack writes nothing")
  const after = await request("POST", `${base}/repack`, body)
  assert.deepEqual(after, { version: before.version + 1, positions: [{ ...handMoved, placed: true }, fresh, { ...seeded, x: -632, y: 300 }].sort((a, b) => keyOf(a) < keyOf(b) ? -1 : 1).sort((a, b) => a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id < b.id ? -1 : 1) })
  assert.equal(after.positions.find((p) => p.id === "moved")!.x, handMoved.x, "the hand-moved tile kept its place")
  assert.ok(!after.positions.some((p) => p.id === "unloaded"), "a seeded tile the app did not place is dropped, to be placed in its disc when it loads")
  const backup = (await db.prepare("SELECT kind, id, x, y FROM library_positions_before_discs ORDER BY kind, id").all<LibraryPosition>()).results
  assert.deepEqual(backup, before.positions)

  assert.deepEqual(await request("POST", `${base}/repack`, { version: after.version, positions: [{ ...seeded, x: 5000 }] }), after, "a second repack changes nothing")
  assert.deepEqual(await request(), after)

  const restored = await request("POST", `${base}/repack/restore`, { version: after.version })
  assert.deepEqual(restored.positions.find((p) => p.id === "seeded"), seeded)
  assert.deepEqual(restored.positions.find((p) => p.id === "unloaded"), unloaded)
  assert.equal(restored.repack, undefined, "a restored library is not repacked again")
})

test("a realistic library repacks into discs once, keeping hand-moved tiles and every row's integrity", async (t) => {
  const { db, request } = await setup(t)
  await applyMigrations(db, (f) => f < "0022")
  const items = realistic()
  const columns = columnLayout(items, PLAZA)
  const seeded = columns.tiles.map((tile) => toPosition(tile.key, tile))
  await write(db, seeded, 1)
  const pick = (i: number) => seeded[i * 37]!
  const handMoved = [0, 1, 2, 3, 4].map((i) => ({ ...pick(i), x: pick(i).x + 61.5 + i, y: pick(i).y - 33.25 }))
  // The heuristic's one known miss: a drag that ends flush against a tile on the grid lands on the grid.
  const snapped = { ...pick(5), x: pick(5).x + COLUMN + GAP }
  await write(db, [...handMoved, snapped], 2)
  await applyMigrations(db, (f) => f >= "0022" && f !== GONE_POSITIONS)
  const before = await request()
  assert.equal(before.repack, "discs")
  assert.equal(before.positions.length, items.length)

  const stored = new Map(before.positions.map((p) => [keyOf(p), { x: p.x, y: p.y }]))
  const layout = repackIntoDiscs(items, PLAZA, stored)
  const positions = layout.tiles.map((tile) => toPosition(tile.key, tile))
  const after = await request("POST", `${base}/repack`, { version: before.version, positions })
  assert.equal(after.repack, undefined)
  assert.equal(after.version, before.version + 1)
  assert.equal(after.positions.length, before.positions.length, "no row is lost or added")
  const now = new Map(after.positions.map((p) => [keyOf(p), p]))
  for (const p of handMoved) assert.deepEqual(now.get(keyOf(p)), { ...p, placed: true }, "hand-moved tiles never move, and are marked placed")
  assert.notDeepEqual(now.get(keyOf(snapped)), snapped, "the snapped tile was on the grid, so it was repacked")
  const backup = await db.prepare("SELECT count(*) AS n FROM library_positions_before_discs").first<number>("n")
  assert.equal(backup, before.positions.length)
  const moved = after.positions.filter((p) => stored.get(keyOf(p))!.x !== p.x || stored.get(keyOf(p))!.y !== p.y).length
  // Each site is one disc: every tile sits within its disc's radius of the site's centre.
  const sites = new Map<string, Rect[]>()
  for (const tile of layout.tiles) {
    const site = items[tile.index]!.site ?? "uploads"
    if (handMoved.some((p) => keyOf(p) === tile.key)) continue
    sites.set(site, [...(sites.get(site) ?? []), tile])
  }
  const spread: Record<string, number> = {}
  for (const [site, tiles] of sites) {
    const cx = tiles.reduce((s, r) => s + r.x + r.w / 2, 0) / tiles.length
    const cy = tiles.reduce((s, r) => s + r.y + r.h / 2, 0) / tiles.length
    const area = tiles.reduce((s, r) => s + (r.w + GAP) * (r.h + GAP), 0)
    const far = Math.max(...tiles.map((r) => Math.hypot(r.x + r.w / 2 - cx, r.y + r.h / 2 - cy)))
    spread[site] = Math.round(far / Math.sqrt(area / Math.PI) * 100) / 100
    assert.ok(far <= 1.6 * Math.sqrt(area / Math.PI) + COLUMN, `${site} is packed into one disc`)
  }
  for (const a of layout.tiles) for (const b of layout.tiles) {
    if (a === b || (items[a.index]!.site ?? "") === (items[b.index]!.site ?? "")) continue
    assert.ok(!overlap({ x: a.x - SITE_GAP + 1, y: a.y - SITE_GAP + 1, w: a.w + 2 * SITE_GAP - 2, h: a.h + 2 * SITE_GAP - 2 }, b) || handMoved.some((p) => keyOf(p) === a.key || keyOf(p) === b.key), "sites keep their distance")
  }

  const again = repackIntoDiscs(items, PLAZA, new Map(after.positions.map((p) => [keyOf(p), { x: p.x, y: p.y }])))
  assert.deepEqual(await request("POST", `${base}/repack`, { version: after.version, positions: again.tiles.map((tile) => toPosition(tile.key, tile)) }), after, "running it again changes nothing")
  console.log(JSON.stringify({ saves: items.length, rowsBefore: before.positions.length, rowsAfter: after.positions.length, backedUp: backup, moved, kept: handMoved.length, versions: [before.version, after.version], spread }))
})

test("undoing the repack restores moved rows and takes away the positions it gave saves that had none", async (t) => {
  const { db, call, request } = await setup(t)
  await applyMigrations(db, (f) => f < "0022")
  const seeded = { kind: "page", id: "seeded", x: 136, y: 40 } as const
  await write(db, [seeded], 1)
  await applyMigrations(db, (f) => f >= "0022" && f !== GONE_POSITIONS)
  const before = await request()
  const fresh = { kind: "section", id: "new", x: -376, y: 600 } as const
  const after = await request("POST", `${base}/repack`, { version: before.version, positions: [{ ...seeded, x: -632, y: 300 }, fresh] })
  assert.equal((await call("PUT", base, { version: after.version, positions: [seeded], remove: [{ kind: "page", id: "seeded" }] })).status, 400, "a tile both moved and removed is refused")
  assert.equal((await call("PUT", base, { version: after.version, positions: [] })).status, 400, "an empty write is refused")
  assert.equal((await call("PUT", base, { version: after.version - 1, positions: [seeded], remove: [fresh] })).status, 409)
  // Undo and redo of a repack say the tiles were not placed by the user, as the app sends them.
  const undone = await request("PUT", base, { version: after.version, positions: [{ ...seeded, placed: false }], remove: [{ kind: fresh.kind, id: fresh.id }] })
  assert.deepEqual(undone.positions, [seeded], "the save the repack placed has no position again, so it can't overlap a restored one")
  assert.equal(undone.version, after.version + 1)
  const redone = await request("PUT", base, { version: undone.version, positions: [{ ...seeded, x: -632, y: 300, placed: false }, { ...fresh, placed: false }] })
  assert.deepEqual(redone.positions, after.positions)
})
