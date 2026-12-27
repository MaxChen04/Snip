import {
  type AgentPresence,
  type Animation,
  type AnimationMeta,
  type KeyFrames,
  type MotionEntry,
  type MotionProfile,
  type CaptureControl,
  type CaptureMode,
  type CaptureOptions,
  type CaptureStatus,
  type Collection,
  type CrawlState,
  DESKTOP_WIDTHS,
  type DesignTokens,
  type Job,
  type JobComplete,
  MAX_NAME,
  type Page,
  type PageSection,
  type PageLanding,
  type PageWarning,
  type Hop,
  type AltScheme,
  type PageUpload,
  type PageAssetUpload,
  type AssetsStatus,
  type AssetRole,
  type Paged,
  type RefSummary,
  type SiteRun,
  type Reference,
  type StorageUsage,
} from "../shared/types"
import { ABANDONED, diagnoseCaptureError, STOPPED_EMPTY, WAITING } from "../shared/capture-errors"
import { checkSiteUrl } from "../shared/site-url"
import { cleanRedirects } from "../shared/redirects"
import { outdatedHalf } from "../shared/capture-protocol"
import { agentAdvice, agentState } from "../shared/agent-state"
import { HEADING_LIMITS, pageTags, readTags, storeTags } from "./page-tags"
import { cleanHeadings, SEARCH_META_VERSION } from "./search-index"
import { nameOf, relabelSites } from "./site-labels"
import type { StylesSummary } from "../shared/style-parts"
import { assetStatements } from "./assets"

// Data access shared by the HTTP API and the MCP server.

export const now = () => new Date().toISOString()
export const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16)

export const parse = <T>(s: unknown): T | null => {
  if (typeof s !== "string" || !s) return null
  try {
    return JSON.parse(s) as T
  } catch {
    return null
  }
}

export type Row = Record<string, unknown>

/** A saved icon is a file key. Older captures hold the site's own icon URL, which Snip no longer loads. */
const iconKey = (v: unknown) => (typeof v === "string" && v.startsWith("refs/") ? v : null)

export function toReference(r: Row): Reference {
  return {
    id: r.id as string,
    url: r.url as string,
    domain: r.domain as string,
    title: (r.title as string) ?? null,
    description: (r.description as string) ?? null,
    favicon: iconKey(r.favicon),
    mode: r.mode as CaptureMode,
    maxPages: r.max_pages as number,
    status: r.capture_control === "paused" ? "paused" : (r.status as Reference["status"]),
    control: r.status === "capturing" && (r.capture_control === "pause" || r.capture_control === "stop") ? (r.capture_control as CaptureControl) : null,
    progress: (r.progress as string) ?? null,
    error: (r.error as string) ?? null,
    coverKey: (r.cover_key as string) ?? null,
    previewKeys: r.preview_keys ? String(r.preview_keys).split("|") : [],
    pageCount: r.page_count as number,
    animationCount: r.animation_count as number,
    tokens: parse<DesignTokens>(r.tokens_json),
    collectionIds: r.collection_ids ? String(r.collection_ids).split(",") : [],
    notes: (r.notes as string) ?? null,
    siteName: (r.site_name as string) ?? null,
    name: nameOf(r),
    shareSignedIn: r.share_signed_in === 1,
    options: parse<CaptureOptions>(r.capture_options),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    claimedAt: (r.claimed_at as string) ?? null,
    quietSince: r.status === "capturing" && typeof r.claimed_at === "string" && r.claimed_at < staleBefore(now()) ? r.claimed_at : null,
    captureRun: (r.capture_run as number) ?? 1,
    cancelled: r.cancelled_run != null && r.cancelled_run === r.capture_run,
    runUrl: parse<SiteRun>(r.run_json)?.url ?? null,
    pending: (parse<SiteRun[]>(r.pending_json) ?? []).map((p) => p.url),
    stopped: r.stopped_run != null && r.stopped_run === r.capture_run,
    keptPages: (r.kept_pages as number | undefined) ?? 0,
  }
}

export function toPage(r: Row): Page {
  return {
    id: r.id as string,
    referenceId: r.reference_id as string,
    url: r.url as string,
    path: r.path as string,
    title: (r.title as string) ?? null,
    ord: r.ord as number,
    desktopKey: (r.desktop_key as string) ?? null,
    desktopThumbKey: (r.desktop_thumb_key as string) ?? null,
    desktopWidth: (r.desktop_width as number) ?? null,
    desktopHeight: (r.desktop_height as number) ?? null,
    mobileKey: (r.mobile_key as string) ?? null,
    mobileThumbKey: (r.mobile_thumb_key as string) ?? null,
    mobileWidth: (r.mobile_width as number) ?? null,
    mobileHeight: (r.mobile_height as number) ?? null,
    snapshotKey: (r.snapshot_key as string) ?? null,
    stylesKey: (r.styles_key as string) ?? null,
    tokens: parse<DesignTokens>(r.tokens_json),
    sections: parse<PageSection[]>(r.sections_json) ?? [],
    sectionsCaptured: r.sections_json != null,
    altScheme: parse<AltScheme>(r.alt_scheme_json),
    warnings: parse<PageWarning[]>(r.warnings_json) ?? [],
    tags: readTags(r.tags),
    finalUrl: (r.final_url as string) ?? null,
    redirects: parse<Hop[]>(r.redirects_json) ?? [],
    landing: (r.landing as PageLanding) ?? null,
    signedIn: r.signed_in === 1,
    collectionIds: r.collection_ids ? String(r.collection_ids).split(",") : [],
    assetsStatus: (r.assets_status as Page["assetsStatus"]) ?? null,
    assetCount: (r.asset_count as number) ?? 0,
    savedRun: (r.saved_run as number) ?? null,
    createdAt: r.created_at as string,
  }
}

/**
 * A page row without its tokens, for lists and search: tokens are the largest column and lists never return
 * them (toPage gives null). Alias the pages table as `t`.
 */
export const PAGE_LIST_COLUMNS = `t.id, t.reference_id, t.url, t.path, t.title, t.ord, t.desktop_key, t.desktop_thumb_key, t.desktop_width, t.desktop_height,
  t.mobile_key, t.mobile_thumb_key, t.mobile_width, t.mobile_height, t.snapshot_key, t.styles_key, t.sections_json, t.alt_scheme_json, t.created_at, t.warnings_json, t.tags,
  t.final_url, t.redirects_json, t.landing, t.signed_in, t.assets_status, t.asset_count, t.saved_run`

/** Selects a page row plus the collections it was saved to individually. Alias the pages table as `t`. */
/**
 * The page a (website, path) names, for what is keyed by path (board tiles, pages saved to a board): the newest page saved at
 * that path. A website holds two pages of one path only when merged from two captures that both saved it (migration 0035).
 */
export const NEWEST_AT_PATH = (t: string) =>
  `${t}.id = (SELECT n.id FROM pages n WHERE n.reference_id = ${t}.reference_id AND n.path = ${t}.path ORDER BY n.created_at DESC, n.id DESC LIMIT 1)`
export const PAGE_COLLECTIONS = `(SELECT group_concat(pc.collection_id) FROM page_collections pc WHERE pc.reference_id = t.reference_id AND pc.page_path = t.path) AS collection_ids`

function toAnimation(r: Row): Animation {
  return {
    id: r.id as string,
    referenceId: r.reference_id as string,
    pageId: (r.page_id as string) ?? null,
    kind: r.kind as Animation["kind"],
    label: (r.label as string) ?? null,
    selector: (r.selector as string) ?? null,
    viewport: r.viewport as Animation["viewport"],
    gifKey: r.gif_key as string,
    width: r.width as number,
    height: r.height as number,
    sheetKey: (r.sheet_key as string) ?? null,
    meta: parse<AnimationMeta>(r.meta_json),
    signedIn: r.signed_in === 1,
    createdAt: r.created_at as string,
  }
}

// Cursor = base64 of the UTF-8 bytes of "<sortValue>|<id>"
export const encodeCursor = (v: string | number, id: string) => btoa(String.fromCharCode(...new TextEncoder().encode(`${v}|${id}`)))
export const decodeCursor = (c?: string | null): [string, string] | null => {
  if (!c) return null
  try {
    const s = new TextDecoder().decode(Uint8Array.from(atob(c), (ch) => ch.charCodeAt(0)))
    const i = s.lastIndexOf("|")
    if (i < 0) return null
    return [s.slice(0, i), s.slice(i + 1)]
  } catch {
    return null
  }
}

export type SortOrder = "newest" | "oldest" | "name"

export interface ListFilter {
  q?: string
  collectionId?: string
  /** Pages and animations of one website. */
  referenceId?: string
  /** Pages only: the one page at this path ("/pricing"), with or without a trailing slash. */
  path?: string
  domain?: string
  status?: string
  /** Pages only: those that kept at least one asset with this role (page_assets). */
  assetRole?: AssetRole
  /** Animations only: search words from animationWords. Motion words and kinds must all match; any one of the rest must. */
  words?: string[]
  sort?: SortOrder
  limit?: number
  cursor?: string | null
  /**
   * What search matched for q (search.ts withSearch), best first; when set, it replaces q's substring filter for websites
   * and pages, and without a sort those feeds list in that order.
   */
  match?: { pages: string[]; refs: string[] }
  /** Leave out websites whose signed-in pages agents may not read (WITHHELD_REFS). MCP sets it; the app does not. */
  excludeWithheld?: boolean
}

export const REF_SELECT = `SELECT r.*, (SELECT group_concat(collection_id) FROM reference_collections rc WHERE rc.reference_id = r.id) AS collection_ids,
  CASE WHEN r.capture_run > 1 THEN (SELECT count(*) FROM pages k WHERE k.reference_id = r.id AND ${pageAttemptPrefix("k")} IS NOT ${attemptPrefix("r.id", "r.capture_attempt")}) ELSE 0 END AS kept_pages,
  (SELECT group_concat(k, '|') FROM (SELECT coalesce(p.desktop_thumb_key, p.mobile_thumb_key) AS k FROM pages p
    WHERE p.reference_id = r.id AND coalesce(p.desktop_thumb_key, p.mobile_thumb_key) IS NOT NULL ORDER BY p.ord LIMIT 3)) AS preview_keys
  FROM refs r`

/**
 * A websites row for MCP summaries and search: no merged tokens, capture options, crawl state or preview
 * thumbnails, which summaries never return (toReference gives null or empty for them).
 */
export const REF_SUMMARY_SELECT = `SELECT r.id, r.url, r.domain, r.title, r.description, r.favicon, r.mode, r.max_pages, r.status, r.capture_control,
  r.progress, r.error, r.cover_key, r.page_count, r.animation_count, r.notes, r.site_name, r.org_name, r.name, r.name_version, r.share_signed_in, r.created_at, r.updated_at, r.claimed_at, r.capture_run,
  (SELECT group_concat(collection_id) FROM reference_collections rc WHERE rc.reference_id = r.id) AS collection_ids
  FROM refs r`

export type Where = { where: string[]; args: unknown[] }
/**
 * `field` contains the next argument, ignoring ASCII case as LIKE does. Not LIKE: D1 refuses a pattern over 50 bytes (a pasted
 * list of links is far longer), and a typed % or _ is a character to find, not a wildcard.
 */
export const contains = (field: string) => `instr(lower(${field}), lower(?)) > 0`
export const whereSql = (where: string[]) => (where.length ? "WHERE " + where.join(" AND ") : "")

export function addFeedSeek(filter: Where, sortKey: string, idKey: string, direction: "ASC" | "DESC", cursor: [string | number, string] | null) {
  if (!cursor) return
  const [value, id] = cursor
  const after = direction === "ASC" ? ">" : "<"
  filter.where.push(`(${sortKey} ${after} ? OR (${sortKey} = ? AND ${idKey} ${after} ?))`)
  filter.args.push(value, value, id)
}

/** The query's final placeholder is LIMIT; the extra row tells whether the last returned row needs a cursor. */
export async function readFeedPage<T>(
  statement: D1PreparedStatement,
  args: unknown[],
  limit: number,
  map: (row: Row) => T,
  cursorFor: (row: Row) => [string | number, string],
): Promise<Paged<T>> {
  const { results } = await statement.bind(...args, limit + 1).all<Row>()
  const page = results.slice(0, limit)
  const last = results.length > limit ? page[page.length - 1] : undefined
  return { items: page.map(map), nextCursor: last ? encodeCursor(...cursorFor(last)) : null }
}

/** The websites feed's filters, everything but the cursor. Alias refs as `r`. */
export function referenceWhere(f: ListFilter): Where {
  const where: string[] = []
  const args: unknown[] = []
  if (f.match) {
    where.push(`r.id IN (SELECT value FROM json_each(?))`)
    args.push(JSON.stringify(f.match.refs))
  } else if (f.q) {
    const fields = ["r.name", "r.title", "r.url", "r.description", "r.notes"]
    where.push(`(${fields.map(contains).join(" OR ")})`)
    args.push(...fields.map(() => f.q))
  }
  if (f.collectionId) {
    where.push(`EXISTS (SELECT 1 FROM reference_collections rc WHERE rc.reference_id = r.id AND rc.collection_id = ?)`)
    args.push(f.collectionId)
  }
  if (f.domain) {
    where.push(`r.domain = ?`)
    args.push(f.domain)
  }
  if (f.referenceId) {
    where.push(`r.id = ?`)
    args.push(f.referenceId)
  }
  if (f.excludeWithheld) where.push(`r.id NOT IN (${WITHHELD_REFS})`)
  if (f.status === "paused") where.push(`r.capture_control = 'paused'`)
  else if (f.status) {
    where.push(`r.status = ? AND coalesce(r.capture_control, '') != 'paused'`)
    args.push(f.status)
  }
  return { where, args }
}

/** `summary` reads only what an MCP summary returns (REF_SUMMARY_SELECT); the gallery reads whole rows. */
export async function listReferences(db: D1Database, f: ListFilter & { summary?: boolean }): Promise<Paged<Reference>> {
  const limit = Math.min(Math.max(f.limit ?? 24, 1), 100)
  const filter = referenceWhere(f)
  const ranked = rankedBy(f.match?.refs, f.sort, "r")
  // One expression is the sort key: it orders the rows, bounds the next page and is read back for the cursor.
  const key = ranked?.key ?? (f.sort === "name" ? `lower(coalesce(r.name, r.title, r.domain))` : `r.created_at`)
  const dir = ranked || f.sort === "name" || f.sort === "oldest" ? "ASC" : "DESC"
  addFeedSeek(filter, key, "r.id", dir, cursorValue(ranked, decodeCursor(f.cursor)))
  const sql = `${(f.summary ? REF_SUMMARY_SELECT : REF_SELECT).replace("SELECT", `SELECT ${key} AS sort_key,`)}${ranked?.join ?? ""} ${whereSql(filter.where)} ORDER BY ${key} ${dir}, r.id ${dir} LIMIT ?`
  return readFeedPage(db.prepare(sql), [...(ranked?.args ?? []), ...filter.args], limit, toReference, (r) => [markCursor(ranked, r.sort_key), r.id as string])
}

/** The website an id names: itself, or for a capture merged into its site's one website (migration 0035), that website. */
const CANONICAL_ID = `coalesce((SELECT reference_id FROM ref_aliases WHERE id = ?1), ?1)`

export async function canonicalReferenceId(db: D1Database, id: string): Promise<string> {
  return ((await db.prepare(`SELECT ${CANONICAL_ID} AS id`).bind(id).first<{ id: string }>())?.id as string | undefined) ?? id
}

