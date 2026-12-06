// The sign-in window: the user's own Google Chrome, opened on an empty profile that Snip owns, at the provider's sign-in page.
// Snip notices the sign-in by itself (the provider's sign-in cookie appears), keeps only the provider's cookies and
// localStorage, closes the window and deletes the profile. Snip never sees, stores or logs a password: the user types it
// into the provider's own page, and only the cookies the provider set afterwards are kept.
//
// Chrome is driven over a private pipe (--remote-debugging-pipe), not a debugging port, so no other process on the Mac can
// connect while the window is open. While the user signs in Snip only reads cookies at the browser level; it attaches to the
// provider's pages once, after the sign-in, to read their localStorage.

import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Readable, Writable } from "node:stream"
import { onlyProvider, saveAccount, signedIn, type Provider, type StorageState } from "./accounts"

/** The installed Google Chrome, or null. Never Snip's own capture browser: the provider sees the browser people use. */
export function findChrome(platform: NodeJS.Platform = process.platform, exists = existsSync, home = homedir()): string | null {
  const candidates =
    platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")]
      : platform === "linux"
        ? ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"]
        : []
  return candidates.find((file) => exists(file)) ?? null
}

export type SignInResult = "saved" | "cancelled" | "timed-out"

export interface SignInOptions {
  provider: Provider
  /** Chrome's executable (see findChrome). */
  chrome: string
  /** The accounts folder (see accounts.ts). The throwaway profile is made inside it, so it is owner-only too. */
  dir: string
  /** The user stops waiting (cancels in Snip, quits Snip). */
  signal?: AbortSignal
  /** Called once Chrome shows the sign-in page. */
  onOpen?: () => void
  timeoutMs?: number
  pollMs?: number
  /** After the sign-in cookie appears, how long the provider gets to finish its redirects and set the rest of its cookies. */
  settleMs?: number
  /** For tests: extra Chrome switches (a host resolver rule that sends the provider's site to a local fake). */
  chromeArgs?: string[]
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const PROFILE_PREFIX = ".sign-in-"

/** Chrome DevTools Protocol over the pipe Chrome opens on fds 3 (commands in) and 4 (replies out), NUL-separated JSON. */
class Pipe {
  private next = 0
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private buffer = ""
  closed = false
  constructor(private out: Writable, input: Readable) {
    input.setEncoding("utf8")
    input.on("data", (chunk: string) => {
      this.buffer += chunk
      let end: number
      while ((end = this.buffer.indexOf("\0")) >= 0) {
        const raw = this.buffer.slice(0, end)
        this.buffer = this.buffer.slice(end + 1)
        let message: { id?: number; result?: unknown; error?: { message?: string } }
        try {
          message = JSON.parse(raw)
        } catch {
          continue
        }
        const call = message.id === undefined ? undefined : this.pending.get(message.id)
        if (!call) continue
        this.pending.delete(message.id!)
        if (message.error) call.reject(new Error(message.error.message ?? "Chrome refused a command."))
        else call.resolve(message.result)
      }
    })
    const close = () => {
      this.closed = true
      for (const call of this.pending.values()) call.reject(new Error("Chrome closed."))
      this.pending.clear()
    }
    input.on("close", close)
    input.on("error", close)
    out.on("error", close)
  }
  /** A Chrome that stops answering (hung, or held by a dialog) fails the call after `timeoutMs`, so a wait never outlives it. */
  send<T = any>(method: string, params: object = {}, sessionId?: string, timeoutMs = 10_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Chrome closed."))
    const id = ++this.next
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error("Chrome stopped answering."))
      }, timeoutMs)
      const settle = <A,>(f: (a: A) => void) => (a: A) => {
        clearTimeout(timer)
        f(a)
      }
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) })
      this.out.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0")
    })
  }
}

type CdpCookie = { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; session: boolean; sameSite?: "Strict" | "Lax" | "None" }
type Target = { targetId: string; type: string; url: string }

/** The provider's cookies only, in the storage-state shape the capture browser loads. Other sites' cookies are dropped here. */
async function providerCookies(pipe: Pipe, provider: Provider): Promise<StorageState["cookies"]> {
  const { cookies } = await pipe.send<{ cookies: CdpCookie[] }>("Storage.getCookies")
  const shaped = cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.session ? -1 : c.expires, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite ?? ("Lax" as const) }))
  return onlyProvider({ cookies: shaped, origins: [] }, provider).cookies
}

