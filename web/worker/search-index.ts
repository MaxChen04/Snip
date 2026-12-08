import { START_PAGE } from "./start-page"
import { relabelSites } from "./site-labels"
import { fetchTextModel, indexSummaries, reembed, type EmbedEnv } from "./embeddings"
import { readText } from "./files"
import { isKnownWord } from "./known-words"
import { indexLooks, lastSearchAt, type ModelsEnv } from "./models"

/** How long after a search the model service is left to queries before indexing uses it again. */
const SEARCH_QUIET_MS = 3000
import { HEADING_LIMITS, htmlMeta, pageTags, storeTags } from "./page-tags"

// The full-text index is derived: rebuilt from pages and page_text whenever it is missing, and dropped before
// `wrangler d1 export` (moves and pulls), which refuses databases with virtual tables. Nothing reads it as a record.

/** Version of the page metadata (tags, headings, site name) a page has had; bump it to re-derive every page. */
export const SEARCH_META_VERSION = 2

/** Drops the whole index. desktop/provision/deploy.cjs runs the same statements before an export. */
export const SEARCH_INDEX_DROP = [
  "DROP TRIGGER IF EXISTS search_docs_gone",
  "DROP TABLE IF EXISTS search_vocab",
  "DROP TABLE IF EXISTS search_fts",
  "DROP TABLE IF EXISTS search_docs",
]
const OBJECTS = ["search_docs", "search_fts", "search_vocab", "search_docs_gone"]

// search_docs gives each page a stable integer for the index (a page's own rowid can change on VACUUM or import);
// deleting a page cascades to it, and the trigger takes its entry out of the index.
const CREATE = [
  "CREATE TABLE search_docs (doc INTEGER PRIMARY KEY, page_id TEXT NOT NULL UNIQUE REFERENCES pages (id) ON DELETE CASCADE)",
  "CREATE VIRTUAL TABLE search_fts USING fts5(title, path, headings, body, tags, content='', contentless_delete=1, tokenize='porter unicode61 remove_diacritics 2')",
  "CREATE VIRTUAL TABLE search_vocab USING fts5vocab(search_fts, 'row')",
  "CREATE TRIGGER search_docs_gone AFTER DELETE ON search_docs BEGIN DELETE FROM search_fts WHERE rowid = old.doc; END",
]
// Adds pages the index doesn't have yet: new captures, and every page when the index was just built.
const CATCH_UP = [
  "INSERT INTO search_docs (page_id) SELECT id FROM pages WHERE id NOT IN (SELECT page_id FROM search_docs)",
  `INSERT INTO search_fts (rowid, title, path, headings, body, tags)
    SELECT d.doc, coalesce(p.title, ''), replace(replace(replace(p.path, '/', ' '), '-', ' '), '_', ' '),
      coalesce(x.headings, '') || ' ' || coalesce(x.sections, ''), coalesce(x.body, ''), coalesce(p.tags, '')
    FROM search_docs d JOIN pages p ON p.id = d.page_id LEFT JOIN page_text x ON x.page_id = p.id
    WHERE d.doc NOT IN (SELECT id FROM search_fts_docsize)`,
]

/** Every statement that builds the index from scratch, in order. */
export const SEARCH_INDEX_BUILD = [...SEARCH_INDEX_DROP, ...CREATE, ...CATCH_UP]

export async function searchIndexExists(db: D1Database) {
  const row = await db
    .prepare(`SELECT count(*) AS n FROM sqlite_master WHERE name IN (${OBJECTS.map(() => "?").join(", ")})`)
    .bind(...OBJECTS)
    .first<{ n: number }>()
  return row?.n === OBJECTS.length
}

/** Makes the index whole: builds it when any part is missing, otherwise indexes the pages it lacks. One transaction either way. */
export async function ensureSearchIndex(db: D1Database) {
  const exists = await searchIndexExists(db)
  const statements = exists ? CATCH_UP : SEARCH_INDEX_BUILD
  await db.batch(statements.map((s) => db.prepare(s)))
  return { rebuilt: !exists }
}

/**
 * Reads one page into the index again. The delete and the re-insert go in the same batch, so the page is never missing
 * from the index: a search running while upkeep re-tags pages still finds every one of them.
 */
const reindex = (db: D1Database, pageId: string) => [
  db.prepare("DELETE FROM search_docs WHERE page_id = ?").bind(pageId),
  db.prepare("INSERT INTO search_docs (page_id) SELECT id FROM pages WHERE id = ?").bind(pageId),
  db.prepare(`${CATCH_UP[1]} AND d.page_id = ?`).bind(pageId),
]

