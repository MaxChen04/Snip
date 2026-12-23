// The mode lives in cloud.json, which the engine writes. These tests pin the readings
// the app depends on: a missing file means local, a broken one is unreadable and never
// a crash, and the capture env choice follows the mode.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const {
  cloudPaths,
  normalizeCloudState,
  readCloudState,
  cloudMode,
  modePlan,
  modeServices,
  cloudModeFor,
  captureEnvFiles,
  selectCaptureEnvFile,
  portOverrides,
  serviceEnv,
  keepLocalCaptureEnv,
} = require("../cloud-state.cjs")
const { execFileSync } = require("node:child_process")
const { prepareRuntimeLayout } = require("../runtime-layout.cjs")

// What the capture agent ends up with: capture/src/index.ts loads its env file with
// process.loadEnvFile, which never replaces a variable the child already has.
function agentQueue(env) {
  const script = "process.loadEnvFile(process.env.SNIP_CAPTURE_ENV_FILE); console.log(JSON.stringify({ url: process.env.SNIP_URL, token: process.env.CAPTURE_TOKEN }))"
  return JSON.parse(execFileSync(process.execPath, ["-e", script], { env, encoding: "utf8" }))
}

function library(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snip-cloud-state-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
function write(root, body) {
  fs.mkdirSync(path.join(root, ".snip"), { recursive: true })
  fs.writeFileSync(path.join(root, ".snip", "cloud.json"), typeof body === "string" ? body : JSON.stringify(body))
}

test("a missing cloud.json is a local library", t => {
  const root = library(t)
  assert.equal(readCloudState(root), null)
  assert.equal(cloudMode(null), "local")
})

test("modes other than the four known values fall back to local", () => {
  assert.equal(cloudMode(normalizeCloudState({ mode: "cloud" })), "cloud")
  assert.equal(cloudMode(normalizeCloudState({ mode: "enabling" })), "enabling")
  assert.equal(cloudMode(normalizeCloudState({ mode: "self-destruct" })), "local")
  assert.equal(cloudMode(normalizeCloudState({})), "local")
  assert.equal(normalizeCloudState("nope"), null)
})

test("unknown fields and step order survive normalization", () => {
  const raw = {
    version: 1,
    mode: "cloud",
    futureThing: { keep: true },
    cloud: { url: "https://snip.max.workers.dev", accountId: "abc", newField: 1 },
    steps: [{ id: "deploy", status: "done", at: "2026-11-06T10:12:00Z" }, { id: "import", status: "made-up" }, { nope: true }],
    error: null,
  }
  const state = normalizeCloudState(raw)
  assert.deepEqual(state.futureThing, { keep: true })
  assert.equal(state.cloud.url, "https://snip.max.workers.dev")
  assert.equal(state.steps.length, 2)
  assert.equal(state.steps[1].status, "pending")
})

test("readCloudState rejects corrupt and oversized files instead of throwing", t => {
  const root = library(t)
  write(root, "{not json")
  assert.equal(readCloudState(root), null)
  write(root, { mode: "cloud", cloud: { url: "https://snip.max.workers.dev" } })
  assert.equal(cloudMode(readCloudState(root)), "cloud")
  write(root, JSON.stringify({ mode: "local", padding: "x".repeat(600_000) }))
  assert.equal(readCloudState(root), null)
})

test("the capture agent follows the mode through SNIP_CAPTURE_ENV_FILE", t => {
  const root = library(t)
  fs.mkdirSync(path.join(root, "capture"))
  const files = captureEnvFiles(root)
  assert.equal(path.basename(files.default), ".env")
  assert.equal(path.basename(files.local), ".env.local")
  assert.equal(path.basename(files.cloud), ".env.cloud")

  // Nothing but .env exists yet: both modes use it.
  assert.equal(selectCaptureEnvFile({ dataRoot: root, mode: "local" }).name, ".env")
  assert.equal(selectCaptureEnvFile({ dataRoot: root, mode: "cloud" }).name, ".env")

  fs.writeFileSync(files.local, "SNIP_URL=http://localhost:5173\n")
  fs.writeFileSync(files.cloud, "SNIP_URL=https://snip.max.workers.dev\n")
  assert.equal(selectCaptureEnvFile({ dataRoot: root, mode: "local" }).name, ".env.local")
  assert.equal(selectCaptureEnvFile({ dataRoot: root, mode: "cloud" }).name, ".env.cloud")
  assert.equal(selectCaptureEnvFile({ dataRoot: root, mode: "enabling" }).name, ".env.local")
})

test("the serving port points the local server and capture agent at it, never a cloud agent", () => {
  assert.deepEqual(portOverrides({ port: 5373, mode: "cloud" }), { web: {}, capture: {} })
  assert.deepEqual(portOverrides({ port: 5273, mode: "local" }), {
    web: { SNIP_PUBLIC_URL: "http://localhost:5273" },
    capture: { SNIP_URL: "http://localhost:5273" },
  })
})

test("a library created under SNIP_DESKTOP_PORT still captures for the channel port later", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "snip-port-"))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const options = { root: temp, userData: path.join(temp, "Snip Dev"), release: false, isolated: true }
  // First launch: SNIP_DESKTOP_PORT=5373 writes that port into the new library.
  const layout = prepareRuntimeLayout({ ...options, port: 5373 })
  // Every later launch serves on the channel port.
  prepareRuntimeLayout({ ...options, port: 5273 })
  const env = serviceEnv({ key: "capture", base: {}, port: 5273, mode: "local", captureEnvFile: layout.captureEnvPath })
  assert.equal(agentQueue(env).url, "http://localhost:5273")
})

