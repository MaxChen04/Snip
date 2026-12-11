import { START_PAGE } from "./start-page"
import type { Reference } from "../shared/types"
import { checkSiteUrl, FILE_ENDING } from "../shared/site-url"
import { childWhere, findSaved, PAGE_COLLECTIONS, PAGE_LIST_COLUMNS, REF_SUMMARY_SELECT, referenceWhere, refSummary, toPage, toReference, WITHHELD_REFS, type ListFilter, type Row, type Where } from "./db"
import { readTags, siteNames, TAG_WORDS, type PageTag } from "./page-tags"
import { nearest, servingEncoder, summaryLine, type EmbedEnv } from "./embeddings"
import { correctWords, editDistance, ensureSearchIndex, maxEdits } from "./search-index"
import { isKnownWord } from "./known-words"
import { lookText, looksOf, routeQuery, routeWeights, type Route } from "./search-route"
import { DESIGN_WORD_SET } from "./design-words"
import { LOOK, lookQueryVector, noteSearch, rerankScores, type ModelsEnv } from "./models"

// One search for the app and for agents. Independent retrievers each rank pages their own way, with a reason:
//   site   the website's names (og:site_name, domain, title) matched exactly, by prefix or within a typo or two, and its notes
//   tags   the page's type (pricing, careers, blog...) named by a query word
//   text   the full-text index over title, path, headings, section labels and page text, with misspelled words corrected
//   summary  a text embedding of each page's title, description and headings (embeddings.ts), for what a page is about
//   look   an image-text embedding of each page's top-fold screenshot (models.ts), for how a page looks; only where
//          the desktop app's model service runs and search by look is on
// Fusion ranks a page first by how many query terms some retriever covered for it, so "AI blogs" combines the blog tag
// with "AI" in a site's name or a page's text, then by weighted reciprocal rank fusion of where each retriever placed
// it. The router (search-route.ts) sets the weights: design words move weight from reading retrievers to seeing ones.

export { FIELDS, type MatchField, type PageHit, type ReferenceHit, type SearchAll, type SearchMatch } from "../shared/search-types"
import { FIELDS, type MatchField, type PageHit, type ReferenceHit, type SearchAll, type SearchMatch } from "../shared/search-types"

const MAX_TERMS = 8
const STOP = new Set([
  "a", "an", "the", "and", "or", "of", "for", "with", "to", "in", "on", "at", "by", "from", "as", "is", "it", "its",
  "my", "me", "i", "we", "our", "you", "your", "us", "are", "be", "can", "do", "how", "what", "which", "this", "that", "these", "those", "some", "any", "like", "use", "using", "find", "show",
  "http", "https", "www",
])

/** Crude suffix stripping, so a substring match on the stem also finds the other forms (cards, card; pricing, price). */
function stem(w: string) {
  if (w.length > 6 && w.endsWith("ing")) return w.slice(0, -3)
  if (w.length > 5 && w.endsWith("ies")) return w.slice(0, -3)
  if (w.length > 5 && w.endsWith("ed")) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1)
  return w
}

interface Parsed {
  /** Stemmed terms, the unit of matching and of match.matched. */
  terms: string[]
  /** The word the user typed for each term. */
  words: string[]
  /** Domains in the query ("stripe.com"), and the terms each one spells. */
  domains: { host: string; terms: number[] }[]
  /** Whether the last word may still be being typed (no space or punctuation after it). */
  open: boolean
  /** Words typed in quotes: searched as typed, never corrected. */
  quoted: Set<string>
}

const bytes = new TextEncoder()
/** D1 refuses LIKE patterns over 50 bytes, so a word is cut to fit one with its two wildcards. */
function fit(w: string) {
  while (bytes.encode(w).length > 44) w = w.slice(0, -1)
  return w
}

