// Reads the engine's cloud.json and derives the app-level mode. Electron never
// writes this file: the provisioning engine owns it (see proposals/cloud-contracts.md §2).
const fs = require("node:fs")
const path = require("node:path")

const MODES = new Set(["local", "enabling", "cloud"])
const STEP_STATES = new Set(["done", "failed", "skipped", "running", "waiting", "pending"])
const MAX_BYTES = 512 * 1024

function cloudPaths(dataRoot) {
  const snip = path.join(dataRoot, ".snip")
  return {
    dir: snip,
    state: path.join(snip, "cloud.json"),
    lock: path.join(snip, "cloud.lock"),
    secrets: path.join(snip, "cloud-secrets.bin"),
  }
}

function isObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function text(value, limit = 500) {
  return typeof value === "string" && value.length <= limit ? value : null
}

function count(value) {
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

function normalizeCloud(raw) {
  if (!isObject(raw)) return null
  const url = text(raw.url, 2048)
  if (!url) return null
  return {
    url,
    accountId: text(raw.accountId, 128),
    workerName: text(raw.workerName, 64) ?? "snip",
    d1: isObject(raw.d1) ? head(raw.d1) : null,
    kv: isObject(raw.kv) ? head(raw.kv) : null,
    bucket: text(raw.bucket, 128),
    ownerId: text(raw.ownerId, 128),
    detachedAt: text(raw.detachedAt, 40),
    adoptedAt: text(raw.adoptedAt, 40),
    adoptedFrom: text(raw.adoptedFrom, 40),
    adoptedLibrary: isObject(raw.adoptedLibrary) ? { refs: count(raw.adoptedLibrary.refs), pages: count(raw.adoptedLibrary.pages), collections: count(raw.adoptedLibrary.collections) } : null,
    lastDeployedAt: text(raw.lastDeployedAt, 40),
    lastVerifiedAt: text(raw.lastVerifiedAt, 40),
    workerVersion: text(raw.workerVersion, 40),
  }
}

function head(raw) {
  const out = {}
  if (typeof raw.name === "string") out.name = raw.name.slice(0, 128)
  if (typeof raw.id === "string") out.id = raw.id.slice(0, 128)
  return out
}

/**
 * `kind: "live"` means this Mac's library itself: nothing was copied, so there is
 * nothing to restore and detach is the way back. `kind: "backup"` only exists after a
 * `pull` replaced a real local library, and that one can be switched back to.
 * `export` is setup's portable dump: delete-only, never restorable (contracts §1.11).
 */
function normalizeSnapshot(raw) {
  if (!isObject(raw)) return null
  const takenAt = text(raw.takenAt, 40)
  const at = takenAt ? Date.parse(takenAt) : NaN
  const kind = raw.kind === "backup" ? "backup" : raw.kind === "live" ? "live" : raw.keptLocal === true ? "live" : null
  const exported = isObject(raw.export) ? raw.export : null
  return {
    kind,
    path: kind === "backup" ? text(raw.path, 1024) : null,
    takenAt: Number.isFinite(at) ? takenAt : null,
    refs: count(raw.refs),
    files: count(raw.files),
    bytes: count(raw.bytes),
    keptLocal: kind === "live",
    export: exported
      ? { path: text(exported.path, 1024), takenAt: text(exported.takenAt, 40), refs: count(exported.refs), files: count(exported.files), bytes: count(exported.bytes) }
      : null,
  }
}

function normalizeMove(raw) {
  if (!isObject(raw)) return null
  return {
    status: ["completed", "empty", "skipped"].includes(raw.status) ? raw.status : null,
    reason: text(raw.reason, 64),
    at: text(raw.at, 40),
  }
}

function normalizeStep(raw) {
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id) return null
  return {
    id: raw.id.slice(0, 64),
    status: STEP_STATES.has(raw.status) ? raw.status : "pending",
    at: text(raw.at, 40),
    detail: text(raw.detail, 500),
  }
}

