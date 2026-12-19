const test = require("node:test")
const assert = require("node:assert/strict")
const { runQuit } = require("../quit.cjs")

function recorder() {
  const lines = []
  return { lines, log: line => lines.push(line) }
}

test("a quit stage that throws is logged and the stages after it still run", async () => {
  const { lines, log } = recorder()
  const ran = []
  await runQuit([
    { name: "first", ms: 1000, run: () => { ran.push("first") } },
    { name: "capture and web", ms: 1000, run: async () => { ran.push("capture and web"); throw new Error("agent pipe closed") } },
    { name: "window state", ms: 1000, run: () => { ran.push("window state") } },
  ], log)
  assert.deepEqual(ran, ["first", "capture and web", "window state"])
  assert.ok(lines.includes("quit: capture and web failed (agent pipe closed); going on"), lines.join("\n"))
  assert.match(lines.at(-1), /^quit: window state done in \d+ ms$/)
})

test("a quit stage that never finishes is forced at its bound and the quit goes on", async () => {
  const { lines, log } = recorder()
  const ran = []
  const started = Date.now()
  await runQuit([
    { name: "capture and web", ms: 50, run: () => new Promise(() => {}), force: () => { ran.push("forced") } },
    { name: "search models", ms: 50, run: () => new Promise(() => {}) },
    { name: "window state", ms: 1000, run: () => { ran.push("window state") } },
  ], log)
  assert.ok(Date.now() - started < 1000, "the quit did not wait on the stuck stages past their bounds")
  assert.deepEqual(ran, ["forced", "window state"])
  assert.ok(lines.includes("quit: capture and web still running after 0 s; forcing it"), lines.join("\n"))
  assert.ok(lines.includes("quit: search models still running after 0 s; going on"), lines.join("\n"))
  assert.match(lines.at(-1), /^quit: window state done in \d+ ms$/)
})

test("each quit stage logs when it starts and when it ends", async () => {
  const { lines, log } = recorder()
  let clock = 0
  await runQuit([{ name: "service logs", ms: 1000, run: () => { clock += 12 } }], log, { now: () => clock })
  assert.deepEqual(lines, ["quit: service logs", "quit: service logs done in 12 ms"])
})

// The app's own drainForQuit, run with stand-ins for Electron and the services.
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const { stopServices } = require("../service.cjs")
const { bounded } = require("../quit.cjs")

function drainForQuit(overrides) {
  const source = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
  const fn = source.match(/^async function drainForQuit\(\) \{\n[\s\S]*?\n\}/m)
  assert.ok(fn, "main.cjs has drainForQuit")
  const lines = [], written = []
  const context = vm.createContext({
    runQuit, bounded, stopServices, console: { log: line => lines.push(line), error: () => {} }, path, Buffer, JSON, Promise,
    createLog: () => ({ write: () => {}, end: async () => {} }),
    app: { getPath: () => "/logs" },
    quitting: false, idleTimer: undefined, readyTimer: undefined, refresh: () => {}, clearTimeout,
    cloudRun: null, shutdown: null, logs: new Set(), CANCELLATION_GRACE_MS: 10, CAPTURE_DRAIN_MS: 50,
    windowStateFile: "/profile/window.json", uiState: {}, position: null, lastUrl: null,
    fs: { promises: { mkdir: async () => {}, writeFile: async file => written.push(file), rename: async (_from, to) => written.push(to) } },
    ...overrides,
  })
  vm.runInContext(fn[0], context)
  return { run: () => vm.runInContext("drainForQuit()", context), context, lines, written }
}

test("quit reaches its end when the capture agent never stops and stopping the models throws", async () => {
  const forced = []
  const capture = { stop: () => new Promise(() => {}), forceStop: async () => { forced.push("capture") } }
  const web = { stop: async () => {}, forceStop: async () => { forced.push("web") } }
  const d = drainForQuit({ services: { capture, web, models: { forceStop: async () => {} } }, stopModels: async () => { throw new Error("models service gone") } })
  await d.run()
  assert.deepEqual(forced, ["capture", "web"])
  assert.ok(d.lines.includes("quit: search models failed (models service gone); going on"), d.lines.join("\n"))
  assert.deepEqual(d.written, ["/profile/window.json.tmp", "/profile/window.json"], "the window state is still saved")
})

test("before-quit always ends with the app quitting, even when draining throws", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
  const handler = source.match(/^function beforeQuit\(event\) \{\n[\s\S]*?\n\}$/m)
  assert.ok(handler, "main.cjs has a before-quit handler")
  assert.match(source, /^app\.on\("before-quit", beforeQuit\)$/m)
  let quits = 0, settle
  const quitted = new Promise(resolve => (settle = resolve))
  const context = vm.createContext({
    quitQuestion: () => {}, quitWaiting: null, accounts: { stopAll: () => {} }, dialogs: { closeAll: () => {} }, finishedQuit: false, quitting: false, console: { error: () => {} },
    drainForQuit: async () => { throw new Error("state write failed") },
    app: { quit: () => { quits++; settle() } },
  })
  const beforeQuit = vm.runInContext(`(${handler[0]})`, context)
  let prevented = 0
  beforeQuit({ preventDefault: () => prevented++ })
  assert.equal(context.quitting, true, "quitting is set before draining starts")
  await quitted
  assert.deepEqual([prevented, quits, context.finishedQuit], [1, 1, true])
  beforeQuit({ preventDefault: () => prevented++ })
  assert.equal(prevented, 1, "the quit that follows the drain goes through")
})