const DOMAIN = /[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/g

function parse(query: string): Parsed {
  const terms: string[] = []
  const words: string[] = []
  const lower = query.toLowerCase()
  // A domain's ending ("com" in stripe.com) is not a word the user is looking for, unless they also typed it alone.
  const hosts = lower.match(DOMAIN) ?? []
  const outside = new Set(lower.replace(DOMAIN, " ").match(/[\p{L}\p{N}]+/gu) ?? [])
  const endings = new Set<string>()
  for (const h of hosts) {
    const labels = h.split(".")
    const tld = labels.at(-1)!
    if (FILE_ENDING.test(tld)) continue
    endings.add(tld)
    // bbc.co.uk: the "co" before a country ending is part of the ending too.
    const second = labels.at(-2)
    if (tld.length === 2 && labels.length > 2 && second && /^(co|com|org|net|ac|gov|edu)$/.test(second)) endings.add(second)
  }
  for (const e of endings) if (outside.has(e)) endings.delete(e)
  for (const w of (lower.match(/[\p{L}\p{N}]+/gu) ?? []).map(fit)) {
    if (w.length < 2 || STOP.has(w) || endings.has(w)) continue
    const t = stem(w)
    if (!terms.includes(t)) {
      terms.push(t)
      words.push(w)
    }
    if (terms.length === MAX_TERMS) break
  }
  const domains = [...lower.matchAll(DOMAIN)].map((m) => ({
    host: m[0].replace(/^www\./, ""),
    terms: (m[0].match(/[a-z0-9]+/g) ?? []).map((w) => terms.indexOf(stem(w))).filter((i) => i >= 0),
  }))
  const quoted = new Set((lower.match(/"[^"]*"/g) ?? []).flatMap((q) => (q.match(/[\p{L}\p{N}]+/gu) ?? []).map(fit)))
  return { terms, words, domains, open: /[\p{L}\p{N}]$/u.test(query), quoted }
}

/** The terms a query is matched by: words of two or more letters or digits, without stop words, at most eight. */
export const searchTerms = (query: string): string[] => parse(query).terms

const like = (t: string) => `%${t}%`

/**
 * SQLite's LIKE ignores case for ASCII letters only, and stored text keeps its case. A term with other
 * letters is also tried in upper and title case, which covers how titles, labels and notes are written.
 */
export function variants(t: string): string[] {
  if (!/[^\x00-\x7f]/.test(t)) return [t]
  return [...new Set([t, t.toUpperCase(), t[0]!.toUpperCase() + t.slice(1)])]
}

const offsetFrom = (cursor?: string | null) => {
  try {
    const m = cursor ? /^rel:(\d+)$/.exec(atob(cursor)) : null
    return m ? Number(m[1]) : 0
  } catch {
    return 0
  }
}
const cursorAt = (offset: number) => btoa(`rel:${offset}`)
const ids = (list: string[]) => JSON.stringify(list)
const scopeSql = (s: Where) => (s.where.length ? ` AND ${s.where.join(" AND ")}` : "")

// ---------- Retrievers ----------

/** A retriever's ranking: best first; equal scores share a rank. */
interface Ranked {
  id: string
  score: number
}
interface Retriever {
  name: string
  weight: number
  list: Ranked[]
}

/** What the search functions need besides the database: the files bucket (model weights) and model choices. */
export type SearchEnv = EmbedEnv & ModelsEnv

interface SiteMatch {
  score: number
  /** Term index -> how it matched, for coverage and reasons. */
  terms: Map<number, "name" | "notes" | "about">
  /** The name that matched, e.g. "Stripe". */
  label: string | null
  /** Every query word is in the site's name or domain. */
  whole: boolean
  /** Terms that are the site's name exactly (a domain, or a whole name token), not by prefix or typo. */
  exact: Set<number>
  /** The query spells out this site's domain. */
  domain: boolean
  /** Terms that named the site only within a typo: term index -> the name's word it was read as. */
  read: Map<number, string>
}

const TYPO = 0.7

/**
 * How well a typed word names a site token: exact, a prefix of it, or within the typos its length allows. A real word
 * or one in quotes is meant as typed, so it is never a typo for a name ("fork" is not "Folk").
 */
function nameScore(w: string, token: string, asTyped = false) {
  if (w === token) return 1
  if (w.length >= 3 && token.startsWith(w)) return 0.8
  const max = maxEdits(w.length)
  return max && !asTyped && editDistance(w, token, max) <= max ? TYPO : 0
}

const boundary = (text: string, t: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(text)

/** Which websites the query names, by name, domain, notes or description. */
async function matchSites(db: D1Database, p: Parsed, scope?: Where) {
  const { results } = await db
    .prepare(`SELECT r.id, r.domain, r.title, r.site_name, r.name, r.description, r.notes FROM refs r ${scope?.where.length ? `WHERE ${scope.where.join(" AND ")}` : ""}`)
    .bind(...(scope?.args ?? []))
    .all<{ id: string; domain: string; title: string | null; site_name: string | null; name: string | null; description: string | null; notes: string | null }>()
  const out = new Map<string, SiteMatch>()
  for (const r of results) {
    const host = r.domain.toLowerCase().replace(/^www\./, "")
    const names = siteNames({ domain: host, title: r.title, siteName: r.site_name, name: r.name })
    const tokens = new Map<string, string>()
    for (const n of names) {
      const l = n.toLowerCase()
      if (l === host) continue
      // The first name to claim a token labels it: the site's declared name comes first.
      const flat = l.replace(/[^\p{L}\p{N}]/gu, "")
      if (!tokens.has(flat)) tokens.set(flat, n)
      for (const w of l.match(/[\p{L}\p{N}]+/gu) ?? []) if (w.length >= 2 && !tokens.has(w)) tokens.set(w, n)
    }
    const m: SiteMatch = { score: 0, terms: new Map(), label: null, whole: false, exact: new Set(), domain: false, read: new Map() }
    const take = (i: number, how: "name" | "notes" | "about", s: number, label?: string) => {
      if (how === "name" && s >= 1) m.exact.add(i)
      if (m.terms.has(i) && m.terms.get(i) === "name") return
      if (m.terms.has(i) && how !== "name") return
      m.terms.set(i, how)
      m.score += s
      if (label && !m.label) m.label = label
    }
    for (const d of p.domains) {
      const exact = host === d.host
      if (exact) m.domain = true
      if (exact || host.endsWith("." + d.host) || d.host.endsWith("." + host)) for (const i of d.terms) take(i, "name", exact ? 1 : 0.6, r.name ?? r.site_name ?? host)
    }
    p.words.forEach((w, i) => {
      let best = 0
      let label = ""
      let read = ""
      let joined = false
      for (const [token, name] of tokens) {
        const s = nameScore(w, token, p.quoted.has(w) || isKnownWord(w))
        if (s > best) [best, label, read] = [s, name, token]
      }
      // Two words that spell one name: "judgement labs" for "Judgment Labs".
      const next = p.words[i + 1]
      if (next && best < 1)
        for (const [token, name] of tokens) {
          // Two real words ("judgement labs") are meant as typed; a misspelling in either ("judgemnt labs") is a typo.
          const s = nameScore(w + next, token, p.quoted.has(w) || p.quoted.has(next) || (isKnownWord(w) && isKnownWord(next)))
          if (s >= TYPO && s > best) {
            take(i + 1, "name", s, name)
            ;[best, label, read, joined] = [s, name, token, true]
          }
        }
      if (best) {
        take(i, "name", best, label)
        if (best === TYPO) {
          // Two typed words read as a two-word name are read word for word ("judgemnt labs" as "judgment labs").
          const spelled = label.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
          if (joined && next && spelled.length === 2 && spelled.join("") === read) {
            if (spelled[0] !== w) m.read.set(i, spelled[0]!)
            if (spelled[1] !== next) m.read.set(i + 1, spelled[1]!)
          } else m.read.set(i, read)
        }
      } else if (r.notes && boundary(r.notes.toLowerCase(), p.terms[i]!)) take(i, "notes", 0.5)
      else if (boundary(`${r.title ?? ""} ${r.description ?? ""}`.toLowerCase(), p.terms[i]!)) take(i, "about", 0.25)
    })
    if (!m.terms.size) continue
    m.whole = p.terms.every((_, i) => m.terms.get(i) === "name")
    out.set(r.id, m)
  }
  return out
}

/** The site retriever's pages: the named sites', strongest site first, each site's start page before its others. */
async function siteList(db: D1Database, sites: Map<string, SiteMatch>, scope: Where, top: boolean): Promise<Ranked[]> {
  const refs = [...sites.keys()]
  if (!refs.length) return []
  const { results } = await db
    .prepare(
      `SELECT t.id, t.reference_id, ${START_PAGE("t")} AS start, t.path FROM pages t JOIN refs r ON r.id = t.reference_id
        WHERE t.reference_id IN (SELECT value FROM json_each(?))${scopeSql(scope)} ORDER BY t.ord, t.created_at${limitSql(top, TOP.site)}`,
    )
    .bind(ids(refs), ...scope.args)
    .all<{ id: string; reference_id: string; start: number; path: string }>()
  return results.map((t) => ({ id: t.id, score: sites.get(t.reference_id)!.score + (t.start || t.path === "/" ? 0.5 : 0) }))
}

/**
 * Page types the query names, and the terms that name them; misspellings of a type word count from five letters, and
 * say which type word they were read as. A real word ("plant" is not "plans") or one in quotes is never a misspelling.
 */
function queryTags(p: Parsed) {
  const tags = new Map<PageTag, number[]>()
  const read = new Map<number, string>()
  p.words.forEach((w, i) => {
    let tag: PageTag | undefined = TAG_WORDS[w] ?? TAG_WORDS[p.terms[i]!]
    // The word still being typed names the type it starts.
    if (!tag && w.length >= 5 && p.open && i === p.words.length - 1) tag = Object.entries(TAG_WORDS).find(([word]) => word.startsWith(w))?.[1]
    if (!tag && w.length >= 5 && !p.quoted.has(w) && !isKnownWord(w))
      for (const [word, t] of Object.entries(TAG_WORDS))
        if (Math.abs(word.length - w.length) <= 1 && editDistance(w, word, 1) <= 1) {
          tag = t
          read.set(i, word)
        }
    if (tag) tags.set(tag, [...(tags.get(tag) ?? []), i])
  })
  return { tags, read }
}

async function tagList(db: D1Database, tags: Map<PageTag, number[]>, scope: Where, top: boolean): Promise<Ranked[]> {
  const names = [...tags.keys()]
  if (!names.length) return []
  const hits = names.map(() => "(CASE WHEN t.tags LIKE ? THEN 1 ELSE 0 END)").join(" + ")
  const { results } = await db
    .prepare(
      `SELECT t.id, ${hits} AS n FROM pages t JOIN refs r ON r.id = t.reference_id WHERE (${names.map(() => "t.tags LIKE ?").join(" OR ")})${scopeSql(scope)}
        ORDER BY n DESC, r.created_at DESC, t.ord${limitSql(top, TOP.tags)}`,
    )
    .bind(...names.map((n) => `% ${n} %`), ...names.map((n) => `% ${n} %`), ...scope.args)
    .all<{ id: string; n: number }>()
  return results.map((r) => ({ id: r.id, score: r.n }))
}

const quote = (w: string) => `"${w}"`
/** FTS5 query for one word: the corrected spelling, and while it is being typed, anything it starts. */
const ftsWord = (w: string, prefix: boolean) => (prefix && w.length >= 3 ? `(${quote(w)} OR ${quote(w)}*)` : quote(w))

async function textList(db: D1Database, fts: string[], open: boolean, scope: Where, top: boolean): Promise<Ranked[]> {
  if (!fts.length) return []
  const run = async (expr: string) =>
    (
      await db
        .prepare(
          `SELECT d.page_id AS id, bm25(search_fts, 4.0, 3.0, 3.0, 1.0, 2.0) AS s FROM search_fts JOIN search_docs d ON d.doc = search_fts.rowid
            JOIN pages t ON t.id = d.page_id JOIN refs r ON r.id = t.reference_id WHERE search_fts MATCH ?${scopeSql(scope)} ORDER BY s${limitSql(top, TOP.text)}`,
        )
        .bind(expr, ...scope.args)
        .all<{ id: string; s: number }>()
    ).results
  const parts = fts.map((w, i) => ftsWord(w, open && i === fts.length - 1))
  const all = await run(parts.join(" AND "))
  const seen = new Set(all.map((r) => r.id))
  // Pages with every word come first; pages with some of them follow.
  const some = fts.length > 1 && all.length < 50 ? (await run(parts.join(" OR "))).filter((r) => !seen.has(r.id)) : []
  return [...all.map((r) => ({ id: r.id, score: 1000 - r.s })), ...some.map((r) => ({ id: r.id, score: -r.s }))]
}

/**
 * How each fix reads to the user: the index holds stems ("websit", "deliveri"), so a fix is spelled as the word on a
 * page that has it, the one nearest what was typed ("webiste" reads "website"). A fix no page in reach has is dropped:
 * one found only in websites withheld from agents would name words from those pages.
 */
async function spellFixes(db: D1Database, fixes: Map<string, string>, excludeWithheld: boolean) {
  const out = new Map<string, { term: string; word: string }>()
  if (!fixes.size) return out
  const typed = [...fixes.keys()]
  const roots = typed.map((w) => fixes.get(w)!.replace(/i$/, ""))
  // A short window of each page's text from where the stem first appears is enough to read the word it belongs to.
  const res = await db.batch(
    typed.map((w, i) =>
      db
        .prepare(
          `SELECT substr(text, max(instr(text, ?) - 1, 1), 48) AS text FROM (
            SELECT lower(coalesce(t.title, '') || ' ' || coalesce(x.headings, '') || ' ' || coalesce(x.sections, '') || ' ' || coalesce(x.body, '') || ' ' || replace(t.path, '-', ' ') || ' ' || coalesce(t.tags, '')) AS text
            FROM search_fts JOIN search_docs d ON d.doc = search_fts.rowid JOIN pages t ON t.id = d.page_id LEFT JOIN page_text x ON x.page_id = t.id
            WHERE search_fts MATCH ?${excludeWithheld ? ` AND t.reference_id NOT IN (${WITHHELD_REFS})` : ""} LIMIT 3)`,
        )
        .bind(roots[i], quote(fixes.get(w)!)),
    ),
  )
  typed.forEach((w, i) => {
    const rows = (res[i]?.results ?? []) as { text: string }[]
    if (!rows.length) return
    const term = fixes.get(w)!
    const root = roots[i]!
    let word = term
    let best = Infinity
    for (const v of new Set(rows.flatMap((r) => r.text.match(/[\p{L}\p{N}]+/gu) ?? []))) {
      if (!v.startsWith(root)) continue
      const d = editDistance(w, v)
      if (d < best || (d === best && v.length < word.length)) [word, best] = [v, d]
    }
    out.set(w, { term, word })
  })
  return out
}

/** Which of the given pages contain each word, from the full-text index. */
async function textCoverage(db: D1Database, fts: string[], open: boolean, pages: string[]) {
  const cover = new Map<string, Set<number>>()
  if (!pages.length || !fts.length) return cover
  const res = await db.batch(
    fts.map((w, i) =>
      db
        .prepare("SELECT d.page_id AS id FROM search_fts JOIN search_docs d ON d.doc = search_fts.rowid WHERE search_fts MATCH ? AND d.page_id IN (SELECT value FROM json_each(?))")
        .bind(ftsWord(w, open && i === fts.length - 1), ids(pages)),
    ),
  )
  res.forEach((r, i) => {
    for (const { id } of r.results as { id: string }[]) cover.set(id, (cover.get(id) ?? new Set()).add(i))
  })
  return cover
}

/** How far each retriever reads when only the best few results are shown (the search field); lists and pages read everything. */
const TOP = { site: 2000, tags: 500, text: 300 }
const limitSql = (top: boolean, n: number) => (top ? ` LIMIT ${n}` : "")

// ---------- Fusion ----------

const RRF_K = 10
const WEIGHTS = { site: 1.5, tags: 0.8, text: 1 }
// What covering a term is worth, by how: a name, the user's note or a page type is a deliberate label; text is incidental,
// and a page that is merely about the query (an embedding neighbour) or mentions a design word in its text is weaker still.
const QUALITY = { name: 1, notes: 1, tag: 1, text: 0.9, look: 0.9, about: 0.6, similar: 0.5, designText: 0.45 }
/** How many of an embedding retriever's nearest pages count as covering the query's terms. */
const SIMILAR_TOP = 20
/** ...and whose similarity is at least this share of the nearest page's. */
const SIMILAR_SHARE = 0.5
/** How many of the look retriever's first pages count as looking like the query. */
const LOOK_TOP = 10
const LOOK_SHOWN = 3
/** Words too generic to say what a page is about in a reason. */
const GENERIC = new Set(["page", "pages", "site", "sites", "website", "websites", "web"])
/** Design words that ask for a look without naming one. */
const LOOK_GENERIC = new Set(["look", "looks", "looking", "feel", "vibe", "vibes", "aesthetic"])

interface Scored {
  id: string
  referenceId: string
  score: number
  covered: Set<number>
  /** The terms the page answers: those it covers, and those its look or its subject stands in for. What the feeds keep. */
  answered: Set<number>
  reasons: string[]
  /** Where each retriever placed the page (0 = first), for debugging. */
  ranks: Record<string, number>
}

interface Ranking {
  parsed: Parsed
  /** Typed word -> the indexed word it was read as. */
  corrected: Record<string, string>
  /** The words the full-text index and excerpts were matched with, one per term. */
  textWords: string[]
  sites: Map<string, SiteMatch>
  pages: Scored[]
  route: Route
}

/** Dense ranks: equal scores share a rank, so every page of a named site counts the same to the site retriever. */
function ranks(list: Ranked[]) {
  const out = new Map<string, number>()
  let rank = -1
  let last: number | null = null
  for (const r of list) {
    if (out.has(r.id)) continue
    if (r.score !== last) {
      rank++
      last = r.score
    }
    out.set(r.id, rank)
  }
  return out
}

/** The summary retriever: pages whose summary line is nearest the query, when a text model is ready. */
async function summaryList(db: D1Database, words: string[], scope: Where, env?: SearchEnv): Promise<Ranked[]> {
  const e = env ? await servingEncoder(db, env) : null
  const q = e && (await e.query(words.join(" ")))
  return e && q ? nearest(db, e.kind, e.tag, q, scope, { floor: e.model.minSimilarity }) : []
}

/** The look retriever: pages whose screenshot is nearest the query as CLIP reads it, when search by look is on. */
async function lookList(db: D1Database, text: string, scope: Where, env?: SearchEnv): Promise<Ranked[]> {
  const q = env && text ? await lookQueryVector(env, text) : null
  return q ? nearest(db, LOOK, q.version, q.vector, scope) : []
}

/** How many of the fused results the cross-encoder re-orders. */
const RERANK_TOP = 20
const rerankMemo = new Map<string, { at: number; scores: Promise<number[] | null> }>()

/**
 * Re-orders the first RERANK_TOP pages by a cross-encoder's reading of the query against each page's card (site, title,
 * description, headings), among the leading pages that match as many of the query's words as the first: a page that
 * matches fewer words stays below, as the ranking promises. Order only: no page is dropped and none below moves, and
 * there is no score threshold, because a cross-encoder's raw scores mean different things for different queries. Without the re-ranker
 * (cloud, or the model not downloaded yet) the fused order stands.
 */
async function rerankTop(db: D1Database, query: string, pages: (Scored & { ord: number; created: string })[], env: SearchEnv) {
  const lead = pages[0]?.covered.size ?? 0
  const tier = pages.findIndex((p) => p.covered.size < lead)
  const top = pages.slice(0, Math.min(RERANK_TOP, tier < 0 ? pages.length : tier))
  if (top.length < 2) return pages
  const { results } = await db
    .prepare(
      `SELECT t.id, t.title, r.domain, r.site_name, coalesce(x.description, CASE WHEN ${START_PAGE("t")} THEN r.description END) AS description, x.headings
       FROM pages t JOIN refs r ON r.id = t.reference_id LEFT JOIN page_text x ON x.page_id = t.id WHERE t.id IN (SELECT value FROM json_each(?))`,
    )
    .bind(ids(top.map((p) => p.id)))
    .all<{ id: string; title: string | null; domain: string; site_name: string | null; description: string | null; headings: string | null }>()
  const cards = new Map(results.map((r) => [r.id, `${r.site_name ?? r.domain}. ${summaryLine(r)}`.slice(0, 1000)]))
  const docs = top.map((p) => cards.get(p.id) ?? "")
  // The app asks for websites and pages of one query at once: they share one call.
  const key = `${query}\u0000${top.map((p) => p.id).join(",")}`
  const now = Date.now()
  for (const [k, v] of rerankMemo) if (now - v.at > 30_000) rerankMemo.delete(k)
  let memo = rerankMemo.get(key)
  if (!memo) {
    memo = { at: now, scores: rerankScores(env, query, docs) }
    rerankMemo.set(key, memo)
  }
  const scores = await memo.scores.catch(() => null)
  if (!scores) return pages
  const order = top.map((p, i) => ({ p, i, s: scores[i]! })).sort((a, b) => b.s - a.s || a.i - b.i)
  order.forEach(({ p }, i) => (p.ranks = { ...p.ranks, rerank: i }))
  return [...order.map(({ p }) => p), ...pages.slice(top.length)]
}

/** Every page some retriever found, best first. */
async function rank(
  db: D1Database,
  query: string,
  scope: Where,
  refScope?: Where,
  { bySite = true, top = false, env, rerank = false, excludeWithheld = false }: { bySite?: boolean; top?: boolean; env?: SearchEnv; rerank?: boolean; excludeWithheld?: boolean } = {},
): Promise<Ranking> {
  const parsed = parse(query)
  if (env) noteSearch()
  const empty: Ranking = { parsed, corrected: {}, textWords: [], sites: new Map(), pages: [], route: { visual: 0, design: new Set() } }
  if (!parsed.terms.length) return empty
  await ensureSearchIndex(db)
  const [found, fixes] = await Promise.all([matchSites(db, parsed, refScope), correctWords(db, parsed.words.filter((w) => !parsed.quoted.has(w))).then((f) => spellFixes(db, f, excludeWithheld))])
  // Inside one website its own name would match every page, so pages are ranked without it.
  const sites = bySite ? found : new Map<string, SiteMatch>()
  const { tags, read: tagRead } = queryTags(parsed)
  // A word that names a site is not a typo for some other word.
  const siteNames = [...sites.values()].flatMap((s) => [...s.terms].filter(([, how]) => how === "name").map(([i]) => i))
  const named = new Set<number>([...siteNames, ...[...tags.values()].flat()])
  // Every word results were found by instead of the one typed is a correction the user sees and can undo: a misspelling
  // read as a word in the index, a site's name or a page type. A word some site has as typed is not corrected.
  const corrected: Record<string, string> = {}
  const strongest = [...sites.values()].sort((a, b) => b.score - a.score)
  for (const i of new Set(siteNames)) {
    if (strongest.some((s) => s.terms.get(i) === "name" && !s.read.has(i))) continue
    const read = strongest.find((s) => s.read.has(i))?.read.get(i)
    if (read) corrected[parsed.words[i]!] = read
  }
  // The words the full-text index searched, and how its corrections read.
  const spelled: Record<string, string> = {}
  const textWords = parsed.words.map((w, i) => {
    const fix = siteNames.includes(i) ? undefined : fixes.get(w)
    if (!fix || fix.term === w) return w
    corrected[w] = spelled[w] = fix.word
    return fix.term
  })
  for (const [i, word] of tagRead) corrected[parsed.words[i]!] ??= word
  const route = routeQuery(parsed.words, parsed.terms, named)
  // Of those, the ones that filter: not a look word or a generic one that only happens to be in a site's name ("The Gradient").
  const filters = [...named].filter((i) => ![parsed.words[i]!, parsed.terms[i]!].some((w) => DESIGN_WORD_SET.has(w) || GENERIC.has(w)))
  const [siteHits, tagHits, textHits, summaryHits, lookHits] = await Promise.all([
    siteList(db, sites, scope, top),
    tagList(db, tags, scope, top),
    textList(db, textWords, parsed.open, scope, top),
    summaryList(db, parsed.words, scope, env),
    route.visual > 0 ? lookList(db, lookText(parsed.words, new Set(filters)), scope, env) : [],
  ])
  const seeing = lookHits.length > 0
  const weight = routeWeights(route, seeing)
  const retrievers: Retriever[] = [
    { name: "site", weight: weight.site, list: siteHits },
    { name: "tags", weight: weight.tags, list: tagHits },
    { name: "text", weight: weight.text, list: textHits },
    { name: "summary", weight: weight.summary, list: summaryHits },
    { name: "look", weight: weight.look, list: lookHits },
  ]
  const fused = new Map<string, number>()
  const placed = new Map<string, Record<string, number>>()
  for (const r of retrievers)
    for (const [id, n] of ranks(r.list)) {
      fused.set(id, (fused.get(id) ?? 0) + r.weight / (RRF_K + n))
      placed.set(id, { ...placed.get(id), [r.name]: n })
    }
  // The nearest pages, as long as they are about as near as the nearest: in a small library the twentieth neighbour
  // may have little to do with the query.
  const near = (hits: Ranked[]) => new Set(hits.slice(0, SIMILAR_TOP).filter((h) => h.score >= (hits[0]?.score ?? 0) * SIMILAR_SHARE).map((h) => h.id))
  const similar = near(summaryHits)
  // CLIP's text-to-image similarities sit in a band about 0.02 wide on any library, so only their order means anything:
  // the first few in that order look the part.
  const looksLike = new Map(lookHits.slice(0, LOOK_TOP).map((h, i) => [h.id, i]))
  const candidates = [...fused.keys()]
  if (!candidates.length) return { ...empty, corrected, textWords, sites: found, route }

  const rows: { id: string; reference_id: string; tags: string | null; ord: number; start: number; path: string; created: string }[] = []
  for (let i = 0; i < candidates.length; i += 5000) {
    const { results } = await db
      .prepare(`SELECT t.id, t.reference_id, t.tags, t.ord, ${START_PAGE("t")} AS start, t.path, r.created_at AS created FROM pages t JOIN refs r ON r.id = t.reference_id WHERE t.id IN (SELECT value FROM json_each(?))`)
      .bind(ids(candidates.slice(i, i + 5000)))
      .all<(typeof rows)[number]>()
    rows.push(...results)
  }
  const text = await textCoverage(db, textWords, parsed.open, candidates)
  const n = parsed.terms.length
  const pages: (Scored & { ord: number; created: string })[] = rows.map((row) => {
    const covered = new Set<number>()
    const worth = new Map<number, number>()
    const credit = (i: number, q: number) => {
      covered.add(i)
      worth.set(i, Math.max(worth.get(i) ?? 0, q))
    }
    const reasons: string[] = []
    const site = sites.get(row.reference_id)
    let start = 0
    if (site) {
      for (const [i, how] of site.terms) credit(i, QUALITY[how])
      const how = new Set(site.terms.values())
      if (how.has("name")) reasons.push(site.label ?? "site")
      if (how.has("notes")) reasons.push("your note")
      // A query that is only a site's name means the site itself: its start page.
      if (site.whole && (row.start || row.path === "/")) {
        start = WEIGHTS.site / RRF_K
        reasons.push("start page")
      }
    }
    const pageTags = readTags(row.tags)
    for (const [tag, terms] of tags)
      if (pageTags.includes(tag)) {
        terms.forEach((i) => credit(i, QUALITY.tag))
        reasons.push(`${tag} page`)
      }
    // A design word in a page's text says little about how the page looks.
    const textWorth = (i: number) => (seeing && route.design.has(i) ? QUALITY.designText : QUALITY.text)
    const inText = [...(text.get(row.id) ?? [])].filter((i) => (worth.get(i) ?? 0) < textWorth(i))
    inText.forEach((i) => credit(i, textWorth(i)))
    if (inText.length) reasons.push(`text: ${inText.map((i) => spelled[parsed.words[i]!] ?? textWords[i]).join(", ")}`)
    // Looking like the query or being about it lifts a page like a weak match of the words it lacks, but is not a
    // match: it stays out of `covered`, so match.matched still means the words were found. It does answer them
    // (`answered`), so the feeds keep the page search shows.
    const lift = new Map<number, number>()
    const best = (i: number) => Math.max(worth.get(i) ?? 0, lift.get(i) ?? 0)
    // A word that filters by site or page type: a look only re-orders the pages that pass it.
    if (looksLike.has(row.id) && filters.every((i) => covered.has(i))) {
      // In a mostly visual query the other words describe the look too ("lots of whitespace"), so the screenshot
      // answers them better than a page that happens to say "lots". Graded by place, so the closest look leads.
      const q = QUALITY.look * (1 - (0.5 * (placed.get(row.id)?.look ?? 0)) / LOOK_TOP)
      const seen = parsed.terms.map((_, i) => i).filter((i) => !named.has(i) && (route.design.has(i) || route.visual >= 0.5) && best(i) < q)
      seen.forEach((i) => lift.set(i, q))
      const shown = seen.filter((i) => route.design.has(i))
      const described = [...new Set(shown.filter((i) => !LOOK_GENERIC.has(parsed.words[i]!)).flatMap((i) => looksOf(parsed.words[i]!)))]
      const looks = described.length ? described : shown.map((i) => parsed.words[i]!)
      // Only the few that lead the look list claim the look; the rest say they are near it.
      if (shown.length) reasons.push(looksLike.get(row.id)! < LOOK_SHOWN ? `looks: ${looks.join(", ")}` : "similar look")
    }
    if (similar.has(row.id)) {
      const lacking = parsed.terms.map((_, i) => i).filter((i) => best(i) < QUALITY.similar && !route.design.has(i))
      lacking.forEach((i) => lift.set(i, QUALITY.similar))
      const about = lacking.map((i) => parsed.words[i]!).filter((w) => !GENERIC.has(w))
      if (about.length) reasons.push(`about: ${about.join(" ")}`)
    }
    const score = parsed.terms.reduce((sum, _, i) => sum + best(i), 0) / n + fused.get(row.id)! + start
    // A look or subject answers words only alongside the site and page-type words the page does match.
    const answered = filters.every((i) => covered.has(i)) ? new Set([...covered, ...lift.keys()]) : covered
    return { id: row.id, referenceId: row.reference_id, score, covered, answered, reasons, ranks: placed.get(row.id) ?? {}, ord: row.ord, created: row.created }
  })
  pages.sort((a, b) => b.score - a.score || (a.created < b.created ? 1 : a.created > b.created ? -1 : 0) || a.ord - b.ord || (a.id < b.id ? -1 : 1))
  // The re-ranker reads text, so it helps topic queries and hurts looks (SNIP-29: category top-1 +14 points, visual top-1
  // -18); a query that names a site already says which pages it means.
  // A saved site's spelled-out domain counts; otherwise only an exact name counts, and not on a word that is a page type, a look or generic ("blog" in "Blog Weekly").
  const tagTerms = new Set([...tags.values()].flat())
  const namesSite = [...sites.values()].some((s) => s.domain || [...s.exact].some((i) => filters.includes(i) && !tagTerms.has(i)))
  const ordered = rerank && env && route.visual === 0 && !namesSite ? await rerankTop(db, query, pages, env) : pages
  return { parsed, corrected, textWords, sites: found, pages: ordered, route }
}

const matchOf = (terms: string[], covered: Set<number>, fields: MatchField[]): SearchMatch => ({
  matched: terms.filter((_, i) => covered.has(i)),
  unmatched: terms.filter((_, i) => !covered.has(i)),
  in: fields,
})

/** Where each word appears on these pages, by field (FIELDS bits), plus the best section and an excerpt. */
async function pageDetails(db: D1Database, pageIds: string[], words: string[]) {
  const args: unknown[] = []
  const bind = (v: unknown) => `?${args.push(v)}`
  const anyOf = (field: string, ps: string[]) => `(${ps.map((p) => `${field} LIKE ${p}`).join(" OR ")})`
  const ps = words.map((w) => [...new Set([...variants(w), ...variants(stem(w))])].map((v) => bind(like(v))))
  const mask = ps
    .map(
      (p) =>
        `(CASE WHEN ${anyOf("r.notes", p)} THEN 16 ELSE 0 END + CASE WHEN ${anyOf("x.sections", p)} OR ${anyOf("x.headings", p)} THEN 8 ELSE 0 END` +
        ` + CASE WHEN ${anyOf("t.title", p)} OR ${anyOf("t.path", p)} THEN 4 ELSE 0 END + CASE WHEN ${anyOf("r.title", p)} OR ${anyOf("r.url", p)} OR ${anyOf("r.description", p)} OR ${anyOf("r.site_name", p)} THEN 2 ELSE 0 END` +
        ` + CASE WHEN ${anyOf("x.body", p)} THEN 1 ELSE 0 END)`,
    )
    .join(" | ")
  const lower = words.map((w) => bind(stem(w)))
  const sectionScore = ps
    .map((p) => `(CASE WHEN ${anyOf("json_extract(l.value, '$.label')", p)} OR ${anyOf("json_extract(l.value, '$.kind')", p)} THEN 2 ELSE 0 END + CASE WHEN ${anyOf("st.value", p)} THEN 1 ELSE 0 END)`)
    .join(" + ")
  const list = bind(ids(pageIds))
  const { results } = await db
    .prepare(
      `SELECT ${PAGE_LIST_COLUMNS}, r.title AS ref_title, r.name AS ref_name, r.domain AS ref_domain, r.favicon AS ref_favicon, r.notes AS ref_notes, ${PAGE_COLLECTIONS},
        ${mask || "0"} AS fields, x.body IS NOT NULL AND (${lower.map((p) => `instr(lower(x.body), ${p}) > 0`).join(" OR ") || "0"}) AS in_text,
        CASE WHEN x.body IS NULL THEN NULL ELSE substr(x.body, max(1, coalesce(${lower.map((p) => `nullif(instr(lower(x.body), ${p}), 0)`).join(", ")}, 1) - 80), 240) END AS excerpt,
        (SELECT k FROM (SELECT l.key AS k, ${sectionScore || "0"} AS sc FROM json_each(coalesce(t.sections_json, '[]')) l
          LEFT JOIN json_each(coalesce(x.section_text_json, '[]')) st ON st.key = l.key) WHERE sc > 0 ORDER BY sc DESC, k LIMIT 1) AS best_section
      FROM pages t JOIN refs r ON r.id = t.reference_id LEFT JOIN page_text x ON x.page_id = t.id WHERE t.id IN (SELECT value FROM json_each(${list}))`,
    )
    .bind(...args)
    .all<Row>()
  return new Map(results.map((r) => [r.id as string, r]))
}

const fieldsOf = (bits: number) => (Object.keys(FIELDS) as MatchField[]).filter((f) => bits & FIELDS[f])

function pageHit(r: Row, s: Scored, terms: string[], site: SiteMatch | undefined): PageHit {
  const page = toPage(r)
  const best = r.best_section == null ? null : Number(r.best_section)
  const section = best != null && page.sections[best] ? { index: best, label: page.sections[best]!.label } : null
  let bits = Number(r.fields) || 0
  if (site && [...site.terms.values()].includes("name")) bits |= FIELDS.site
  if (site && [...site.terms.values()].includes("notes")) bits |= FIELDS.notes
  // Only when a word is in the text: otherwise the start of the page says nothing about the match.
  const excerpt = r.in_text && typeof r.excerpt === "string" ? r.excerpt.replace(/\s+/g, " ").trim() || null : null
  return { page, reference: refSummary(r), notes: (r.ref_notes as string | null) ?? null, match: matchOf(terms, s.covered, fieldsOf(bits)), reasons: s.reasons, section, excerpt }
}

export interface SearchResult<T> {
  items: T[]
  nextCursor: string | null
  terms: string[]
  /** Typed words read as other words, e.g. { "paymnts": "payment" }. */
  corrected: Record<string, string>
}

export async function searchPages(db: D1Database, f: ListFilter & { q: string }, env?: SearchEnv, { debug = false, top = false } = {}): Promise<SearchResult<PageHit> & { route: Route }> {
  const limit = Math.min(Math.max(f.limit ?? 20, 1), 100)
  const offset = offsetFrom(f.cursor)
  const r = await rank(db, f.q, childWhere("pages", { collectionId: f.collectionId, referenceId: f.referenceId, excludeWithheld: f.excludeWithheld, assetRole: f.assetRole }), undefined, { env, top, rerank: true, excludeWithheld: f.excludeWithheld })
  const slice = r.pages.slice(offset, offset + limit)
  const rows = slice.length ? await pageDetails(db, slice.map((s) => s.id), r.textWords) : new Map<string, Row>()
  const items = slice.flatMap((s) => {
    const row = rows.get(s.id)
    const hit = row && pageHit(row, s, r.parsed.terms, r.sites.get(s.referenceId))
    return hit ? [debug ? { ...hit, ranks: s.ranks } : hit] : [] // deleted between the two reads
  })
  return { items, nextCursor: r.pages.length > offset + limit ? cursorAt(offset + limit) : null, terms: r.parsed.terms, corrected: r.corrected, route: r.route }
}

/** Websites by their best page, plus websites the query names that have no matching page (or no pages yet). */
async function rankReferences(db: D1Database, q: string, scope: Where, env: SearchEnv | undefined, top: boolean, excludeWithheld?: boolean) {
  const r = await rank(db, q, scope, scope, { env, top, rerank: true, excludeWithheld })
  const n = r.parsed.terms.length
  const byRef = new Map<string, { score: number; covered: Set<number>; reasons: string[]; best: Scored | null; rerank?: number }>()
  // A website's best page is its first in the results; after a re-rank, websites follow the re-ranked order.
  for (const p of r.pages) {
    const cur = byRef.get(p.referenceId)
    if (!cur) byRef.set(p.referenceId, { score: p.score, covered: p.covered, reasons: p.reasons, best: p, rerank: p.ranks.rerank })
    else if (p.score > cur.score) cur.score = p.score
  }
  const siteRanks = ranks([...r.sites].map(([id, s]) => ({ id, score: s.score })).sort((a, b) => b.score - a.score))
  for (const [id, s] of r.sites) {
    const own = s.terms.size / n + WEIGHTS.site / (RRF_K + siteRanks.get(id)!)
    const cur = byRef.get(id)
    if (!cur) byRef.set(id, { score: own, covered: new Set(s.terms.keys()), reasons: [s.label ?? "your note"], best: null })
    else if (own > cur.score) cur.score = own
  }
  const refs = [...byRef].sort((a, b) => (a[1].rerank ?? Infinity) - (b[1].rerank ?? Infinity) || b[1].score - a[1].score)
  // A website whose name the query matches keeps the lead it has before the re-rank ("bread" for Breadly).
  const lead = refs.reduce<(typeof refs)[number] | undefined>((a, b) => (!a || b[1].score > a[1].score ? b : a), undefined)
  const at = lead && [...(r.sites.get(lead[0])?.terms.values() ?? [])].includes("name") ? refs.indexOf(lead) : -1
  if (at > 0) refs.unshift(...refs.splice(at, 1))
  return { r, refs }
}

export async function searchReferences(db: D1Database, f: ListFilter & { q: string }, env?: SearchEnv, { top = false } = {}): Promise<SearchResult<ReferenceHit>> {
  const limit = Math.min(Math.max(f.limit ?? 20, 1), 100)
  const offset = offsetFrom(f.cursor)
  const { r, refs } = await rankReferences(db, f.q, referenceWhere({ collectionId: f.collectionId, domain: f.domain, status: f.status, excludeWithheld: f.excludeWithheld }), env, top, f.excludeWithheld)
  const slice = refs.slice(offset, offset + limit)
  if (!slice.length) return { items: [], nextCursor: null, terms: r.parsed.terms, corrected: r.corrected }
  const { results } = await db.prepare(`${REF_SUMMARY_SELECT} WHERE r.id IN (SELECT value FROM json_each(?))`).bind(ids(slice.map(([id]) => id))).all<Row>()
  const byId = new Map(results.map((row) => [row.id as string, row]))
  const bestIds = slice.flatMap(([, s]) => (s.best ? [s.best.id] : []))
  const details = bestIds.length ? await pageDetails(db, bestIds, r.textWords) : new Map<string, Row>()
  const items: ReferenceHit[] = []
  for (const [id, s] of slice) {
    const row = byId.get(id)
    if (!row) continue
    const page = s.best ? details.get(s.best.id) : undefined
    const site = r.sites.get(id)
    let bits = Number(page?.fields) || 0
    if (site && [...site.terms.values()].includes("name")) bits |= FIELDS.site
    if (site && [...site.terms.values()].includes("notes")) bits |= FIELDS.notes
    items.push({
      reference: toReference(row),
      match: matchOf(r.parsed.terms, s.covered, fieldsOf(bits)),
      reasons: s.reasons,
      bestPage: page ? { id: page.id as string, path: page.path as string } : null,
    })
  }
  return { items, nextCursor: refs.length > offset + limit ? cursorAt(offset + limit) : null, terms: r.parsed.terms, corrected: r.corrected }
}

/**
 * What the app's feeds keep for a query: the bar is the most query words any page covers (every word, when any page has
 * them all), and a page is kept when its words, look or subject answer at least that many terms, so the gallery keeps the
 * pages the search field and agents are shown for the same reason;
 * and the websites whose own name, notes or description cover the most, with the websites of those pages (as search
 * lists a website by its best page). Inside one website (referenceId), its name is left out of the word ranking, so
 * "stripe" within Stripe matches no page by words, and the website itself is listed only when its own words match. Pages agents may not read are left out before ranking, so they
 * never set the bar. Null when the query has no searchable words, and the feeds fall back to their plain filter.
 */
export async function searchMatches(db: D1Database, q: string, f: Pick<ListFilter, "collectionId" | "referenceId" | "excludeWithheld"> = {}, env?: SearchEnv): Promise<{ pages: string[]; refs: string[] } | null> {
  // Ranked as the search field ranks (re-ranked too), so the feeds list in its order.
  const r = await rank(db, q, childWhere("pages", f), undefined, { bySite: !f.referenceId, env, rerank: true, excludeWithheld: f.excludeWithheld })
  if (!r.parsed.terms.length) {
    // A query that is only a domain (x.com) means that saved site and its pages.
    const saved = await sitesByHost(db, r.parsed.domains.map((d) => d.host))
    if (!saved.length) return null
    const refs = saved.map((s) => s.id)
    const { results } = await db.prepare(`SELECT id FROM pages WHERE reference_id IN (SELECT value FROM json_each(?)) ORDER BY ord`).bind(JSON.stringify(refs)).all<{ id: string }>()
    return { refs, pages: results.map((p) => p.id) }
  }
  const best = (sizes: number[]) => Math.max(0, ...sizes)
  // The bar is set by words (every word, when any page has them all); a page whose look or subject answers as many
  // terms is kept too.
  const pageTop = best(r.pages.map((p) => p.covered.size)) || best(r.pages.map((p) => p.answered.size))
  const siteTop = best([...r.sites.values()].map((s) => s.terms.size))
  const pages = pageTop ? r.pages.filter((p) => p.answered.size >= pageTop) : []
  const named = siteTop ? [...r.sites].filter(([, s]) => s.terms.size === siteTop).map(([id]) => id) : []
  // Inside one website, that website is the scope, not a result: it is listed only when its own words match.
  const pageSites = f.referenceId ? [] : pages.map((p) => p.referenceId)
  return { pages: pages.map((p) => p.id), refs: [...new Set([...named, ...pageSites])] }
}

/** A feed filter with q resolved by search, so the app's websites, pages, sections and counts agree with it. */
export async function withSearch<F extends ListFilter>(db: D1Database, f: F, env?: SearchEnv): Promise<F> {
  if (!f.q?.trim()) return f
  const match = await searchMatches(db, f.q, { collectionId: f.collectionId, referenceId: f.referenceId, excludeWithheld: f.excludeWithheld }, env)
  return match ? { ...f, match } : f
}

/** The sites among these that are on this board: on a board, a domain typed among words names only its websites. */
async function onBoard(db: D1Database, collectionId: string, sites: Reference[]): Promise<Reference[]> {
  if (!sites.length) return sites
  const { results } = await db.prepare(`SELECT reference_id FROM reference_collections WHERE collection_id = ?`).bind(collectionId).all<{ reference_id: string }>()
  const members = new Set(results.map((r) => r.reference_id))
  return sites.filter((r) => members.has(r.id))
}

/** Saved sites whose domain is one of these hosts (with or without www.), oldest first. */
async function sitesByHost(db: D1Database, hosts: string[]): Promise<Reference[]> {
  if (!hosts.length) return []
  const all = [...new Set(hosts.flatMap((h) => [h, `www.${h}`]))]
  const { results } = await db.prepare(`${REF_SUMMARY_SELECT} WHERE r.domain IN (SELECT value FROM json_each(?)) ORDER BY r.created_at`).bind(JSON.stringify(all)).all<Row>()
  return results.map(toReference)
}

const running = (r: Reference) => r.status === "queued" || r.status === "capturing" || r.status === "paused"
const bare = (domain: string) => domain.replace(/^www\./, "")

/**
 * The search the app's search field calls: the closest saved site, the best websites and the best pages for a query,
 * from the same ranking agents get. GET /api/search?q=...&limit=...; with board, only what is on that board is ranked (a
 * website on it brings its pages), while a domain the query names is still found wherever it is saved; with debug (?debug=1, used by the workerd search test),
 * each page also says where each retriever placed it, and the response how the query was routed.
 */
export async function search(db: D1Database, q: string, { limit = 20, sites: siteLimit = 5, env, debug = false, collectionId }: { limit?: number; sites?: number; env?: SearchEnv; debug?: boolean; collectionId?: string } = {}): Promise<SearchAll> {
  const parsed = parse(q)
  // An address the parser has no domain for (localhost:3000, 127.0.0.1, münchen.de) still names its host.
  const link = checkSiteUrl(q)
  const hosts = [...("url" in link ? [bare(link.url.hostname)] : []), ...parsed.domains.map((d) => d.host)]
  const [refs, pages, saved, known] = await Promise.all([
    searchReferences(db, { q, limit: siteLimit, collectionId }, env, { top: true }),
    searchPages(db, { q, limit, collectionId }, env, { debug, top: true }),
    sitesByHost(db, hosts).then((saved) => (collectionId ? onBoard(db, collectionId, saved) : saved)),
    "url" in link ? findSaved(db, q) : null,
  ])
  let site: SearchAll["site"] = null
  // A domain the query spells out is that saved site whatever the ranking: the copy still capturing, else the record
  // holding the address when it is saved, else the oldest.
  const host = hosts.find((h) => saved.some((r) => bare(r.domain) === h))
  const copies = host ? saved.filter((r) => bare(r.domain) === host) : []
  const named = copies.find(running) ?? (known && copies.find((r) => r.id === known.reference.id)) ?? copies[0]
  if (named) {
    site = { reference: named, exact: true }
    const at = refs.items.findIndex((h) => h.reference.id === named.id)
    const hit = at >= 0 ? refs.items.splice(at, 1)[0]! : { reference: named, match: { matched: [], unmatched: [], in: ["site" as const] }, reasons: [bare(named.domain)], bestPage: null }
    refs.items.unshift(hit)
    refs.items.splice(siteLimit)
  } else if (refs.items[0]?.match.in.includes("site")) {
    const top = refs.items[0]
    const names = siteNames({ domain: top.reference.domain, title: top.reference.title, siteName: top.reference.siteName, name: top.reference.name }).map((n) => n.toLowerCase())
    const typed = q.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")
    site = { reference: top.reference, exact: names.includes(typed) }
  }
  const route = debug ? { route: { visual: pages.route.visual, design: [...pages.route.design].map((i) => parsed.terms[i]!) } } : {}
  const answer = "url" in link ? { saved: known } : {}
  return { query: q, terms: refs.terms, corrected: { ...refs.corrected, ...pages.corrected }, site, sites: refs.items, pages: pages.items, ...answer, ...route }
}
