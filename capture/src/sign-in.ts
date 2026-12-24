// The sign-in window: the user's own Google Chrome, on a profile that Snip owns (in the owner-only accounts folder), at the
// provider's sign-in page. Snip notices the sign-in by itself (a signed-in Google page loads), saves a copy of only the
// provider's cookies and localStorage for captures, and closes the window. The profile is kept: Chrome may offer to save the
// password in it, as Chrome does, and fills it in the next time the window opens for "Sign in again". Snip itself never
// reads, types, stores or logs a password, and never reads Chrome's password store. Removing the account deletes the profile.
//
// The quiet refresh (refreshSignIn) replays the saved copy in Snip's capture browser on a signed-in Google page, and replaces
// the copy only when that page loads signed in. It never opens the profile.
//
// Chrome is driven over a private pipe (--remote-debugging-pipe), not a debugging port, so no other process on the Mac can
// connect while it runs. While the user signs in Snip only reads cookies and page addresses at the browser level; it attaches
// to the provider's pages once, after the sign-in, to read their localStorage.

import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Readable, Writable } from "node:stream"
import { onlyProvider, readAccount, saveAccount, signedIn, type Provider, type StorageState } from "./accounts"
import { CHROMIUM_ARGS } from "./browser"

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

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    signal?.addEventListener("abort", done, { once: true })
  })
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
async function providerStorage(pipe: Pipe, provider: Provider, pages: Target[], shouldStop?: () => boolean): Promise<StorageState["origins"]> {
  const origins = new Map<string, { name: string; value: string }[]>()
  for (const page of pages) {
    if (shouldStop?.()) break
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

/** Snip's own Chrome profile for the provider: kept between sign-ins, so Chrome can fill the sign-in page again. */
export const profileOf = (dir: string, provider: Provider) => join(dir, `${provider.id}-profile`)

const SINGLETON = ["SingletonLock", "SingletonSocket", "SingletonCookie"]

/** Whether `pid` is a Chrome running on exactly this profile (Snip's own, left by a Snip that was force-quit). */
function runsProfile(pid: number, profile: string) {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  let command = ""
  try {
    // -ww: without a terminal, macOS ps cuts the line at about 80 columns, before the profile switch.
    command = execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trimEnd()
  } catch {}
  const arg = `--user-data-dir=${profile}`
  const at = command.indexOf(arg)
  return at > 0 && command[at - 1] === " " && (at + arg.length === command.length || command[at + arg.length] === " ")
}

/**
 * Chrome's lock on the profile ("<host>-<pid>"). A Chrome still running on this profile is Snip's own, left by a Snip that was
 * force-quit: it is stopped, so the window doesn't open inside it. Any other lock (its Chrome was killed, its pid now belongs to
 * another program, the Mac's name changed) is stale and would stop the window from opening: it is cleared.
 */
async function releaseProfile(profile: string) {
  let target: string
  try {
    target = readlinkSync(join(profile, "SingletonLock"))
  } catch {
    return
  }
  const pid = Number(/-(\d+)$/.exec(target)?.[1] ?? 0)
  if (pid > 0 && runsProfile(pid, profile)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {}
    for (let i = 0; i < 20; i++) {
      try {
        process.kill(pid, 0)
      } catch {
        break
      }
      await wait(100)
    }
  }
  for (const name of SINGLETON) rmSync(join(profile, name), { force: true })
}

/** Opens (or makes) the provider's profile, owner-only, inside the accounts folder. Chrome's own password saving stays on in it. */
async function openProfile(dir: string, provider: Provider) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // Throwaway profiles from before profiles were kept still hold a session: they go first.
  for (const name of readdirSync(dir)) if (name.startsWith(LEGACY_PROFILE_PREFIX)) rmSync(join(dir, name), { recursive: true, force: true })
  const profile = profileOf(dir, provider)
  mkdirSync(join(profile, "Default"), { recursive: true, mode: 0o700 })
  chmodSync(profile, 0o700)
  await releaseProfile(profile)
  const file = join(profile, "Default", "Preferences")
  let preferences: Record<string, any> = {}
  try {
    preferences = JSON.parse(readFileSync(file, "utf8"))
  } catch {}
  // Web sign-in and Chrome's password saving work; Chrome itself can't be signed in (no long-lived browser token in the
  // profile), addresses and cards aren't kept, and old tabs never reopen.
  preferences.signin = { ...preferences.signin, allowed: false, allowed_on_next_startup: false }
  preferences.autofill = { ...preferences.autofill, profile_enabled: false, credit_card_enabled: false }
  preferences.session = { ...preferences.session, restore_on_startup: 5 }
  writeFileSync(file, JSON.stringify(preferences), { mode: 0o600 })
  chmodSync(file, 0o600)
  return profile
}

/** Deletes the profile once its Chrome has gone, rechecking: Chrome's helpers can still write as it exits. */
export async function deleteProfile(dir: string, provider: Provider) {
  const profile = profileOf(dir, provider)
  for (let i = 0; i < 10 && existsSync(profile); i++) {
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {}
    if (existsSync(profile)) await wait(300)
  }
  return !existsSync(profile)
}

/**
 * The page Google shows only to a signed-in visitor (myaccount.google.com, where the sign-in continues to); a dead session is
 * sent from it to the sign-in page. Any other Google page (Help, Privacy) opens signed out too, so it proves nothing.
 */
function onRefreshPage(url: string, provider: Provider) {
  try {
    const page = new URL(url)
    // Google's landing page for signed-out visitors lives on the same host.
    return page.protocol === "https:" && page.hostname === new URL(provider.refreshUrl).hostname && !/^\/intro(\/|$)/.test(page.pathname)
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

type SignInStop = Exclude<SignInResult, "saved">
type SignInCandidate =
  | { kind: "ready"; state: StorageState }
  | { kind: "retry" }
  | { kind: "stop"; result: SignInStop }

/** Collects the provider's settled cookies and open-page localStorage without persisting them. */
async function collectSignIn(c: Chrome, provider: Provider, settleMs: number, signal: AbortSignal | undefined, stop: () => SignInStop | null): Promise<SignInCandidate> {
  await wait(settleMs, signal)
  const afterSettle = stop()
  if (afterSettle) return { kind: "stop", result: afterSettle }
  let cookies: StorageState["cookies"]
  try {
    cookies = await providerCookies(c.pipe, provider)
  } catch (error) {
    if (signal?.aborted || c.gone()) return { kind: "stop", result: "cancelled" }
    throw error
  }
  const pages = await c.pages().catch(() => [])
  const afterCheck = stop()
  if (afterCheck) return { kind: "stop", result: afterCheck }
  if (!signedIn(cookies, provider) || !pages.some((p) => onRefreshPage(p.url, provider))) return { kind: "retry" }
  const origins = await providerStorage(c.pipe, provider, pages, () => stop() !== null)
  return { kind: "ready", state: { cookies, origins } }
}

export async function signIn(options: SignInOptions): Promise<SignInResult> {
  let result: SignInResult | undefined
  try {
    result = await openWindow(options)
    return result
  } finally {
    // A first sign-in that didn't finish (or failed): Chrome may already have saved the password (it offers when the form is
    // sent, before any 2-step check), and the account menu has no account to Remove. The profile goes with it.
    if (result !== "saved" && !existsSync(join(options.dir, `${options.provider.id}.json`))) await deleteProfile(options.dir, options.provider)
  }
}

async function openWindow({ provider, chrome, dir, signal, onOpen, timeoutMs = 15 * 60_000, pollMs = 1000, settleMs = 3000, chromeArgs = [] }: SignInOptions): Promise<SignInResult> {
  const deadline = Date.now() + timeoutMs
  return withChrome(chrome, await openProfile(dir, provider), provider.signInUrl, chromeArgs, async (c) => {
    const stop = (): SignInStop | null => (signal?.aborted || c.gone() ? "cancelled" : Date.now() > deadline ? "timed-out" : null)
    onOpen?.()
    let windowless = 0
    for (;;) {
      const beforePoll = stop()
      if (beforePoll) return beforePoll
      const pages = await c.pages().catch(() => [])
      // Closing the last window leaves Chrome running on a Mac: that is the user giving up too.
      windowless = pages.length ? 0 : windowless + 1
      if (windowless >= 2) return "cancelled"
      // A cookie alone is not a sign-in: a session Google ended keeps its cookie until Google's page clears it. Only a signed-in page counts.
      if (pages.some((p) => onRefreshPage(p.url, provider)) && signedIn(await providerCookies(c.pipe, provider).catch(() => []), provider)) {
        const beforeCollect = stop()
        if (beforeCollect) return beforeCollect
        const candidate = await collectSignIn(c, provider, settleMs, signal, stop)
        if (candidate.kind === "stop") return candidate.result
        if (candidate.kind === "ready") {
          // Commit synchronously after the final check so cancellation or expiry during collection never saves.
          const beforeSave = stop()
          if (beforeSave) return beforeSave
          if (signedIn(candidate.state.cookies, provider)) {
            saveAccount(dir, provider, candidate.state)
            return "saved"
          }
        }
      }
      await wait(pollMs, signal)
    }
  })
}

export type RefreshResult = "saved" | "signed-out" | "no-account" | "cancelled"

export interface RefreshOptions {
  provider: Provider
  dir: string
  signal?: AbortSignal
  timeoutMs?: number
  /** For tests: extra switches for the capture browser (a host resolver rule that sends the provider's site to a local fake). */
  chromeArgs?: string[]
}

/**
 * The quiet refresh: the saved copy, replayed in Snip's own capture browser on a page only a signed-in visitor sees, so Google
 * can renew it the way a capture would, then saved back. Saved back only when that page loads signed in; a session Google ended
 * leaves the copy as it was ("signed-out"), and the next capture asks to sign in again.
 *
 * It never opens Snip's Chrome profile: Chrome on a Mac protects a profile's cookies and saved passwords with its Keychain key,
 * and a hidden Chrome run on that profile could read or write them with another key. The profile is opened only by the visible
 * sign-in window.
 */
export async function refreshSignIn({ provider, dir, signal, timeoutMs = 45_000, chromeArgs = [] }: RefreshOptions): Promise<RefreshResult> {
  const saved = readAccount(dir, provider)
  if (!saved) return "no-account"
  if (signal?.aborted) return "cancelled"
  const { chromium } = await import("playwright")
  if (signal?.aborted) return "cancelled"
  const browser = await chromium.launch({ headless: true, args: [...CHROMIUM_ARGS, ...chromeArgs], executablePath: process.env.CHROMIUM_PATH || undefined, handleSIGINT: false, handleSIGTERM: false })
  const abort = () => void browser.close().catch(() => {})
  signal?.addEventListener("abort", abort, { once: true })
  try {
    if (signal?.aborted) return "cancelled"
    const context = await browser.newContext({ storageState: saved.state, locale: "en-US", serviceWorkers: "block" })
    const page = await context.newPage()
    await page.goto(provider.refreshUrl, { waitUntil: "load", timeout: timeoutMs })
    await page.waitForTimeout(1500)
    if (signal?.aborted) return "cancelled"
    const state = await context.storageState()
    const url = page.url()
    if (signal?.aborted) return "cancelled"
    if (!onRefreshPage(url, provider) || !signedIn(onlyProvider(state, provider).cookies, provider)) return "signed-out"
    saveAccount(dir, provider, state)
    return "saved"
  } catch (error) {
    if (signal?.aborted) return "cancelled"
    throw error
  } finally {
    signal?.removeEventListener("abort", abort)
    await browser.close().catch(() => {})
  }
}
