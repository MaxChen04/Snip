import { api, type Page, type Reference } from "@/lib/api"
import { searchLibrary, type PageHit } from "@/lib/search-api"
import { bareHost, isRunning, type Intent } from "@/lib/search-intent"

// The one place search asks what a query matches in the library (GET /api/search, the ranking agents get too).

export type SiteMatch = {
  /** The saved site the query names; `exact` when the query is that site's name or domain, so it is not a new site. */
  site: { reference: Reference; exact: boolean } | null
  /** Saved sites, closest first, one per domain (the named site leads). */
  sites: Reference[]
  /** The best pages, each with why it matched. */
  pages: PageHit[]
  /** The query as searched when a word was corrected, else null. */
  corrected: string | null
  /** With a correction, the query as typed with the corrected words in quotes, which search keeps as typed. */
  instead?: string
  /** For a link with a path on the named site: that page if it is saved, else null. */
  page?: Page | null
  /** The library could not be searched, so nothing is known about what is saved. */
  failed?: boolean
}

/** One row per domain, keeping the copy still capturing so its row says so and offers no second capture. */
function onePerDomain(sites: Reference[]): Reference[] {
  const kept = new Map<string, Reference>()
  for (const s of sites) {
    const key = bareHost(s.domain)
    const had = kept.get(key)
    if (!had || (isRunning(s) && !isRunning(had))) kept.set(key, s)
  }
  return [...kept.values()]
}

export async function findSites(intent: Intent, query: string, signal?: AbortSignal): Promise<SiteMatch> {
  const q = query.trim()
  const r = await searchLibrary(q, { limit: 8, signal })
  const sites = onePerDomain([...(r.site ? [r.site.reference] : []), ...r.sites.map((h) => h.reference)])
  const named = r.site ? sites.find((s) => bareHost(s.domain) === bareHost(r.site!.reference.domain))! : undefined
  const site = named && r.site ? { reference: named, exact: r.site.exact } : null
  const fix = (w: string) => r.corrected[w.toLowerCase()]
  const corrected = Object.keys(r.corrected).length ? q.replace(/[\p{L}\p{N}]+/gu, (w) => fix(w) ?? w) : null
  const instead = corrected ? q.replace(/"?([\p{L}\p{N}]+)"?/gu, (m, w: string) => (fix(w) ? `"${w}"` : m)) : undefined
  const match: SiteMatch = { site, sites, pages: r.pages, corrected, instead }
  if (intent.kind !== "link" || !intent.path || !named || !site?.exact) return match
  const saved = await api.pages({ reference: named.id, path: intent.url.pathname }, null, 1, { signal }).catch(() => null)
  if (signal?.aborted || !saved) return match
  return { ...match, page: saved.items[0] ?? null }
}

/** What search shows when the library search could not answer: nothing is known, but an address can still be added. */
export const NO_MATCH: SiteMatch = { site: null, sites: [], pages: [], corrected: null, failed: true }
