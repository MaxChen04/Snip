import { api, type Page, type Reference } from "@/lib/api"
import { searchLibrary, type PageHit } from "@/lib/search-api"
import type { Intent } from "@/lib/search-intent"

// The one place search asks what a query matches in the library (GET /api/search, the ranking agents get too).

export type SiteMatch = {
  /** The saved site the query names; `exact` when the query is that site's name or domain, so it is not a new site. */
  site: { reference: Reference; exact: boolean } | null
  /** Saved sites, closest first (the named site leads). */
  sites: Reference[]
  /** The best pages, each with why it matched. */
  pages: PageHit[]
  /** The query as searched when a word was corrected, else null. */
  corrected: string | null
  /** For a link with a path on the named site: that page if it is saved, else null. */
  page?: Page | null
}

export async function findSites(intent: Intent, query: string, signal?: AbortSignal): Promise<SiteMatch> {
  const q = query.trim()
  const r = await searchLibrary(q, { limit: 8, signal })
  const named = r.site?.reference
  const sites = named ? [named, ...r.sites.map((h) => h.reference).filter((s) => s.id !== named.id)] : r.sites.map((h) => h.reference)
  const corrected = Object.keys(r.corrected).length ? q.replace(/[\p{L}\p{N}]+/gu, (w) => r.corrected[w.toLowerCase()] ?? w) : null
  const match: SiteMatch = { site: r.site, sites, pages: r.pages, corrected }
  if (intent.kind !== "link" || !intent.path || !named || !r.site?.exact) return match
  const detail = await api.reference(named.id).catch(() => null)
  const path = intent.url.pathname.replace(/\/$/, "") || "/"
  return { ...match, page: detail?.pages.find((p) => (p.path.replace(/\/$/, "") || "/") === path) ?? null }
}
