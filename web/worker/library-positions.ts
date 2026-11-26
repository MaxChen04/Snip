import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import type { LibraryPosition, LibraryPositionsSnapshot } from "../shared/types"
import type { AppEnv } from "./auth"

const coordinate = z.number().min(-1e9).max(1e9)
const position = z.object({
  kind: z.enum(["page", "section", "animation", "image", "website"]),
  id: z.string().regex(/^[a-zA-Z0-9_:-]{1,128}$/),
  x: coordinate,
  y: coordinate,
  placed: z.boolean().optional(),
})
const positions = z.array(position).min(1).max(2000).superRefine((items, ctx) => {
  const keys = new Set(items.map(({ kind, id }) => `${kind}:${id}`))
  if (keys.size !== items.length) ctx.addIssue({ code: "custom", message: "Duplicate tile" })
})
const writeBody = z.object({ positions, version: z.int().min(0) })
const tileKey = position.pick({ kind: true, id: true })
// A move, or an undo of the repack: the undo also takes away the positions the repack gave saves that had none.
const moveBody = z.object({ positions: z.array(position).max(2000), remove: z.array(tileKey).max(2000).optional(), version: z.int().min(0) })
  .refine((b) => b.positions.length + (b.remove?.length ?? 0) > 0)
  .superRefine((b, ctx) => {
    const keys = new Set([...b.positions, ...(b.remove ?? [])].map(({ kind, id }) => `${kind}:${id}`))
    if (keys.size !== b.positions.length + (b.remove?.length ?? 0)) ctx.addIssue({ code: "custom", message: "Duplicate tile" })
  })
// keep: the tiles the app found the user had moved; they keep the position the request gives them and are marked placed.
const repackBody = z.object({ positions: z.array(position).max(2000).superRefine((items, ctx) => {
  const keys = new Set(items.map(({ kind, id }) => `${kind}:${id}`))
  if (keys.size !== items.length) ctx.addIssue({ code: "custom", message: "Duplicate tile" })
}), keep: z.array(tileKey).max(2000).optional(), version: z.int().min(0) })
const restoreBody = z.object({ version: z.int().min(0), from: z.enum(["discs", "tall"]).optional() })

const currentVersion = "(SELECT coalesce((SELECT version FROM library_position_version WHERE id = 1), 0))"
// A position written without `placed` was put there by the user (a move); undo and redo say so explicitly.
const incoming = `WITH incoming AS (
  SELECT value ->> '$.kind' AS kind, value ->> '$.id' AS id, value ->> '$.x' AS x, value ->> '$.y' AS y, coalesce(value ->> '$.placed', 1) AS placed
  FROM json_each(?1)
)`
const advanceVersion = `INSERT INTO library_position_version (id, version)
  SELECT 1, ${currentVersion} + 1`
const setVersion = "ON CONFLICT (id) DO UPDATE SET version = excluded.version"
const insertPositions = "INSERT INTO library_positions (kind, id, x, y, placed) SELECT kind, id, x, y, placed FROM incoming"

// A repack is due until the app has packed this library's sites into discs once (migration 0022), and again once its
// page tiles grew to two screens (migration 0023). One repack does both.
const discsPending = "coalesce((SELECT discs FROM library_repack WHERE id = 1), 0) = 1"
const tallPending = "coalesce((SELECT tall FROM library_repack WHERE id = 1), 0) = 1"
const repackPending = `(${discsPending} OR ${tallPending})`
// Seeded tiles sit on the column grid (see onColumnGrid in home-layout.ts); a tile off it was moved by hand.
const onGrid = (table: string) => `abs((${table}.x + 120) / 256.0 - round((${table}.x + 120) / 256.0)) < 1e-9`

type SnapshotRow = { version: number; repack: "discs" | "tall" | null } & ({ kind: LibraryPosition["kind"]; id: string; x: number; y: number; placed: number } | { kind: null; id: null; x: null; y: null; placed: null })

function readSnapshot(db: D1Database) {
  return db.prepare(`SELECT v.version, v.repack, p.kind, p.id, p.x, p.y, p.placed
    FROM (SELECT ${currentVersion} AS version, CASE WHEN ${discsPending} THEN 'discs' WHEN ${tallPending} THEN 'tall' END AS repack) v
    LEFT JOIN library_positions p ON TRUE
    ORDER BY p.kind, p.id`)
}