/** localStorage of the provider's open pages, read through DevTools' storage view rather than by running script in the page. */
async function providerStorage(pipe: Pipe, provider: Provider, pages: Target[]): Promise<StorageState["origins"]> {
  const origins = new Map<string, { name: string; value: string }[]>()
  for (const page of pages) {
    let origin: string
    try {
      origin = new URL(page.url).origin
    } catch {
      continue
    }
    if (origins.has(origin) || !onlyProvider({ cookies: [], origins: [{ origin, localStorage: [] }] }, provider).origins.length) continue
    try {
      const { sessionId } = await pipe.send<{ sessionId: string }>("Target.attachToTarget", { targetId: page.targetId, flatten: true })
      await pipe.send("DOMStorage.enable", {}, sessionId)
      const { entries } = await pipe.send<{ entries: [string, string][] }>("DOMStorage.getDOMStorageItems", { storageId: { securityOrigin: origin, isLocalStorage: true } }, sessionId)
      origins.set(origin, entries.map(([name, value]) => ({ name, value })))
    } catch {
      // A page that went away or refused: its storage is left out; the cookies are the sign-in.
    }
  }
  return [...origins].filter(([, items]) => items.length).map(([origin, localStorage]) => ({ origin, localStorage }))
}

/** A profile that can't keep a password or turn on sync, whatever the user clicks in it. */
function makeProfile(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // A profile left by a sign-in that was killed (power loss, force quit) still holds that session: it goes first.
  for (const name of readdirSync(dir)) if (name.startsWith(PROFILE_PREFIX)) rmSync(join(dir, name), { recursive: true, force: true })
  const profile = mkdtempSync(join(dir, PROFILE_PREFIX))
  mkdirSync(join(profile, "Default"), { mode: 0o700 })
  const preferences = { credentials_enable_service: false, profile: { password_manager_enabled: false }, autofill: { profile_enabled: false, credit_card_enabled: false } }
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify(preferences), { mode: 0o600 })
  return profile
}

export async function signIn({ provider, chrome, dir, signal, onOpen, timeoutMs = 15 * 60_000, pollMs = 1000, settleMs = 3000, chromeArgs = [] }: SignInOptions): Promise<SignInResult> {
  const deadline = Date.now() + timeoutMs
  let profile: string | undefined
  let proc: ChildProcess | undefined
  let pipe: Pipe | undefined
  let failed: Error | undefined
  const gone = () => !proc || failed !== undefined || proc.exitCode !== null || proc.signalCode !== null || proc.pid === undefined || !!pipe?.closed
  let exited: Promise<void> = Promise.resolve()
  try {
    profile = makeProfile(dir)
    const args = ["--no-first-run", "--no-default-browser-check", "--disable-sync", `--user-data-dir=${profile}`, "--remote-debugging-pipe", ...chromeArgs, provider.signInUrl]
    proc = spawn(chrome, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] })
    const child = proc
    exited = new Promise<void>((resolve) => {
      child.once("exit", () => resolve())
      child.once("error", (error) => {
        failed = error
        resolve()
      })
    })
    pipe = new Pipe(proc.stdio[3] as Writable, proc.stdio[4] as Readable)
    const pages = async () => (await pipe!.send<{ targetInfos: Target[] }>("Target.getTargets")).targetInfos.filter((t) => t.type === "page")
    // The first answer means Chrome is up with its window.
    const opened = Date.now() + 30_000
    for (;;) {
      if (gone()) throw new Error(failed ? "Chrome couldn't be started." : "Chrome closed before it opened the sign-in page.")
      if (Date.now() > opened) throw new Error("Chrome didn't open the sign-in page in time.")
      if ((await pages().catch(() => [])).length) break
      await wait(100)
    }
    onOpen?.()
    let windowless = 0
    for (;;) {
      if (signal?.aborted || gone()) return "cancelled"
      if (Date.now() > deadline) return "timed-out"
      // Closing the last window leaves Chrome running on a Mac: that is the user giving up too.
      windowless = (await pages().catch(() => [])).length ? 0 : windowless + 1
      if (windowless >= 2) return "cancelled"
      if (signedIn(await providerCookies(pipe, provider).catch(() => []), provider)) break
      await wait(pollMs)
    }
    await wait(settleMs)
    const cookies = await providerCookies(pipe, provider)
    if (!signedIn(cookies, provider)) return "cancelled"
    saveAccount(dir, provider, { cookies, origins: await providerStorage(pipe, provider, await pages().catch(() => [])) })
    return "saved"
  } finally {
    await pipe?.send("Browser.close", {}, undefined, 5_000).catch(() => {})
    await Promise.race([exited, wait(10_000)])
    // Only this Chrome process, which runs on Snip's own profile, never the user's everyday Chrome.
    if (proc && proc.pid !== undefined && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
    await Promise.race([exited, wait(5_000)])
    // Chrome's helpers can still be writing as it exits; the profile goes whatever happens.
    for (let i = 0; profile && i < 10; i++) {
      try {
        rmSync(profile, { recursive: true, force: true })
        if (!existsSync(profile)) break
      } catch {}
      await wait(300)
    }
  }
}
