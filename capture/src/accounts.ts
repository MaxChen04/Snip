// Saved sign-ins ("accounts"): one owner-only file per provider in the app's data folder, holding only that provider's cookies
// and localStorage. Google is the only provider. The file never goes to the Worker, the library, an export or the cloud copy:
// the capture agent reads it from disk for a capture the owner marked "Use my Google account".

import { closeSync, constants, fstatSync, mkdirSync, chmodSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import type { BrowserContext } from "playwright"

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>
type Cookie = StorageState["cookies"][number]

export interface Provider {
  id: string
  name: string
  /** Where the sign-in window opens. */
  signInUrl: string
  /** Sites whose cookies and localStorage are kept, with their subdomains. Pages on them are captured signed in. */
  domains: string[]
  /** Cookies that exist only while signed in. */
  authCookies: string[]
}

export const GOOGLE: Provider = {
  id: "google",
  name: "Google",
  signInUrl: "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmyaccount.google.com%2F",
  domains: ["google.com"],
  authCookies: ["SID", "__Secure-1PSID"],
}

export const PROVIDERS = [GOOGLE]

export interface SavedAccount {
  provider: string
  savedAt: string
  state: StorageState
}

/** What Settings shows: never a cookie, a value or an address. */
export interface AccountSummary {
  provider: string
  name: string
  savedAt: string
  /** Every sign-in cookie has passed its own expiry, so a capture would be signed out. */
  expired: boolean
}

const onSite = (host: string, provider: Provider) => {
  const h = host.toLowerCase().replace(/^\./, "").replace(/\.$/, "")
  return provider.domains.some((d) => h === d || h.endsWith(`.${d}`))
}

/** The provider whose saved sign-in covers this page, if any. */
export function providerFor(url: string): Provider | null {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return null
  }
  return PROVIDERS.find((p) => onSite(host, p)) ?? null
}

/** Only the provider's own cookies and localStorage: anything else the window picked up is dropped. */
export function onlyProvider(state: StorageState, provider: Provider): StorageState {
  return {
    cookies: state.cookies.filter((c) => onSite(c.domain, provider)),
    origins: state.origins.filter((o) => {
      try {
        const u = new URL(o.origin)
        return u.protocol === "https:" || u.protocol === "http:" ? onSite(u.hostname, provider) : false
      } catch {
        return false
      }
    }),
  }
}

/** Whether these cookies hold a live sign-in for the provider: one of its sign-in cookies, on its site, not past its expiry. */
export function signedIn(cookies: Pick<Cookie, "name" | "domain" | "expires">[], provider: Provider, now = Date.now()) {
  return cookies.some((c) => provider.authCookies.includes(c.name) && onSite(c.domain, provider) && (c.expires === -1 || c.expires * 1000 > now))
}

const fileOf = (dir: string, provider: Provider) => join(dir, `${provider.id}.json`)
const byId = (id: string) => PROVIDERS.find((p) => p.id === id) ?? null

function ownerOnlyDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
}

/** Replace the provider's saved sign-in with `state`, filtered to its site. Written whole (temp file, then rename), mode 600. */
export function saveAccount(dir: string, provider: Provider, state: StorageState, now = new Date()): SavedAccount {
  ownerOnlyDir(dir)
  const saved: SavedAccount = { provider: provider.id, savedAt: now.toISOString(), state: onlyProvider(state, provider) }
  const temp = join(dir, `.${provider.id}-${randomBytes(8).toString("hex")}.tmp`)
  try {
    writeFileSync(temp, JSON.stringify(saved), { mode: 0o600, flag: "wx" })
    renameSync(temp, fileOf(dir, provider))
  } finally {
    rmSync(temp, { force: true })
  }
  return saved
}

/**
 * The provider's saved sign-in, or null when there is none. A file that is not a plain file (a link pointing elsewhere), or that
 * others can read, is not used.
 */
export function readAccount(dir: string | undefined, provider: Provider): SavedAccount | null {
  if (!dir) return null
  let fd: number
  try {
    fd = openSync(fileOf(dir, provider), constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch {
    return null
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) return null
    const saved = JSON.parse(readFileSync(fd, "utf8")) as SavedAccount
    if (saved?.provider !== provider.id || !Array.isArray(saved.state?.cookies) || !Array.isArray(saved.state?.origins)) return null
    return { ...saved, state: onlyProvider(saved.state, provider) }
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

export function listAccounts(dir: string | undefined, now = Date.now()): AccountSummary[] {
  if (!dir) return []
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return PROVIDERS.filter((p) => names.includes(`${p.id}.json`)).flatMap((p) => {
    const saved = readAccount(dir, p)
    return saved ? [{ provider: p.id, name: p.name, savedAt: saved.savedAt, expired: !signedIn(saved.state.cookies, p, now) }] : []
  })
}

/** Forget the provider's saved sign-in. Returns whether there was one. */
export function removeAccount(dir: string, id: string): boolean {
  const provider = byId(id)
  if (!provider) return false
  const file = fileOf(dir, provider)
  try {
    rmSync(file)
    return true
  } catch {
    return false
  }
}