export async function getReferenceRecord(db: D1Database, id: string) {
  const r = await db.prepare(`${REF_SELECT} WHERE r.id = ${CANONICAL_ID}`).bind(id).first<Row>()
  return r ? toReference(r) : null
}

export async function getReference(db: D1Database, id: string) {
  const r = await getReferenceRecord(db, id)
  if (!r) return null
  const [pages, anims] = await Promise.all([
    db.prepare(`SELECT t.*, ${PAGE_COLLECTIONS} FROM pages t WHERE t.reference_id = ? ORDER BY t.ord, t.created_at`).bind(r.id).all<Row>(),
    db.prepare(`SELECT * FROM animations WHERE reference_id = ? ORDER BY created_at`).bind(r.id).all<Row>(),
  ])
  return {
    reference: r,
    pages: pages.results.map(toPage),
    animations: anims.results.map(toAnimation),
  }
}

export async function getAnimation(db: D1Database, id: string) {
  const r = await db.prepare(`SELECT t.*, (SELECT capture_run FROM refs WHERE id = t.reference_id) AS ref_capture_run FROM animations t WHERE t.id = ?`).bind(id).first<Row>()
  return r ? { ...toAnimation(r), captureRun: (r.ref_capture_run as number) ?? 1 } : null
}

/** Recordings whose key frames are missing or older than `version`, newest first, with what the capture agent needs to work them out. */
export async function keyFramesPending(db: D1Database, version: number, limit: number, cursor?: string | null): Promise<Paged<{
  id: string
  kind: Animation["kind"]
  recordingKey: string
  width: number
  height: number
  frames: AnimationMeta["frames"]
  motion: MotionEntry[]
}>> {
  const filter: Where = {
    where: [`meta_json IS NOT NULL`, `coalesce(json_extract(meta_json, '$.keyFrames.version'), 0) < ?`],
    args: [version],
  }
  const decoded = decodeCursor(cursor)
  addFeedSeek(filter, "created_at", "id", "DESC", decoded && decoded[0] && decoded[1] ? decoded : null)
  const statement = db.prepare(
    `SELECT id, kind, gif_key, width, height, created_at, json_extract(meta_json, '$.frames') AS frames, json_extract(meta_json, '$.motion') AS motion
     FROM animations ${whereSql(filter.where)} ORDER BY created_at DESC, id DESC LIMIT ?`,
  )
  return readFeedPage(
    statement,
    filter.args,
    limit,
    (r) => ({
      id: r.id as string,
      kind: r.kind as Animation["kind"],
      recordingKey: r.gif_key as string,
      width: r.width as number,
      height: r.height as number,
      frames: parse<AnimationMeta["frames"]>(r.frames) ?? [],
      motion: parse<MotionEntry[]>(r.motion) ?? [],
    }),
    (r) => [r.created_at as string, r.id as string],
  )
}

/** Stores key frames on a recording, unless it was deleted or recaptured since (its recording key changed) or holds newer ones. */
export async function setKeyFrames(db: D1Database, id: string, recordingKey: string, keyFrames: KeyFrames) {
  const result = await db
    .prepare(
      `UPDATE animations SET meta_json = json_set(meta_json, '$.keyFrames', json(?)) WHERE id = ? AND gif_key = ? AND meta_json IS NOT NULL
       AND coalesce(json_extract(meta_json, '$.keyFrames.version'), 0) <= ?`,
    )
    .bind(JSON.stringify(keyFrames), id, recordingKey, keyFrames.version)
    .run()
  return result.meta.changes > 0
}

/** One page's motion profile and where it sits, without the rest of its row. motion is null for older captures. */
export async function getPageMotion(db: D1Database, id: string) {
  const r = await db.prepare(`SELECT id, reference_id, path, json_extract(tokens_json, '$.motion') AS motion FROM pages WHERE id = ?`).bind(id).first<Row>()
  return r ? { id: r.id as string, referenceId: r.reference_id as string, path: r.path as string, motion: parse<MotionProfile>(r.motion) } : null
}

/**
 * A reference's recordings, or one page's, in capture order: only the columns a list shows (no metadata), plus the
 * total. Reads at most `limit` rows however large the reference is.
 */
export async function listRecordings(db: D1Database, referenceId: string, pageId: string | null, offset: number, limit: number) {
  const where = `a.reference_id = ?${pageId ? " AND a.page_id = ?" : ""}`
  const args = pageId ? [referenceId, pageId] : [referenceId]
  const [rows, count] = await db.batch<Row>([
    db.prepare(
      `SELECT a.id, a.page_id, a.kind, a.label, a.selector, a.gif_key, a.sheet_key, coalesce(json_array_length(a.meta_json, '$.frames'), 0) AS frame_count
       FROM animations a WHERE ${where} ORDER BY a.created_at, a.id LIMIT ? OFFSET ?`,
    ).bind(...args, limit, offset),
    db.prepare(`SELECT count(*) AS n FROM animations a WHERE ${where}`).bind(...args),
  ])
  return {
    total: (count!.results[0]?.n as number) ?? 0,
    items: rows!.results.map((r) => ({
      id: r.id as string,
      pageId: (r.page_id as string) ?? null,
      kind: r.kind as Animation["kind"],
      label: (r.label as string) ?? null,
      selector: (r.selector as string) ?? null,
      gifKey: r.gif_key as string,
      sheetKey: (r.sheet_key as string) ?? null,
      frameCount: (r.frame_count as number) ?? 0,
    })),
  }
}

/** One page with everything stored on its row, including its styles summary (null for pages captured before it). */
export async function getPage(db: D1Database, id: string): Promise<(Page & { stylesSummary: StylesSummary | null }) | null> {
  const r = await db.prepare(`SELECT t.*, ${PAGE_COLLECTIONS} FROM pages t WHERE t.id = ?`).bind(id).first<Row>()
  return r ? { ...toPage(r), stylesSummary: parse<StylesSummary>(r.styles_summary_json) } : null
}

/** Saves a styles summary for a page captured before summaries existed, unless its styles file has changed since. */
export async function setStylesSummary(db: D1Database, pageId: string, stylesKey: string, summary: StylesSummary) {
  const result = await db.prepare(`UPDATE pages SET styles_summary_json = ? WHERE id = ? AND styles_key = ? AND styles_summary_json IS NULL`).bind(JSON.stringify(summary), pageId, stylesKey).run()
  return result.meta.changes > 0
}

/** Records the intent to write a page's split styles file, only while the page still exists without one (see beginUpload). */
export async function beginStylePartsUpload(db: D1Database, pageId: string, stylesKey: string, key: string) {
  const upload = crypto.randomUUID()
  const result = await db.prepare(`INSERT INTO capture_uploads (id, object_key)
    SELECT ?, ? WHERE EXISTS (SELECT 1 FROM pages WHERE id = ? AND styles_key = ? AND styles_summary_json IS NULL)`)
    .bind(upload, key, pageId, stylesKey).run()
  return result.meta.changes ? upload : null
}

export async function pageHasStyles(db: D1Database, pageId: string, stylesKey: string) {
  return !!(await db.prepare(`SELECT 1 FROM pages WHERE id = ? AND styles_key = ?`).bind(pageId, stylesKey).first())
}

// Ordered reads of one reference's pages and animations, a page at a time. The key is the last row's sort key, so a
// page reads about `limit` rows however large the reference is (indexes pages_ref_order and animations_ref_order).
// Rows leave out page tokens, sections and styles summaries, and animation metadata: a list doesn't show them.

export type PageKey = [ord: number, createdAt: string, id: string]
export type AnimationKey = [createdAt: string, id: string]

const LISTED_PAGE_COLUMNS = `t.id, t.reference_id, t.url, t.path, t.title, t.ord, t.desktop_key, t.desktop_thumb_key, t.desktop_width, t.desktop_height,
  t.mobile_key, t.mobile_thumb_key, t.mobile_width, t.mobile_height, t.snapshot_key, t.styles_key, t.warnings_json, t.created_at, t.final_url, t.redirects_json, t.landing, t.signed_in, t.assets_status, t.asset_count`

export async function listReferencePages(db: D1Database, referenceId: string, after: PageKey | null, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT ${LISTED_PAGE_COLUMNS} FROM pages t WHERE t.reference_id = ? ${after ? "AND (t.ord, t.created_at, t.id) > (?, ?, ?)" : ""}
       ORDER BY t.ord, t.created_at, t.id LIMIT ?`,
    )
    .bind(referenceId, ...(after ?? []), limit)
    .all<Row>()
  return results.map((r) => ({ ...toPage(r), key: [r.ord, r.created_at, r.id] as PageKey }))
}

export type ListedAnimation = Omit<Animation, "meta"> & { frameCount: number; hasKeyFrames: boolean; pagePath: string | null; key: AnimationKey }

export async function listReferenceAnimations(db: D1Database, referenceId: string, after: AnimationKey | null, limit: number): Promise<ListedAnimation[]> {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.reference_id, a.page_id, a.kind, a.label, a.selector, a.viewport, a.gif_key, a.width, a.height, a.sheet_key, a.created_at, a.signed_in,
         coalesce(json_array_length(a.meta_json, '$.frames'), 0) AS frame_count, p.path AS page_path,
         json_extract(a.meta_json, '$.keyFrames.sheet') IS NOT NULL AS has_key_frames
       FROM animations a LEFT JOIN pages p ON p.id = a.page_id
       WHERE a.reference_id = ? ${after ? "AND (a.created_at, a.id) > (?, ?)" : ""}
       ORDER BY a.created_at, a.id LIMIT ?`,
    )
    .bind(referenceId, ...(after ?? []), limit)
    .all<Row>()
  return results.map((r) => {
    const { meta: _meta, ...a } = toAnimation(r)
    return { ...a, frameCount: (r.frame_count as number) ?? 0, hasKeyFrames: !!r.has_key_frames, pagePath: (r.page_path as string) ?? null, key: [r.created_at, r.id] as AnimationKey }
  })
}

/** A page plus its reference's capture run and options, so a single page read over MCP can say which capture it came from. */
export async function getPageInCapture(db: D1Database, id: string) {
  const r = await db
    .prepare(`SELECT t.*, ${PAGE_COLLECTIONS}, r.capture_run AS ref_capture_run, r.capture_options AS ref_capture_options FROM pages t JOIN refs r ON r.id = t.reference_id WHERE t.id = ?`)
    .bind(id)
    .first<Row>()
  return r ? { ...toPage(r), captureRun: (r.ref_capture_run as number) ?? 1, captureOptions: parse<CaptureOptions>(r.ref_capture_options) } : null
}

/**
 * The pages or animations feed's q, collection and website filters. Alias the table as `t` and its refs row as `r`.
 * Within one website, q matches only the item: its site's title and link would match every item.
 */
/**
 * Motion words a search can use, with the words people use for them. Key frames tag recordings with these; recordings
 * not yet given key frames still match on the properties in their motion log (MOTION_PROPERTIES).
 */
export const ANIMATION_WORDS: Record<string, string> = {
  scroll: "scroll", scrolling: "scroll", scrolls: "scroll", hover: "hover", hovers: "hover", hovering: "hover", mouseover: "hover",
  fade: "fade", fades: "fade", fading: "fade", opacity: "fade", slide: "slide", slides: "slide", sliding: "slide", translate: "slide", move: "slide",
  scale: "scale", scales: "scale", zoom: "scale", grow: "scale", rotate: "rotate", rotates: "rotate", rotation: "rotate", spin: "rotate",
  reveal: "reveal", reveals: "reveal", wipe: "reveal", clip: "reveal", mask: "reveal", color: "color", colour: "color", colors: "color",
  blur: "blur", filter: "blur", sticky: "sticky", fixed: "sticky", pinned: "pinned", pin: "pinned", parallax: "pinned",
  pixel: "pixel-only", canvas: "pixel-only", webgl: "pixel-only", video: "pixel-only", "pixel-only": "pixel-only",
}
const MOTION_PROPERTIES: Record<string, string[]> = {
  fade: ["opacity"], slide: ["transform", "translate"], scale: ["scale"], rotate: ["rotate"], reveal: ["clip-path", "mask"],
  color: ["color", "background-color", "border-color", "fill"], blur: ["filter", "backdrop-filter"],
}
const NOISE_WORDS = new Set(["animation", "animations", "animated", "motion", "effect", "effects", "the", "a", "an", "on", "of", "in", "with", "and"])
/** Search words for animations: lower-cased, filler dropped. Empty when the query is only filler. */
export function animationWords(query: string) {
  return [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}.-]+/u).filter((w) => w && !NOISE_WORDS.has(w)))].slice(0, 8)
}
const motionTag = (word: string) => (Object.hasOwn(ANIMATION_WORDS, word) ? ANIMATION_WORDS[word]! : null)

export function childWhere(table: "pages" | "animations", f: ListFilter): Where {
  const where: string[] = []
  const args: unknown[] = []
  if (f.match && table === "pages") {
    where.push(`t.id IN (SELECT value FROM json_each(?))`)
    args.push(JSON.stringify(f.match.pages))
  } else if (f.q) {
    const own = table === "pages" ? ["t.title", "t.path"] : ["t.label"]
    const fields = f.referenceId ? own : ["r.title", "r.url", ...own]
    where.push(`(${fields.map(contains).join(" OR ")})`)
    args.push(...fields.map(() => f.q))
  }
  if (table === "pages" && f.path) {
    const bare = f.path.replace(/\/$/, "") || "/"
    where.push(`t.path IN (?, ?)`)
    args.push(bare, bare === "/" ? "/" : `${bare}/`)
  }
  if (table === "animations" && f.words?.length) {
    // Motion words and the kind must all match; other words (a site, a label) need only one to match. A motion word
    // matches as typed or as its tag.
    const required = f.words.filter((w) => motionTag(w))
    const loose = f.words.filter((w) => !motionTag(w))
    const clause = (word: string) => {
      const tag = motionTag(word)
      const logged = (tag && MOTION_PROPERTIES[tag]) || []
      args.push(word, word, word, word, ...(tag ? [tag, `%"${tag}"%`] : []), ...logged.map((prop) => `%"property":"${prop}%`))
      return `${contains("t.label")} OR ${contains("r.title")} OR ${contains("r.url")} OR EXISTS (SELECT 1 FROM pages wp WHERE wp.id = t.page_id AND ${contains("wp.path")})${
        tag ? ` OR t.kind = ? OR json_extract(t.meta_json, '$.keyFrames.tags') LIKE ?` : ""}${logged.map(() => " OR t.meta_json LIKE ?").join("")}`
    }
    for (const word of required) where.push(`(${clause(word)})`)
    if (loose.length) where.push(`(${loose.map(clause).join(" OR ")})`)
  }
  if (f.collectionId) {
    // In a collection: everything from websites saved whole, plus pages saved on their own
    // (and, for animations, the motion captured on those pages).
    const pinned =
      table === "pages"
        ? `(EXISTS (SELECT 1 FROM page_collections pc WHERE pc.reference_id = t.reference_id AND pc.page_path = t.path AND pc.collection_id = ?) AND ${NEWEST_AT_PATH("t")})`
        : `EXISTS (SELECT 1 FROM pages p JOIN page_collections pc ON pc.reference_id = p.reference_id AND pc.page_path = p.path WHERE p.id = t.page_id AND pc.collection_id = ? AND ${NEWEST_AT_PATH("p")})`
    where.push(`(EXISTS (SELECT 1 FROM reference_collections rc WHERE rc.reference_id = t.reference_id AND rc.collection_id = ?) OR ${pinned})`)
    args.push(f.collectionId, f.collectionId)
  }
  if (f.referenceId) {
    where.push(`t.reference_id = ?`)
    args.push(f.referenceId)
  }
  if (table === "pages" && f.assetRole) {
    where.push(`EXISTS (SELECT 1 FROM page_assets pa WHERE pa.page_id = t.id AND pa.role = ?)`)
    args.push(f.assetRole)
  }
  if (f.excludeWithheld) where.push(`t.reference_id NOT IN (${WITHHELD_REFS})`)
  return { where, args }
}

