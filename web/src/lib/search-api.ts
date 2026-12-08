import type { SearchAll } from "../../shared/search-types"
import { ApiError, SIGNED_OUT, UnauthorizedError } from "./api"

export type { PageHit, ReferenceHit, SearchAll } from "../../shared/search-types"

/**
 * The library search the search field calls: GET /api/search. Returns the saved site the query names (`site`, with
 * `exact` when the query is that site's name or domain), the best websites and the best pages, ranked the same way
 * the MCP search tools rank them. Pass an AbortSignal to drop a stale query while the user types.
 */
export async function searchLibrary(q: string, { limit = 20, signal, board }: { limit?: number; signal?: AbortSignal; board?: string } = {}): Promise<SearchAll> {
  const res = await fetch(`/api/search?${new URLSearchParams({ q, limit: String(limit), ...(board ? { board } : {}) })}`, { signal })
  if (res.status === 401) {
    window.dispatchEvent(new Event(SIGNED_OUT))
    throw new UnauthorizedError("Not signed in")
  }
  if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Search failed (${res.status})`)
  return res.json() as Promise<SearchAll>
}
