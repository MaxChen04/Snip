import { Hono } from "hono"
import {
  ASSET_LIMITS,
  ASSET_ROLES,
  ASSET_SOURCES,
  DEFAULT_ASSET_LIMIT_BYTES,
  type AssetRole,
  type AssetStorage,
  type AssetsStatus,
  type PageAsset,
  type PageAssetUpload,
} from "../shared/types"
import type { AppEnv } from "./auth"

// A page's images, icons, videos and animations (migration 0031): what the agent may send, where its files may go, and how
// the app and MCP read them. Files are content-addressed under the capture's own prefix, so they share its lifecycle:
// deleting or recapturing a website deletes them, and a move to cloud copies them with the rest of refs/.

type Row = Record<string, unknown>

/** File types an asset may be stored as, by extension. Video bodies are never stored. */
export const ASSET_MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
  ico: "image/x-icon", bmp: "image/bmp", jxl: "image/jxl", json: "application/json", lottie: "application/zip", riv: "application/octet-stream",
}
const THUMB_MIME: Record<string, string> = { webp: "image/webp", png: "image/png", jpg: "image/jpeg" }

const FILE_RE = new RegExp(`^assets/([0-9a-f]{64})\\.(${Object.keys(ASSET_MIME).join("|")})$`)
const THUMB_RE = /^assets\/([0-9a-f]{64})-thumb\.(webp|png|jpg)$/

export type AssetFile = { kind: "file" | "thumb"; sha256: string; mime: string }

/** What an upload under a capture's assets/ folder is, from its key alone: a file named by its SHA-256, or that file's preview. */
export function assetFile(key: string, prefix: string): AssetFile | null {
  if (!key.startsWith(prefix)) return null
  const rest = key.slice(prefix.length)
  const file = FILE_RE.exec(rest)
  if (file) return { kind: "file", sha256: file[1]!, mime: ASSET_MIME[file[2]!]! }
  const thumb = THUMB_RE.exec(rest)
  return thumb ? { kind: "thumb", sha256: thumb[1]!, mime: THUMB_MIME[thumb[2]!]! } : null
}

