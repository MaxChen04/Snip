import { useSyncExternalStore } from "react"
import { api, SIGNED_OUT, type Page, type Reference } from "@/lib/api"

/**
 * The captures the message drawer follows: the ones started here, and any already running when the app loads. Its status
 * shows one of them at a time, and its preview the pages they are saving.
 */
let session: string[] = []
const listeners = new Set<() => void>()
const setSession = (next: string[]) => {
  session = next
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const useCaptureSession = () => useSyncExternalStore(subscribe, () => session)
/** Follow a capture that was just started or queued again. */
export const trackCapture = (id: string) => setSession([...session.filter((x) => x !== id), id])
export const untrackCapture = (id: string) => session.includes(id) && setSession(session.filter((x) => x !== id))

// Captures already running when the app loads (started in another tab, the desktop app or an agent) join once
// per page load, behind the ones started here.
let adopted = false
/** Follow captures already running (once per load, or `again` when the library changed elsewhere, e.g. an agent queued one). */
export const adoptRunning = async (again = false) => {
  if (adopted && !again) return
  adopted = true
  // Not paused ones: a crawl paused days ago shouldn't take over the drawer on every load. Every page of each, so the drawer
  // counts the whole queue, not the first few of it.
  const lists = await Promise.all((["capturing", "queued"] as const).map((status) => allReferences(status).catch(() => [])))
  const running = lists.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const fresh = [...new Set(running.map((r) => r.id))].filter((id) => !session.includes(id))
  if (fresh.length) setSession([...fresh, ...session])
}

// The drawer outlives the signed-in pages: signing out leaves no capture in it.
window.addEventListener(SIGNED_OUT, () => {
  adopted = false
  if (session.length) setSession([])
})

export async function allReferences(status: Reference["status"]) {
  const all: Reference[] = []
  let cursor: string | null = null
  do {
    const page: { items: Reference[]; nextCursor: string | null } | null = await api.references({ status }, cursor, 100).catch(() => null)
    if (!page) break
    all.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return all
}

/** What the drawer shows now: its capture, and the captures whose pages are in the preview (none when there is nothing to preview). */
export type CaptureView = { reference: Reference; preview: { reference: Reference; pages: Page[] }[] }
let front: CaptureView | null = null
const frontListeners = new Set<() => void>()
export const setCaptureView = (next: CaptureView | null) => {
  if (next === front) return
  front = next
  frontListeners.forEach((l) => l())
}
export const useCaptureView = () =>
  useSyncExternalStore(
    (l) => {
      frontListeners.add(l)
      return () => void frontListeners.delete(l)
    },
    () => front,
  )

/** Capture runs whose receipt was dismissed this session, so the website's own notice does not say it again. */
const dismissed = new Set<string>()
const runOf = (r: Reference) => `${r.id}:${r.captureRun}`
export const dismissRun = (r: Reference) => void dismissed.add(runOf(r))
export const isRunDismissed = (r: Reference) => dismissed.has(runOf(r))