/** The website a page, section or recording came from, for a tile to label itself. Needs ref_title, ref_domain and ref_favicon in the row. */
export const refSummary = (r: Row): RefSummary => ({ id: r.reference_id as string, title: (r.ref_title as string) ?? null, ...(r.ref_name ? { name: r.ref_name as string } : {}), domain: r.ref_domain as string, favicon: iconKey(r.ref_favicon) })

/**
 * A feed in search's order: when search matched the query and no sort was asked for, rows are joined to the matched ids
 * and keyed by their place in that list, so the gallery lists best first, as the search field does.
 */
export function rankedBy(ids: string[] | undefined, sort: SortOrder | undefined, alias: string) {
  if (!ids || sort) return null
  return { join: ` JOIN json_each(?) m ON m.value = ${alias}.id`, args: [JSON.stringify(ids)], key: "m.key" }
}
type Ranked = ReturnType<typeof rankedBy>

/** A cursor's sort value: a place in search's order is marked "r:", so a cursor from the other order starts the list over. */
export const markCursor = (ranked: Ranked, value: unknown) => (ranked ? `r:${value}` : String(value))
export function cursorValue(ranked: Ranked, cursor: [string, string] | null): [string | number, string] | null {
  if (!cursor) return null
  const place = cursor[0].startsWith("r:")
  if (!!ranked !== place) return null
  return [place ? Number(cursor[0].slice(2)) : cursor[0], cursor[1]]
}

// Cross-reference feeds for the "Pages" and "Animations" gallery views.
async function listChildren<T>(
  db: D1Database,
  table: "pages" | "animations",
  map: (r: Row) => T,
  f: ListFilter,
): Promise<Paged<T & { reference: RefSummary }>> {
  const limit = Math.min(Math.max(f.limit ?? 24, 1), 100)
  const filter = childWhere(table, f)
  const ranked = table === "pages" ? rankedBy(f.match?.pages, f.sort, "t") : null
  const key = ranked?.key ?? "t.created_at"
  const dir = ranked || f.sort === "oldest" ? "ASC" : "DESC"
  addFeedSeek(filter, key, "t.id", dir, cursorValue(ranked, decodeCursor(f.cursor)))
  const sql = `SELECT ${table === "pages" ? `${PAGE_LIST_COLUMNS}, ${PAGE_COLLECTIONS}` : "t.*"}, ${key} AS sort_key, r.title AS ref_title, r.name AS ref_name, r.domain AS ref_domain, r.favicon AS ref_favicon FROM ${table} t JOIN refs r ON r.id = t.reference_id${ranked?.join ?? ""} ${whereSql(filter.where)} ORDER BY ${key} ${dir}, t.id ${dir} LIMIT ?`
  return readFeedPage(db.prepare(sql), [...(ranked?.args ?? []), ...filter.args], limit,
    (r) => ({ ...map(r), reference: refSummary(r) }),
    (r) => [markCursor(ranked, r.sort_key), r.id as string],
  )
}

// Lists leave out each page's design tokens (about 26 KB a page, most of the response); getPage and getReference carry them.
export const listPages = (db: D1Database, f: ListFilter) => listChildren(db, "pages", toPage, f)
export const listAnimations = (db: D1Database, f: ListFilter) => listChildren(db, "animations", toAnimation, f)

/** The URL a user adds, normalised, or an Error whose message is the sentence to show them. The rule lives in shared/site-url.ts, which the app imports too. */
function normalizeUrl(input: string): URL {
  const checked = checkSiteUrl(input)
  if ("error" in checked) throw new Error(checked.error)
  return checked.url
}

export const MAX_NOTES = 2000

/** Keeps only known options with valid values; null when nothing differs from the defaults. */
export function cleanOptions(input: unknown): CaptureOptions | null {
  if (!input || typeof input !== "object") return null
  const o = input as Record<string, unknown>
  const out: CaptureOptions = {}
  if (o.colorScheme === "dark") out.colorScheme = "dark"
  if (typeof o.desktopWidth === "number" && (DESKTOP_WIDTHS as readonly number[]).includes(o.desktopWidth) && o.desktopWidth !== 1440) out.desktopWidth = o.desktopWidth
  if (o.signedIn === true) out.signedIn = true
  return Object.keys(out).length ? out : null
}

const cleanNotes = (notes: unknown) => (typeof notes === "string" && notes.trim() ? notes.trim().slice(0, MAX_NOTES) : null)

/** The site a URL belongs to: its host in lower case without a leading www. */
const domainOf = (url: URL) => url.hostname.replace(/^www\./, "")

/**
 * What makes two URLs the same site URL, for the duplicate check only (the stored URL stays as the user gave it).
 * Ignored: the scheme (http or https), a leading www., the fragment, a trailing slash on the path, the order of the query,
 * and the tracking parameters utm_*, gclid, fbclid and ref.
 */
function siteKey(url: URL): string {
  const query = [...url.searchParams]
    .filter(([name]) => !/^(utm_.*|gclid|fbclid|ref)$/i.test(name))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .sort()
    .join("&")
  return `${domainOf(url)}${url.port && `:${url.port}`}${url.pathname.replace(/\/$/, "")}?${query}`
}

/**
 * The one answer to "is this URL saved?", for search and for every write check: the most recent saved page at this URL
 * in any record of its site (a crawl reaches pages no record started at), with that page's record; else the most recent
 * record started at this URL, or running or waiting to run a capture from it, that has no such page yet (still capturing, or
 * failed). A crawl asks only about records and crawls started at the URL: a page saved there doesn't make its linked pages saved. The key is computed here, on both sides, so
 * it needs no stored column and covers pages saved before it existed: the SQL only narrows to the same site and path.
 */
export async function findSaved(db: D1Database, input: string, mode: CaptureMode = "single"): Promise<{ reference: Reference; page: Page | null } | null> {
  const url = normalizeUrl(input)
  const key = siteKey(url)
  const domain = domainOf(url)
  const sameKey = (u: string) => URL.canParse(u) && siteKey(new URL(u)) === key
  if (mode !== "crawl") {
    const bare = url.pathname.replace(/\/$/, "") || "/"
    const { results: pages } = await db
      .prepare(`SELECT t.id, t.url, t.reference_id FROM pages t JOIN refs r ON r.id = t.reference_id WHERE r.domain = ? AND t.path IN (?, ?) ORDER BY t.created_at DESC, t.id DESC`)
      .bind(domain, bare, bare === "/" ? "/" : `${bare}/`)
      .all<{ id: string; url: string; reference_id: string }>()
    const hit = pages.find((p) => sameKey(p.url))
    if (hit) {
      const [reference, row] = await Promise.all([
        getReferenceRecord(db, hit.reference_id),
        db.prepare(`SELECT ${PAGE_LIST_COLUMNS}, ${PAGE_COLLECTIONS} FROM pages t WHERE t.id = ?`).bind(hit.id).first<Row>(),
      ])
      if (reference && row) return { reference, page: toPage(row) }
    }
  }
  const { results } = await db.prepare(`SELECT id, url, mode, status, run_json, pending_json FROM refs WHERE domain = ? ORDER BY created_at DESC`).bind(domain).all<Row>()
  // A run of the website counts while it is running or waiting: the page it saves, or the crawl it makes from there, is on its way.
  const runs = (r: Row) => [
    ...(["queued", "capturing"].includes(r.status as string) ? [parse<SiteRun>(r.run_json)].filter((run) => !!run) : []),
    ...(parse<SiteRun[]>(r.pending_json) ?? []),
  ]
  const match = results.find((r) => sameKey(r.url as string) || runs(r).some((run) => (mode === "crawl" ? run.mode === "crawl" : true) && sameKey(run.url)))
  const reference = match ? await getReferenceRecord(db, match.id as string) : null
  return reference ? { reference, page: null } : null
}

export async function setNotes(db: D1Database, id: string, notes: unknown) {
  const result = await db.prepare(`UPDATE refs SET notes = ?, updated_at = ? WHERE id = ?`).bind(cleanNotes(notes), now(), id).run()
  return result.meta.changes > 0
}

/**
 * Saves a note only over the note it was written on (`base`, as the editor last read it), so a save never silently
 * replaces a newer note another writer saved meanwhile. "saved", "not found", or the note as it now stands.
 */
export async function setNotesOver(db: D1Database, id: string, notes: unknown, base: unknown): Promise<"saved" | "not found" | { current: string | null }> {
  // Saving the text that is already there (another writer got to the same words first) is no conflict.
  const next = cleanNotes(notes)
  const result = await db.prepare(`UPDATE refs SET notes = ?, updated_at = ? WHERE id = ? AND (notes IS ? OR notes IS ?)`).bind(next, now(), id, cleanNotes(base), next).run()
  if (result.meta.changes > 0) return "saved"
  const row = await db.prepare(`SELECT notes FROM refs WHERE id = ?`).bind(id).first<{ notes: string | null }>()
  return row ? { current: row.notes } : "not found"
}

/**
 * A short fingerprint of what the app shows of the library, so an open app can tell another writer (an agent through
 * MCP, the capture agent, another window) changed it: websites (state, names, notes, cover; not a running capture's
 * progress line), boards and what is on them, images, and the newest page and recording. The website, board and image
 * tables are read in full; pages and recordings only by their newest row (an index lookup), so the cost stays flat as captures pile up.
 * A page or recording deleted on its own is not noticed until something else moves; deleting a website or recapturing
 * one changes the website itself. Not a trigger-kept counter: D1 counts trigger writes in every statement's
 * `meta.changes`, which the API and MCP report back.
 */
export async function libraryRevision(db: D1Database): Promise<string> {
  const row = await db
    .prepare(
      `SELECT
        (SELECT count(*) || '|' || coalesce(group_concat(id || ':' || status || ':' || coalesce(name, '') || ':' || coalesce(title, '') || ':' || coalesce(site_name, '') || ':' || coalesce(description, '') || ':' || coalesce(cover_key, '') || ':' || coalesce(notes, '') || ':' || share_signed_in, char(31)), '') FROM refs) AS refs,
        (SELECT coalesce(max(rowid), 0) FROM pages) AS pages,
        (SELECT coalesce(max(rowid), 0) FROM animations) AS animations,
        (SELECT coalesce(group_concat(id || ':' || coalesce(title, ''), char(31)), '') FROM images) AS images,
        (SELECT coalesce(group_concat(id || ':' || name || ':' || coalesce(description, ''), char(31)), '') FROM collections) AS collections,
        (SELECT coalesce(group_concat(reference_id || ':' || collection_id, char(31)), '') FROM reference_collections) AS rc,
        (SELECT coalesce(group_concat(collection_id || ':' || reference_id || ':' || page_path, char(31)), '') FROM page_collections) AS pc,
        (SELECT coalesce(group_concat(image_id || ':' || collection_id, char(31)), '') FROM image_collections) AS ic`,
    )
    .first<Record<string, string>>()
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(row)))
  return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

type NewReference = { url: string; mode: CaptureMode; maxPages?: number; collectionIds?: string[]; notes?: string | null; options?: CaptureOptions | null }
/** A new website for one capture. With `newSite`, only when its site has no website yet (null otherwise): saveToSite's first save. */
export async function createReference(db: D1Database, input: NewReference): Promise<Reference>
export async function createReference(db: D1Database, input: NewReference, opts: { newSite: true }): Promise<Reference | null>
export async function createReference(db: D1Database, input: NewReference, { newSite = false } = {}): Promise<Reference | null> {
  const url = normalizeUrl(input.url)
  const id = newId()
  const ts = now()
  const maxPages = input.mode === "single" ? 1 : Math.min(Math.max(input.maxPages ?? 25, 1), 200)
  const options = cleanOptions(input.options)
  const stmts = [
    db
      .prepare(
        `INSERT INTO refs (id, url, domain, mode, max_pages, status, progress, notes, capture_options, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, 'queued', '${WAITING}', ?6, ?7, ?8, ?8
          WHERE NOT ?9 OR NOT EXISTS (SELECT 1 FROM refs WHERE domain = ?3)`,
      )
      .bind(id, url.toString(), domainOf(url), input.mode, maxPages, cleanNotes(input.notes), options ? JSON.stringify(options) : null, ts, newSite ? 1 : 0),
  ]
  for (const cid of input.collectionIds ?? []) {
    stmts.push(
      db.prepare(`INSERT OR IGNORE INTO reference_collections (reference_id, collection_id, added_at) SELECT r.id, c.id, ? FROM collections c JOIN refs r ON r.id = ? WHERE c.id = ?`).bind(ts, id, cid),
    )
  }
  await db.batch(stmts)
  return (await getReference(db, id))?.reference ?? null
}

/**
 * Save a page, or crawl from it, into its site's one website: a new website when the site has none, else a run of the saved one.
 * A free website starts the run now; a busy one (capturing, waiting or paused) saves it next, in the order asked. Asking again for
 * a page that is already running or waiting changes nothing. `run` is the capture run that saves it, which an MCP task follows.
 */
export async function saveToSite(
  db: D1Database,
  input: { url: string; mode: CaptureMode; maxPages?: number; collectionIds?: string[]; notes?: string | null; options?: CaptureOptions | null },
): Promise<{ reference: Reference; run: number; url: string }> {
  const url = normalizeUrl(input.url)
  const site = await db.prepare(`SELECT id, capture_run, status, url, mode, capture_options, run_json, pending_json FROM refs WHERE domain = ? ORDER BY created_at, id LIMIT 1`).bind(domainOf(url)).first<Row>()
  if (!site) {
    // Two first saves of a site at once make one website: the second finds the first's and joins it.
    const reference = await createReference(db, input, { newSite: true })
    return reference ? { reference, run: reference.captureRun, url: url.toString() } : saveToSite(db, input)
  }
  const id = site.id as string
  const run: SiteRun = { url: url.toString(), mode: input.mode, maxPages: input.mode === "single" ? 1 : Math.min(Math.max(input.maxPages ?? 25, 1), 200), options: cleanOptions(input.options) }
  const same = (r: SiteRun) => r.mode === run.mode && URL.canParse(r.url) && siteKey(new URL(r.url)) === siteKey(url) && JSON.stringify(cleanOptions(r.options)) === JSON.stringify(run.options)
  const current = parse<SiteRun>(site.run_json) ?? { url: site.url as string, mode: site.mode as CaptureMode, maxPages: 0, options: parse<CaptureOptions>(site.capture_options) }
  const waiting = (parse<SiteRun[]>(site.pending_json) ?? []).find(same)
  const ts = now()
  // On a board, the page joins the board, not every page the website already has.
  const extras = [
    ...(input.collectionIds ?? []).map((cid) =>
      db.prepare(`INSERT OR IGNORE INTO page_collections (collection_id, reference_id, page_path, added_at) SELECT id, ?, ?, ? FROM collections WHERE id = ?`).bind(id, url.pathname, ts, cid),
    ),
    ...(cleanNotes(input.notes)
      ? [db.prepare(`UPDATE refs SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ?1 WHEN instr(notes, ?1) THEN notes ELSE notes || char(10) || char(10) || ?1 END WHERE id = ?2`).bind(cleanNotes(input.notes), id)]
      : []),
  ]
  if (waiting || (!["ready", "failed"].includes(site.status as string) && same(current))) {
    if (extras.length) await db.batch(extras)
    return { reference: (await getReference(db, id))!.reference, run: waiting?.run ?? (site.capture_run as number), url: run.url }
  }
  const ifIdle = (column: string, value: string) => `${column} = CASE WHEN ${IDLE} THEN ${value} ELSE ${column} END`
  const [started] = await db.batch([
    db.prepare(
      `UPDATE refs SET ${ifIdle("runs_json", RUN_LOGGED)}, ${ifIdle("run_json", "?1")}, ${ifIdle("status", "'queued'")}, ${ifIdle("progress", `'${WAITING}'`)}, ${ifIdle("error", "NULL")},
        ${ifIdle("claimed_at", "NULL")}, ${ifIdle("capture_control", "NULL")}, ${ifIdle("crawl_state", "NULL")}, ${ifIdle("stale_reclaims", "0")}, ${ifIdle("capture_run", NEXT_RUN)},
        pending_json = CASE WHEN ${IDLE} THEN NULL ELSE json_insert(coalesce(pending_json, '[]'), '$[#]', json_set(?1, '$.run', ${NEXT_RUN})) END,
        updated_at = ?2 WHERE id = ?3 AND capture_run = ?4 AND pending_json IS ?5 AND status = ?6 RETURNING capture_run, pending_json`,
    ).bind(JSON.stringify(run), ts, id, site.capture_run, site.pending_json, site.status),
    ...extras,
  ])
  const row = started!.results[0] as Row
  if (!row) return saveToSite(db, input)
  const queued = parse<SiteRun[]>(row.pending_json)
  return { reference: (await getReference(db, id))!.reference, run: queued?.at(-1)?.run ?? (row.capture_run as number), url: run.url }
}

