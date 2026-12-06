// The sign-in window: the user's own Google Chrome, opened on an empty profile that Snip owns, at the provider's sign-in page.
// Snip notices the sign-in by itself (the provider's sign-in cookie appears), keeps only the provider's cookies and
// localStorage, closes the window and deletes the profile. Snip never sees, stores or logs a password: the user types it
// into the provider's own page, and only the cookies the provider set afterwards are kept.

import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, type Browser } from "playwright"
import { saveAccount, signedIn, type Provider } from "./accounts"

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
  /** The accounts folder (see accounts.ts). */
  dir: string
  /** The user stops waiting (closes Snip's sheet, quits Snip). */
  signal?: AbortSignal
  /** Called once Chrome shows the sign-in page. */
  onOpen?: () => void
  timeoutMs?: number
  pollMs?: number
  /** After the sign-in cookie appears, how long the provider gets to finish its redirects and set the rest of its cookies. */
  settleMs?: number
  /** For tests: extra Chrome switches (a host resolver rule that sends the provider's site to a local fake). */
  chromeArgs?: string[]
  /** Where the throwaway profile is made. */
  profileParent?: string
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Chrome picks a free debugging port and writes it to DevToolsActivePort in the profile; nothing else listens on a fixed port. */
async function debuggingPort(profile: string, chrome: ChildProcess, deadline: number) {
  const file = join(profile, "DevToolsActivePort")
  while (Date.now() < deadline) {
    if (chrome.exitCode !== null || chrome.signalCode !== null) throw new Error("Chrome closed before it opened the sign-in page.")
    try {
      const port = Number(readFileSync(file, "utf8").split("\n")[0])
      if (Number.isInteger(port) && port > 0) return port
    } catch {}
    await wait(100)
  }
  throw new Error("Chrome didn't open the sign-in page in time.")
}

export async function signIn({ provider, chrome, dir, signal, onOpen, timeoutMs = 15 * 60_000, pollMs = 1000, settleMs = 3000, chromeArgs = [], profileParent = tmpdir() }: SignInOptions): Promise<SignInResult> {
  // mkdtemp makes the folder owner-only (700).
  const profile = mkdtempSync(join(profileParent, "snip-sign-in-"))
  const deadline = Date.now() + timeoutMs
  let browser: Browser | undefined
  const proc = spawn(chrome, ["--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, "--remote-debugging-port=0", ...chromeArgs, provider.signInUrl], { stdio: "ignore" })
  const exited = new Promise<void>((resolve) => {
    if (proc.exitCode !== null) resolve()
    proc.once("exit", () => resolve())
    proc.once("error", () => resolve())
  })
  const gone = () => proc.exitCode !== null || proc.signalCode !== null || proc.pid === undefined
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${await debuggingPort(profile, proc, Math.min(deadline, Date.now() + 30_000))}`)
    const context = browser.contexts()[0]
    if (!context) throw new Error("Chrome opened without a window.")
    onOpen?.()
    let windowless = 0
    for (;;) {
      if (signal?.aborted || gone() || !browser.isConnected()) return "cancelled"
      if (Date.now() > deadline) return "timed-out"
      // Closing the last window leaves Chrome running on a Mac: that is the user giving up too.
      windowless = context.pages().length ? 0 : windowless + 1
      if (windowless >= 2) return "cancelled"
      if (signedIn(await context.cookies(), provider)) break
      await wait(pollMs)
    }
    await wait(settleMs)
    const state = await context.storageState()
    if (!signedIn(state.cookies, provider)) return "cancelled"
    saveAccount(dir, provider, state)
    return "saved"
  } finally {
    if (browser?.isConnected()) {
      const cdp = await browser.newBrowserCDPSession().catch(() => null)
      await cdp?.send("Browser.close").catch(() => {})
    }
    await Promise.race([exited, wait(10_000)])
    // Only this Chrome process, which runs on Snip's own profile, never the user's everyday Chrome.
    if (!gone()) proc.kill("SIGKILL")
    await Promise.race([exited, wait(5_000)])
    await browser?.close().catch(() => {})
    // Chrome's helpers can still be writing as it exits; the profile goes whatever happens.
    for (let i = 0; i < 10; i++) {
      try {
        rmSync(profile, { recursive: true, force: true })
        if (!existsSync(profile)) break
      } catch {}
      await wait(300)
    }
  }
}