function normalizeError(raw) {
  if (!isObject(raw)) return null
  const message = text(raw.message, 1000)
  if (!message) return null
  return {
    step: text(raw.step, 64),
    code: text(raw.code, 64),
    message,
    hint: text(raw.hint, 1000),
    at: text(raw.at, 40),
  }
}

// Unknown fields survive so a newer engine can add data without this build dropping it.
function normalizeCloudState(raw) {
  if (!isObject(raw)) return null
  const mode = MODES.has(raw.mode) ? raw.mode : "local"
  const steps = Array.isArray(raw.steps) ? raw.steps.map(normalizeStep).filter(Boolean).slice(0, 64) : []
  return {
    ...raw,
    version: Number.isFinite(raw.version) ? raw.version : 1,
    mode,
    library: isObject(raw.library) && typeof raw.library.id === "string" ? { id: raw.library.id.slice(0, 64) } : raw.library ?? null,
    cloud: normalizeCloud(raw.cloud),
    snapshot: normalizeSnapshot(raw.snapshot),
    transfer: isObject(raw.transfer) ? raw.transfer : null,
    move: normalizeMove(raw.move),
    steps,
    error: normalizeError(raw.error),
  }
}

/** The cloud.json for a library, or null when the library has never enabled cloud. */
function readCloudState(dataRoot) {
  const file = cloudPaths(dataRoot).state
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.size > MAX_BYTES) return null
  try {
    return normalizeCloudState(JSON.parse(fs.readFileSync(file, "utf8")))
  } catch {
    return null
  }
}

/**
 * The record and the mode it puts this library in. "local" means there is no
 * cloud.json; a file that is damaged, or written as a version the engine refuses
 * (provision/state.cjs), is "unreadable" and never silently a local library.
 */
function readCloud(dataRoot) {
  const state = readCloudState(dataRoot)
  if (state?.version === 1) return { mode: state.mode, state }
  return { mode: state || fs.existsSync(cloudPaths(dataRoot).state) ? "unreadable" : "local", state: null }
}

const cloudModeFor = dataRoot => readCloud(dataRoot).mode

/** The services a mode runs: the local Worker serves only a library that is on this Mac. */
function modeServices(mode) {
  return mode === "unreadable" ? [] : mode === "cloud" ? ["capture"] : ["web", "capture"]
}

/** The model service runs beside the local Worker only; a cloud Worker could never reach it. */
function runsModels(mode) {
  return modeServices(mode).includes("web")
}

/** "local" for a fresh library. A stale lock never changes mode. */
function cloudMode(state) {
  return state && MODES.has(state.mode) ? state.mode : "local"
}

/** True when the app should open the cloud URL instead of the local Worker. */
function usesCloud(state) {
  return cloudMode(state) === "cloud" && typeof state?.cloud?.url === "string"
}

/**
 * What it takes to make the services and the window match `mode`. `applied` is the
 * kind of library they were last set up for. A running capture agent keeps the
 * destination it started with, and the local Worker has no place beside a cloud library.
 */
function modePlan({ mode, applied, webRunning }) {
  const kind = mode === "cloud" || mode === "unreadable" ? mode : "local"
  const moved = kind !== applied
  return {
    kind,
    stopCapture: moved,
    stopWeb: kind !== "local" && webRunning,
    recreateWindow: moved,
    start: modeServices(mode),
  }
}

// The capture agent keeps one file per destination. Snip rewrites neither mid-capture:
// the engine writes `.env.cloud` during `finish`, and Snip copies `.env` to `.env.local`
// the first time the app enables cloud. `SNIP_CAPTURE_ENV_FILE` picks between them.
function captureEnvFiles(dataRoot, captureRoot) {
  const base = captureRoot ?? path.join(dataRoot, "capture")
  return { default: path.join(base, ".env"), local: path.join(base, ".env.local"), cloud: path.join(base, ".env.cloud") }
}

/**
 * The env file the capture child should load.
 * Cloud mode prefers `.env.cloud`; local mode prefers `.env.local` so a snapshot
 * keeps its original capture settings. Missing files fall back to `.env`.
 */
