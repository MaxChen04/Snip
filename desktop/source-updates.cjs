// Update checks for local builds that run a git checkout in place. Compares the
// checkout's HEAD with the newest vX.Y.Z tag on GitHub (or main, for a checkout
// that chose `npm run update -- --main`), and hands the actual update to
// scripts/update.mjs in Terminal so its progress and any errors stay visible.
const { EventEmitter } = require("node:events")
const { execFile } = require("node:child_process")
const fs = require("node:fs/promises")
const path = require("node:path")

const BRANCH = "main"
const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const CHECK_INTERVAL = 60 * 60 * 1000
const DEFAULT_REPOSITORY = "MaxChen04/Snip"
const GITHUB_API_ORIGIN = "https://api.github.com"
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 2
const GITHUB_REMOTE = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i

// "owner/name" from an https or ssh GitHub remote, so forks check their own main.
function repositoryFrom(remote) {
  const match = GITHUB_REMOTE.exec(String(remote || "").trim())
  if (!match) return null
  const [, owner, repo] = match
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null
  return `${owner}/${repo}`
}

/** The newest vX.Y.Z among tag names, or null. */
function newestRelease(names) {
  const parse = name => RELEASE_TAG.exec(name)?.slice(1).map(Number)
  let best = null
  for (const name of names) {
    const v = parse(name)
    if (v && (!best || v[0] - best.v[0] || v[1] - best.v[1] || v[2] - best.v[2]) > 0) best = { name, v }
  }
  return best?.name ?? null
}

/** The channel this checkout follows: "main" after `npm run update -- --main`, otherwise releases. */
async function readChannel(root) {
  try { return JSON.parse(await fs.readFile(path.join(root, ".snip/update.json"), "utf8")).channel === "main" ? "main" : "stable" }
  catch { return "stable" }
}

// Interprets GitHub's compare (HEAD...target) response.
function comparison(data) {
  if (!data || typeof data.status !== "string") throw new Error("GitHub returned an unexpected response.")
  if (data.status === "identical") return { behind: 0, commits: [] }
  if (data.status === "behind") return { behind: 0, ahead: Number(data.behind_by) || 0, commits: [] }
  if (data.status === "diverged") return { behind: data.ahead_by, commits: [], diverged: true }
  const commits = (Array.isArray(data.commits) ? data.commits : []).slice(-5).reverse()
    .map(item => String(item?.commit?.message || "").split("\n")[0].slice(0, 90)).filter(Boolean)
  return { behind: Number(data.ahead_by) || 0, commits, head: data.commits?.at(-1)?.sha }
}

const gitIn = root => (...args) => new Promise((resolve, reject) => {
  // Apps opened from Finder get a minimal PATH; /usr/bin/git is the Command Line Tools shim.
  execFile("git", args, { cwd: root, timeout: 10000, env: { ...process.env, PATH: `${process.env.PATH || ""}:/usr/bin:/opt/homebrew/bin` } },
    (error, stdout) => error ? reject(error) : resolve(stdout.trim()))
})

async function github(url, fetcher) {
  let current = url
  const headers = { accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }
  const deadline = Date.now() + 15000
  for (let hops = 0; ; hops++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error("Could not reach GitHub. Try again later.")
    const response = await fetcher(current, { headers, redirect: "manual", signal: AbortSignal.timeout(remaining) })
    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel()
      const location = response.headers?.get?.("location")
      if (!location || hops >= MAX_REDIRECTS) throw new Error("GitHub returned an unexpected redirect.")
      let next
      try { next = new URL(location, current) } catch { throw new Error("GitHub returned an unexpected redirect.") }
      if (next.origin !== GITHUB_API_ORIGIN || next.protocol !== "https:" || next.username || next.password) {
        throw new Error("GitHub returned an unexpected redirect.")
      }
      current = next.href
      continue
    }
    if (response.status === 404) { await response.body?.cancel(); return null }
    if (!response.ok) { await response.body?.cancel(); throw new Error("Could not reach GitHub. Try again later.") }
    const text = await response.text()
    if (text.length > 2 * 1024 * 1024) throw new Error("GitHub returned an unexpected response.")
    return JSON.parse(text)
  }
}

async function compare(repository, sha, target = BRANCH, fetcher = fetch) {
  const data = await github(`https://api.github.com/repos/${repository}/compare/${sha}...${encodeURIComponent(target)}`, fetcher)
  return data ? comparison(data) : { unknown: true }
}

