// The saved Google sign-in, as Snip.app reports it (desktop/accounts.cjs). Only the Mac app has it: in a browser, or in
// the gallery of a cloud library, `available` is false and nothing here is offered. No cookie ever reaches this page.
import { useSyncExternalStore } from "react"

/** `domains`: the sites it signs in to, with their subdomains, as the capture agent saved it (capture/src/accounts.ts). */
export type AccountSummary = { provider: string; name: string; domains: string[]; savedAt: string; expired: boolean; signedOut?: boolean }
export type SignInStatus = "opening" | "waiting" | "saved" | "cancelled" | "timed-out" | "signed-out" | "no-account" | "failed" | "no-chrome" | "removed" | "refreshed"
type Progress = { provider: string; status: SignInStatus; error?: string }

export interface AccountsBridge {
  list: () => Promise<{ accounts?: AccountSummary[]; adding?: string | null; error?: string }>
  add: (provider: string) => Promise<{ status?: SignInStatus; error?: string }>
  cancel: () => Promise<unknown>
  /** Settings only. */
  remove?: (provider: string) => Promise<{ removed?: boolean; error?: string }>
  onProgress: (callback: (progress: Progress) => void) => () => void
}

declare global {
  interface Window {
    snipAccounts?: AccountsBridge
  }
}

export type AccountsState = {
  /** This window can add and use a Google account (the Mac app's local gallery or Settings). */
  available: boolean
  google: AccountSummary | null
  /** The sign-in window is open: the user is signing in in Chrome. */
  signingIn: boolean
  /** One plain line after a sign-in that didn't save (Chrome missing, timed out, failed). */
  problem: string | null
}

const bridge = () => (typeof window === "undefined" ? undefined : window.snipAccounts)
let state: AccountsState = { available: false, google: null, signingIn: false, problem: null }
const listeners = new Set<() => void>()
const set = (next: Partial<AccountsState>) => {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

const PROBLEMS: Partial<Record<SignInStatus, string>> = {
  "no-chrome": "Google Chrome isn’t installed on this Mac. Install it, then try again.",
  "timed-out": "The sign-in window closed after 15 minutes. Try again when you’re ready.",
}
const COULD_NOT_OPEN = "Snip couldn’t open the sign-in window."
const problemOf = (status: SignInStatus | undefined, error?: string) =>
  status ? (PROBLEMS[status] ?? (status === "failed" ? (error ?? COULD_NOT_OPEN) : null)) : error ? COULD_NOT_OPEN : null

async function refresh() {
  const b = bridge()
  if (!b) return
  try {
    const reply = await b.list()
    if (reply.error || !Array.isArray(reply.accounts)) return set({ available: false })
    set({ available: true, google: reply.accounts.find((a) => a.provider === "google") ?? null, signingIn: reply.adding === "google" })
  } catch {
    set({ available: false })
  }
}

let started = false
function start() {
  const b = bridge()
  if (started || !b) return
  started = true
  void refresh()
  b.onProgress((p) => {
    if (p.provider !== "google") return
    if (p.status === "opening" || p.status === "waiting") return set({ signingIn: true, problem: null })
    // The quiet refresh saved a newer copy: only the date changes.
    if (p.status === "refreshed") return void refresh()
    set({ signingIn: false, problem: problemOf(p.status, p.error) })
    void refresh()
  })
}

const subscribe = (listener: () => void) => {
  start()
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useAccounts(): AccountsState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

/** Open the sign-in window. `saved` once Google's sign-in is kept; otherwise the one line to show, or null if the user stopped. */
export async function addGoogleAccount(): Promise<{ saved: boolean; problem: string | null }> {
  const b = bridge()
  if (!b) return { saved: false, problem: null }
  start()
  set({ signingIn: true, problem: null })
  let problem: string | null
  let saved = false
  try {
    const reply = await b.add("google")
    saved = reply.status === "saved"
    problem = problemOf(reply.status, reply.error)
  } catch {
    problem = COULD_NOT_OPEN
  }
  set({ signingIn: false, problem })
  await refresh()
  return { saved, problem }
}

export const cancelSignIn = () => void bridge()?.cancel().catch(() => {})

/** Whether the saved sign-in and Snip's Chrome profile are both gone afterwards. */
export async function removeGoogleAccount(): Promise<boolean> {
  const reply = await bridge()?.remove?.("google").catch(() => null)
  await refresh()
  return !!reply?.removed
}

/** Whether the account signs in to this page: one of its sites or their subdomains, the only cookies it keeps. */
export function covers(account: AccountSummary | null, url: URL | string) {
  if (!account) return false
  try {
    const host = (typeof url === "string" ? new URL(url) : url).hostname.toLowerCase().replace(/\.$/, "")
    return account.domains.some((d) => host === d || host.endsWith(`.${d}`))
  } catch {
    return false
  }
}

/** Whether a new capture of `url` uses the Google account without asking: a page it covers, once it is added in the Mac app. */
export const signsInByDefault = (url: URL | string, s: AccountsState = state) => s.available && covers(s.google, url)
