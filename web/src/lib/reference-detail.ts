import { RELOAD_EVENT } from "@/components/canvas/types"
import { api, type Animation, type Page, type Reference } from "@/lib/api"

export type ReferenceDetail = { reference: Reference; pages: Page[]; animations: Animation[] }

// One fetch per website while the app is open, shared by the inspector and site scope so stepping through a site's
// pages or reloading both views together issues a single request. Anything that reloads the library drops the cache.
const cache = new Map<string, Promise<ReferenceDetail>>()
const snapshots = new Map<string, ReferenceDetail>()

/** Drop one cached reference (by ID) or the entire reference detail cache. */
export function invalidateReferenceDetail(id?: string) {
  if (id === undefined) {
    cache.clear()
    snapshots.clear()
  } else {
    cache.delete(id)
    snapshots.delete(id)
  }
}

if (typeof window !== "undefined") {
  window.addEventListener(RELOAD_EVENT, () => invalidateReferenceDetail())
}

/**
 * Read a reference's full detail, sharing any in-flight or cached fetch by reference ID.
 * Pass `fresh: true` to bypass a resolved cached copy (e.g. live polling or an explicit reload)
 * while still updating the shared cache for concurrent readers.
 */
export function loadReferenceDetail(id: string, { fresh = false }: { fresh?: boolean } = {}): Promise<ReferenceDetail> {
  if (!fresh) {
    const existing = cache.get(id)
    if (existing) return existing
  }
  const p = api.reference(id).then(
    (detail) => {
      if (cache.get(id) === p) snapshots.set(id, detail)
      return detail
    },
    (err) => {
      if (cache.get(id) === p) cache.delete(id)
      throw err
    },
  )
  cache.set(id, p)
  return p
}

/** Write an updated detail into the shared cache so stepping away and back sees optimistic edits immediately. */
export function setReferenceDetail(id: string, detail: ReferenceDetail) {
  snapshots.set(id, detail)
  cache.set(id, Promise.resolve(detail))
}

/** Apply an optimistic transform to a cached reference detail if present; returns the updated copy or null. */
export function updateCachedReferenceDetail(id: string, fn: (detail: ReferenceDetail) => ReferenceDetail): ReferenceDetail | null {
  const current = snapshots.get(id)
  if (!current) return null
  const next = fn(current)
  setReferenceDetail(id, next)
  return next
}
