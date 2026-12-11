import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import type { LibraryPosition, LibraryPositionsSnapshot } from "../shared/types"
import type { PageWithRef } from "../src/lib/api"
import { app } from "../worker/app"
import { COLUMN, GAP, layoutHome, placedByHand, onColumnGrid, PLAZA, repackIntoDiscs, settleKept, type HomeItem, type Rect } from "../src/components/canvas/home-layout"
import { isCutPage, itemAspect, type CanvasItem } from "../src/components/canvas/types"
import { layoutHome as columnLayout } from "./fixtures/column-layout"
import { applyMigrations } from "./helpers/d1"

// These libraries' tiles are made up, with no page or image saved behind them, and 0036 removes positions whose target
// is gone (gone-positions.test.ts): each repack is tested on a library migrated without it.
const GONE_POSITIONS = "0036_gone_positions.sql"

const base = "/api/library-positions"
const PITCH = COLUMN + GAP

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

const keyOf = (p: Pick<LibraryPosition, "kind" | "id">) => `${p.kind}:${p.id}`
const toPosition = (key: string, p: { x: number; y: number }): LibraryPosition => {
  const i = key.indexOf(":")
  return { kind: key.slice(0, i) as LibraryPosition["kind"], id: key.slice(i + 1), x: p.x, y: p.y }
}
const overlap = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.01 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.01

const page = (id: string, height: number | null): CanvasItem => ({ kind: "page", id, page: { desktopWidth: height ? 1440 : null, desktopHeight: height } as PageWithRef })

test("a page tile shows up to two screens of the page on the home canvas, and its first screen everywhere else", () => {
  const screen = 900
  const cases: [number | null, number, boolean][] = [[null, 1.6, false], [600, 1.6, false], [screen, 1.6, false], [screen * 1.5, 1.6 / 1.5, false], [screen * 2, 0.8, false], [screen * 9, 0.8, true]]
  for (const [height, aspect, cut] of cases) {
    const item = page("p", height)
    assert.ok(Math.abs(itemAspect(item, true) - aspect) < 1e-12, `a ${height ?? "unknown"} px page is ${aspect} on the home canvas`)
    assert.equal(isCutPage(item), cut, `a ${height ?? "unknown"} px page ${cut ? "is" : "is not"} cut and faded, in its DOM tile and the far view alike`)
    assert.equal(itemAspect(item), 1.6, "boards, the Grid view and the inspector keep the first screen")
  }
  const section: CanvasItem = { kind: "section", id: "s", section: { width: 1440, height: 360 } as Extract<CanvasItem, { kind: "section" }>["section"] }
  assert.equal(itemAspect(section, true), itemAspect(section), "sections keep their own shape")
})

test("a vertical nudge in a site of one or two tiles is kept: there is no majority to trust the rebuild by", () => {
  const items: HomeItem[] = [
    { key: "page:solo", site: "solo", aspect: 1.6 },
    ...Array.from({ length: 2 }, (_, i): HomeItem => ({ key: `page:pair-${i}`, site: "pair", aspect: 1.6 })),
    ...Array.from({ length: 6 }, (_, i): HomeItem => ({ key: `page:big-${i}`, site: "big", aspect: 1.6 })),
  ]
  const before = new Map([...columnLayout(items, PLAZA).slots].map(([key, s]) => [key, { x: s.x, y: s.y }]))
  const repacked = new Map([...repackIntoDiscs(items, { w: 0, h: 0 }, before).slots].map(([key, s]) => [key, { x: s.x, y: s.y }]))
  const now = new Map(repacked)
  const nudge = (key: string, dy: number) => now.set(key, { x: repacked.get(key)!.x, y: repacked.get(key)!.y + dy })
  nudge("page:solo", 16)
  nudge("page:pair-0", 16)
  nudge("page:pair-1", -16)
  nudge("page:big-2", 16)
  assert.deepEqual([...placedByHand(items, before, now)].sort(), ["page:big-2", "page:pair-0", "page:pair-1", "page:solo"])
})