/** Edits allowed for a word of this length: none under 4 letters, then 1, then 2 from 7. */
export const maxEdits = (n: number) => (n < 4 ? 0 : n < 7 ? 1 : 2)

/** Optimal string alignment distance (Levenshtein plus adjacent swaps), giving up once it exceeds `max`. */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const prev2 = new Array<number>(b.length + 1).fill(0)
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1)
      cur[j] = v
      if (v < best) best = v
    }
    if (best > max) return max + 1
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j]!
    prev = cur
  }
  return prev[b.length]!
}

const quote = (w: string) => `"${w.replace(/"/g, '""')}"`

/**
 * Misspelled words, mapped to the indexed word nearest in spelling (and most used, on a tie). A word is misspelled
 * when it matches nothing in the index and is not a real word (see known-words.ts): a real word the library lacks
 * finds nothing rather than a neighbour ("black" never becomes "back").
 * Candidates share the first letter: most typos keep it, and that keeps the scan to one slice of the vocabulary.
 * Index words are stemmed ("payments" is "payment"), so a candidate is compared with the word and its plain stem.
 */
export async function correctWords(db: D1Database, words: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const todo = [...new Set(words)].filter((w) => maxEdits(w.length) > 0 && !/\d/.test(w) && !isKnownWord(w))
  if (!todo.length) return out
  const found = await db.batch(todo.map((w) => db.prepare("SELECT 1 AS hit FROM search_fts WHERE search_fts MATCH ? LIMIT 1").bind(quote(w))))
  const missing = todo.filter((_, i) => !found[i]?.results.length)
  const letters = [...new Set(missing.map((w) => w[0]!))]
  if (!letters.length) return out
  const buckets = await db.batch(
    letters.map((c) => db.prepare("SELECT term, doc FROM search_vocab WHERE term >= ? AND term < ?").bind(c, c + "\uffff")),
  )
  const vocab = new Map(letters.map((c, i) => [c, (buckets[i]?.results ?? []) as { term: string; doc: number }[]]))
  for (const w of missing) {
    const max = maxEdits(w.length)
    const plain = w.replace(/(ies|es|s|ing|ed)$/, "")
    let best: { term: string; d: number; doc: number } | null = null
    for (const { term, doc } of vocab.get(w[0]!) ?? []) {
      if (Math.abs(term.length - w.length) > max + 2) continue
      const d = Math.min(editDistance(w, term, max), plain.length >= 3 ? editDistance(plain, term, max) : max + 1)
      if (d <= max && (!best || d < best.d || (d === best.d && doc > best.doc))) best = { term, d, doc }
    }
    if (best) out.set(w, best.term)
  }
  return out
}

/**
 * Derives tags, headings and the site's name for pages that predate them (search_meta below the current version),
 * reading headings and og:site_name from each page's saved HTML when the capture didn't send them. Each page is
 * written in its own transaction and marked done, so the pass can stop anywhere and pick up where it left off. The
 * site's stored name is one per reference, so it only tags the reference's first page.
 */