/** SVG that could run anything when opened on its own. The agent strips these; the Worker refuses an SVG that still has them. */
export const UNSAFE_SVG = /<\s*([\w-]+:)?(script|foreignObject|iframe|embed|object|meta|link|handler)\b|\son[a-z]+\s*=|(java|vb)script\s*:|<!ENTITY|<\?xml-stylesheet|@import|\s([\w-]+:)?href\s*=\s*(?!["']?\s*(#|data:image\/(png|jpe?g|gif|webp|avif);))|attributeName\s*=\s*["']?\s*([\w-]+:)?(href|on[a-z]+)\b|url\(\s*["']?\s*(?!#|data:image\/(png|jpe?g|gif|webp|avif);)/i

/**
 * Whether an SVG's text could run or fetch anything: the pattern above, checked after character references are spelled out so that
 * `&#106;avascript:` or `javascript&colon;` can't hide from it, and again without tabs and newlines, which browsers drop from URLs.
 * The pattern reads the whole text, so a drawing whose own words look like an attribute is refused too: it costs that one asset.
 * The agent runs the same check before it uploads.
 */
export function unsafeSvg(text: string) {
  const spelled = text
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&(colon|tab|newline);/gi, (_, n: string) => ({ colon: ":", tab: "\t", newline: "\n" })[n.toLowerCase()]!)
  return UNSAFE_SVG.test(spelled) || UNSAFE_SVG.test(spelled.replace(/[\t\n\r]/g, ""))
}

/** SVG text, or null when it isn't plain UTF-8: a UTF-16 or other declared encoding would be read differently by a browser than by the check. */
function svgText(body: ArrayBuffer) {
  const head = new Uint8Array(body, 0, Math.min(body.byteLength, 4))
  if ((head[0] === 0xfe && head[1] === 0xff) || (head[0] === 0xff && head[1] === 0xfe) || new Uint8Array(body).includes(0)) return null
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body)
    const declared = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([^"']*)["']/i.exec(text.replace(/^\uFEFF/, ""))?.[1]
    return declared && !/^utf-?8$/i.test(declared) ? null : text
  } catch {
    return null
  }
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("")

/**
 * Checks an asset file before it is stored: within its size cap, an SVG with nothing active in it, and a file whose bytes hash to the
 * name it is stored under. Returns the error to answer with, or null.
 */
export async function checkAssetBody(file: AssetFile, body: ArrayBuffer): Promise<string | null> {
  const cap = file.kind === "thumb" ? ASSET_LIMITS.thumbBytes : ASSET_LIMITS.fileBytes
  if (body.byteLength > cap) return "asset too large"
  if (file.mime === "image/svg+xml") {
    const text = svgText(body)
    if (text === null || unsafeSvg(text)) return "unsafe svg"
  }
  if (file.kind === "file" && hex(await crypto.subtle.digest("SHA-256", body)) !== file.sha256) return "asset hash mismatch"
  return null
}

/** A request body, or null as soon as its declared length or the bytes read so far pass `cap`. */
export async function readCapped(req: Request, cap: number): Promise<ArrayBuffer | null> {
  if (Number(req.headers.get("content-length") ?? 0) > cap) return null
  if (!req.body) return new ArrayBuffer(0)
  const out = new Uint8Array(cap)
  let length = 0
  const reader = req.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out.slice(0, length).buffer
    if (length + value.byteLength > cap) {
      await reader.cancel()
      return null
    }
    out.set(value, length)
    length += value.byteLength
  }
}

const int = (n: unknown, min: number, max: number) => typeof n === "number" && Number.isInteger(n) && n >= min && n <= max
const finite = (n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e6
const textOrNull = (s: unknown, max: number) => s === null || (typeof s === "string" && s.length <= max)

/** Assets as the agent sends them with a page: known roles and sources, files under this capture's assets/ folder, within the caps. */
export function validAssets(assets: unknown, prefix: string): assets is PageAssetUpload[] {
  if (!Array.isArray(assets) || assets.length > ASSET_LIMITS.perPage) return false
  const pageFiles = new Map<string, number>()
  for (const a of assets as Record<string, unknown>[]) {
    if (!a || typeof a !== "object") return false
    const sha = a.sha256
    if (sha !== null && !(typeof sha === "string" && /^[0-9a-f]{64}$/.test(sha))) return false
    if (a.key === null) {
      if (sha !== null || a.role !== "video" || a.bytes !== 0) return false
    } else {
      const file = typeof a.key === "string" ? assetFile(a.key, prefix) : null
      if (!file || file.kind !== "file" || file.sha256 !== sha || pageFiles.has(a.key as string)) return false
    }
    if (a.thumbKey !== null) {
      const thumb = typeof a.thumbKey === "string" ? assetFile(a.thumbKey, prefix) : null
      if (!thumb || thumb.kind !== "thumb") return false
    }
    if (!(typeof a.mime === "string" && a.mime.length <= 100)) return false
    if (!int(a.bytes, 0, ASSET_LIMITS.fileBytes) || !int(a.thumbBytes, 0, ASSET_LIMITS.thumbBytes)) return false
    if (!(a.width === null || int(a.width, 0, 100_000)) || !(a.height === null || int(a.height, 0, 100_000))) return false
    if (!(ASSET_ROLES as readonly unknown[]).includes(a.role) || !(ASSET_SOURCES as readonly unknown[]).includes(a.source)) return false
    if (!textOrNull(a.url, 2048) || (typeof a.url === "string" && !/^https?:\/\//i.test(a.url))) return false
    if (!textOrNull(a.alt, 300)) return false
    if (!(a.section === null || int(a.section, 0, 63))) return false
    if (!(a.rect === null || (Array.isArray(a.rect) && a.rect.length === 4 && a.rect.every(finite)))) return false
    if (typeof a.visible !== "boolean" || !int(a.uses, 1, 100_000)) return false
    if (typeof a.key === "string") pageFiles.set(a.key, a.bytes as number)
  }
  return [...pageFiles.values()].reduce((sum, n) => sum + n, 0) <= ASSET_LIMITS.pageBytes
}

/**
 * The assets of a page that can be kept: each one checked on its own, so one the Worker can't accept is left out rather than costing
 * the whole page, then the page caps applied in the agent's order. Null when the list isn't a list at all.
 */
export function usableAssets(assets: unknown, prefix: string): PageAssetUpload[] | null {
  if (!Array.isArray(assets)) return null
  const kept: PageAssetUpload[] = []
  const keys = new Set<string>()
  let bytes = 0
  for (const a of assets) {
    if (kept.length >= ASSET_LIMITS.perPage) break
    if (!validAssets([a], prefix)) continue
    const { key, bytes: size } = a as PageAssetUpload
    if (key !== null && (keys.has(key) || bytes + size > ASSET_LIMITS.pageBytes)) continue
    if (key !== null) {
      keys.add(key)
      bytes += size
    }
    kept.push(a as PageAssetUpload)
  }
  return kept
}

const ASSET_COLUMNS = `id, page_id, reference_id, ord, sha256, file_key, thumb_key, mime, bytes, thumb_bytes, width, height, role, source, source_url, alt, section, rect_json, visible, uses`
const CHUNK = 50

/**
 * Statements that store a page's assets and say why it has what it has, for the batch that inserts the page (they store nothing
 * once it is gone). A JSON array per statement keeps a page with hundreds of assets to a handful of statements.
 */
export function assetStatements(db: D1Database, pageId: string, referenceId: string, assets: PageAssetUpload[], status: AssetsStatus) {
  const rows = assets.map((a, ord) => ({
    id: crypto.randomUUID().replace(/-/g, "").slice(0, 16), ord, sha256: a.sha256, key: a.key, thumbKey: a.thumbKey, mime: a.mime, bytes: a.bytes, thumbBytes: a.thumbBytes,
    width: a.width, height: a.height, role: a.role, source: a.source, url: a.url, alt: a.alt, section: a.section, rect: a.rect ? JSON.stringify(a.rect) : null,
    visible: a.visible ? 1 : 0, uses: a.uses,
  }))
  const stmts: D1PreparedStatement[] = []
  for (let i = 0; i < rows.length; i += CHUNK) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO page_assets (${ASSET_COLUMNS})
           SELECT j.value ->> 'id', ?1, ?2, j.value ->> 'ord', j.value ->> 'sha256', j.value ->> 'key', j.value ->> 'thumbKey', j.value ->> 'mime', j.value ->> 'bytes',
             j.value ->> 'thumbBytes', j.value ->> 'width', j.value ->> 'height', j.value ->> 'role', j.value ->> 'source', j.value ->> 'url', j.value ->> 'alt',
             j.value ->> 'section', j.value ->> 'rect', j.value ->> 'visible', j.value ->> 'uses'
           FROM json_each(?3) j WHERE EXISTS (SELECT 1 FROM pages WHERE id = ?1)`,
        )
        .bind(pageId, referenceId, JSON.stringify(rows.slice(i, i + CHUNK))),
    )
  }
  stmts.push(db.prepare(`UPDATE pages SET assets_status = ?, asset_count = ? WHERE id = ?`).bind(status, rows.length, pageId))
  return stmts
}

export function toAsset(r: Row): PageAsset {
  return {
    id: r.id as string,
    pageId: r.page_id as string,
    referenceId: r.reference_id as string,
    sha256: (r.sha256 as string) ?? null,
    key: (r.file_key as string) ?? null,
    thumbKey: (r.thumb_key as string) ?? null,
    mime: r.mime as string,
    bytes: r.bytes as number,
    width: (r.width as number) ?? null,
    height: (r.height as number) ?? null,
    role: r.role as AssetRole,
    source: r.source as PageAsset["source"],
    url: (r.source_url as string) ?? null,
    alt: (r.alt as string) ?? null,
    section: (r.section as number) ?? null,
    rect: r.rect_json ? (JSON.parse(r.rect_json as string) as PageAsset["rect"]) : null,
    visible: !!r.visible,
    uses: r.uses as number,
  }
}

/** A page's assets in the order the agent sent them (sections top to bottom), optionally one section's or one role's. */
export async function listPageAssets(db: D1Database, pageId: string, f: { section?: number; role?: AssetRole } = {}) {
  const { results } = await db
    .prepare(`SELECT ${ASSET_COLUMNS} FROM page_assets WHERE page_id = ?1 AND (?2 IS NULL OR section = ?2) AND (?3 IS NULL OR role = ?3) ORDER BY ord`)
    .bind(pageId, f.section ?? null, f.role ?? null)
    .all<Row>()
  return results.map(toAsset)
}

export type SiteAsset = PageAsset & { pages: number }

/** A website's assets, each file once (the first page and place it appeared), with how many of its pages used it. */
export async function listReferenceAssets(db: D1Database, referenceId: string, f: { role?: AssetRole | AssetRole[]; offset?: number; limit?: number } = {}) {
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 200)
  const offset = Math.max(Math.floor(f.offset ?? 0), 0)
  const { results } = await db
    .prepare(
      `SELECT *, count(*) OVER () AS total FROM (
         SELECT a.*, p.ord AS page_ord, row_number() OVER (PARTITION BY coalesce(a.sha256, a.source_url, a.id) ORDER BY p.ord, a.ord) AS rn,
           count(*) OVER (PARTITION BY coalesce(a.sha256, a.source_url, a.id)) AS pages
         FROM page_assets a JOIN pages p ON p.id = a.page_id WHERE a.reference_id = ?1 AND (?2 IS NULL OR a.role IN (SELECT value FROM json_each(?2)))
       ) WHERE rn = 1 ORDER BY page_ord, ord, id LIMIT ?3 OFFSET ?4`,
    )
    .bind(referenceId, f.role === undefined ? null : JSON.stringify([f.role].flat()), limit, offset)
    .all<Row>()
  const total = (results[0]?.total as number) ?? 0
  return {
    items: results.map((r): SiteAsset => ({ ...toAsset(r), pages: r.pages as number })),
    total,
    nextOffset: offset + results.length < total ? offset + results.length : null,
  }
}

export async function getAsset(db: D1Database, id: string) {
  const r = await db.prepare(`SELECT ${ASSET_COLUMNS} FROM page_assets WHERE id = ?`).bind(id).first<Row>()
  return r ? toAsset(r) : null
}

const LIMIT_KEY = "asset_limit_bytes"
/** The largest limit the owner can set (1 TB); 0 keeps no assets at all. */
export const MAX_ASSET_LIMIT_BYTES = 1024 ** 4

/** Bytes asset files take, each stored file counted once, against the owner's limit. */
export async function assetStorage(db: D1Database): Promise<AssetStorage> {
  const [files, thumbs, limit] = await db.batch([
    db.prepare(`SELECT coalesce(sum(bytes), 0) AS n FROM (SELECT file_key, max(bytes) AS bytes FROM page_assets WHERE file_key IS NOT NULL GROUP BY file_key)`),
    db.prepare(`SELECT coalesce(sum(bytes), 0) AS n FROM (SELECT thumb_key, max(thumb_bytes) AS bytes FROM page_assets WHERE thumb_key IS NOT NULL GROUP BY thumb_key)`),
    db.prepare(`SELECT value FROM library_settings WHERE key = ?`).bind(LIMIT_KEY),
  ])
  const usedBytes = Number((files!.results[0] as { n: number }).n) + Number((thumbs!.results[0] as { n: number }).n)
  const raw = (limit!.results[0] as { value?: string } | undefined)?.value
  const stored = raw === undefined ? NaN : Number(raw)
  const limitBytes = Number.isSafeInteger(stored) && stored >= 0 ? stored : DEFAULT_ASSET_LIMIT_BYTES
  return { usedBytes, limitBytes, full: usedBytes >= limitBytes }
}

export async function setAssetLimit(db: D1Database, limitBytes: number) {
  await db.prepare(`INSERT INTO library_settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2`).bind(LIMIT_KEY, String(limitBytes)).run()
}

/** Deletes the files of assets that were sent but not kept, unless another page lists them. */
export async function dropUnlisted(db: D1Database, files: R2Bucket, assets: PageAssetUpload[]) {
  const keys = [...new Set(assets.flatMap((a) => [a.key, a.thumbKey]).filter((k): k is string => !!k))]
  if (!keys.length) return
  const used = await db.prepare(`SELECT j.value AS k FROM json_each(?1) j WHERE EXISTS (SELECT 1 FROM page_assets WHERE file_key = j.value) OR EXISTS (SELECT 1 FROM page_assets WHERE thumb_key = j.value)`)
    .bind(JSON.stringify(keys)).all<{ k: string }>()
  const keep = new Set(used.results.map((r) => r.k))
  const drop = keys.filter((k) => !keep.has(k))
  if (drop.length) await files.delete(drop)
}

/** Whether a capture used the agent's saved sign-in: its pages keep no assets. */
export async function capturedSignedIn(db: D1Database, referenceId: string) {
  const r = await db.prepare(`SELECT capture_options FROM refs WHERE id = ?`).bind(referenceId).first<{ capture_options: string | null }>()
  try {
    return !!(r?.capture_options && (JSON.parse(r.capture_options) as { signedIn?: unknown }).signedIn)
  } catch {
    return false
  }
}

/** Mounted on /api, behind the session: a page's and a website's assets, and the asset storage limit. */
export const assetsApi = new Hono<AppEnv>()

export const roleParam = (v: string | undefined): AssetRole | undefined => ((ASSET_ROLES as readonly string[]).includes(v ?? "") ? (v as AssetRole) : undefined)
/** One role, or several separated by commas (the app's Motion filter is "animation,video"); unknown names are dropped. */
const rolesParam = (v: string | undefined): AssetRole[] | undefined => {
  const roles = (v ?? "").split(",").map(roleParam).filter((r): r is AssetRole => !!r)
  return roles.length ? roles : undefined
}

assetsApi.get("/pages/:id/assets", async (c) => {
  const page = await c.env.DB.prepare(`SELECT assets_status FROM pages WHERE id = ?`).bind(c.req.param("id")).first<Row>()
  if (!page) return c.json({ error: "page not found" }, 404)
  const section = c.req.query("section")
  const items = await listPageAssets(c.env.DB, c.req.param("id"), {
    section: section !== undefined && /^\d{1,2}$/.test(section) ? Number(section) : undefined,
    role: roleParam(c.req.query("role")),
  })
  return c.json({ status: (page.assets_status as AssetsStatus) ?? null, items })
})

assetsApi.get("/references/:id/assets", async (c) => {
  const id = c.req.param("id")
  if (!(await c.env.DB.prepare(`SELECT 1 FROM refs WHERE id = ?`).bind(id).first())) return c.json({ error: "website not found" }, 404)
  const [statuses, roles] = await c.env.DB.batch<{ s: string | null; n: number }>([
    c.env.DB.prepare(`SELECT assets_status AS s, count(*) AS n FROM pages WHERE reference_id = ? GROUP BY assets_status`).bind(id),
    // Files per role, counted the way the list dedupes them, so the app can hide a role filter that would show nothing.
    c.env.DB.prepare(`SELECT role AS s, count(DISTINCT coalesce(sha256, source_url, id)) AS n FROM page_assets WHERE reference_id = ? GROUP BY role`).bind(id),
  ])
  const list = await listReferenceAssets(c.env.DB, id, { role: rolesParam(c.req.query("role")), offset: Number(c.req.query("offset")) || 0, limit: Number(c.req.query("limit")) || 100 })
  // Pages by why they have what they have: "collected", "limit", "signed-in", or "none" for pages captured before assets were kept.
  return c.json({
    ...list,
    statuses: Object.fromEntries(statuses!.results.map((r) => [r.s ?? "none", r.n])),
    roles: Object.fromEntries(roles!.results.map((r) => [r.s, r.n])),
  })
})

assetsApi.get("/assets/storage", async (c) => c.json(await assetStorage(c.env.DB)))

assetsApi.put("/assets/storage", async (c) => {
  const body = await c.req.json<{ limitBytes?: unknown }>().catch(() => ({}) as { limitBytes?: unknown })
  if (!int(body.limitBytes, 0, MAX_ASSET_LIMIT_BYTES)) return c.json({ error: "limitBytes must be a whole number of bytes from 0 to 1 TB" }, 400)
  await setAssetLimit(c.env.DB, body.limitBytes as number)
  return c.json(await assetStorage(c.env.DB))
})