/**
 * The run of its site's website already running or waiting to save this URL, or null: asking for the same save again while
 * it is queued is that run, not a second one. Only the requested mode and options identify the same cancellable capture.
 */
export async function queuedRun(db: D1Database, input: string, mode: CaptureMode, options: CaptureOptions | null): Promise<{ reference: Reference; run: number } | null> {
  const url = normalizeUrl(input)
  const site = await db.prepare(`SELECT id, capture_run, status, url, mode, capture_options, run_json, pending_json FROM refs WHERE domain = ? ORDER BY created_at, id LIMIT 1`).bind(domainOf(url)).first<Row>()
  if (!site) return null
  const current = parse<SiteRun>(site.run_json) ?? { url: site.url as string, mode: site.mode as CaptureMode, options: parse<CaptureOptions>(site.capture_options) }
  const runs = [
    ...(["ready", "failed"].includes(site.status as string) ? [] : [{ ...current, run: site.capture_run as number }]),
    ...(parse<SiteRun[]>(site.pending_json) ?? []),
  ]
  const run = runs.find((r) => r.mode === mode && JSON.stringify(cleanOptions(r.options)) === JSON.stringify(cleanOptions(options)) && URL.canParse(r.url) && siteKey(new URL(r.url)) === siteKey(url))?.run
  const reference = run == null ? null : await getReferenceRecord(db, site.id as string)
  return reference && run != null ? { reference, run } : null
}

/**
 * A run of the website that isn't its current one: "waiting" while it waits its turn, how it ended once a later run took over
 * (the last 20 are kept), or null when it is neither (older than the log, or never asked for).
 */
export async function otherRun(db: D1Database, id: string, run: number): Promise<"waiting" | { status: "ready" | "failed"; error: string | null; cancelled: boolean } | null> {
  const r = await db.prepare(`SELECT pending_json, runs_json FROM refs WHERE id = ?`).bind(id).first<Row>()
  if ((parse<SiteRun[]>(r?.pending_json) ?? []).some((p) => p.run === run)) return "waiting"
  const ended = (parse<{ run: number; status: string; error: string | null; cancelled: boolean }[]>(r?.runs_json) ?? []).find((p) => p.run === run)
  return ended ? { status: ended.status === "ready" ? "ready" : "failed", error: ended.error, cancelled: ended.cancelled } : null
}

/**
 * The number the website's next capture run takes: past every run it has had, is waiting to run, or had cancelled while it waited,
 * so an MCP task id ("<id>.<run>") never names two runs.
 */
const NEXT_RUN = `max(capture_run, coalesce(json_extract(pending_json, '$[#-1].run'), 0), coalesce((SELECT max(json_extract(value, '$.run')) FROM json_each(coalesce(runs_json, '[]'))), 0)) + 1`

/**
 * Recapture a finished reference. False when it does not exist or its capture is still waiting, running or paused.
 * Everything saved stays as it is: the claim starts a new attempt, and each page it saves replaces the page at its path (addPage).
 * A retry after a failure repeats the run that failed (a page added to the site, or a crawl from one of its pages); otherwise the
 * website's own capture runs again.
 */
export async function requeueReference(db: D1Database, id: string) {
  const result = await db
    .prepare(
      `UPDATE refs SET run_json = CASE WHEN error IS NOT NULL THEN run_json END, status = 'queued', progress = '${WAITING}', error = NULL, claimed_at = NULL, capture_control = NULL, crawl_state = NULL, stale_reclaims = 0, capture_run = ${NEXT_RUN}, updated_at = ? WHERE id = ? AND ${IDLE}`,
    )
    .bind(now(), id)
    .run()
  return result.meta.changes > 0
}

/** The tables that hold canvas positions: the library's, and the copies kept to undo a repack (which would put them back). */
const POSITION_TABLES = ["library_positions", "library_positions_before_discs", "library_positions_before_tall", "library_positions_tall_added"]
/** The page a section position (`<pageId>:<index>`) is on. */
const SECTION_PAGE = `substr(id, 1, length(rtrim(id, '0123456789')) - 1)`

/**
 * Deletes the canvas positions of what is about to be deleted: the websites, pages (with their sections), recordings and
 * images each subquery selects. Positions are keyed by kind and id with no foreign key, so they don't
 * go with their rows: run these before the rows are deleted.
 */
export const forgetPositions = (db: D1Database, of: { websites?: string; pages?: string; animations?: string; images?: string }, ...args: unknown[]) => {
  const { websites = "NULL", pages = "NULL", animations = "NULL", images = "NULL" } = of
  const where = `(kind = 'website' AND id IN (${websites})) OR (kind = 'page' AND id IN (${pages})) OR (kind = 'section' AND ${SECTION_PAGE} IN (${pages}))
    OR (kind = 'animation' AND id IN (${animations})) OR (kind = 'image' AND id IN (${images}))`
  return POSITION_TABLES.map((table) => db.prepare(`DELETE FROM ${table} WHERE ${where}`).bind(...args))
}

/**
 * Deletes a website and everything it holds. Its pages, recordings, assets, page text, search vectors, board memberships
 * and merged ids (ref_aliases) go with its row (ON DELETE CASCADE); its board tiles and canvas positions have no foreign key
 * and go here.
 */
const deleteReferenceStatements = (db: D1Database, id: string, guard?: { sql: string; args: unknown[] }) => {
  const extra = guard ? ` AND ${guard.sql}` : ""
  const extraArgs = guard?.args ?? []
  const where = `(kind = 'website' AND id IN (?1)) OR (kind = 'page' AND id IN (SELECT id FROM pages WHERE reference_id = ?1)) OR (kind = 'section' AND ${SECTION_PAGE} IN (SELECT id FROM pages WHERE reference_id = ?1))
    OR (kind = 'animation' AND id IN (SELECT id FROM animations WHERE reference_id = ?1))`
  return [
    db.prepare(`INSERT OR IGNORE INTO capture_cleanup (prefix) SELECT 'refs/' || id || '/' FROM refs WHERE id = ?1${extra}`).bind(id, ...extraArgs),
    // A merged capture's pages keep their files under its own prefix.
    db.prepare(`INSERT OR IGNORE INTO capture_cleanup (prefix) SELECT 'refs/' || id || '/' FROM ref_aliases WHERE reference_id = ?1${extra}`).bind(id, ...extraArgs),
    // Board positions of the website and of its pages (keyed by reference id) on every board.
    db.prepare(`DELETE FROM board_items WHERE item_id = ?1 AND kind IN ('reference', 'page')${extra}`).bind(id, ...extraArgs),
    ...POSITION_TABLES.map((table) => db.prepare(`DELETE FROM ${table} WHERE (${where})${extra}`).bind(id, ...extraArgs)),
    db.prepare(`DELETE FROM refs WHERE id = ?1${extra}`).bind(id, ...extraArgs),
  ]
}

export async function deleteReference(db: D1Database, id: string) {
  // Keep a retryable tombstone even if storage deletion fails after the database delete.
  await db.batch(deleteReferenceStatements(db, id))
}

export type DeletePageResult =
  | { status: "not_found" }
  | { status: "busy" }
  | { status: "deleted"; referenceId: string; deletedReference: true; remainingPages: 0 }
  | { status: "deleted"; referenceId: string; deletedReference: false; remainingPages: number }

/**
 * Deletes one captured page (or its parent website when it is the last remaining page).
 * Refuses while the website has a capture queued, capturing, paused, or pending so cleanup
 * cannot race with in-flight uploads or crawl state.
 */
export async function deletePage(db: D1Database, id: string, allowRetry = true): Promise<DeletePageResult> {
  const page = await db
    .prepare(
      `SELECT p.id, p.reference_id, p.path, p.desktop_thumb_key, p.mobile_thumb_key,
         (SELECT count(*) FROM pages other WHERE other.reference_id = p.reference_id AND other.id != p.id) AS other_pages,
         r.status AS ref_status, r.pending_json AS ref_pending_json
       FROM pages p JOIN refs r ON r.id = p.reference_id
       WHERE p.id = ?`,
    )
    .bind(id)
    .first<Row>()
  if (!page) return { status: "not_found" }
  if (!["ready", "failed"].includes(page.ref_status as string) || page.ref_pending_json != null) return { status: "busy" }

  const referenceId = page.reference_id as string
  const pagePath = page.path as string
  const desktopThumbKey = (page.desktop_thumb_key as string | null) ?? null
  const mobileThumbKey = (page.mobile_thumb_key as string | null) ?? null

  if ((page.other_pages as number) === 0) {
    const canDeleteLast = `EXISTS (SELECT 1 FROM pages WHERE id = ?2 AND reference_id = ?1)
      AND EXISTS (SELECT 1 FROM refs WHERE id = ?1 AND ${IDLE})
      AND NOT EXISTS (SELECT 1 FROM pages WHERE reference_id = ?1 AND id != ?2)`
    const results = await db.batch(deleteReferenceStatements(db, referenceId, { sql: canDeleteLast, args: [id] }))
    if (results.at(-1)!.meta.changes > 0) {
      return { status: "deleted", referenceId, deletedReference: true, remainingPages: 0 }
    }
    return allowRetry ? deletePage(db, id, false) : { status: "busy" }
  }

  const canDeleteOne = `EXISTS (SELECT 1 FROM pages WHERE id = ?2 AND reference_id = ?1)
    AND EXISTS (SELECT 1 FROM refs WHERE id = ?1 AND ${IDLE})
    AND EXISTS (SELECT 1 FROM pages WHERE reference_id = ?1 AND id != ?2)`
  const soleAtPath = `${canDeleteOne} AND NOT EXISTS (SELECT 1 FROM pages other WHERE other.reference_id = ?1 AND other.path = ?3 AND other.id != ?2)`
  const deletedPageAttempt = ownAttemptPrefix(`coalesce(p.desktop_key, p.snapshot_key, p.mobile_key, p.desktop_thumb_key, p.mobile_thumb_key, p.styles_key)`)
  const ts = now()

  const results = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO capture_cleanup (prefix)
      SELECT DISTINCT prefix FROM (
        SELECT ${deletedPageAttempt} AS prefix FROM pages p WHERE p.id = ?2 AND p.reference_id = ?1
        UNION ALL SELECT ${ownAttemptPrefix("a.gif_key")} AS prefix FROM animations a WHERE a.page_id = ?2
        UNION ALL SELECT ${ownAttemptPrefix("a.sheet_key")} AS prefix FROM animations a WHERE a.page_id = ?2
        UNION ALL SELECT ${ownAttemptPrefix("pa.file_key")} AS prefix FROM page_assets pa WHERE pa.page_id = ?2
        UNION ALL SELECT ${ownAttemptPrefix("pa.thumb_key")} AS prefix FROM page_assets pa WHERE pa.page_id = ?2
      ) WHERE prefix IS NOT NULL AND ${canDeleteOne}`).bind(referenceId, id),
    db.prepare(`DELETE FROM page_collections WHERE reference_id = ?1 AND page_path = ?3 AND ${soleAtPath}`).bind(referenceId, id, pagePath),
    db.prepare(`DELETE FROM board_items WHERE item_id = ?1 AND kind = 'page' AND page_path = ?3 AND ${soleAtPath}`).bind(referenceId, id, pagePath),
    ...POSITION_TABLES.map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE ((kind = 'page' AND id = ?2) OR (kind = 'section' AND ${SECTION_PAGE} = ?2) OR (kind = 'animation' AND id IN (SELECT id FROM animations WHERE page_id = ?2))) AND ${canDeleteOne}`).bind(referenceId, id),
    ),
    db.prepare(`DELETE FROM pages WHERE id = ?2 AND reference_id = ?1 AND ${canDeleteOne}`).bind(referenceId, id),
    db.prepare(`UPDATE refs SET
        page_count = (SELECT count(*) FROM pages WHERE reference_id = ?1),
        animation_count = (SELECT count(*) FROM animations WHERE reference_id = ?1),
        cover_key = CASE
          WHEN (cover_key IS NULL OR cover_key IN (?3, ?4))
            AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.reference_id = refs.id AND (p.desktop_thumb_key = refs.cover_key OR p.mobile_thumb_key = refs.cover_key))
          THEN (SELECT coalesce(p.desktop_thumb_key, p.mobile_thumb_key) FROM pages p WHERE p.reference_id = refs.id AND coalesce(p.desktop_thumb_key, p.mobile_thumb_key) IS NOT NULL ORDER BY p.ord, p.created_at DESC LIMIT 1)
          ELSE cover_key
        END,
        updated_at = ?5
      WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM pages WHERE id = ?2) AND ${IDLE}
      RETURNING page_count`).bind(referenceId, id, desktopThumbKey, mobileThumbKey, ts),
  ])
  const delPage = results[3 + POSITION_TABLES.length]!
  if (!delPage.meta.changes) {
    return allowRetry ? deletePage(db, id, false) : { status: "busy" }
  }
  const updated = results.at(-1)!.results[0] as { page_count: number } | undefined
  const remainingPages = updated?.page_count ?? (await db.prepare(`SELECT count(*) AS n FROM pages WHERE reference_id = ?`).bind(referenceId).first<{ n: number }>())?.n ?? 0
  return { status: "deleted", referenceId, deletedReference: false, remainingPages }
}

async function deletePrefix(files: R2Bucket, prefix: string, keep: (key: string) => boolean) {
  let cursor: string | undefined
  do {
    const list = await files.list({ prefix, cursor })
    const keys = list.objects.map((o) => o.key).filter((key) => !keep(key))
    if (keys.length) await files.delete(keys)
    cursor = list.truncated ? list.cursor : undefined
  } while (cursor)
}

// Collections

