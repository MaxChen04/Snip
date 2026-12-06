// Saved sign-ins ("accounts", Google only) as Settings and the gallery see them: list, add (the sign-in window in
// capture/src/sign-in-main.ts, run as a child process), cancel and remove. The files themselves stay in `dir`
// (userData/accounts, mode 600); nothing here returns a cookie.
const fs = require("node:fs")
const path = require("node:path")

const PROVIDER_ID = /^[a-z][a-z0-9-]{0,30}$/
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
const STATUSES = new Set(["no-chrome", "waiting", "saved", "cancelled", "timed-out", "failed"])

function accountsDir(userData) {
  return path.join(userData, "accounts")
}

/** The header of one saved sign-in file, never its cookies: refused when it is a link or others can read it. */
function readSummary(file, now) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  } catch {
    return null
  }
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) return null
    const saved = JSON.parse(fs.readFileSync(fd, "utf8"))
    if (!saved || typeof saved.provider !== "string" || !PROVIDER_ID.test(saved.provider) || typeof saved.savedAt !== "string") return null
    const expires = typeof saved.expiresAt === "string" ? Date.parse(saved.expiresAt) : NaN
    const domains = Array.isArray(saved.domains) ? saved.domains.filter(d => typeof d === "string" && DOMAIN.test(d)).slice(0, 10) : []
    return { provider: saved.provider, name: typeof saved.name === "string" ? saved.name.slice(0, 40) : saved.provider, domains, savedAt: saved.savedAt, expired: Number.isFinite(expires) && expires <= now }
  } catch {
    return null
  } finally {
    fs.closeSync(fd)
  }
}

function listAccounts(dir, now = Date.now()) {
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter(name => name.endsWith(".json") && PROVIDER_ID.test(name.slice(0, -5)))
    .sort()
    .flatMap(name => {
      const summary = readSummary(path.join(dir, name), now)
      return summary && summary.provider === name.slice(0, -5) ? [summary] : []
    })
}

/**
 * A sign-in that was killed (force quit, power loss) leaves its Chrome profile, still signed in, in the folder
 * (capture/src/sign-in.ts names them .sign-in-*). The app deletes them when it starts, before any sign-in can run.
 */
function sweepProfiles(dir) {
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return 0
  }
  // Also a half-written save (accounts.ts writes a temp file, then renames it).
  const stale = names.filter(name => name.startsWith(".sign-in-") || (name.startsWith(".") && name.endsWith(".tmp")))
  let removed = 0
  for (const name of stale) {
    // A Chrome still exiting can hold files a moment longer: never let that stop the app from starting.
    try {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 3 })
      removed++
    } catch {}
  }
  return removed
}

/**
 * `spawn(provider)` starts the sign-in child (stdio with an IPC channel) and returns it; `notify(progress)` tells every
 * window that shows accounts. One sign-in runs at a time: asking again while one is open returns the same result.
 */
function accountsBridge({ dir, spawn, notify = () => {} }) {
  let running = null
  const add = provider => {
    if (typeof provider !== "string" || !PROVIDER_ID.test(provider)) return Promise.resolve({ status: "failed", error: "Unknown account type." })
    if (running) return running.result
    let child
    try {
      child = spawn(provider)
    } catch (error) {
      return Promise.resolve({ status: "failed", error: error?.message ?? "Snip couldn’t open the sign-in window." })
    }
    let final = null
    const result = new Promise(resolve => {
      const finish = outcome => {
        if (final) return
        final = outcome
        if (running?.child === child) running = null
        notify({ provider, ...outcome })
        resolve(outcome)
      }
      child.on("message", message => {
        if (!message || message.type !== "snip:sign-in" || !STATUSES.has(message.status)) return
        const outcome = { status: message.status, ...(typeof message.error === "string" ? { error: message.error.slice(0, 300) } : {}) }
        if (message.status === "waiting") notify({ provider, ...outcome })
        else finish(outcome)
      })
      child.on("error", error => finish({ status: "failed", error: error?.message ?? "Snip couldn’t open the sign-in window." }))
      // "close", not "exit": it also waits for the IPC channel, so the child's last message is read first.
      child.on("close", () => finish({ status: "failed", error: "The sign-in window stopped unexpectedly." }))
    })
    running = { provider, child, result }
    notify({ provider, status: "opening" })
    return result
  }
  const cancel = () => {
    if (!running) return { cancelled: false }
    const { child } = running
    try {
      if (!child.connected || !child.send({ type: "snip:cancel" })) child.kill("SIGTERM")
    } catch {
      try { child.kill("SIGTERM") } catch {}
    }
    return { cancelled: true }
  }
  const remove = provider => {
    if (typeof provider !== "string" || !PROVIDER_ID.test(provider)) return { removed: false }
    const file = path.join(dir, `${provider}.json`)
    let removed = true
    try { fs.unlinkSync(file) } catch { removed = false }
    notify({ provider, status: "removed" })
    return { removed }
  }
  return {
    list: () => ({ accounts: listAccounts(dir), adding: running?.provider ?? null }),
    add,
    cancel,
    remove,
    busy: () => !!running,
  }
}

module.exports = { accountsDir, listAccounts, accountsBridge, sweepProfiles }