function snapshot(rows: SnapshotRow[], discs?: LibraryPosition[]): LibraryPositionsSnapshot {
  const repack = rows[0]!.repack
  return {
    version: rows[0]!.version,
    positions: rows.flatMap((row) => row.kind === null ? [] : [row.placed ? { kind: row.kind, id: row.id, x: row.x, y: row.y, placed: true } : { kind: row.kind, id: row.id, x: row.x, y: row.y }]),
    ...(repack ? { repack } : {}),
    ...(repack === "tall" && discs?.length ? { discs } : {}),
  }
}

export const libraryPositions = new Hono<AppEnv>()
libraryPositions.use("*", async (c, next) => {
  c.header("cache-control", "private, no-store")
  await next()
})

libraryPositions.get("/", async (c) => {
  const db = c.env.DB
  const [read, discs] = await db.batch([
    readSnapshot(db),
    db.prepare(`SELECT kind, id, x, y FROM library_positions_before_discs WHERE ${tallPending} AND NOT ${discsPending} ORDER BY kind, id`),
  ])
  return c.json(snapshot(read!.results as SnapshotRow[], discs!.results as LibraryPosition[]))
})

const limitBody = bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: "Too many position bytes" }, 413) })

libraryPositions.post("/seed", limitBody, async (c) => {
  const parsed = writeBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Invalid library positions" }, 400)
  const db = c.env.DB
  const { positions, version } = parsed.data
  const [before, , , read] = await db.batch<SnapshotRow>([
    db.prepare(`SELECT ${currentVersion} AS version`),
    db.prepare(`${incoming} INSERT INTO library_positions (kind, id, x, y) SELECT kind, id, x, y FROM incoming WHERE ${currentVersion} = ?2
      ON CONFLICT (kind, id) DO NOTHING`).bind(JSON.stringify(positions), version),
    db.prepare(`${advanceVersion} WHERE ${currentVersion} = ?1 AND changes() > 0 ${setVersion}`).bind(version),
    readSnapshot(db),
  ])
  if (before!.results[0]!.version !== version) return c.json({ error: "The library layout changed" }, 409)
  return c.json(snapshot(read!.results))
})

/**
 * The one-time repack, into discs (migration 0022) and for taller page tiles (0023). Copies every row to the backup of
 * each repack that is due first, then writes the new positions. Tiles the user placed keep their positions whatever the
 * request says: rows marked placed, and while the disc repack is due rows off the column grid (a library laid out in
 * columns marked nothing). Those, and the tiles in `keep`, end up marked placed; every other row the request places is
 * not. A kept tile takes the request's position, which only ever nudges it down off a page that grew into it. While the
 * disc repack is due, unplaced rows the request leaves out (saves the app has not loaded) are dropped, to be placed in
 * their disc when they load; the tall repack leaves them as they are, since a save it can't see may have been moved by
 * hand. A second repack, or one in a library that never needed it, changes nothing.
 */
libraryPositions.post("/repack", limitBody, async (c) => {
  const parsed = repackBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Invalid library positions" }, 400)
  const db = c.env.DB
  const { positions, keep = [], version } = parsed.data
  const ready = (v: string) => `${currentVersion} = ${v} AND ${repackPending}`
  const offGrid = `(${discsPending} AND NOT ${onGrid("library_positions")})`
  const handMoved = `(library_positions.placed = 1 OR ${offGrid})`
  // A kept tile takes the request's position (the app may nudge it off a tile that grew into it); any other off-grid or
  // placed one never moves.
  const frozen = `(excluded.placed = 0 AND ${handMoved})`
  const kept = `kept AS (SELECT value ->> '$.kind' AS kind, value ->> '$.id' AS id FROM json_each(?3))`
  const [before, , , , , , , , read] = await db.batch<SnapshotRow>([
    db.prepare(`SELECT ${currentVersion} AS version`),
    db.prepare(`INSERT OR IGNORE INTO library_positions_before_discs (kind, id, x, y)
      SELECT kind, id, x, y FROM library_positions WHERE ${ready("?1")} AND ${discsPending}`).bind(version),
    db.prepare(`INSERT OR IGNORE INTO library_positions_before_tall (kind, id, x, y, placed)
      SELECT kind, id, x, y, placed FROM library_positions WHERE ${ready("?1")} AND ${tallPending}`).bind(version),
    db.prepare(`${incoming} INSERT OR IGNORE INTO library_positions_tall_added (kind, id) SELECT kind, id FROM incoming i WHERE ${ready("?2")} AND ${tallPending}
      AND NOT EXISTS (SELECT 1 FROM library_positions p WHERE p.kind = i.kind AND p.id = i.id)`).bind(JSON.stringify(positions), version),
    db.prepare(`${incoming} DELETE FROM library_positions WHERE ${ready("?2")} AND ${discsPending} AND NOT ${handMoved}
      AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i.kind = library_positions.kind AND i.id = library_positions.id)`).bind(JSON.stringify(positions), version),
    db.prepare(`${incoming}, ${kept} INSERT INTO library_positions (kind, id, x, y, placed)
      SELECT kind, id, x, y, EXISTS (SELECT 1 FROM kept k WHERE k.kind = incoming.kind AND k.id = incoming.id) FROM incoming WHERE ${ready("?2")}
      ON CONFLICT (kind, id) DO UPDATE SET
        x = CASE WHEN ${frozen} THEN library_positions.x ELSE excluded.x END,
        y = CASE WHEN ${frozen} THEN library_positions.y ELSE excluded.y END,
        placed = CASE WHEN excluded.placed = 1 OR ${handMoved} THEN 1 ELSE 0 END`).bind(JSON.stringify(positions), version, JSON.stringify(keep)),
    db.prepare(`UPDATE library_repack SET discs = 0, tall = 0 WHERE id = 1 AND ${ready("?1")}`).bind(version),
    db.prepare(`${advanceVersion} WHERE ${currentVersion} = ?1 AND changes() > 0 ${setVersion}`).bind(version),
    readSnapshot(db),
  ])
  if (before!.results[0]!.version !== version) return c.json({ error: "The library layout changed" }, 409)
  return c.json(snapshot(read!.results))
})