async function latestRelease(repository, fetcher = fetch) {
  const tags = await github(`https://api.github.com/repos/${repository}/tags?per_page=100`, fetcher)
  return newestRelease(Array.isArray(tags) ? tags.map(tag => String(tag?.name || "")) : [])
}

class SourceUpdates extends EventEmitter {
  constructor({ root, git = gitIn(root), fetcher = fetch, now = Date.now, timers = globalThis }) {
    super()
    Object.assign(this, { root, git, fetcher, now, timers, phase: "idle", error: "", behind: 0, commits: [], head: "", local: "", target: "", summary: "", lastCheck: 0, timer: null, disposed: false })
  }
  change(phase, error = "") { this.phase = phase; this.error = error; this.emit("change") }
  start(delay = 60000) { this.schedule(delay) }
  schedule(ms = CHECK_INTERVAL) {
    this.timers.clearTimeout(this.timer)
    if (this.disposed) return
    this.timer = this.timers.setTimeout(() => void this.check(), ms)
    this.timer.unref?.()
  }
  resume() { if (this.now() - this.lastCheck >= CHECK_INTERVAL) void this.check() }
  async check() {
    if (this.disposed || this.phase === "checking") return
    this.change("checking")
    this.lastCheck = this.now()
    try {
      const channel = await readChannel(this.root)
      const branch = await this.git("rev-parse", "--abbrev-ref", "HEAD")
      // A checkout parked on a release tag is detached; that is fine for releases, not for following main.
      if (branch !== BRANCH && !(channel === "stable" && branch === "HEAD")) { this.change("unsupported", `This checkout is on “${branch}”. In-app updates follow ${BRANCH} and its releases.`); return }
      this.local = await this.git("rev-parse", "HEAD")
      const short = this.local.slice(0, 7)
      const repository = repositoryFrom(await this.git("remote", "get-url", "origin").catch(() => "")) || DEFAULT_REPOSITORY
      const target = channel === "main" ? BRANCH : await latestRelease(repository, this.fetcher)
      if (this.disposed) return
      if (!target) {
        Object.assign(this, { behind: 0, commits: [], head: "", target: "", summary: `There is no release yet. Your checkout is at ${short}; run npm run update -- --main to follow main.` })
        this.change("current")
        return
      }
      const result = await compare(repository, this.local, target, this.fetcher)
      if (this.disposed) return
      if (result.unknown) { this.change("unsupported", "This checkout has commits GitHub doesn’t know about. Push them, then check again."); return }
      if (result.diverged) { this.change("unsupported", `This checkout has local commits and ${target} is not ahead of them. Rebase or push, then update.`); return }
      // Ahead of the newest release (it followed main before releases existed): never offer to go back.
      const summary = channel === "main" ? `Your checkout matches main (${short}).`
        : result.ahead ? `Your checkout (${short}) is newer than the latest release, ${target}. It stays where it is until a newer release; run npm run update -- --main to follow main instead.`
        : `Your checkout is on ${target}, the latest release.`
      Object.assign(this, { behind: result.behind, commits: result.commits, head: result.head || "", target, summary })
      this.change(result.behind > 0 ? "available" : "current")
    } catch (error) {
      if (!this.disposed) this.change("error", error.message || "Could not check for updates.")
    } finally { this.schedule() }
  }
  // Writes a Terminal launcher for the update script. Terminal shows progress;
  // the script asks Snip to quit gracefully, updates, and reopens it.
  async launch({ directory, node, open }) {
    if (this.disposed) return
    const file = path.join(directory, "Update Snip.command")
    const quote = value => `'${String(value).replace(/'/g, `'\\''`)}'`
    const script = [
      "#!/bin/zsh -l",
      `cd ${quote(this.root)} || exit 1`,
      ...(node ? [`export PATH=${quote(path.dirname(node))}:"$PATH"`] : []),
      `${node ? quote(node) : "node"} scripts/update.mjs --relaunch`,
      "echo; read -k1 '?Press any key to close this window.'",
      "",
    ].join("\n")
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    await fs.writeFile(file, script, { mode: 0o700 })
    await fs.chmod(file, 0o700)
    const failure = await open(file)
    if (failure) this.change("error", `Could not open Terminal: ${failure}`)
  }
  dispose() { this.disposed = true; this.timers.clearTimeout(this.timer) }
}

module.exports = { SourceUpdates, repositoryFrom, comparison, compare, newestRelease, CHECK_INTERVAL }
