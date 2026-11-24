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
const repackBody = z.object({ positions: z.array(position).max(2000).superRefine((items, ctx) => {
  const keys = new Set(items.map(({ kind, id }) => `${kind}:${id}`))
  if (keys.size !== items.length) ctx.addIssue({ code: "custom", message: "Duplicate tile" })
}), version: z.int().min(0) })
const restoreBody = z.object({ version: z.int().min(0) })

const currentVersion = "(SELECT coalesce((SELECT version FROM library_position_version WHERE id = 1), 0))"
const incoming = `WITH incoming AS (
  SELECT value ->> '$.kind' AS kind, value ->> '$.id' AS id, value ->> '$.x' AS x, value ->> '$.y' AS y
  FROM json_each(?1)
)`
const advanceVersion = `INSERT INTO library_position_version (id, version)
  SELECT 1, ${currentVersion} + 1`
const setVersion = "ON CONFLICT (id) DO UPDATE SET version = excluded.version"
const insertPositions = "INSERT INTO library_positions (kind, id, x, y) SELECT kind, id, x, y FROM incoming"

// A repack is due until the app has packed this library's sites into discs once (migration 0022).
const repackPending = "coalesce((SELECT pending FROM library_disc_repack WHERE id = 1), 0) = 1"
// Seeded tiles sit on the column grid (see onColumnGrid in home-layout.ts); a tile off it was moved by hand.
const onGrid = (table: string) => `abs((${table}.x + 120) / 256.0 - round((${table}.x + 120) / 256.0)) < 1e-9`

type SnapshotRow = { version: number; repack: number } & (LibraryPosition | { kind: null; id: null; x: null; y: null })

function readSnapshot(db: D1Database) {
  return db.prepare(`SELECT v.version, v.repack, p.kind, p.id, p.x, p.y
    FROM (SELECT ${currentVersion} AS version, ${repackPending} AS repack) v LEFT JOIN library_positions p ON TRUE
    ORDER BY p.kind, p.id`)
}

function snapshot(rows: SnapshotRow[]): LibraryPositionsSnapshot {
  return {
    version: rows[0]!.version,
    positions: rows.flatMap(({ kind, id, x, y }) => kind === null ? [] : [{ kind, id, x, y }]),
    ...(rows[0]!.repack ? { repack: true as const } : {}),
  }
}

export const libraryPositions = new Hono<AppEnv>()
libraryPositions.use("*", async (c, next) => {
  c.header("cache-control", "private, no-store")
  await next()
})

libraryPositions.get("/", async (c) => {
  return c.json(snapshot((await readSnapshot(c.env.DB).all<SnapshotRow>()).results))
})

const limitBody = bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: "Too many position bytes" }, 413) })

libraryPositions.post("/seed", limitBody, async (c) => {
  const parsed = writeBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Invalid library positions" }, 400)
  const db = c.env.DB
  const { positions, version } = parsed.data
  const [before, , , read] = await db.batch<SnapshotRow>([
    db.prepare(`SELECT ${currentVersion} AS version`),
    db.prepare(`${incoming} ${insertPositions} WHERE ${currentVersion} = ?2
      ON CONFLICT (kind, id) DO NOTHING`).bind(JSON.stringify(positions), version),
    db.prepare(`${advanceVersion} WHERE ${currentVersion} = ?1 AND changes() > 0 ${setVersion}`).bind(version),
    readSnapshot(db),
  ])
  if (before!.results[0]!.version !== version) return c.json({ error: "The library layout changed" }, 409)
  return c.json(snapshot(read!.results))
})

/**
 * The one-time repack into discs. Copies every row to library_positions_before_discs first, then writes the new
 * positions. Rows off the column grid are never changed, whatever the request says; rows on it that the request does
 * not place (saves the app has not loaded) are dropped, to be placed in their disc when they load. A second repack, or
 * one in a library that never needed it, changes nothing.
 */
libraryPositions.post("/repack", limitBody, async (c) => {
  const parsed = repackBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Invalid library positions" }, 400)
  const db = c.env.DB
  const { positions, version } = parsed.data
  const ready = `${currentVersion} = ?2 AND ${repackPending}`
  const [before, , , , , , read] = await db.batch<SnapshotRow>([
    db.prepare(`SELECT ${currentVersion} AS version`),
    db.prepare(`INSERT OR IGNORE INTO library_positions_before_discs (kind, id, x, y)
      SELECT kind, id, x, y FROM library_positions WHERE ${ready.replace("?2", "?1")}`).bind(version),
    db.prepare(`${incoming} DELETE FROM library_positions WHERE ${ready} AND ${onGrid("library_positions")}
      AND NOT EXISTS (SELECT 1 FROM incoming i WHERE i.kind = library_positions.kind AND i.id = library_positions.id)`).bind(JSON.stringify(positions), version),
    db.prepare(`${incoming} ${insertPositions} WHERE ${ready}
      ON CONFLICT (kind, id) DO UPDATE SET x = excluded.x, y = excluded.y WHERE ${onGrid("library_positions")}`).bind(JSON.stringify(positions), version),
    db.prepare(`UPDATE library_disc_repack SET pending = 0 WHERE id = 1 AND ${ready.replace("?2", "?1")}`).bind(version),
    db.prepare(`${advanceVersion} WHERE ${currentVersion} = ?1 AND changes() > 0 ${setVersion}`).bind(version),
    readSnapshot(db),
  ])
  if (before!.results[0]!.version !== version) return c.json({ error: "The library layout changed" }, 409)
  return c.json(snapshot(read!.results))
})

/** Puts back every position the repack replaced. A safety net for support: the app has no control that calls it. */
libraryPositions.post("/repack/restore", async (c) => {
  const parsed = restoreBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Invalid version" }, 400)
  const db = c.env.DB
  const { version } = parsed.data
  const [before, , , read] = await db.batch<SnapshotRow>([
    db.prepare(`SELECT ${currentVersion} AS version`),
    db.prepare(`INSERT INTO library_positions (kind, id, x, y) SELECT kind, id, x, y FROM library_positions_before_discs
      WHERE ${currentVersion} = ?1 ON CONFLICT (kind, id) DO UPDATE SET x = excluded.x, y = excluded.y`).bind(version),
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
      ON CONFLICT (kind, id) DO UPDATE SET x = excluded.x, y = excluded.y`).bind(JSON.stringify(positions), version),
    db.prepare(`${advanceVersion} WHERE ${currentVersion} = ?1 ${setVersion}`).bind(version),
    readSnapshot(db),
  ])
  if (!advanced!.meta.changes) return c.json({ error: "The library layout changed" }, 409)
  return c.json(snapshot(read!.results))
})