function selectCaptureEnvFile({ dataRoot, captureRoot, mode, exists = fs.existsSync }) {
  const files = captureEnvFiles(dataRoot, captureRoot)
  const preferred = mode === "cloud" ? files.cloud : files.local
  if (exists(preferred)) return { path: preferred, name: path.basename(preferred), fallback: false }
  return { path: files.default, name: path.basename(files.default), fallback: !exists(files.default) }
}

/**
 * Where the local server and capture agent must point: the port this app serves on. A library's files name the port
 * it was set up on (SNIP_DESKTOP_PORT, a copied library), so they never decide it. A cloud agent keeps `.env.cloud`.
 */
function portOverrides({ port, mode }) {
  if (mode === "cloud") return { web: {}, capture: {} }
  const origin = `http://localhost:${port}`
  return { web: { SNIP_PUBLIC_URL: origin }, capture: { SNIP_URL: origin } }
}

// The env file never replaces a variable the child already has, so a queue identity inherited from the
// launching shell (another Snip's dev session, say) would send this agent to the wrong queue.
// The model endpoint is minted per launch, so one from the shell would point the Worker at another app's service.
// Saved sign-ins belong to this app (Snip and Snip Dev keep their own), never to whatever launched it.
const inheritedQueue = ["SNIP_URL", "CAPTURE_TOKEN", "SNIP_PUBLIC_URL", "SNIP_MODELS_URL", "SNIP_MODELS_TOKEN", "SNIP_MODELS_DIR", "SNIP_MODELS_PORT", "SNIP_ACCOUNTS_DIR"]

/**
 * What the model endpoint `models` ({ url, token, port, dir }) adds: the local Worker gets its URL and token, the
 * model service its port, token and directory. Nothing in cloud mode.
 */
function modelsOverrides({ key, mode, models, modelsExtra = [], modelsRemove = [] }) {
  if (!models || !runsModels(mode)) return {}
  if (key === "web") return { SNIP_MODELS_URL: models.url, SNIP_MODELS_TOKEN: models.token }
  if (key === "models") return { SNIP_MODELS_PORT: String(models.port), SNIP_MODELS_TOKEN: models.token, SNIP_MODELS_DIR: models.dir, SNIP_MODELS_EXTRA: modelsExtra.join(","), SNIP_MODELS_REMOVE: modelsRemove.join(",") }
  return {}
}

/** The environment for the `web`, `capture` or `models` child, from the app's own environment `base`. */
function serviceEnv({ key, base, port, mode, captureEnvFile, models, modelsExtra, modelsRemove, accountsDir }) {
  const env = { ...base }
  for (const name of inheritedQueue) delete env[name]
  return {
    ...env,
    ...(key === "capture" && captureEnvFile ? { SNIP_CAPTURE_ENV_FILE: captureEnvFile } : {}),
    // This app's saved sign-ins (desktop/accounts.cjs), in local mode only: in cloud mode any signed-in device could queue a
    // capture, so the agent is never handed them there.
    ...(key === "capture" && accountsDir && mode !== "cloud" ? { SNIP_ACCOUNTS_DIR: accountsDir } : {}),
    ...portOverrides({ port, mode })[key],
    ...modelsOverrides({ key, mode, models, modelsExtra, modelsRemove }),
  }
}

/** Copy the live capture env to `.env.local` before the cloud file takes over. */
function keepLocalCaptureEnv({ dataRoot, captureRoot, copy = fs.copyFileSync, exists = fs.existsSync }) {
  const files = captureEnvFiles(dataRoot, captureRoot)
  if (exists(files.local) || !exists(files.default)) return false
  copy(files.default, files.local, fs.constants.COPYFILE_EXCL)
  try {
    fs.chmodSync(files.local, 0o600)
  } catch {}
  return true
}

module.exports = {
  cloudPaths,
  normalizeCloudState,
  readCloudState,
  readCloud,
  cloudModeFor,
  modeServices,
  runsModels,
  cloudMode,
  usesCloud,
  modePlan,
  captureEnvFiles,
  selectCaptureEnvFile,
  portOverrides,
  serviceEnv,
  keepLocalCaptureEnv,
}