test("queue settings inherited from the launching shell never redirect the capture agent", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "snip-env-"))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const local = path.join(temp, ".env")
  const cloud = path.join(temp, ".env.cloud")
  fs.writeFileSync(local, "SNIP_URL=http://localhost:5173\nCAPTURE_TOKEN=library-token\n")
  fs.writeFileSync(cloud, "SNIP_URL=https://snip.max.workers.dev\nCAPTURE_TOKEN=cloud-token\n")
  // e.g. a terminal that exported the other Snip's capture settings
  const base = { PATH: process.env.PATH, SNIP_URL: "http://localhost:5273", CAPTURE_TOKEN: "other-token", SNIP_PUBLIC_URL: "http://localhost:5273" }

  const localEnv = serviceEnv({ key: "capture", base, port: 5173, mode: "local", captureEnvFile: local })
  assert.deepEqual(agentQueue(localEnv), { url: "http://localhost:5173", token: "library-token" })
  const cloudEnv = serviceEnv({ key: "capture", base, port: 5173, mode: "cloud", captureEnvFile: cloud })
  assert.deepEqual(agentQueue(cloudEnv), { url: "https://snip.max.workers.dev", token: "cloud-token" })
  // A SNIP_DESKTOP_PORT launch still wins over the file.
  const moved = serviceEnv({ key: "capture", base, port: 5373, mode: "local", captureEnvFile: local })
  assert.deepEqual(agentQueue(moved), { url: "http://localhost:5373", token: "library-token" })
  assert.equal(serviceEnv({ key: "web", base, port: 5173, mode: "cloud" }).SNIP_PUBLIC_URL, undefined)
  assert.equal(serviceEnv({ key: "web", base, port: 5173, mode: "local" }).PATH, process.env.PATH)
})

test("keepLocalCaptureEnv copies .env once and never overwrites", t => {
  const root = library(t)
  const capture = path.join(root, "capture")
  fs.mkdirSync(capture)
  fs.writeFileSync(path.join(capture, ".env"), "SNIP_URL=http://localhost:5173\nCAPTURE_TOKEN=local\n", { mode: 0o644 })

  assert.equal(keepLocalCaptureEnv({ dataRoot: root }), true)
  const local = path.join(capture, ".env.local")
  assert.equal(fs.readFileSync(local, "utf8"), "SNIP_URL=http://localhost:5173\nCAPTURE_TOKEN=local\n")
  assert.equal(fs.statSync(local).mode & 0o777, 0o600)

  fs.writeFileSync(local, "edited\n")
  assert.equal(keepLocalCaptureEnv({ dataRoot: root }), false)
  assert.equal(fs.readFileSync(local, "utf8"), "edited\n")
})

test("keepLocalCaptureEnv does nothing without a live .env", t => {
  const root = library(t)
  assert.equal(keepLocalCaptureEnv({ dataRoot: root }), false)
})

test("a live snapshot is this Mac's library, a backup is a real second copy", () => {
  // kind is explicit; path is only meaningful for a backup (contracts §1.11).
  const live = normalizeCloudState({ mode: "cloud", cloud: { url: "https://snip.max.workers.dev" }, snapshot: { kind: "live", path: "backups/cloud-move-x", refs: 42 } }).snapshot
  assert.equal(live.kind, "live")
  assert.equal(live.path, null)
  assert.equal(live.keptLocal, true)

  const backup = normalizeCloudState({ mode: "cloud", snapshot: { kind: "backup", path: "backups/replaced-2026-11-06T10-12-00", refs: 42 } }).snapshot
  assert.equal(backup.kind, "backup")
  assert.equal(backup.path, "backups/replaced-2026-11-06T10-12-00")
  assert.equal(backup.keptLocal, false)

  // An older engine that only set keptLocal is read as live, never as a backup.
  const legacy = normalizeCloudState({ snapshot: { path: null, keptLocal: true } }).snapshot
  assert.equal(legacy.kind, "live")
  // Unknown shapes cannot be restored or deleted from the UI.
  assert.equal(normalizeCloudState({ snapshot: { refs: 3 } }).snapshot.kind, null)
})