export const COLLECTION_SELECT = `SELECT c.*, (SELECT count(*) FROM reference_collections rc WHERE rc.collection_id = c.id) AS reference_count,
    (SELECT count(*) FROM page_collections pc WHERE pc.collection_id = c.id
      AND EXISTS (SELECT 1 FROM pages p WHERE p.reference_id = pc.reference_id AND p.path = pc.page_path)) AS page_count,
    (SELECT count(*) FROM image_collections ic WHERE ic.collection_id = c.id) AS image_count,
    (SELECT group_concat(k, '|') FROM (
      SELECT k FROM (
        SELECT r.cover_key AS k, rc.added_at AS at FROM reference_collections rc JOIN refs r ON r.id = rc.reference_id
          WHERE rc.collection_id = c.id AND r.cover_key IS NOT NULL
        UNION ALL
        SELECT coalesce(p.desktop_thumb_key, p.mobile_thumb_key) AS k, pc.added_at AS at FROM page_collections pc
          JOIN pages p ON p.reference_id = pc.reference_id AND p.path = pc.page_path
          WHERE pc.collection_id = c.id AND coalesce(p.desktop_thumb_key, p.mobile_thumb_key) IS NOT NULL
        UNION ALL
        SELECT i.thumb_key AS k, ic.added_at AS at FROM image_collections ic JOIN images i ON i.id = ic.image_id
          WHERE ic.collection_id = c.id
      ) ORDER BY at DESC LIMIT 3)) AS cover_keys
  FROM collections c`

export const toCollection = (r: Row): Collection => ({
  id: r.id as string,
  name: r.name as string,
  description: (r.description as string) ?? null,
  referenceCount: r.reference_count as number,
  pageCount: r.page_count as number,
  imageCount: r.image_count as number,
  coverKeys: r.cover_keys ? String(r.cover_keys).split("|") : [],
  createdAt: r.created_at as string,
})

export async function listCollections(db: D1Database): Promise<Collection[]> {
  const { results } = await db.prepare(`${COLLECTION_SELECT} ORDER BY lower(c.name)`).all<Row>()
  return results.map(toCollection)
}

/** The one check for a board's name, when it is created and when it is renamed: the sentence to refuse it with, or null. */
export function nameError(name: unknown): string | null {
  if (typeof name !== "string" || !name.trim()) return "name is required"
  return name.trim().length > MAX_NAME ? `name must be at most ${MAX_NAME} characters` : null
}

export async function createCollection(db: D1Database, name: string, description?: string | null) {
  const id = newId()
  await db.prepare(`INSERT INTO collections (id, name, description, created_at) VALUES (?, ?, ?, ?)`).bind(id, name.trim(), description ?? null, now()).run()
  return id
}

/** An omitted description keeps the stored one; null or an empty string clears it. */
export async function updateCollection(db: D1Database, id: string, name: string, description?: string | null) {
  if (description === undefined) await db.prepare(`UPDATE collections SET name = ? WHERE id = ?`).bind(name.trim(), id).run()
  else await db.prepare(`UPDATE collections SET name = ?, description = ? WHERE id = ?`).bind(name.trim(), description || null, id).run()
}

export async function deleteCollection(db: D1Database, id: string) {
  await db.prepare(`DELETE FROM collections WHERE id = ?`).bind(id).run() // memberships cascade
}

/** Add a website to a collection or take it off. Which of the two is missing, if one is; a write never names a missing one. */
export async function setReferenceCollection(db: D1Database, referenceId: string, collectionId: string, member: boolean): Promise<"ok" | "no collection" | "no reference"> {
  const both = `EXISTS (SELECT 1 FROM refs WHERE id = ?1) AND EXISTS (SELECT 1 FROM collections WHERE id = ?2)`
  const [found] = await db.batch<{ reference: number; collection: number }>([
    db.prepare(`SELECT EXISTS (SELECT 1 FROM refs WHERE id = ?1) AS reference, EXISTS (SELECT 1 FROM collections WHERE id = ?2) AS collection`).bind(referenceId, collectionId),
    ...(member
      ? [db.prepare(`INSERT OR IGNORE INTO reference_collections (reference_id, collection_id, added_at) SELECT ?1, ?2, ?3 WHERE ${both}`).bind(referenceId, collectionId, now())]
      : [
          db.prepare(`DELETE FROM reference_collections WHERE reference_id = ?1 AND collection_id = ?2`).bind(referenceId, collectionId),
          db.prepare(`DELETE FROM board_items WHERE item_id = ?1 AND collection_id = ?2 AND kind = 'reference'`).bind(referenceId, collectionId),
        ]),
  ])
  const row = found!.results[0]!
  return !row.collection ? "no collection" : !row.reference ? "no reference" : "ok"
}

export const MAX_PAGES_PER_CHANGE = 200

export class StalePagesError extends Error {
  constructor(readonly missing: string[]) {
    super("Some pages changed or were removed. Reload this page and try again. No collection changes were saved.")
  }
}

/**
 * Save pages to a collection (member=true) or take them out. The collection points at each page
 * in its website, so the page keeps its files and stays in every other collection.
 * Returns the changed count, or null for a missing collection. Stale page IDs reject the entire change.
 */
export async function setPageCollection(db: D1Database, collectionId: string, pageIds: string[], member: boolean) {
  const ids = JSON.stringify([...new Set(pageIds)])
  // json_each keeps this to one bound parameter per list (D1 caps bound parameters per query).
  const selection = `WITH selected AS (
    SELECT id, reference_id, path FROM pages WHERE id IN (SELECT value FROM json_each(?1))
  ), valid AS (
    SELECT EXISTS (SELECT 1 FROM collections WHERE id = ?2) AS collection_exists,
      (SELECT count(*) FROM selected) = json_array_length(?1) AS pages_exist
  )`
  const canWrite = `(SELECT collection_exists AND pages_exist FROM valid)`
  const mutation = member
    ? db
        .prepare(`${selection} INSERT OR IGNORE INTO page_collections (collection_id, reference_id, page_path, added_at)
          SELECT DISTINCT ?2, reference_id, path, ?3 FROM selected WHERE ${canWrite}`)
        .bind(ids, collectionId, now())
    : db
        .prepare(`${selection} DELETE FROM page_collections WHERE collection_id = ?2
          AND (reference_id, page_path) IN (SELECT reference_id, path FROM selected) AND ${canWrite}`)
        .bind(ids, collectionId)
  // Validation and the guarded write share one D1 transaction, so a recapture cannot replace
  // pages between checking their IDs and changing membership. A stale batch changes nothing.
  // Taking pages off a board also drops their positions on its canvas.
  const unplace = db
    .prepare(`${selection} DELETE FROM board_items WHERE collection_id = ?2 AND kind = 'page'
      AND (item_id, page_path) IN (SELECT reference_id, path FROM selected) AND ${canWrite}`)
    .bind(ids, collectionId)
  const [validation, result] = await db.batch<{ collection_exists: number; pages_exist: number; missing: string }>([
    db.prepare(`${selection} SELECT *, (
      SELECT json_group_array(value) FROM json_each(?1) WHERE value NOT IN (SELECT id FROM selected)
    ) AS missing FROM valid`).bind(ids, collectionId),
    mutation,
    ...(member ? [] : [unplace]),
  ])
  const valid = validation!.results[0]!
  if (!valid.collection_exists) return null
  if (!valid.pages_exist) throw new StalePagesError(JSON.parse(valid.missing) as string[])
  return result!.meta.changes
}

// Capture queue

/**
 * How old an agent's last heartbeat (every 30 s) may be: three missed beats. Presence, `quietSince`, reclaim and the
 * settling of a Stop or Pause all answer from it, so they flip together. Safe to be short because every claim issues a new lease.
 */
const AGENT_ALIVE_SECONDS = 90

/** The file prefix of a capture attempt: refs/<id>/<attempt>/, or refs/<id>/p for a website saved before attempts (files under refs/<id>/p<ord>/). */
function attemptPrefix(id: string, attempt: string) {
  return `'refs/' || ${id} || '/' || coalesce(${attempt} || '/', 'p')`
}
/** The attempt prefix (attemptPrefix) a stored file key of website `id` sits under; NULL for a key outside its files. */
function keyAttemptPrefix(key: string, id: string) {
  const rest = `substr(${key}, length(${id}) + 7)`
  return `CASE WHEN substr(${key}, 1, length(${id}) + 6) = 'refs/' || ${id} || '/' THEN
    CASE WHEN ${rest} GLOB 'p[0-9]*/*' THEN 'refs/' || ${id} || '/p' WHEN instr(${rest}, '/') > 1 THEN substr(${key}, 1, length(${id}) + 6 + instr(${rest}, '/')) END END`
}
/**
 * The attempt prefix a saved page's files sit under, read from the files themselves, so it travels with the page wherever its row
 * goes (an import or a move included). NULL for a page with no files. `p` names the pages row.
 */
function pageAttemptPrefix(p: string) {
  return ownAttemptPrefix(`coalesce(${p}.desktop_key, ${p}.snapshot_key, ${p}.mobile_key, ${p}.desktop_thumb_key, ${p}.mobile_thumb_key)`)
}
/**
 * The attempt prefix a stored file key sits under, for whichever capture's files it is: the id is the one the key names, since a
 * page or icon merged from another capture into its site's website (migration 0035) keeps that capture's files.
 */
function ownAttemptPrefix(key: string) {
  return keyAttemptPrefix(key, `substr(${key}, 6, instr(substr(${key}, 6), '/') - 1)`)
}

/** Where a stored file key may name a file under the swept prefix: ?1 is the prefix, ?2 the first string past every key starting with it (an index range). */
const underPrefix = (key: string) => `(${key} >= ?1 AND ${key} < ?2)`
/** The columns of each table that hold a file key; a page's keys keep its whole folder. */
const KEY_COLUMNS = {
  pages: ["desktop_key", "snapshot_key", "mobile_key", "desktop_thumb_key", "mobile_thumb_key", "styles_key"],
  animations: ["gif_key", "sheet_key"],
  page_assets: ["file_key", "thumb_key"],
  refs: ["favicon", "cover_key"],
} as const
const keyRows = (table: keyof typeof KEY_COLUMNS) => `FROM ${table} WHERE ${KEY_COLUMNS[table].map(underPrefix).join(" OR ")}`
/**
 * How many rows, of any website, name a file under the prefix. Under a retired prefix nothing new is written once its uploads
 * are settled, so the rows only go: an unchanged count means what was kept is still all that is used.
 */
