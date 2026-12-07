// Saved sign-ins ("accounts", Google only) as Settings and the gallery see them: list, add (the sign-in window in
// capture/src/sign-in-main.ts, run as a child process), the quiet refresh, cancel and remove. The saved copy (mode 600) and
// Snip's Chrome profile for the provider stay in `dir` (userData/accounts, mode 700); nothing here returns a cookie.
const fs = require("node:fs")
const path = require("node:path")

const PROVIDER_ID = /^[a-z][a-z0-9-]{0,30}$/
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
const STATUSES = new Set(["no-chrome", "waiting", "saved", "cancelled", "timed-out", "signed-out", "no-account", "failed"])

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
 * Throwaway profiles from builds that deleted the profile after each sign-in (.sign-in-*) still hold a session, and a killed
 * save leaves a temp file. The app deletes both when it starts. The kept profile (<provider>-profile) is never touched here.
 */
function sweepProfiles(dir) {
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return 0
  }
  // Also a half-written save (accounts.ts writes a temp file, then renames it).
  // And a kept profile with no saved copy beside it: a first sign-in that was killed, which may hold a saved password.
  const orphan = name => name.endsWith("-profile") && PROVIDER_ID.test(name.slice(0, -8)) && !names.includes(`${name.slice(0, -8)}.json`)
  const stale = names.filter(name => name.startsWith(".sign-in-") || (name.startsWith(".") && name.endsWith(".tmp")) || orphan(name))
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
 * `spawn(provider, mode)` starts the sign-in child (stdio with an IPC channel) and returns it: mode is undefined for the
 * sign-in window, "refresh" for the quiet refresh. `notify(progress)` tells every window that shows accounts. One child runs
 * at a time, since both use the same Chrome profile: asking to add while the window is open returns the same result, and
 * adding or removing stops a refresh first.
 */
function accountsBridge({ dir, spawn, notify = () => {} }) {
  let running = null
  // While Remove runs, nothing may start: a refresh would save the copy again, a sign-in would lose its profile underneath it.
  let removing = null
  const stop = () => {
    if (!running) return null
    const { child, result } = running
    try {
      if (!child.connected || !child.send({ type: "snip:cancel" })) child.kill("SIGTERM")
    } catch {
      try { child.kill("SIGTERM") } catch {}
    }
    return result
  }
  const run = (provider, mode, onSignedOut) => {
    const quiet = mode === "refresh"
    let child
    try {
      child = spawn(provider, mode)
    } catch (error) {
      return Promise.resolve({ status: "failed", error: error?.message ?? "Snip couldn’t open the sign-in window." })
    }
    let final = null
    const result = new Promise(resolve => {
      const finish = outcome => {
        if (final) return
        final = outcome
        if (running?.child === child) running = null
        if (quiet && outcome.status === "signed-out") onSignedOut?.()
        // A refresh tells the windows only that a newer copy was saved; it never shows a problem or a waiting state.
        if (!quiet) notify({ provider, ...outcome })
        else if (outcome.status === "saved" || outcome.status === "signed-out") notify({ provider, status: "refreshed" })
        resolve(outcome)
      }
      child.on("message", message => {
        if (!message || message.type !== "snip:sign-in" || !STATUSES.has(message.status)) return
        const outcome = { status: message.status, ...(typeof message.error === "string" ? { error: message.error.slice(0, 300) } : {}) }
        if (message.status === "waiting") { if (!quiet) notify({ provider, ...outcome }) }
        else finish(outcome)
      })
      child.on("error", error => finish({ status: "failed", error: error?.message ?? "Snip couldn’t open the sign-in window." }))
      // "close", not "exit": it also waits for the IPC channel, so the child's last message is read first.
      child.on("close", () => finish({ status: "failed", error: "The sign-in window stopped unexpectedly." }))
    })
    running = { provider, child, result, mode }
    if (!quiet) notify({ provider, status: "opening" })
    return result
  }
  const add = async provider => {
    if (typeof provider !== "string" || !PROVIDER_ID.test(provider)) return { status: "failed", error: "Unknown account type." }
    if (removing) await removing
    if (running && running.mode !== "refresh") return running.result
    if (running) await stop()
    if (running) return running.result
    return run(provider)
  }
  /** The quiet refresh, unless a sign-in or another refresh is running. Resolves null when it did not start. */
  const refresh = (provider, onSignedOut = () => {}) => {
    if (typeof provider !== "string" || !PROVIDER_ID.test(provider) || running || removing) return Promise.resolve(null)
    return run(provider, "refresh", onSignedOut)
  }
  // Per provider: the last refresh this run, and whether it found the session ended (then nothing more until a new sign-in).
  const attempts = new Map()
  /** The quiet refresh once the saved copy, and the last attempt, are `everyMs` old. */
  const refreshIfDue = (provider, everyMs, now = Date.now()) => {
    const account = listAccounts(dir, now).find(a => a.provider === provider)
    const saved = account ? Date.parse(account.savedAt) : NaN
    const last = attempts.get(provider)
    if (!Number.isFinite(saved) || now - saved < everyMs || running) return Promise.resolve(null)
    if (last && (last.savedAt === account.savedAt ? last.signedOut || now - last.at < everyMs : now - last.at < everyMs)) return Promise.resolve(null)
    const attempt = { at: now, savedAt: account.savedAt, signedOut: false }
    attempts.set(provider, attempt)
    return refresh(provider, () => { attempt.signedOut = true })
  }
  const cancel = () => {
    if (!running || running.mode === "refresh") return { cancelled: false }
    stop()
    return { cancelled: true }
  }
  /**
   * Deletes the saved copy and Snip's Chrome profile for the provider, with anything Chrome saved in it, after its Chrome has
   * closed. `removed` only when nothing of it is left: Chrome's helpers can still write as it exits, so the delete is rechecked.
   */
  const remove = provider => {
    if (typeof provider !== "string" || !PROVIDER_ID.test(provider)) return Promise.resolve({ removed: false })
    if (removing) return removing
    removing = removeNow(provider).finally(() => { removing = null })
    return removing
  }
  const removeNow = async provider => {
    const file = path.join(dir, `${provider}.json`)
    const profile = path.join(dir, `${provider}-profile`)
    let left = true
    try {
      while (running) await stop()
      for (let i = 0; i < 10; i++) {
        // The profile first: a leftover then keeps the account row, and its Remove, on screen.
        await fs.promises.rm(profile, { recursive: true, force: true }).catch(() => {})
        if (!fs.existsSync(profile)) await fs.promises.rm(file, { force: true })
        left = fs.existsSync(file) || fs.existsSync(profile)
        if (!left) break
        await new Promise(resolve => setTimeout(resolve, 300))
      }
    } catch {}
    notify({ provider, status: "removed" })
    return left ? { removed: false, error: "Snip couldn’t delete everything. Try again." } : { removed: true }
  }
  return {
    // signedOut: the last refresh found that Google ended this saved session; Settings asks to sign in again.
    list: () => ({
      accounts: listAccounts(dir).map(a => (attempts.get(a.provider)?.signedOut && attempts.get(a.provider).savedAt === a.savedAt ? { ...a, signedOut: true } : a)),
      adding: running && running.mode !== "refresh" ? running.provider : null,
    }),
    add,
    refresh,
    refreshIfDue,
    cancel,
    remove,
    /** Quitting: stops the window or a refresh, whichever runs. */
    stopAll: () => void stop(),
    busy: () => !!running,
  }
}

module.exports = { accountsDir, listAccounts, accountsBridge, sweepProfiles }
