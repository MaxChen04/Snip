import { useSyncExternalStore } from "react"

/**
 * Saves a capture just landed in this session (`page:<id>` keys), newest last, until each is opened. Their tiles carry a
 * "New" chip on the Canvas and in Grid, so a finished capture can be found where it landed without hunting.
 */
let landed: readonly string[] = []
const listeners = new Set<() => void>()
const set = (next: readonly string[]) => {
  landed = next
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
const KEEP = 24
// Every key ever marked this session: a capture reports its pages on every poll, and each counts as new only once, so
// one opened (or pushed past KEEP by a long crawl) does not come back.
const marked = new Set<string>()

export const markLanded = (keys: string[]) => {
  const fresh = keys.filter((k) => !marked.has(k))
  if (!fresh.length) return
  fresh.forEach((k) => marked.add(k))
  set([...landed, ...fresh].slice(-KEEP))
}
/** Opened: it is found, so it stops saying New. */
export const seenLanded = (key: string) => {
  marked.add(key)
  if (landed.includes(key)) set(landed.filter((k) => k !== key))
}
export const isLanded = (key: string) => landed.includes(key)
export const useLanded = (key: string) => useSyncExternalStore(subscribe, () => isLanded(key))

/**
 * "Show page" on a capture's receipt: the gallery brings that save into view where it is, on the Canvas or in Grid,
 * going back to All saves first when the current place doesn't hold it. Kept until the gallery finds it.
 */
let wanted: string | null = null
let wantedAt = 0
const wantListeners = new Set<() => void>()
/** A request not found within this long (deleted, past the newest saves loaded, or the gallery left) is dropped. */
const WANT_FOR = 8000
export const revealSave = (key: string) => {
  wanted = key
  wantedAt = Date.now()
  wantListeners.forEach((l) => l())
  setTimeout(() => wanted === key && Date.now() - wantedAt >= WANT_FOR && revealed(key), WANT_FOR)
}
export const revealed = (key: string) => {
  if (wanted !== key) return
  wanted = null
  wantListeners.forEach((l) => l())
}
export const useWantedSave = () =>
  useSyncExternalStore(
    (l) => {
      wantListeners.add(l)
      return () => void wantListeners.delete(l)
    },
    () => wanted,
  )

/** Whether a save's tile is on the screen now, in either view, and not under an open dialog. */
export function saveOnScreen(key: string) {
  if (document.querySelector('[role="dialog"]')) return false
  const el = document.querySelector(`[data-gallery-tile="${CSS.escape(key)}"], [data-save="${CSS.escape(key)}"]`)
  const r = el?.getBoundingClientRect()
  return !!r && r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
}
