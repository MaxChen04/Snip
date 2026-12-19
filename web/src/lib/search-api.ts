import type { SearchAll } from "../../shared/search-types"
import { fetchJson } from "./api"

export type { PageHit, ReferenceHit, SearchAll } from "../../shared/search-types"

/**
 * The library search the search field calls: GET /api/search. Returns the saved site the query names (`site`, with
 * `exact` when the query is that site's name or domain), the best websites and the best pages, ranked the same way
 * the MCP search tools rank them. Pass an AbortSignal to drop a stale query while the user types.
 */
export function searchLibrary(q: string, { limit = 20, signal, board }: { limit?: number; signal?: AbortSignal; board?: string } = {}): Promise<SearchAll> {
  return fetchJson<SearchAll>(
    `/api/search?${new URLSearchParams({ q, limit: String(limit), ...(board ? { board } : {}) })}`,
    { signal },
    { errorLabel: "Search failed", jsonContentType: false, domainErrors: false },
  )
}
