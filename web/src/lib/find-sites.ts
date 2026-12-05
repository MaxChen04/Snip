import { api, type Page, type Reference } from "@/lib/api"
import { lookupTerm, rankSites, type Intent } from "@/lib/search-intent"

// The one place search asks which saved sites a query means. Swap the matcher here; the search panel only sees the result.

export type SiteMatch = {
  /** Saved sites, closest first. The first is the same site when its domain is the query's host. */
  sites: Reference[]
  /** For a link with a path on the same saved site: that page if it is saved, else null. */
  page?: Page | null
}

export async function findSites(intent: Intent, signal?: AbortSignal): Promise<SiteMatch> {
  const term = lookupTerm(intent)
  if (!term) return { sites: [] }
  const { items } = await api.references({ q: term }, null, 24)
  if (signal?.aborted) return { sites: [] }
  const sites = rankSites(intent, items)
  const same = intent.kind === "link" && sites[0] && sites[0].domain.replace(/^www\./, "") === intent.host ? sites[0] : null
  if (!same || intent.kind !== "link" || !intent.path) return { sites }
  const detail = await api.reference(same.id).catch(() => null)
  const path = intent.url.pathname.replace(/\/$/, "") || "/"
  return { sites, page: detail?.pages.find((p) => (p.path.replace(/\/$/, "") || "/") === path) ?? null }
}
