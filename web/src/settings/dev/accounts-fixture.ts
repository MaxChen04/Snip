// Dev-only stand-in for the accounts half of preload-settings.cjs:
//   ?accounts=empty | saved | expired | no-chrome | none
// "none" leaves window.snipAccounts unset, as in a plain browser. Add opens a pretend sign-in window for 2.5 s, then saves
// (or, for no-chrome, reports that Chrome isn't installed).
import type { AccountSummary, AccountsBridge, SignInStatus } from "@/lib/accounts"

export function createAccountsFixture(): AccountsBridge | undefined {
  const scenario = new URLSearchParams(location.search).get("accounts") ?? "empty"
  if (scenario === "none") return undefined
  const listeners = new Set<(p: { provider: string; status: SignInStatus; error?: string }) => void>()
  const account = (expired: boolean): AccountSummary => ({ provider: "google", name: "Google", domains: ["google.com"], savedAt: "2026-12-06T18:00:00.000Z", expired })
  let saved: AccountSummary | null = scenario === "saved" ? account(false) : scenario === "expired" ? account(true) : null
  let adding: { timer: number; resolve: (r: { status: SignInStatus }) => void } | null = null
  const emit = (status: SignInStatus) => listeners.forEach((l) => l({ provider: "google", status }))
  return {
    list: async () => ({ accounts: saved ? [saved] : [], adding: adding ? "google" : null }),
    add: () =>
      new Promise((resolve) => {
        emit("opening")
        const timer = window.setTimeout(() => {
          adding = null
          const status: SignInStatus = scenario === "no-chrome" ? "no-chrome" : "saved"
          if (status === "saved") saved = { ...account(false), savedAt: new Date().toISOString() }
          emit(status)
          resolve({ status })
        }, 2500)
        adding = { timer, resolve }
      }),
    cancel: async () => {
      if (!adding) return { cancelled: false }
      clearTimeout(adding.timer)
      adding.resolve({ status: "cancelled" })
      adding = null
      emit("cancelled")
      return { cancelled: true }
    },
    remove: async () => {
      saved = null
      emit("removed")
      return { removed: true }
    },
    onProgress: (callback) => {
      listeners.add(callback)
      return () => void listeners.delete(callback)
    },
  }
}