const KEEPERS = (Object.keys(KEY_COLUMNS) as (keyof typeof KEY_COLUMNS)[]).map((t) => `(SELECT count(*) ${keyRows(t)})`).join(" + ")
/** The folder holding a page's files (clips, snapshots and fonts included): refs/<id>/<attempt>/p<ord>/, or refs/<id>/p<ord>/ from before attempts. */
const pageFolder = (key: string) => key.match(/^refs\/[^/]+\/(?:[^/]+\/)?p\d+\//)?.[0] ?? key

/**
 * Removes the files of a retired prefix that nothing saved uses any more. What is kept is read from the stored keys, not from
 * which website a row belongs to, so files stay wherever their rows went (a page merged into another website keeps its files
 * under its old prefix). The same sweep serves a cancelled capture's unfinished uploads, a recapture's replaced pages and a
 * deleted website (refs/<id>/).
 */
export async function cleanupRetiredFiles(db: D1Database, files: R2Bucket) {
  const tasks = await db.prepare(`SELECT prefix, attempts FROM capture_cleanup WHERE next_attempt IS NULL OR next_attempt <= ? LIMIT 20`)
    .bind(now()).all<{ prefix: string; attempts: number }>()
  for (const { prefix, attempts } of tasks.results) {
    try {
      const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
      const tables = Object.keys(KEY_COLUMNS) as (keyof typeof KEY_COLUMNS)[]
      const rows = await db.batch(tables.map((t) => db.prepare(`SELECT ${KEY_COLUMNS[t].join(", ")} ${keyRows(t)}`).bind(prefix, end)))
      const keep = new Set<string>()
      const folders: string[] = []
      tables.forEach((table, i) => {
        for (const row of rows[i].results as Record<string, string | null>[]) for (const key of Object.values(row)) {
          if (!key?.startsWith(prefix)) continue
          keep.add(key)
          if (table === "pages") folders.push(pageFolder(key))
        }
      })
      const keepers = rows.reduce((n, r) => n + r.results.length, 0)
      // Sweep even with unresolved writers, but never discard the tombstone while
      // one may still put an object after this listing.
      await deletePrefix(files, prefix, (key) => keep.has(key) || folders.some((f) => key.startsWith(f)))
      const deleted = await db.prepare(`DELETE FROM capture_cleanup WHERE prefix = ?1 AND NOT EXISTS
        (SELECT 1 FROM capture_uploads WHERE ${underPrefix("object_key")}) AND ${KEEPERS} = ?3`)
        // If rows using these files went during the sweep, sweep again, so files we just kept are removed once nothing uses them.
        // New attempts have distinct prefixes.
        .bind(prefix, end, keepers).run()
      if (deleted.meta.changes) continue
    } catch (error) {
      console.error("capture cleanup failed", error)
    }
    const delay = Math.min(3600, 30 * 2 ** Math.min(attempts, 7))
    await db.prepare(`UPDATE capture_cleanup SET attempts = attempts + 1, next_attempt = ? WHERE prefix = ?`)
      .bind(new Date(Date.now() + delay * 1000).toISOString(), prefix).run()
  }
}

/** Whether a refs row has saved pages, of any attempt. A capture that stops or is cancelled with some ends ready with them. */
const HAS_PAGES = `EXISTS (SELECT 1 FROM pages WHERE reference_id = refs.id)`
/** A website with no capture running, waiting or paused, and none asked for since: the next page or crawl of it can start now. */
const IDLE = `status IN ('ready', 'failed') AND pending_json IS NULL`
/** The website is on its own capture (the first, or a recapture): only that run names it, describes it and gives it its icon and tokens. */
const OWN_CAPTURE = `run_json IS NULL`
/** The website's runs log with the run that is ending added: a later run takes over the row, and MCP tasks still read how this one ended. */
const RUN_LOGGED = `json_insert(CASE WHEN json_array_length(coalesce(runs_json, '[]')) >= 20 THEN json_remove(runs_json, '$[0]') ELSE coalesce(runs_json, '[]') END, '$[#]',
  json_object('run', capture_run, 'status', status, 'error', error, 'cancelled', json(CASE WHEN cancelled_run IS capture_run THEN 'true' ELSE 'false' END), 'url', coalesce(json_extract(run_json, '$.url'), url)))`
/**
 * Starts the next page or crawl asked for while a website was busy, on every website that has just become free. Runs as part of
 * each batch that can end a capture, so a waiting run never sits behind a finished one.
 */
const promotePending = (db: D1Database, ts: string) =>
  db.prepare(`UPDATE refs SET runs_json = ${RUN_LOGGED}, status = 'queued', progress = '${WAITING}', error = NULL, claimed_at = NULL, capture_control = NULL, crawl_state = NULL,
    stale_reclaims = 0, run_json = json_remove(json_extract(pending_json, '$[0]'), '$.run'), capture_run = json_extract(pending_json, '$[0].run'),
    pending_json = CASE WHEN json_array_length(pending_json) > 1 THEN json_remove(pending_json, '$[0]') END, updated_at = ?
    WHERE status IN ('ready', 'failed') AND pending_json IS NOT NULL`).bind(ts)
/** Pages of the refs row's current attempt (their files are under its prefix): the capture in progress saved them. Only they are resumed from (claimJob). */
const IN_ATTEMPT = `${pageAttemptPrefix("p")} = ${attemptPrefix("refs.id", "refs.capture_attempt")}`
const ATTEMPT_PAGES = `EXISTS (SELECT 1 FROM pages p WHERE p.reference_id = refs.id AND ${IN_ATTEMPT})`
/**
 * The status a capture that failed ends in. A recapture (or retry) of a website that has pages ends ready with them, its error
 * kept beside them: the website stays as good as it was. A first capture with pages still reads failed, as it always has.
 */
const FAILED_STATUS = `CASE WHEN capture_run > 1 AND ${HAS_PAGES} THEN 'ready' ELSE 'failed' END`
/**
 * A refs row whose crawl checkpoint is missing (or is no object). Such a crawl is never resumed (claimJob): an agent given
 * an empty queue takes the crawl for finished.
 */
const NO_CHECKPOINT = `coalesce(json_type(CASE WHEN json_valid(crawl_state) THEN crawl_state END), '') != 'object'`
/** Reclaims in a row that saved no page in between. A page saved under the lease starts the count again (addPage), so a Mac that sleeps now and then is not abandoned. */
const MAX_STALE_RECLAIMS = 3
/** A claim that continues the capture in its attempt: it saved pages there and its checkpoint says where it was. */
const RESUMES = `(${ATTEMPT_PAGES} AND NOT ${NO_CHECKPOINT})`

/** The icon a stopped capture saved in its own files, from its checkpoint; NULL when it saved none. */
const CHECKPOINT_ICON = `CASE WHEN instr(json_extract(crawl_state, '$.meta.favicon'), 'refs/' || id || '/' || capture_attempt || '/') = 1 THEN json_extract(crawl_state, '$.meta.favicon') END`

/**
 * Schedules the sweep of the earlier attempt whose file the website's `column` (icon or cover) points at, for a statement
 * that replaces it with `next`. Nothing is scheduled while the file stays, or when it is the capture's own.
 */
const retireReplaced = (column: "favicon" | "cover_key", next: string, where: string) =>
  `INSERT OR IGNORE INTO capture_cleanup (prefix) SELECT ${ownAttemptPrefix(column)} FROM refs
    WHERE ${where} AND ${OWN_CAPTURE} AND ${next} != ${column} AND ${ownAttemptPrefix(column)} != ${attemptPrefix("id", "capture_attempt")}`

/** A website field a capture brings `next` for: the website's own capture renews it, another run only fills it when empty. */
const siteField = (column: string, next: string) => `CASE WHEN ${OWN_CAPTURE} THEN coalesce(${next}, ${column}) ELSE coalesce(${column}, ${next}) END`

/**
 * Ends the captures matching `where` (its bound values in `args`) with what they have: ready with their pages, stopped-empty without.
 * Pages kept from an earlier capture count: a recapture stopped or cancelled before saving anything leaves the website as it was.
 */
const settleStopped = (db: D1Database, where: string, args: unknown[], ts: string) => [
  db.prepare(retireReplaced("favicon", CHECKPOINT_ICON, `${where} AND ${HAS_PAGES}`)).bind(...args),
  db.prepare(`UPDATE refs SET status = 'ready', progress = NULL, error = NULL, capture_control = NULL, capture_lease = NULL,
    title = ${siteField("title", "json_extract(crawl_state, '$.meta.title')")}, name_version = 0, description = ${siteField("description", "json_extract(crawl_state, '$.meta.description')")},
    favicon = ${siteField("favicon", CHECKPOINT_ICON)}, tokens_json = ${siteField("tokens_json", "json_extract(crawl_state, '$.tokens')")}, crawl_state = NULL, stopped_run = capture_run, updated_at = ?
    WHERE ${where} AND ${HAS_PAGES}`).bind(ts, ...args),
  db.prepare(`UPDATE refs SET status = 'failed', progress = NULL, error = ?, capture_control = NULL, capture_lease = NULL, crawl_state = NULL, stopped_run = capture_run, updated_at = ? WHERE ${where}`).bind(STOPPED_EMPTY, ts, ...args),
  promotePending(db, ts),
]

/** A capture whose agent has not renewed its claim since the bound time. */
const STALE_CAPTURE = `status = 'capturing' AND claimed_at < ?`
/** The time a heartbeat has to be later than, at `ts`, for the agent to count as alive. */
const staleBefore = (ts: string) => new Date(Date.parse(ts) - AGENT_ALIVE_SECONDS * 1000).toISOString()

/**
 * Settles what an agent that went silent left behind: an unacted stop ends the capture with its pages, an untaken pause parks
 * it, and a capture reclaimed too often fails. `id` limits this to one capture; claims, stop/pause requests and the hourly sweep run it.
 */
const settleAbandoned = (db: D1Database, ts: string, id: string | null = null) => {
  const abandoned = `${STALE_CAPTURE} AND id = coalesce(?, id)`
  const args = [staleBefore(ts), id]
  return [
    ...settleStopped(db, `${abandoned} AND capture_control = 'stop'`, args, ts),
    db.prepare(`UPDATE refs SET status = 'queued', capture_control = 'paused', progress = 'Paused', claimed_at = NULL, capture_lease = NULL, updated_at = ? WHERE ${abandoned} AND capture_control = 'pause'`).bind(ts, ...args),
    db.prepare(`UPDATE refs SET status = ${FAILED_STATUS}, progress = NULL, error = ?, crawl_state = NULL, capture_lease = NULL, updated_at = ? WHERE ${abandoned} AND stale_reclaims >= ${MAX_STALE_RECLAIMS}`).bind(ABANDONED, ts, ...args),
    promotePending(db, ts),
  ]
}

export const sweepAbandoned = (db: D1Database) => db.batch(settleAbandoned(db, now()))

/**
 * The last checkpoint brought up to the pages saved since: they count as captured and are not visited again.
 * The agent numbers a page, and names its files, by its place in `visited`, so `visited` is filled up to each
 * saved page's ord: the next page takes a number, and a file prefix, no saved page has.
 */
function resumeState(base: CrawlState, pages: [url: string, ord: number][]): CrawlState {
  const since = pages.slice(base.captured)
  const visited = [...base.visited]
  for (const [url, ord] of since) do visited.push(url); while (visited.length <= ord)
  return { ...base, queue: base.queue.filter((url) => !since.some(([saved]) => saved === url)), visited, captured: pages.length }
}

/**
 * Hands out the next capture. The Worker owns the resume rule: pages of the current attempt and a checkpoint continue in that
 * attempt; anything else starts a fresh attempt. Starting fresh deletes nothing: pages already saved stay until the new attempt
 * saves their path again (addPage), and only files no page uses are swept from the old attempt. The agent follows `resume` as given.
 */
export async function claimJob(db: D1Database): Promise<Job | null> {
  const ts = now()
  const stale = staleBefore(ts)
  const token = () => crypto.randomUUID().replace(/-/g, "")
  const candidate = `SELECT id FROM refs WHERE (status = 'queued' AND coalesce(capture_control, '') != 'paused') OR (${STALE_CAPTURE}) ORDER BY created_at LIMIT 1`
  // D1 batches are transactions. Record the old namespace before the claim replaces the attempt.
  const results = await db.batch([
    ...settleAbandoned(db, ts),
    db.prepare(`INSERT OR IGNORE INTO capture_cleanup (prefix) SELECT ${attemptPrefix("id", "capture_attempt")} FROM refs WHERE id = (${candidate}) AND NOT ${RESUMES}`).bind(stale),
    // Every claim, a stale reclaim and a resume included, issues a new lease: the attempt only names the files.
    db.prepare(`UPDATE refs SET stale_reclaims = stale_reclaims + (status = 'capturing'), status = 'capturing', claimed_at = ?2, updated_at = ?2, capture_lease = ?4,
      capture_attempt = CASE WHEN ${RESUMES} THEN capture_attempt ELSE ?1 END, progress = CASE WHEN ${RESUMES} THEN 'Resuming capture' ELSE 'Starting capture' END,
      crawl_state = CASE WHEN ${RESUMES} THEN crawl_state END
      WHERE id = (${candidate.replace("?", "?3")}) RETURNING id, url, mode, max_pages, capture_attempt, capture_lease, capture_options, crawl_state, run_json,
      (SELECT json_group_array(json_array(url, ord)) FROM (SELECT url, ord FROM pages p WHERE p.reference_id = refs.id AND ${IN_ATTEMPT} ORDER BY ord)) AS pages`).bind(token(), ts, stale, token()),
  ])
  const r = results[results.length - 1]?.results[0] as Row | undefined
  if (!r) return null
  const pages = parse<[string, number][]>(r.pages) ?? []
  // Pages here are the attempt's own, and come with its checkpoint: a claim without one started a new attempt, which has none.
  const checkpoint = parse<CrawlState>(r.crawl_state)
  // A page added to the site, or a crawl from one of its pages, runs as asked; otherwise the website's own capture.
  const run = parse<SiteRun>(r.run_json)
  return {
    id: r.id as string,
    url: run?.url ?? (r.url as string),
    mode: run?.mode ?? (r.mode as CaptureMode),
    maxPages: run?.maxPages ?? (r.max_pages as number),
    attempt: r.capture_attempt as string,
    lease: r.capture_lease as string,
    resume: pages.length && checkpoint ? resumeState(checkpoint, pages) : null,
    options: run ? run.options : parse<CaptureOptions>(r.capture_options),
  }
}

// Admission and reference state are checked atomically, before any R2 write.
export async function beginUpload(db: D1Database, id: string, lease: string, key: string) {
  const upload = crypto.randomUUID()
  const result = await db.prepare(`INSERT INTO capture_uploads (id, object_key)
    SELECT ?, ? WHERE EXISTS (SELECT 1 FROM refs WHERE id = ? AND status = 'capturing' AND capture_lease = ?)`)
    .bind(upload, key, id, lease).run()
  return result.meta.changes ? upload : null
}

export async function finishUpload(db: D1Database, upload: string) {
  await db.prepare(`DELETE FROM capture_uploads WHERE id = ?`).bind(upload).run()
}

export async function isCapturing(db: D1Database, id: string, lease: string) {
  return !!(await db.prepare(`SELECT 1 FROM refs WHERE id = ? AND status = 'capturing' AND capture_lease = ?`).bind(id, lease).first())
}

/** Whether a page the capture in progress saved kept no assets for want of room. Pages whose files show an earlier capture don't count. */
export async function attemptHitAssetLimit(db: D1Database, id: string) {
  return !!(await db.prepare(`SELECT 1 FROM refs JOIN pages p ON p.reference_id = refs.id WHERE refs.id = ? AND p.assets_status = 'limit' AND NOT coalesce(${pageAttemptPrefix("p")} != ${attemptPrefix("refs.id", "refs.capture_attempt")}, 0) LIMIT 1`).bind(id).first())
}

/** The file namespace of the capture this lease holds; null once another claim or a finish has taken it. */
export async function leasedAttempt(db: D1Database, id: string, lease: string) {
  const r = await db.prepare(`SELECT capture_attempt FROM refs WHERE id = ? AND status = 'capturing' AND capture_lease = ?`).bind(id, lease).first<Row>()
  return (r?.capture_attempt as string | undefined) ?? null
}

export async function setProgress(db: D1Database, id: string, lease: string, progress: string) {
  const result = await db.prepare(`UPDATE refs SET progress = ?, claimed_at = ?, updated_at = ? WHERE id = ? AND status = 'capturing' AND capture_lease = ?`).bind(progress.slice(0, 300), now(), now(), id, lease).run()
  return result.meta.changes > 0
}

export async function renewLease(db: D1Database, id: string, lease: string) {
  const result = await db.prepare(`UPDATE refs SET claimed_at = ? WHERE id = ? AND status = 'capturing' AND capture_lease = ?`).bind(now(), id, lease).run()
  return result.meta.changes > 0
}

/**
 * 1 when a website's capture options ask for the agent's saved sign-in, else 0, from the refs row in scope. The agent loads its
 * saved Google account only for such a capture, so this is what marks a page as captured signed in.
 */
const SIGNED_IN_OPTION = `CASE WHEN (CASE WHEN run_json IS NOT NULL THEN json_extract(run_json, '$.options.signedIn') WHEN json_valid(capture_options) THEN json_extract(capture_options, '$.signedIn') END) = 1 THEN 1 ELSE 0 END`
/** The website's own capture options ask for the saved sign-in, whatever run it is on. */
const SIGNED_IN_SITE = `CASE WHEN (CASE WHEN json_valid(capture_options) THEN json_extract(capture_options, '$.signedIn') END) = 1 THEN 1 ELSE 0 END`

/**
 * Websites whose signed-in captures agents may not read: captured with the saved sign-in (or holding a page marked so) and not
 * allowed by the owner. A capture still running with the option counts before its first page lands.
 */
export const WITHHELD_REFS = `SELECT id FROM refs WHERE share_signed_in = 0 AND (${SIGNED_IN_OPTION} = 1 OR ${SIGNED_IN_SITE} = 1 OR EXISTS (SELECT 1 FROM pages WHERE reference_id = refs.id AND signed_in = 1))`

export async function withheldReferenceIds(db: D1Database): Promise<Set<string>> {
  const { results } = await db.prepare(WITHHELD_REFS).all<{ id: string }>()
  return new Set(results.map((r) => r.id))
}

/** Allow or withdraw agents' and exports' reading of a website's signed-in pages. */
export async function setShareSignedIn(db: D1Database, id: string, allow: boolean) {
  const result = await db.prepare(`UPDATE refs SET share_signed_in = ?, updated_at = ? WHERE id = ?`).bind(allow ? 1 : 0, now(), id).run()
  return result.meta.changes > 0
}

/** addPage's answer to a partial page at a path an earlier capture already saved: nothing was written, and that page stays. */
export const KEPT_EARLIER_PAGE = Symbol("kept earlier page")

const samePath = (path: string) => `coalesce(nullif(rtrim(${path}, '/'), ''), '/')`
/** Pages at path ?2 of website ?1 saved by an earlier capture attempt than its current one: what a page saved at ?2 now replaces. */
const EARLIER_AT_PATH = `SELECT p.id FROM pages p JOIN refs ON refs.id = p.reference_id WHERE p.reference_id = ?1 AND ${samePath("p.path")} = ${samePath("?2")}
    AND ${pageAttemptPrefix("p")} IS NOT ${attemptPrefix("refs.id", "refs.capture_attempt")}`

export async function addPage(db: D1Database, referenceId: string, lease: string, p: PageUpload, assets?: { list: PageAssetUpload[]; status: AssetsStatus }): Promise<string | typeof KEPT_EARLIER_PAGE | null> {
  // A partial page never replaces one a person already has: that page, its files, recordings, assets, text and placements all stay.
  if (p.partial && await db.prepare(`${EARLIER_AT_PATH} AND refs.status = 'capturing' AND refs.capture_lease = ?3 LIMIT 1`).bind(referenceId, p.path, lease).first()) return KEPT_EARLIER_PAGE
  const pageId = newId()
  const landed = cleanRedirects(p.finalUrl, p.redirects)
  const ts = now()
  const stmts = [
    db
      .prepare(
        `INSERT INTO pages (id, reference_id, url, path, title, ord, desktop_key, desktop_thumb_key, desktop_width, desktop_height,
          mobile_key, mobile_thumb_key, mobile_width, mobile_height, snapshot_key, styles_key, tokens_json, sections_json, alt_scheme_json, warnings_json, styles_summary_json, created_at,
          final_url, redirects_json, landing, signed_in, saved_run, added)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${SIGNED_IN_OPTION}, capture_run, CASE WHEN ${OWN_CAPTURE} THEN 0 ELSE 1 END FROM refs WHERE id = ? AND status = 'capturing' AND capture_lease = ?`,
      )
      .bind(
        pageId, referenceId, p.url, p.path, p.title, p.ord,
        p.desktopKey, p.desktopThumbKey, p.desktopWidth, p.desktopHeight,
        p.mobileKey, p.mobileThumbKey, p.mobileWidth, p.mobileHeight,
        p.snapshotKey, p.stylesKey, p.tokens ? JSON.stringify(p.tokens) : null, Array.isArray(p.sections) ? JSON.stringify(p.sections) : null, p.altScheme ? JSON.stringify(p.altScheme) : null, p.warnings?.length ? JSON.stringify(p.warnings) : null, p.stylesSummary && p.stylesKey ? JSON.stringify(p.stylesSummary) : null, ts,
        landed.finalUrl, landed.redirects.length ? JSON.stringify(landed.redirects) : null, p.landing ?? null, referenceId, lease,
      ),
  ]
  // What search reads besides the page row (see search.ts). Section labels come from the sections themselves,
  // so a page from an older agent, which sends no text, is still found by them.
  const labels = Array.isArray(p.sections) && p.sections.length ? p.sections.map((s) => `${s.kind}: ${s.label}`).join(" | ") : null
  const sectionText = p.text?.sections && p.sections && p.text.sections.length === p.sections.length ? JSON.stringify(p.text.sections) : null
  // Page types come from the URL, title, first heading and site name. An agent that sends no headings leaves the page
  // to the backfill, which reads them from the saved HTML (search-index.ts).
  const headings = cleanHeadings(p.text?.headings)
  const siteName = typeof p.text?.siteName === "string" ? p.text.siteName.replace(/\s+/g, " ").trim().slice(0, HEADING_LIMITS.length) : ""
  const tags = pageTags({ url: p.url, path: p.path, title: p.title, headings: headings?.split("\n") ?? [], siteName })
  stmts.push(
    db.prepare(`UPDATE pages SET tags = ?, search_meta = ? WHERE id = ?`).bind(storeTags(tags), Array.isArray(p.text?.headings) ? SEARCH_META_VERSION : 0, pageId),
  )
  const description = typeof p.text?.description === "string" ? p.text.description.replace(/\s+/g, " ").trim().slice(0, 500) || null : null
  if (labels || p.text?.body || headings || description)
    stmts.push(
      db
        .prepare(`INSERT INTO page_text (page_id, reference_id, sections, body, section_text_json, headings, description) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM pages WHERE id = ?)`)
        .bind(pageId, referenceId, labels, p.text?.body || null, sectionText, headings, description, pageId),
    )
  if (siteName && !p.landing)
    stmts.push(db.prepare(`UPDATE refs SET site_name = ?, name_version = 0 WHERE id = ? AND (site_name IS NULL OR (? = 0 AND ${OWN_CAPTURE})) AND EXISTS (SELECT 1 FROM pages WHERE id = ?)`).bind(siteName, referenceId, p.ord, pageId))
  const orgName = typeof p.text?.orgName === "string" ? p.text.orgName.replace(/\s+/g, " ").trim().slice(0, HEADING_LIMITS.length) : ""
  if (orgName && !p.landing)
    stmts.push(db.prepare(`UPDATE refs SET org_name = ?, name_version = 0 WHERE id = ? AND (org_name IS NULL OR (? = 0 AND ${OWN_CAPTURE})) AND EXISTS (SELECT 1 FROM pages WHERE id = ?)`).bind(orgName, referenceId, p.ord, pageId))
  if (assets) stmts.push(...assetStatements(db, pageId, referenceId, assets.list, assets.status))
  // The page saved at this path by an earlier capture is replaced now that this one is saved, and not before: its row goes (with
  // its recordings, assets and text), its files are swept from the earlier attempt, and a cover that was its thumbnail becomes
  // this page's. Boards and collections hold pages by path, so they hold this one; a trailing slash doesn't make another page,
  // so their entries move to this page's exact path.
  const replaced = `${EARLIER_AT_PATH} AND p.id != ?3 AND EXISTS (SELECT 1 FROM pages WHERE id = ?3)`
  const replacedPaths = `SELECT path FROM pages WHERE id IN (${replaced}) AND path != ?2`
  stmts.push(
    db.prepare(`UPDATE refs SET cover_key = ?4 WHERE id = ?1 AND cover_key IN (SELECT desktop_thumb_key FROM pages WHERE id IN (${replaced}))`).bind(referenceId, p.path, pageId, p.desktopThumbKey),
    db.prepare(`UPDATE OR IGNORE page_collections SET page_path = ?2 WHERE reference_id = ?1 AND page_path IN (${replacedPaths})`).bind(referenceId, p.path, pageId),
    db.prepare(`UPDATE OR IGNORE board_items SET page_path = ?2 WHERE item_id = ?1 AND kind = 'page' AND page_path IN (${replacedPaths})`).bind(referenceId, p.path, pageId),
    db.prepare(`DELETE FROM page_collections WHERE reference_id = ?1 AND page_path IN (${replacedPaths})`).bind(referenceId, p.path, pageId),
    db.prepare(`DELETE FROM board_items WHERE item_id = ?1 AND kind = 'page' AND page_path IN (${replacedPaths})`).bind(referenceId, p.path, pageId),
    db.prepare(`INSERT OR IGNORE INTO capture_cleanup (prefix) SELECT DISTINCT prefix FROM (SELECT ${pageAttemptPrefix("p")} AS prefix FROM pages p WHERE p.id IN (${replaced})) WHERE prefix IS NOT NULL`).bind(referenceId, p.path, pageId),
    ...forgetPositions(db, { pages: replaced, animations: `SELECT id FROM animations WHERE page_id IN (${replaced})` }, referenceId, p.path, pageId),
    db.prepare(`DELETE FROM pages WHERE id IN (${replaced})`).bind(referenceId, p.path, pageId),
  )
  for (const a of p.animations) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO animations (id, reference_id, page_id, kind, label, selector, viewport, gif_key, width, height, sheet_key, meta_json, created_at, signed_in)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, signed_in FROM pages WHERE id = ?`,
        )
        .bind(
          newId(), referenceId, pageId, a.kind, a.label, a.selector, a.viewport, a.gifKey, a.width, a.height,
          a.sheetKey ?? null, a.meta ? JSON.stringify(a.meta) : null, ts, pageId,
        ),
    )
  }
  stmts.push(
    db
      .prepare(
        `UPDATE refs SET page_count = (SELECT count(*) FROM pages WHERE reference_id = ?1),
          animation_count = (SELECT count(*) FROM animations WHERE reference_id = ?1),
          cover_key = coalesce(cover_key, ?2), crawl_state = coalesce(?5, crawl_state), stale_reclaims = 0, updated_at = ?3 WHERE id = ?1 AND status = 'capturing' AND capture_lease = ?4`,
      )
      .bind(referenceId, p.desktopThumbKey, ts, lease, p.state ? JSON.stringify(p.state) : null),
  )
  const results = await db.batch(stmts)
  return results[0]?.meta.changes ? pageId : null
}

export async function completeJob(db: D1Database, id: string, lease: string, c: JobComplete) {
  const leased = `id = ?1 AND status = 'capturing' AND capture_lease = ?2`
  const ts = now()
  const [, , result] = await db.batch([
    db.prepare(retireReplaced("favicon", "?3", leased)).bind(id, lease, c.favicon),
    db.prepare(retireReplaced("cover_key", "?3", leased)).bind(id, lease, c.coverKey),
    db.prepare(
      `UPDATE refs SET status = 'ready', progress = NULL, error = NULL, capture_control = NULL, capture_lease = NULL, crawl_state = NULL, name_version = 0, title = ${siteField("title", "?3")}, description = ${siteField("description", "?4")},
        favicon = ${siteField("favicon", "?5")}, cover_key = ${siteField("cover_key", "?6")}, tokens_json = ${siteField("tokens_json", "?7")},
        stopped_run = CASE WHEN capture_control = 'stop' THEN capture_run ELSE stopped_run END, updated_at = ?8 WHERE ${leased}`,
    ).bind(id, lease, c.title, c.description, c.favicon, c.coverKey, c.tokens ? JSON.stringify(c.tokens) : null, ts),
    promotePending(db, ts),
  ])
  if (!result!.meta.changes) return false
  // Labelled now rather than by the next background pass, so the finished website shows its name at once.
  await relabelSites(db, { ids: [id] }).catch((error) => console.error("site label", error))
  return true
}

export async function failJob(db: D1Database, id: string, lease: string, error: string) {
  // An agent that was stopped before saving a page says STOPPED_EMPTY, and only a requested stop counts as one. A recapture keeps
  // the pages it had, so it ends stopped, not failed.
  const stopped = `(?5 AND capture_control = 'stop')`
  const ts = now()
  const [result] = await db.batch([
    db.prepare(`UPDATE refs SET status = ${FAILED_STATUS}, progress = NULL, error = CASE WHEN ${stopped} AND ${FAILED_STATUS} = 'ready' THEN NULL ELSE ?1 END,
      stopped_run = CASE WHEN ${stopped} THEN capture_run ELSE stopped_run END, capture_control = NULL, capture_lease = NULL, crawl_state = NULL, updated_at = ?2
      WHERE id = ?3 AND status = 'capturing' AND capture_lease = ?4`).bind(error.slice(0, 1000), ts, id, lease, error === STOPPED_EMPTY ? 1 : 0),
    promotePending(db, ts),
  ])
  return result!.meta.changes > 0
}

// ---------- Pause, resume and stop ----------
// The agent finishes the page it is on, then asks for its control before the next one.


/** Pause a capture. A queued one pauses now; a running one pauses after its current page, or now when its agent is already gone. */
export async function requestPause(db: D1Database, id: string) {
  const ts = now()
  const [queued, running] = await db.batch([
    db.prepare(`UPDATE refs SET capture_control = 'paused', progress = 'Paused', updated_at = ? WHERE id = ? AND status = 'queued' AND capture_control IS NULL`).bind(ts, id),
    db.prepare(`UPDATE refs SET capture_control = 'pause', updated_at = ? WHERE id = ? AND status = 'capturing' AND capture_control IS NULL`).bind(ts, id),
    ...settleAbandoned(db, ts, id),
  ])
  return !!(queued!.meta.changes || running!.meta.changes)
}

/** Resume a paused capture, or cancel a pause that has not taken effect yet. */
export async function resumeReference(db: D1Database, id: string) {
  const ts = now()
  const [paused, pending] = await db.batch([
    db.prepare(`UPDATE refs SET capture_control = NULL, progress = '${WAITING}', updated_at = ? WHERE id = ? AND status = 'queued' AND capture_control = 'paused'`).bind(ts, id),
    db.prepare(`UPDATE refs SET capture_control = NULL, updated_at = ? WHERE id = ? AND status = 'capturing' AND capture_control = 'pause'`).bind(ts, id),
  ])
  return !!(paused!.meta.changes || pending!.meta.changes)
}

/**
 * Stop a capture and keep the pages it has. A running one stops after its current page.
 * A paused one (or one resumed but not picked up yet) finishes here, from the metadata and tokens saved when it paused,
 * and so does a running one whose agent is already gone.
 */
export async function requestStop(db: D1Database, id: string) {
  const ts = now()
  const results = await db.batch([
    ...settleStopped(db, `id = ? AND status = 'queued'`, [id], ts),
    db.prepare(`UPDATE refs SET capture_control = 'stop', updated_at = ? WHERE id = ? AND status = 'capturing'`).bind(ts, id),
    ...settleAbandoned(db, ts, id),
  ])
  return results.some((r) => r.meta.changes > 0)
}

/**
 * Cancel immediately: revoke the lease, retain committed pages and retire unfinished uploads. Only the capture run the caller saw
 * is cancelled: a stale `run` changes nothing, so it retires no files and leaves a newer run's lease alone.
 */
export async function cancelReference(db: D1Database, id: string, run: number) {
  const active = `id = ? AND capture_run = ? AND status IN ('queued', 'capturing')`
  const results = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO capture_cleanup (prefix)
      SELECT 'refs/' || id || '/' || capture_attempt || '/' FROM refs WHERE ${active} AND capture_attempt IS NOT NULL`).bind(id, run),
    db.prepare(`UPDATE refs SET cancelled_run = capture_run WHERE ${active}`).bind(id, run),
    ...settleStopped(db, active, [id, run], now()),
    // A page or crawl still waiting its turn is taken out of line, and logged as cancelled for whoever follows it.
    db.prepare(`UPDATE refs SET pending_json = (SELECT CASE WHEN count(*) THEN json_group_array(json(value)) END FROM (SELECT value FROM json_each(refs.pending_json) WHERE json_extract(value, '$.run') != ?2 ORDER BY key)),
      runs_json = json_insert(CASE WHEN json_array_length(coalesce(runs_json, '[]')) >= 20 THEN json_remove(runs_json, '$[0]') ELSE coalesce(runs_json, '[]') END, '$[#]',
        json_object('run', ?2, 'status', 'failed', 'error', NULL, 'cancelled', json('true'), 'url', (SELECT json_extract(value, '$.url') FROM json_each(refs.pending_json) WHERE json_extract(value, '$.run') = ?2)))
      WHERE id = ?1 AND EXISTS (SELECT 1 FROM json_each(refs.pending_json) WHERE json_extract(value, '$.run') = ?2)`).bind(id, run),
  ])
  return results.slice(2).some((r) => r.meta.changes > 0)
}