test("when both repacks run together, a kept page nudged off a page that grew into it is saved where the app put it", async (t) => {
  const { db, request } = await setup(t)
  await applyMigrations(db, (f) => f < "0022")
  await db.batch([
    db.prepare("INSERT INTO library_positions (kind, id, x, y) VALUES ('page', 'upper', 100.5, 0), ('page', 'lower', 100.5, 166), ('page', 'other', 700.5, 0)"),
  ])
  await applyMigrations(db, (f) => f >= "0022" && f !== GONE_POSITIONS)
  const before = await request()
  assert.equal(before.repack, "discs")
  const kept = settleKept([{ key: "page:upper", aspect: 0.8 }, { key: "page:lower", aspect: 1.6 }], new Map([["page:upper", { x: 100.5, y: 0 }], ["page:lower", { x: 100.5, y: 166 }]]))
  const keep = [...kept].map(([key, p]) => toPosition(key, p))
  const after = await request("POST", `${base}/repack`, { version: before.version, positions: [...keep, { kind: "page", id: "other", x: 0, y: 0 }], keep })
  const row = (id: string) => after.positions.find((p) => p.id === id)
  assert.deepEqual(row("lower"), { kind: "page", id: "lower", x: 100.5, y: COLUMN / 0.8 + GAP, placed: true }, "nudged straight down off the page above")
  assert.deepEqual(row("upper"), { kind: "page", id: "upper", x: 100.5, y: 0, placed: true })
  assert.deepEqual(row("other"), { kind: "page", id: "other", x: 700.5, y: 0, placed: true }, "an off-grid tile the app did not keep still never moves")
})

test("a deleted save's old position holds nothing up: a page dragged into its space keeps exactly where it was put", () => {
  const kept = settleKept([{ key: "page:live", aspect: 0.8 }], new Map([["page:gone", { x: 100.5, y: 0 }], ["page:live", { x: 100.5, y: 30 }]]))
  assert.deepEqual([...kept], [["page:live", { x: 100.5, y: 30 }]])
})

// A library like Chebbers': 6 sites with 40 pages of 1 to 12 screens and about 300 sections between them, a few uploads.
function library() {
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const sites = [["linear", 12], ["stripe", 9], ["vercel", 7], ["ando", 5], ["hone", 4], ["raycast", 3]] as const
  const items: { key: string; site?: string; parent?: string; legacy: number; tall: number }[] = []
  for (const [site, pages] of sites) {
    for (let p = 0; p < pages; p++) {
      const it = page(`${site}-${p}`, Math.round(900 * (0.8 + random() * 11)))
      items.push({ key: `page:${site}-${p}`, site, legacy: itemAspect(it), tall: itemAspect(it, true) })
      for (let s = 0; s < 6 + (p % 3); s++) {
        const aspect = 0.8 + random() * 3
        items.push({ key: `section:${site}-${p}-${s}`, site, parent: `page:${site}-${p}`, legacy: aspect, tall: aspect })
      }
    }
  }
  for (let i = 0; i < 6; i++) {
    const aspect = 0.7 + random()
    items.push({ key: `image:upload-${i}`, legacy: aspect, tall: aspect })
  }
  return items.sort(() => random() - 0.5)
}
const as = (items: ReturnType<typeof library>, which: "legacy" | "tall"): HomeItem[] => items.map(({ key, site, parent, ...a }) => ({ key, site, parent, aspect: a[which] }))

test("migration 0023 marks only libraries with positions for the tall repack, after or together with the disc repack", async (t) => {
  const { db, request } = await setup(t)
  await applyMigrations(db)
  assert.deepEqual(await request(), { version: 0, positions: [] }, "a new library never repacks")
  const discs = await setup(t)
  await applyMigrations(discs.db, (f) => f < "0022")
  await discs.db.prepare("INSERT INTO library_positions (kind, id, x, y) VALUES ('page', 'p', -120, 0)").run()
  await applyMigrations(discs.db, (f) => f >= "0022" && f !== GONE_POSITIONS)
  assert.equal((await discs.request()).repack, "discs", "a library still in columns repacks into discs, which does both")
  const done = await setup(t)
  await applyMigrations(done.db, (f) => f < "0023")
  await done.db.batch([
    done.db.prepare("INSERT INTO library_positions (kind, id, x, y) VALUES ('page', 'p', 0, 0)"),
    done.db.prepare("INSERT INTO library_positions_before_discs (kind, id, x, y) VALUES ('page', 'p', -120, 0)"),
    done.db.prepare("UPDATE library_disc_repack SET pending = 0"),
  ])
  await applyMigrations(done.db, (f) => f >= "0023" && f !== GONE_POSITIONS)
  assert.deepEqual(await done.request(), { version: 0, positions: [{ kind: "page", id: "p", x: 0, y: 0 }], repack: "tall", discs: [{ kind: "page", id: "p", x: -120, y: 0 }] })
})