export async function backfillSearchMeta(db: D1Database, files: R2Bucket | undefined, { limit = 25 } = {}) {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.reference_id, p.url, p.path, p.title, ${START_PAGE("p")} AS start, p.snapshot_key, x.page_id AS text_row, x.headings, r.site_name
       FROM pages p LEFT JOIN refs r ON r.id = p.reference_id LEFT JOIN page_text x ON x.page_id = p.id WHERE p.search_meta < ? ORDER BY p.created_at, p.id LIMIT ?`,
    )
    .bind(SEARCH_META_VERSION, limit)
    .all<{ id: string; reference_id: string; url: string; path: string; title: string | null; start: number; snapshot_key: string | null; text_row: string | null; headings: string | null; site_name: string | null }>()
  if (!results.length) return { done: 0, more: false }
  const indexed = await searchIndexExists(db)
  for (const p of results) {
    let headings = p.headings != null ? p.headings.split("\n").filter(Boolean) : null
    let siteName: string | null = null
    if (headings == null && p.snapshot_key && files) {
      // A missing or unreadable snapshot only costs the headings: the page is still tagged from its URL and title.
      const html = await readText(files, p.snapshot_key).catch(() => null)
      if (html) ({ headings, siteName } = htmlMeta(html))
    }
    const stmts = [
      db.prepare("UPDATE pages SET tags = ?, search_meta = ? WHERE id = ?").bind(storeTags(pageTags({ url: p.url, path: p.path, title: p.title, headings: headings ?? [], siteName: siteName ?? (p.start ? p.site_name : null) })), SEARCH_META_VERSION, p.id),
    ]
    if (headings?.length && p.headings == null)
      stmts.push(
        db
          .prepare(
            `INSERT INTO page_text (page_id, reference_id, headings) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM pages WHERE id = ?)
             ON CONFLICT (page_id) DO UPDATE SET headings = excluded.headings`,
          )
          .bind(p.id, p.reference_id, headings.join("\n"), p.id),
      )
    if (siteName) stmts.push(db.prepare("UPDATE refs SET site_name = ?, name_version = 0 WHERE id = ? AND site_name IS NULL").bind(siteName, p.reference_id))
    if (indexed) stmts.push(...reindex(db, p.id))
    if (headings?.length && p.headings == null) stmts.push(reembed(db, p.id))
    await db.batch(stmts)
  }
  return { done: results.length, more: results.length === limit }
}

/** Headings as the capture agent sends them, trimmed to the stored limits; null when there are none. */
export function cleanHeadings(headings: unknown): string | null {
  if (!Array.isArray(headings)) return null
  const out: string[] = []
  for (const h of headings) {
    if (typeof h !== "string") continue
    const t = h.replace(/\s+/g, " ").trim().slice(0, HEADING_LIMITS.length)
    if (t && !out.includes(t)) out.push(t)
    if (out.length === HEADING_LIMITS.count) break
  }
  return out.length ? out.join("\n") : null
}

let idleUntil = 0
let passRunning: Promise<void> | null = null
let modelRetryAt = 0

/**
 * Background upkeep, safe to call on any request: backfills older pages for a few seconds, indexes what changed, and
 * embeds pages that lack a summary vector from the current text model (fetching the model once, in the background),
 * then, where search by look is on, the top-fold screenshots that lack a look vector.
 * At most one pass runs per isolate, and once nothing is left the next check waits a minute.
 */
export function searchUpkeep(db: D1Database, files: R2Bucket | undefined, { budgetMs = 4000, env }: { budgetMs?: number; env?: EmbedEnv & ModelsEnv } = {}): Promise<void> {
  if (passRunning) return passRunning
  if (Date.now() < idleUntil) return Promise.resolve()
  passRunning = (async () => {
    const until = Date.now() + budgetMs
    let changed = false
    let more = false
    do {
      const pass = await backfillSearchMeta(db, files)
      changed ||= pass.done > 0
      more = pass.more
    } while (more && Date.now() < until)
    // Websites labelled by an older version, or whose title or declared name changed since, get their label again.
    let labels = { more: true, done: 0 }
    while (labels.more && Date.now() < until) {
      // A failed batch waits for the next upkeep; it must not keep search and embeddings from their turn.
      labels = await relabelSites(db).catch((error) => (console.error("site labels", error), { more: false, done: 0 }))
    }
    if (changed) await ensureSearchIndex(db)
    const embedEnv = { ...env, FILES: files }
    if (files && env?.SNIP_TEXT_MODEL && Date.now() >= modelRetryAt && Date.now() < until) {
      // An offline Mac or a failed download only costs the summary retriever; try again in ten minutes.
      await fetchTextModel(embedEnv).catch((error) => {
        modelRetryAt = Date.now() + 600_000
        console.error("text model unavailable", error)
      })
    }
    // The model service runs one job at a time, so embedding waits until searches pause: a search right after this
    // pass would otherwise queue behind it. The idle agent's poll and the next quiet search pick it up.
    const quiet = () => Date.now() - lastSearchAt() >= SEARCH_QUIET_MS
    let vectors = { more: false, done: 0 }
    while (Date.now() < until) {
      vectors = await indexSummaries(db, embedEnv, { service: quiet() })
      if (!vectors.more || !vectors.done) break
    }
    // Screenshots last: each costs the model service tens of milliseconds, so they get whatever budget is left.
    let looks = { more: !quiet() }
    while (quiet() && env && Date.now() < until) {
      looks = await indexLooks(db, files, env, { until })
      if (!looks.more) break
    }
    if (!more && !labels.more && !vectors.more && !looks.more) idleUntil = Date.now() + 60_000
  })()
    .catch((error) => console.error("search upkeep failed", error))
    .finally(() => {
      passRunning = null
    })
  return passRunning
}
