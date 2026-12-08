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

export const markLanded = (keys: string[]) => {
  const fresh = keys.filter((k) => !landed.includes(k))
  if (fresh.length) set([...landed, ...fresh].slice(-KEEP))
}
/** Opened: it is found, so it stops saying New. */
export const seenLanded = (key: string) => landed.includes(key) && set(landed.filter((k) => k !== key))
export const useLanded = (key: string) => useSyncExternalStore(subscribe, () => landed.includes(key))

/**
 * "Show page" on a capture's receipt: the gallery brings that save into view where it is, on the Canvas or in Grid,
 * going back to All saves first when the current place doesn't hold it. Kept until the gallery finds it.
 */
let wanted: string | null = null
const wantListeners = new Set<() => void>()
export const revealSave = (key: string) => {
  wanted = key
  wantListeners.forEach((l) => l())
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