/**
 * Puts back every position a repack replaced: the disc repack's (from "discs", the default) or the one for taller page
 * tiles ("tall"), which also takes away the positions it gave saves that had none and nobody has moved since, so they are
 * placed afresh rather than left on top of restored tiles. A safety net for support: the app has no control that calls it.
 */
libraryPositions.post("/repack/restore", async (c) => {
  const parsed = restoreBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Invalid version" }, 400)
  const db = c.env.DB
  const { version, from = "discs" } = parsed.data
  const restore = from === "tall"
    ? `INSERT INTO library_positions (kind, id, x, y, placed) SELECT kind, id, x, y, placed FROM library_positions_before_tall
      WHERE ${currentVersion} = ?1 ON CONFLICT (kind, id) DO UPDATE SET x = excluded.x, y = excluded.y, placed = excluded.placed`
    : `INSERT INTO library_positions (kind, id, x, y) SELECT kind, id, x, y FROM library_positions_before_discs
      WHERE ${currentVersion} = ?1 ON CONFLICT (kind, id) DO UPDATE SET x = excluded.x, y = excluded.y`
  const [before, , , , read] = await db.batch<SnapshotRow>([
    db.prepare(`SELECT ${currentVersion} AS version`),
    db.prepare(from === "tall"
      ? `DELETE FROM library_positions WHERE ${currentVersion} = ?1 AND placed = 0
        AND EXISTS (SELECT 1 FROM library_positions_tall_added a WHERE a.kind = library_positions.kind AND a.id = library_positions.id)`
      : `SELECT 1 WHERE ?1 IS NULL`).bind(version),
    db.prepare(restore).bind(version),
    db.prepare(`${advanceVersion} WHERE ${currentVersion} = ?1 AND changes() > 0 ${setVersion}`).bind(version),
    readSnapshot(db),
  ])
  if (before!.results[0]!.version !== version) return c.json({ error: "The library layout changed" }, 409)
  return c.json(snapshot(read!.results))
})

libraryPositions.put("/", limitBody, async (c) => {
  const parsed = moveBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Invalid library positions or version" }, 400)
  const db = c.env.DB
  const { version, positions, remove = [] } = parsed.data
  const [, , advanced, read] = await db.batch<SnapshotRow>([
    db.prepare(`${incoming} DELETE FROM library_positions WHERE ${currentVersion} = ?2
      AND EXISTS (SELECT 1 FROM incoming i WHERE i.kind = library_positions.kind AND i.id = library_positions.id)`).bind(JSON.stringify(remove), version),
    db.prepare(`${incoming} ${insertPositions} WHERE ${currentVersion} = ?2
      ON CONFLICT (kind, id) DO UPDATE SET x = excluded.x, y = excluded.y, placed = excluded.placed`).bind(JSON.stringify(positions), version),
    db.prepare(`${advanceVersion} WHERE ${currentVersion} = ?1 ${setVersion}`).bind(version),
    readSnapshot(db),
  ])
  if (!advanced!.meta.changes) return c.json({ error: "The library layout changed" }, 409)
  return c.json(snapshot(read!.results))
})
