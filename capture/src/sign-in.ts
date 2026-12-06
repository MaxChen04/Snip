// The sign-in window: the user's own Google Chrome, on a profile that Snip owns (in the owner-only accounts folder), at the
// provider's sign-in page. Snip notices the sign-in by itself (a signed-in Google page loads), saves a copy of only the
// provider's cookies and localStorage for captures, and closes the window. The profile is kept: Chrome may offer to save the
// password in it, as Chrome does, and fills it in the next time the window opens for "Sign in again". Snip itself never
// reads, types, stores or logs a password, and never reads Chrome's password store. Removing the account deletes the profile.
//
// The quiet refresh (refreshSignIn) reopens the same profile headless for a few seconds so Google can renew the session, and
// replaces the saved copy only after a confirmed signed-in page.
//
// Chrome is driven over a private pipe (--remote-debugging-pipe), not a debugging port, so no other process on the Mac can
// connect while it runs. While the user signs in Snip only reads cookies and page addresses at the browser level; it attaches
// to the provider's pages once, after the sign-in, to read their localStorage.

import { spawn, type ChildProcess } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Readable, Writable } from "node:stream"
import { onlyProvider, readAccount, saveAccount, signedIn, type Provider, type StorageState } from "./accounts"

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
  /** The accounts folder (see accounts.ts). The provider's Chrome profile lives inside it, so it is owner-only too. */
  dir: string
  /** The user stops waiting (cancels in Snip, quits Snip). */
  signal?: AbortSignal
  /** Called once Chrome shows the sign-in page. */
  onOpen?: () => void
  timeoutMs?: number
  pollMs?: number
  /** After the signed-in page appears, how long the provider gets to finish its redirects and set the rest of its cookies. */
  settleMs?: number
  /** For tests: extra Chrome switches (a host resolver rule that sends the provider's site to a local fake). */
  chromeArgs?: string[]
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const LEGACY_PROFILE_PREFIX = ".sign-in-"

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

/** Snip's own Chrome profile for the provider: kept between sign-ins, so Chrome can refresh the session and fill the sign-in page again. */
export const profileOf = (dir: string, provider: Provider) => join(dir, `${provider.id}-profile`)

/** Opens (or makes) the provider's profile, owner-only, inside the accounts folder. Chrome's own password saving stays on in it. */
function openProfile(dir: string, provider: Provider) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // Throwaway profiles from before profiles were kept still hold a session: they go first.
  for (const name of readdirSync(dir)) if (name.startsWith(LEGACY_PROFILE_PREFIX)) rmSync(join(dir, name), { recursive: true, force: true })
  const profile = profileOf(dir, provider)
  mkdirSync(join(profile, "Default"), { recursive: true, mode: 0o700 })
  chmodSync(profile, 0o700)
  const preferences = join(profile, "Default", "Preferences")
  if (!existsSync(preferences)) writeFileSync(preferences, JSON.stringify({ autofill: { profile_enabled: false, credit_card_enabled: false } }), { mode: 0o600 })
  return profile
}

/** A page Google shows only to a signed-in visitor: on the provider's site, past its sign-in host. */
function confirmedPage(url: string, provider: Provider) {
  try {
    const { protocol, hostname } = new URL(url)
    return protocol === "https:" && hostname !== new URL(provider.signInUrl).hostname && onlyProvider({ cookies: [], origins: [{ origin: `https://${hostname}`, localStorage: [] }] }, provider).origins.length > 0
  } catch {
    return false
  }
}

const onSignInPage = (url: string, provider: Provider) => {
  try {
    return new URL(url).hostname === new URL(provider.signInUrl).hostname
  } catch {
    return false
  }
}

interface Chrome {
  pipe: Pipe
  pages: () => Promise<Target[]>
  gone: () => boolean
}