/** What the agent should do before its next page. Null means the job is gone. */
export async function getControl(db: D1Database, id: string, lease: string): Promise<{ control: CaptureControl | null } | null> {
  const r = await db.prepare(`SELECT capture_control FROM refs WHERE id = ? AND status = 'capturing' AND capture_lease = ?`).bind(id, lease).first<Row>()
  if (!r) return null
  return { control: r.capture_control === "pause" || r.capture_control === "stop" ? r.capture_control : null }
}

/**
 * The agent pauses at a page boundary and hands back where it was. Only applies while a pause is
 * still requested, so a stop or resume that arrived meanwhile wins: "changed" tells the agent to check again.
 * With `release` the agent itself is stopping: when nothing is requested the capture goes back to the queue, to be resumed by the next claim.
 * Such a hand-back counts like a stale reclaim (a page saved resets both), so a site that kills the browser every time is failed
 * as ABANDONED instead of going back to the front of the queue forever.
 */
export async function pauseJob(db: D1Database, id: string, lease: string, state: CrawlState, release = false): Promise<"paused" | "changed" | "gone"> {
  const giveUp = `capture_control IS NULL AND stale_reclaims >= ${MAX_STALE_RECLAIMS}`
  const ts = now()
  const [result] = await db.batch([db.prepare(`UPDATE refs SET status = CASE WHEN ${giveUp} THEN ${FAILED_STATUS} ELSE 'queued' END, error = CASE WHEN ${giveUp} THEN ?6 ELSE error END,
    crawl_state = CASE WHEN ${giveUp} THEN NULL ELSE ?1 END, stale_reclaims = stale_reclaims + (capture_control IS NULL), claimed_at = NULL, capture_lease = NULL, updated_at = ?2,
    progress = CASE WHEN capture_control = 'pause' THEN 'Paused' WHEN ${giveUp} THEN NULL ELSE '${WAITING}' END, capture_control = CASE WHEN capture_control = 'pause' THEN 'paused' END
    WHERE id = ?3 AND status = 'capturing' AND capture_lease = ?4 AND (capture_control = 'pause' OR (?5 AND capture_control IS NULL))`).bind(JSON.stringify(state), ts, id, lease, release ? 1 : 0, ABANDONED),
    promotePending(db, ts),
  ])
  if (result!.meta.changes) return "paused"
  return (await isCapturing(db, id, lease)) ? "changed" : "gone"
}

// ---------- Capture worker presence ----------