test("the setup export is normalizeable and stays delete-only", () => {
  const state = normalizeCloudState({
    mode: "cloud",
    snapshot: { kind: "live", path: null, refs: 42, export: { path: "backups/cloud-export-2026-11-06T10-12-00", takenAt: "2026-11-06T10:12:00Z", refs: 42, files: 311, bytes: 812000000 } },
  })
  assert.equal(state.snapshot.export.refs, 42)
  assert.equal(state.snapshot.export.bytes, 812000000)
  assert.equal(state.snapshot.path, null)
})

test("cloud paths stay inside .snip", t => {
  const root = library(t)
  const paths = cloudPaths(root)
  assert.equal(paths.state, path.join(root, ".snip", "cloud.json"))
  assert.equal(paths.lock, path.join(root, ".snip", "cloud.lock"))
})

test("a finished run is followed by whatever the recorded mode needs, whatever the result", () => {
  // A failed or cancelled local run: the engine stopped captures or the Worker, and both come back.
  assert.deepEqual(modePlan({ mode: "local", applied: "local", webRunning: false }), { kind: "local", stopCapture: false, stopWeb: false, recreateWindow: false, start: ["web", "capture"] })
  assert.deepEqual(modePlan({ mode: "enabling", applied: "local", webRunning: true }), { kind: "local", stopCapture: false, stopWeb: false, recreateWindow: false, start: ["web", "capture"] })
  // The mode moved, even under a failed result: capture changes destination and the window its origin.
  assert.deepEqual(modePlan({ mode: "cloud", applied: "local", webRunning: true }), { kind: "cloud", stopCapture: true, stopWeb: true, recreateWindow: true, start: ["capture"] })
  assert.deepEqual(modePlan({ mode: "local", applied: "cloud", webRunning: false }), { kind: "local", stopCapture: true, stopWeb: false, recreateWindow: true, start: ["web", "capture"] })
  // The local Worker never runs beside a cloud library.
  assert.deepEqual(modePlan({ mode: "cloud", applied: "cloud", webRunning: true }), { kind: "cloud", stopCapture: false, stopWeb: true, recreateWindow: false, start: ["capture"] })
})

test("an unreadable or unsupported record starts nothing and is never a local library", t => {
  assert.deepEqual(modeServices("unreadable"), [])
  assert.deepEqual(modeServices("cloud"), ["capture"])
  assert.deepEqual(modeServices("enabling"), ["web", "capture"])
  assert.deepEqual(modePlan({ mode: "unreadable", applied: "local", webRunning: true }), { kind: "unreadable", stopCapture: true, stopWeb: true, recreateWindow: true, start: [] })
  // The engine refuses any record version but 1 (provision/state.cjs); so does the app.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snip-cloud-version-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, ".snip"))
  fs.writeFileSync(path.join(root, ".snip", "cloud.json"), JSON.stringify({ version: 2, mode: "local" }))
  assert.equal(cloudModeFor(root), "unreadable")
  fs.writeFileSync(path.join(root, ".snip", "cloud.json"), JSON.stringify({ version: 1, mode: "enabling" }))
  assert.equal(cloudModeFor(root), "enabling")
})

test("only the modes the engine writes are modes", () => {
  // Nothing ever wrote "disabling"; a record that claims it is read like any unknown mode.
  assert.equal(normalizeCloudState({ mode: "disabling" }).mode, "local")
})

test("release-pinned SNIP_CAPTURE_BROWSER=shell wins over inherited and env-file selectors", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "snip-browser-pin-"))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const envFile = path.join(temp, ".env")
  fs.writeFileSync(envFile, "SNIP_URL=http://localhost:5173\nCAPTURE_TOKEN=tok\nSNIP_CAPTURE_BROWSER=chromium\n")
  // Mirrors desktop/main.cjs releaseBuild env assignment after serviceEnv.
  const base = { PATH: process.env.PATH, SNIP_CAPTURE_BROWSER: "chromium" }
  const env = { ...serviceEnv({ key: "capture", base, port: 5173, mode: "local", captureEnvFile: envFile }), PLAYWRIGHT_BROWSERS_PATH: temp, SNIP_BROWSER_AUTO_INSTALL: "0", SNIP_CAPTURE_BROWSER: "shell" }
  const script = "process.loadEnvFile(process.env.SNIP_CAPTURE_ENV_FILE); console.log(JSON.stringify({ browser: process.env.SNIP_CAPTURE_BROWSER }))"
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, ["-e", script], { env, encoding: "utf8" })), { browser: "shell" })
})