/** Runs the installed Chrome on the provider's profile at `url` for the length of `run`, then closes it (only this Chrome, on Snip's own profile). */
async function withChrome<T>(chrome: string, profile: string, url: string, extra: string[], run: (c: Chrome) => Promise<T>): Promise<T> {
  let proc: ChildProcess | undefined
  let pipe: Pipe | undefined
  let failed: Error | undefined
  let exited: Promise<void> = Promise.resolve()
  try {
    const args = ["--no-first-run", "--no-default-browser-check", "--disable-sync", `--user-data-dir=${profile}`, "--remote-debugging-pipe", ...extra, url]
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
    const gone = () => failed !== undefined || child.exitCode !== null || child.signalCode !== null || child.pid === undefined || !!pipe?.closed
    const pages = async () => (await pipe!.send<{ targetInfos: Target[] }>("Target.getTargets")).targetInfos.filter((t) => t.type === "page")
    // The first answer means Chrome is up with its window.
    const opened = Date.now() + 30_000
    for (;;) {
      if (gone()) throw new Error(failed ? "Chrome couldn't be started." : "Chrome closed before it opened the sign-in page.")
      if (Date.now() > opened) throw new Error("Chrome didn't open the sign-in page in time.")
      if ((await pages().catch(() => [])).length) break
      await wait(100)
    }
    return await run({ pipe, pages, gone })
  } finally {
    await pipe?.send("Browser.close", {}, undefined, 5_000).catch(() => {})
    await Promise.race([exited, wait(10_000)])
    if (proc && proc.pid !== undefined && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
    await Promise.race([exited, wait(5_000)])
  }
}

/** Saves the provider's cookies and the localStorage of its open pages, once a signed-in page is confirmed. */
async function save(c: Chrome, provider: Provider, dir: string, settleMs: number) {
  await wait(settleMs)
  const cookies = await providerCookies(c.pipe, provider)
  const pages = await c.pages().catch(() => [])
  if (!signedIn(cookies, provider) || !pages.some((p) => confirmedPage(p.url, provider))) return false
  saveAccount(dir, provider, { cookies, origins: await providerStorage(c.pipe, provider, pages) })
  return true
}

export async function signIn({ provider, chrome, dir, signal, onOpen, timeoutMs = 15 * 60_000, pollMs = 1000, settleMs = 3000, chromeArgs = [] }: SignInOptions): Promise<SignInResult> {
  const deadline = Date.now() + timeoutMs
  return withChrome(chrome, openProfile(dir, provider), provider.signInUrl, chromeArgs, async (c) => {
    onOpen?.()
    let windowless = 0
    for (;;) {
      if (signal?.aborted || c.gone()) return "cancelled"
      if (Date.now() > deadline) return "timed-out"
      const pages = await c.pages().catch(() => [])
      // Closing the last window leaves Chrome running on a Mac: that is the user giving up too.
      windowless = pages.length ? 0 : windowless + 1
      if (windowless >= 2) return "cancelled"
      // A cookie alone is not a sign-in: a session Google ended keeps its cookie until Google's page clears it. Only a signed-in page counts.
      if (pages.some((p) => confirmedPage(p.url, provider)) && signedIn(await providerCookies(c.pipe, provider).catch(() => []), provider)) break
      await wait(pollMs)
    }
    return (await save(c, provider, dir, settleMs)) ? "saved" : "cancelled"
  })
}

export type RefreshResult = "saved" | "signed-out" | "no-profile" | "timed-out" | "cancelled"

export interface RefreshOptions {
  provider: Provider
  chrome: string
  dir: string
  signal?: AbortSignal
  timeoutMs?: number
  pollMs?: number
  settleMs?: number
  chromeArgs?: string[]
}

/**
 * The quiet refresh: the provider's profile, headless, on its signed-in page for a few seconds, so Google can rotate the session
 * there, then a new saved copy. The saved copy is replaced only after a confirmed signed-in page; a session Google ended
 * leaves it as it was ("signed-out"), and the next capture asks to sign in again.
 */
export async function refreshSignIn({ provider, chrome, dir, signal, timeoutMs = 45_000, pollMs = 500, settleMs = 3000, chromeArgs = [] }: RefreshOptions): Promise<RefreshResult> {
  const profile = profileOf(dir, provider)
  if (!existsSync(join(profile, "Default")) || !readAccount(dir, provider)) return "no-profile"
  const deadline = Date.now() + timeoutMs
  return withChrome(chrome, openProfile(dir, provider), provider.refreshUrl, ["--headless=new", ...chromeArgs], async (c) => {
    let signInPage = 0
    for (;;) {
      if (signal?.aborted || c.gone()) return "cancelled"
      if (Date.now() > deadline) return "timed-out"
      const pages = await c.pages().catch(() => [])
      if (pages.some((p) => confirmedPage(p.url, provider)) && signedIn(await providerCookies(c.pipe, provider).catch(() => []), provider)) break
      signInPage = pages.some((p) => onSignInPage(p.url, provider)) ? signInPage + 1 : 0
      if (signInPage >= 2) return "signed-out"
      await wait(pollMs)
    }
    return (await save(c, provider, dir, settleMs)) ? "saved" : "signed-out"
  })
}
