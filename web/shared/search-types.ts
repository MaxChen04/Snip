import type { Page, Reference, RefSummary } from "./types"

// What search returns, to agents (MCP) and to the app (GET /api/search). See worker/search.ts.

export const FIELDS = { notes: 16, section_labels: 8, page_title: 4, site: 2, page_text: 1 } as const
export type MatchField = keyof typeof FIELDS

export interface SearchMatch {
  /** Query terms (lowercased, crudely stemmed) that matched, and those that matched nowhere. */
  matched: string[]
  unmatched: string[]
  /** Where any term matched, strongest first. */
  in: MatchField[]
}

export interface PageHit {
  page: Page
  reference: RefSummary
  /** The website's note: why the user saved it. */
  notes: string | null
  match: SearchMatch
  /** Why it ranked, for display: "Stripe", "pricing page", "text: payments". */
  reasons: string[]
  /** The section whose label or text matched the most terms: pass its index to get_page(page_id, section). */
  section: { index: number; label: string } | null
  /** A few lines of the page's text around the first term that matched it. */
  excerpt: string | null
  /** With debug: where each retriever placed the page (0 = its first). */
  ranks?: Record<string, number>
}

export interface ReferenceHit {
  reference: Reference
  match: SearchMatch
  reasons: string[]
  /** The page of this website that matched best, when any page matched. */
  bestPage: { id: string; path: string } | null
}

export interface SearchAll {
  query: string
  terms: string[]
  corrected: Record<string, string>
  /**
   * The saved website the query names, when it names one: `exact` when the query is that site's name or domain
   * (so it is not a new site to capture), otherwise the closest match by name.
   */
  site: { reference: Reference; exact: boolean } | null
  sites: ReferenceHit[]
  pages: PageHit[]
  /**
   * For a query that is one web address: what is saved at it (the same check that refuses a duplicate add), as the
   * saved page and its record, or the record started there that has no page yet; null when nothing is.
   */
  saved?: { reference: Reference; page: Page | null } | null
  /** With debug: how much the query was read as being about looks (0-1), and the words that made it so. */
  route?: { visual: number; design: string[] }
}