const PRESENCE_ID = "capture"
/** The row of the last agent turned away for its protocol (noteRefusedAgent). It shares the table, not the meaning: it is never the agent's contact. */
const REFUSED_ID = "refused"
const PRESENCE_WRITE_SECONDS = 20

/** The agent's contact as the offline banner reads it, by the same threshold and comparison as a capture's `quietSince`. */
const freshnessOf = (lastSeenAt: string | null): AgentPresence["freshness"] => (!lastSeenAt ? "never" : lastSeenAt < staleBefore(now()) ? "stale" : "recent")

/**
 * Record that the capture worker contacted the server. Idle polling is throttled to a few writes a minute. A busy touch is
 * always written, so presence is never older than the capture's own heartbeat (claimed_at) and the two go quiet together.
 */
export async function touchPresence(db: D1Database, activity: "idle" | "busy", jobId: string | null) {
  const ts = now()
  const before = new Date(Date.now() - PRESENCE_WRITE_SECONDS * 1000).toISOString()
  await db
    .prepare(
      `INSERT INTO worker_presence (id, last_seen_at, activity, job_id) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (id) DO UPDATE SET last_seen_at = ?2, activity = ?3, job_id = ?4
       WHERE ?3 = 'busy' OR worker_presence.last_seen_at < ?5 OR worker_presence.activity != ?3 OR coalesce(worker_presence.job_id, '') != coalesce(?4, '')`,
    )
    .bind(PRESENCE_ID, ts, activity, jobId, before)
    .run()
}

/**
 * Remember that an agent holding the capture token was turned away for its protocol, on the row `REFUSED_ID`. Throttled like idle
 * presence, but written at once when the protocol differs from the stored one.
 */
export async function noteRefusedAgent(db: D1Database, protocol: number | null) {
  const before = new Date(Date.now() - PRESENCE_WRITE_SECONDS * 1000).toISOString()
  await db
    .prepare(
      `INSERT INTO worker_presence (id, last_seen_at, activity, protocol) VALUES (?1, ?2, 'idle', ?3)
       ON CONFLICT (id) DO UPDATE SET last_seen_at = ?2, protocol = ?3
       WHERE worker_presence.last_seen_at < ?4 OR coalesce(worker_presence.protocol, -1) != coalesce(?3, -1)`,
    )
    .bind(REFUSED_ID, now(), protocol, before)
    .run()
}

/** The one reader of presence: the agent's contact and the last refusal in one query, plus the job the agent last said it was on. */
async function readPresence(db: D1Database): Promise<{ presence: AgentPresence; jobId: string | null }> {
  const rows = await db.prepare(`SELECT * FROM worker_presence WHERE id IN (?, ?)`).bind(PRESENCE_ID, REFUSED_ID).all<Row>()
  const w = rows.results.find((r) => r.id === PRESENCE_ID)
  const turnedAway = rows.results.find((r) => r.id === REFUSED_ID)
  const lastSeenAt = (w?.last_seen_at as string) ?? null
  // A refusal counts for as long as an agent would: by that point the one turned away has stopped polling, or is polling a Worker that was updated.
  const refusedAt = (turnedAway?.last_seen_at as string) ?? null
  const protocol = (turnedAway?.protocol as number | null) ?? null
  return {
    presence: {
      lastSeenAt,
      freshness: freshnessOf(lastSeenAt),
      activity: (w?.activity as "idle" | "busy") ?? null,
      refused: refusedAt && freshnessOf(refusedAt) === "recent" ? { at: refusedAt, protocol, outdated: outdatedHalf(protocol) } : null,
    },
    jobId: (w?.job_id as string) ?? null,
  }
}

export const getPresence = async (db: D1Database): Promise<AgentPresence> => (await readPresence(db)).presence

// ---------- Storage ----------

const R2_FREE_BYTES = 10 * 1024 ** 3
// Free-plan Workers get 50 subrequests; a listing page holds up to 1,000 objects.
const STORAGE_LIST_PAGES = 40

/** Bytes stored in R2, counted from paginated Class A listings (no downloads). */
export async function storageUsage(files: R2Bucket): Promise<StorageUsage> {
  let bytes = 0
  let objects = 0
  let cursor: string | undefined
  for (let i = 0; i < STORAGE_LIST_PAGES; i++) {
    const page = await files.list({ cursor, limit: 1000 })
    for (const o of page.objects) {
      bytes += o.size
      objects++
    }
    if (!page.truncated) return { bytes, objects, partial: false, freeBytes: R2_FREE_BYTES }
    cursor = page.cursor
  }
  return { bytes, objects, partial: true, freeBytes: R2_FREE_BYTES }
}

export async function getCaptureStatus(db: D1Database, ref: Reference): Promise<CaptureStatus> {
  const { presence, jobId: currentJobId } = await readPresence(db)
  const { lastSeenAt, freshness, activity, refused } = presence
  const secondsSinceSeen = lastSeenAt ? Math.max(0, Math.round((Date.now() - Date.parse(lastSeenAt)) / 1000)) : null
  const state = agentState(presence)
  const agent = agentAdvice(state, "assistant")
  const online = state.kind === "online"
  let advice: string
  let pollAfterSeconds: number | null = null
  // Advice is what an agent tells the user, so a failure is the plain reading the gallery shows; the raw text stays in `error`.
  const why = diagnoseCaptureError(ref.error)
  switch (ref.status) {
    case "ready":
      advice = why
        ? `This capture failed: ${why.summary} The website keeps the ${ref.pageCount} ${ref.pageCount === 1 ? "page" : "pages"} it has: any page it saved again was replaced, the rest are from before. Use get_reference with part "overview" to see them.`
        : ref.cancelled || ref.stopped
        ? `${ref.cancelled ? "Cancelled" : "Stopped before it finished,"} after ${ref.pageCount} ${ref.pageCount === 1 ? "page, which was" : "pages, which were"} kept. Use get_reference with part "overview" to see what was captured.`
        : "Capture finished. Use get_reference with part \"overview\" to see what was captured."
      break
    case "paused":
      advice = `The user paused this capture after ${ref.pageCount} ${ref.pageCount === 1 ? "page" : "pages"}. They can resume or stop it from the Snip app. Stop polling.`
      break
    case "failed":
      advice = ref.cancelled
        ? "Cancelled before any page was saved, so nothing was kept. The user can recapture from the Snip app."
        : `Capture failed.${why ? ` ${why.summary} ${why.fix}` : ""} Tell the user; they can ${why?.retry === false ? "see it in" : "recapture from"} the Snip app.`
      break
    case "queued":
      // Queued means waiting for the capture agent, whether it is busy, absent or turned away for its version.
      // The phrase matches the gallery card, so an agent relays it verbatim.
      advice = `${WAITING}: ${agent.headline} ${agent.action}`
      if (online) pollAfterSeconds = activity === "busy" ? 60 : 15
      break
    case "capturing": {
      if (!online) {
        advice = `The capture was in progress. ${agent.headline} It is retried when an agent that works with this library connects. ${agent.action}`
      } else if (currentJobId && currentJobId !== ref.id) {
        advice = "The worker is online but busy with a different job; this capture may have been interrupted and will be retried."
        pollAfterSeconds = 60
      } else {
        // A heartbeat renews claimed_at, so a worker that is online never leaves its capture quiet.
        advice = "Capturing. Progress shows the current page."
        pollAfterSeconds = 20
      }
      break
    }
  }
  return {
    state: ref.status,
    progress: ref.progress,
    error: ref.error,
    // claimed_at is refreshed on every heartbeat and progress report, so it is the last sign of life, not the attempt start.
    lastProgressAt: ref.status === "capturing" ? ref.claimedAt : null,
    worker: { lastSeenAt, secondsSinceSeen, freshness, activity, currentJobId, refused },
    pollAfterSeconds,
    advice,
  }
}

// ---------- Owner and library counts (cloud status and the transfer surface) ----------

/** How many saved pages were captured with the saved sign-in on websites whose owner has not let agents read them. */
export async function signedInPageCount(db: D1Database) {
  return (await db.prepare(`SELECT count(*) AS n FROM pages p JOIN refs r ON r.id = p.reference_id WHERE p.signed_in = 1 AND r.share_signed_in = 0`).first<{ n: number }>())?.n ?? 0
}

export type LibraryCounts = { refs: number; pages: number; animations: number; collections: number; images: number }

export async function libraryCounts(db: D1Database): Promise<LibraryCounts> {
  const row = await db
    .prepare(
      `SELECT (SELECT count(*) FROM refs) AS refs, (SELECT count(*) FROM pages) AS pages,
              (SELECT count(*) FROM animations) AS animations, (SELECT count(*) FROM collections) AS collections,
              (SELECT count(*) FROM images) AS images`,
    )
    .first<LibraryCounts>()
  return row ?? { refs: 0, pages: 0, animations: 0, collections: 0, images: 0 }
}

/**
 * The install's owner: its first identity. Contracts §4.2.1 requires the engine to mint the owner
 * link for exactly this id when an adopted library already has one, so the ordering has to be
 * stable and this must never invent a row.
 */
export async function firstOwner(db: D1Database): Promise<{ id: string; label: string | null } | null> {
  return db.prepare(`SELECT id, label FROM owners ORDER BY created_at, id LIMIT 1`).first<{ id: string; label: string | null }>()
}

export async function hasPasskeys(db: D1Database): Promise<boolean> {
  return !!(await db.prepare(`SELECT 1 AS present FROM passkeys LIMIT 1`).first<{ present: number }>())
}

// Tables a move copies as schema but never as rows, named in the manifest so the engine can skip them.
// owner_nonces and webauthn_challenges are single-use secrets that must not cross a trust boundary; d1_migrations is
// written by the destination itself (contracts §4.5). `owners` and `passkeys` must survive a move, so they are absent.
const EPHEMERAL_TABLES = new Set(["owner_nonces", "webauthn_challenges", "d1_migrations"])

export type TableCounts = { tables: Record<string, number>; excluded: string[] }

/**
 * Row counts for every table a move or pull checks, plus the short-lived ones it does not copy. Derived search tables
 * (search_*) are not checked: the full-text index is dropped before an export and rebuilt, and search_vectors travels in
 * the dump but upkeep may still be adding to it on either side.
 */
export async function tableCounts(db: D1Database): Promise<TableCounts> {
  const { results } = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'search\\_%' ESCAPE '\\' ORDER BY name`)
    .all<{ name: string }>()
  const all = results.map((r) => r.name)
  const names = all.filter((name) => !EPHEMERAL_TABLES.has(name))
  const excluded = all.filter((name) => EPHEMERAL_TABLES.has(name))
  if (!names.length) return { tables: {}, excluded }
  const counts = await db.batch(names.map((name) => db.prepare(`SELECT count(*) AS n FROM "${name.replace(/"/g, '""')}"`)))
  const tables: Record<string, number> = {}
  names.forEach((name, i) => {
    const rows = counts[i]?.results as { n: number }[] | undefined
    tables[name] = rows?.[0]?.n ?? 0
  })
  return { tables, excluded }
}

// ---------- Owners and passkeys ----------

export type OwnerRow = { id: string; label: string | null; created_at: string; sessions_epoch: number }

export async function getOwner(db: D1Database, id: string): Promise<OwnerRow | null> {
  return db.prepare(`SELECT id, label, created_at, sessions_epoch FROM owners WHERE id = ?`).bind(id).first<OwnerRow>()
}

export type PasskeyRecord = {
  id: string
  ownerId: string
  publicKey: ArrayBuffer
  counter: number
  transports: string[]
  deviceLabel: string | null
  createdAt: string
  lastUsedAt: string | null
}

type PasskeyRow = {
  id: string
  owner_id: string
  public_key: ArrayBuffer | number[]
  counter: number
  transports: string | null
  device_label: string | null
  created_at: string
  last_used_at: string | null
}

const toPasskey = (r: PasskeyRow): PasskeyRecord => ({
  id: r.id,
  ownerId: r.owner_id,
  publicKey: r.public_key instanceof ArrayBuffer ? r.public_key : new Uint8Array(r.public_key as number[]).buffer,
  counter: r.counter,
  transports: parse<string[]>(r.transports) ?? [],
  deviceLabel: r.device_label,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
})

export async function listPasskeys(db: D1Database, ownerId?: string): Promise<PasskeyRecord[]> {
  const rows = ownerId
    ? await db.prepare(`SELECT * FROM passkeys WHERE owner_id = ? ORDER BY created_at`).bind(ownerId).all<PasskeyRow>()
    : await db.prepare(`SELECT * FROM passkeys ORDER BY created_at`).all<PasskeyRow>()
  return rows.results.map(toPasskey)
}

/**
 * Everything passkey sign-in needs before it verifies a signature: the credential, its owner, and
 * the install's current revocation epoch. One round trip instead of three, because this runs on
 * every sign-in and D1 latency is the whole cost of the route.
 */
export async function getPasskeyLogin(
  db: D1Database,
  id: string,
): Promise<{ passkey: PasskeyRecord; owner: { id: string; label: string | null }; epoch: number } | null> {
  const row = await db
    .prepare(
      `SELECT p.*, o.label AS owner_label, o.id AS owner_row_id, (SELECT max(sessions_epoch) FROM owners) AS epoch
       FROM passkeys p LEFT JOIN owners o ON o.id = p.owner_id WHERE p.id = ?`,
    )
    .bind(id)
    .first<PasskeyRow & { owner_label: string | null; owner_row_id: string | null; epoch: number | null }>()
  if (!row || !row.owner_row_id) return null
  return {
    passkey: toPasskey(row),
    owner: { id: row.owner_row_id, label: row.owner_label },
    epoch: row.epoch ?? 0,
  }
}

/**
 * Stores a credential, or refreshes the one row with that id (registration can slip past `excludeCredentials`).
 * `owner_id`, `device_label` and `created_at` are never changed (contracts §4.2.1), and a credential id held by a
 * different owner is refused with `"other-owner"` so a forged response cannot take over someone else's row.
 */
export async function addPasskey(
  db: D1Database,
  passkey: { id: string; ownerId: string; publicKey: ArrayBuffer; counter: number; transports?: string[]; deviceLabel?: string | null },
): Promise<"created" | "refreshed" | "other-owner"> {
  const existing = await db.prepare(`SELECT owner_id FROM passkeys WHERE id = ?`).bind(passkey.id).first<{ owner_id: string }>()
  if (existing && existing.owner_id !== passkey.ownerId) return "other-owner"
  await db
    .prepare(
      `INSERT INTO passkeys (id, owner_id, public_key, counter, transports, device_label, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT (id) DO UPDATE SET
         public_key = excluded.public_key,
         counter = excluded.counter,
         transports = excluded.transports,
         -- Re-registering is a fresh proof of possession, so it counts as a use. A brand-new row
         -- keeps last_used_at NULL and reads "Never used" until the first sign-in.
         last_used_at = excluded.created_at`,
    )
    .bind(passkey.id, passkey.ownerId, passkey.publicKey, passkey.counter, JSON.stringify(passkey.transports ?? []), passkey.deviceLabel ?? null, now())
    .run()
  return existing ? "refreshed" : "created"
}

export async function touchPasskey(db: D1Database, id: string, counter: number): Promise<void> {
  await db.prepare(`UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?`).bind(counter, now(), id).run()
}

/** Removes one device. Scoped by owner so a session can only delete its own owner's passkeys. */
export async function deletePasskey(db: D1Database, ownerId: string, id: string): Promise<boolean> {
  const result = await db.prepare(`DELETE FROM passkeys WHERE id = ? AND owner_id = ?`).bind(id, ownerId).run()
  return result.meta.changes === 1
}