test("the tall repack keeps exactly the tiles moved since the disc repack, packs the rest at their new heights, and runs once", async (t) => {
  const { db, call, request } = await setup(t)
  await applyMigrations(db, (f) => f < "0023")
  let items = library()
  // The library in columns, a few tiles moved by hand then, and the disc repack of 2026-11-25 as the app ran it, with the plaza closed.
  const columns = new Map([...columnLayout(as(items, "legacy"), PLAZA).slots].map(([key, s]) => [key, { x: s.x, y: s.y }]))
  const columnMoves = [items[3]!, items[40]!].map((it, i) => it.key)
  columnMoves.forEach((key, i) => columns.set(key, { x: 2500.5 + i * 300, y: -900.25 }))
  const discs = repackIntoDiscs(as(items, "legacy"), { w: 0, h: 0 }, columns)
  const repacked = new Map([...discs.slots].map(([key, s]) => [key, { x: s.x, y: s.y }]))

  // Since then: a tile dragged anywhere, one dropped flush on the grid (the grid test's miss), a page dragged under another
  // dragged page so that it grows into it, three new saves seeded around the discs, and one deleted.
  const pageIn = (site: string, n = 0) => items.filter((it) => it.site === site && it.key.startsWith("page:"))[n]!.key
  const now = new Map(repacked)
  const free = pageIn("stripe"), snapped = pageIn("vercel"), upper = pageIn("linear", 1), lower = pageIn("linear", 2)
  now.set(free, { x: 4000.75, y: 1200.5 })
  now.set(snapped, { x: repacked.get(snapped)!.x + 3 * PITCH, y: repacked.get(snapped)!.y })
  now.set(upper, { x: -3000.5, y: -3000 })
  now.set(lower, { x: -3000.5, y: -3000 + COLUMN / 1.6 + GAP })
  const deleted = items.find((it) => it.site === "hone" && it.key.startsWith("section:"))!.key
  items = items.filter((it) => it.key !== deleted)
  now.delete(deleted)
  const added = ["page:stripe-new", "section:linear-0-new", "image:upload-new"]
  items = [{ key: added[0]!, site: "stripe", legacy: 1.6, tall: 0.8 }, { key: added[1]!, site: "linear", parent: "page:linear-0", legacy: 2, tall: 2 }, { key: added[2]!, legacy: 1, tall: 1 }, ...items]
  const seeded = layoutHome(as(items, "legacy"), PLAZA, undefined, now)
  for (const key of added.slice(0, 2)) now.set(key, seeded.slots.get(key)!)
  const handMoved = [...columnMoves, free, snapped, upper, lower]
  // A save the feed doesn't load (past its 400 newest), which may have been moved by hand: the app can't tell.
  const unloaded = "section:older-0"
  now.set(unloaded, { x: 9999.5, y: 50.25 })

  await db.batch([
    ...[...columns].map(([key, p]) => { const { kind, id } = toPosition(key, p); return db.prepare("INSERT INTO library_positions_before_discs (kind, id, x, y) VALUES (?, ?, ?, ?)").bind(kind, id, p.x, p.y) }),
    ...[...now].map(([key, p]) => { const { kind, id } = toPosition(key, p); return db.prepare("INSERT INTO library_positions (kind, id, x, y) VALUES (?, ?, ?, ?)").bind(kind, id, p.x, p.y) }),
    db.prepare("UPDATE library_disc_repack SET pending = 0"),
    db.prepare("INSERT INTO library_position_version (id, version) VALUES (1, 9)"),
  ])
  await applyMigrations(db, (f) => f >= "0023" && f !== GONE_POSITIONS)
  const before = await request()
  assert.equal(before.repack, "tall")
  assert.equal(before.discs!.length, columns.size)

  // What the app does on load (canvas-home.tsx).
  const stored = new Map(before.positions.map((p) => [keyOf(p), p]))
  const moved = placedByHand(as(items, "legacy"), new Map(before.discs!.map((p) => [keyOf(p), p])), stored)
  assert.deepEqual([...moved].sort(), [...handMoved].sort(), "exactly the tiles moved by hand, including one dropped on the grid")
  const kept = settleKept(as(items, "tall"), new Map([...stored].filter(([key, p]) => p.placed || moved.has(key))))
  const layout = layoutHome(as(items, "tall"), PLAZA, undefined, kept, true)
  const positions = layout.tiles.map((tile) => toPosition(tile.key, tile))
  const keep = [...kept].map(([key, p]) => toPosition(key, p))
  assert.equal((await call("POST", `${base}/repack`, { version: before.version - 1, positions, keep })).status, 409)
  assert.deepEqual(await request(), before, "a stale repack writes nothing")
  const after = await request("POST", `${base}/repack`, { version: before.version, positions, keep })

  assert.equal(after.repack, undefined)
  assert.equal(after.version, before.version + 1)
  const rows = new Map(after.positions.map((p) => [keyOf(p), p]))
  assert.equal(rows.size, items.length + 1, "every save has one row, the unplaced one included")
  assert.deepEqual(rows.get(unloaded), { kind: "section", id: "older-0", x: 9999.5, y: 50.25 }, "a save the app has not loaded keeps its position")
  for (const key of handMoved) {
    const row = rows.get(key)!
    assert.equal(row.placed, true, `${key} is marked placed`)
    assert.equal(row.x, stored.get(key)!.x, `${key} stays in its column`)
    if (key !== lower) assert.equal(row.y, stored.get(key)!.y, `${key} stays exactly where it was`)
  }
  const upperTall = COLUMN / items.find((it) => it.key === upper)!.tall
  assert.equal(rows.get(lower)!.y, Math.max(stored.get(lower)!.y, stored.get(upper)!.y + upperTall + GAP), "the page under a page that grew is nudged straight down off it, no further")
  assert.equal(after.positions.filter((p) => p.placed).length, handMoved.length, "nothing else is marked placed")
  for (const key of added.slice(0, 2)) assert.ok(onColumnGrid(rows.get(key)!.x), `seeded ${key} was repacked`)
  const tiles = layout.tiles
  for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) assert.ok(!overlap(tiles[i]!, tiles[j]!), `${tiles[i]!.key} overlaps ${tiles[j]!.key}`)
  for (const tile of tiles) {
    const item = items.find((it) => it.key === tile.key)!
    assert.ok(Math.abs(tile.h - COLUMN / item.tall) < 1e-9, `${tile.key} is laid out at its new height`)
  }
  const backup = await db.prepare("SELECT count(*) AS n FROM library_positions_before_tall").first<number>("n")
  assert.equal(backup, before.positions.length, "every row was backed up first")

  assert.deepEqual(await request("POST", `${base}/repack`, { version: after.version, positions: positions.map((p) => ({ ...p, x: p.x + 5 })), keep: [] }), after, "a second repack changes nothing")
  const again = layoutHome(as(items, "tall"), PLAZA, undefined, new Map(after.positions.map((p) => [keyOf(p), p])))
  assert.deepEqual(again.tiles.map((tile) => toPosition(tile.key, tile)).sort((a, b) => keyOf(a) < keyOf(b) ? -1 : 1), after.positions.filter((p) => keyOf(p) !== unloaded).map(({ placed, ...p }) => p), "loading again lays every tile where it is stored")

  // From now on a move marks its tile, and its undo takes the mark away again.
  const row = after.positions.find((p) => !p.placed)!
  const dragged = await request("PUT", base, { version: after.version, positions: [{ ...row, x: row.x + 31.5 }] })
  assert.equal(dragged.positions.find((p) => keyOf(p) === keyOf(row))!.placed, true)
  const undone = await request("PUT", base, { version: dragged.version, positions: [{ ...row, placed: false }] })
  assert.deepEqual(undone.positions.find((p) => keyOf(p) === keyOf(row)), row)

  // A save added after the repack and moved by hand is not the repack's to take back.
  const later = { kind: "section" as const, id: "later-0", x: 5000.5, y: 120 }
  const placedLater = await request("PUT", base, { version: undone.version, positions: [later] })
  const restored = await request("POST", `${base}/repack/restore`, { version: placedLater.version, from: "tall" })
  for (const p of before.positions) assert.deepEqual(restored.positions.find((q) => keyOf(q) === keyOf(p)), p, `${keyOf(p)} is restored`)
  assert.equal(restored.positions.length, before.positions.length + 1, "the saves the repack placed for the first time are unplaced again, not left on top")
  assert.deepEqual(restored.positions.find((p) => p.id === later.id), { ...later, placed: true }, "and a save placed by hand since keeps its place")
  assert.equal(restored.repack, undefined, "a restored library is not repacked again")

  console.log(JSON.stringify({
    saves: items.length, rowsBefore: before.positions.length, rowsAfter: after.positions.length, backedUp: backup,
    handMoved: handMoved.length, keptPlaced: after.positions.filter((p) => p.placed).length,
    repacked: after.positions.filter((p) => !p.placed && (stored.get(keyOf(p))?.x !== p.x || stored.get(keyOf(p))?.y !== p.y)).length,
    pagesTaller: items.filter((it) => it.key.startsWith("page:") && it.tall < it.legacy).length, versions: [before.version, after.version],
  }))
})

test("pinned tiles keep their place and the others are nudged off them", () => {
  const items: HomeItem[] = [{ key: "page:pinned", aspect: 0.5 }, { key: "page:old", aspect: 1.6 }]
  const kept = settleKept(items, new Map([["page:pinned", { x: 0, y: 100 }], ["page:old", { x: 0, y: 50 }]]), (key) => key === "page:pinned")
  assert.deepEqual(kept.get("page:pinned"), { x: 0, y: 100 })
  assert.ok(kept.get("page:old")!.y >= 100 + COLUMN / 0.5, "the unpinned tile moves below the pinned one")
})
