const { EventEmitter } = require("node:events")
const fs = require("node:fs/promises")
const path = require("node:path")
const { channelConfig } = require("./channels.cjs")

const REPOSITORY = "MaxChen04/Snip"
const CHECK_INTERVAL = 6 * 60 * 60 * 1000
function parseVersion(version) {
  if (typeof version !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) return null
  const parts = version.split(".").map(Number)
  return parts.every(Number.isSafeInteger) ? parts : null
}
function newer(candidate, current) {
  const a = parseVersion(candidate), b = parseVersion(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i] }
  return false
}

// A newer Snip Dev nightly with a complete, verified Apple Silicon download, or null.
function releaseFrom(data, current) {
  if (!data || data.draft || data.prerelease !== true || typeof data.tag_name !== "string") return null
  const version = data.tag_name.match(/^nightly-v(0\.0\.[1-9]\d*)$/)?.[1]
  if (!version) return null
  if (!newer(version, current)) return null
  const name = `${channelConfig("nightly").name.replaceAll(" ", "-")}-${version}-darwin-arm64.zip`
  const asset = data.assets?.find(item => item.name === name && item.state === "uploaded")
  const expected = `https://github.com/${REPOSITORY}/releases/download/${encodeURIComponent(data.tag_name)}/${name}`
  if (!asset || asset.browser_download_url !== expected || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 3 * 1024 ** 3 || !/^sha256:[a-f0-9]{64}$/.test(asset.digest || "")) {
    throw new Error("This release does not have a complete, verified Apple Silicon download yet. Try again later.")
  }
  return { version, url: expected, size: asset.size, sha256: asset.digest.slice(7) }
}

async function releaseMetadata(endpoint, fetcher) {
  const response = await fetcher(`https://api.github.com/repos/${REPOSITORY}/${endpoint}`, {
    headers: { accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    signal: AbortSignal.timeout(15000), redirect: "error",
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(response.status === 404 ? "No public Snip release is available yet." : "Could not check for updates. Please try again later.")
  }
  const chunks = []; let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 1024 * 1024) throw new Error("The update service returned an unexpected response.")
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

async function latestRelease(fetcher = fetch) {
  // GitHub's latest endpoint intentionally excludes prereleases. Search recent
  // releases without accepting stable builds or unrelated prerelease tags.
  for (let page = 1; page <= 5; page++) {
    const releases = await releaseMetadata(`releases?per_page=20&page=${page}`, fetcher)
    if (!Array.isArray(releases)) throw new Error("The update service returned an unexpected response.")
    const candidates = releases.filter(item => item && !item.draft && item.prerelease === true && /^nightly-v0\.0\.[1-9]\d*$/.test(item.tag_name))
    candidates.sort((a, b) => newer(a.tag_name.slice(9), b.tag_name.slice(9)) ? -1 : newer(b.tag_name.slice(9), a.tag_name.slice(9)) ? 1 : 0)
    if (candidates.length) return candidates[0]
    if (releases.length < 20) break
  }
  throw new Error("No public Snip Dev nightly is available yet.")
}

// Finds newer Snip Dev nightlies. Each one is installed by hand: the person downloads it and replaces the app.
class Updates extends EventEmitter {
  constructor({ version, directory, fetchRelease = () => latestRelease(fetch), now = Date.now, timers = globalThis }) {
    super()
    Object.assign(this, { version, directory, fetchRelease, now, timers, phase: "idle", release: null, error: "", lastCheck: 0, timer: null, disposed: false })
  }
  change(phase, error = "") { this.phase = phase; this.error = error; this.emit("change") }
  async start() {
    try {
      const saved = JSON.parse(await fs.readFile(path.join(this.directory, "state.json"), "utf8"))
      if (Number.isFinite(saved.lastCheck) && saved.lastCheck <= this.now()) this.lastCheck = saved.lastCheck
    } catch {}
    if (!this.disposed) this.schedule(Math.max(60000, CHECK_INTERVAL - (this.now() - this.lastCheck)))
  }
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
      const release = releaseFrom(await this.fetchRelease(), this.version)
      if (this.disposed) return
      this.release = release
      this.change(release ? "available" : "current")
    } catch (error) { if (!this.disposed) this.change("error", error.message || "Could not check for updates.") }
    finally {
      try {
        await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
        await fs.writeFile(path.join(this.directory, "state.json"), JSON.stringify({ lastCheck: this.lastCheck }), { mode: 0o600 })
      } catch {} // A cache write must not prevent checking or running the app.
      this.schedule()
    }
  }
  dispose() {
    this.disposed = true
    this.timers.clearTimeout(this.timer)
  }
}

module.exports = { Updates, parseVersion, newer, releaseFrom, latestRelease, CHECK_INTERVAL, REPOSITORY }
