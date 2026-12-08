const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vm = require("node:vm")
const { EventEmitter } = require("node:events")

// Without these listeners Electron reports a main-process error in a native box run app-modal inside the JS stack, which
// froze quit in CI (a fetch racing the models service's shutdown threw setTypeOfService EINVAL from inside undici).
test("an error nothing catches in main is written to errors.log and never reaches Electron's error box", () => {
  const source = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
  const report = source.match(/^function reportMainError\(kind, error\) \{\n[\s\S]*?\n\}/m)
  const listeners = source.match(/^process\.on\("uncaughtException".*\nprocess\.on\("unhandledRejection".*$/m)
  assert.ok(report && listeners, "main.cjs reports uncaught exceptions and unhandled rejections")
  assert.ok(source.indexOf(listeners[0]) < source.indexOf("app.requestSingleInstanceLock()"), "the listeners are installed before anything else runs")
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), "snip-errors-"))
  const proc = new EventEmitter()
  const shown = []
  const context = vm.createContext({ fs, path, Date, String, console: { error: () => {} }, process: proc, app: { getPath: () => logs }, dialog: { showErrorBox: (...args) => shown.push(args) } })
  vm.runInContext(`${report[0]}\n${listeners[0]}`, context)
  proc.emit("uncaughtException", new Error("setTypeOfService EINVAL"))
  proc.emit("unhandledRejection", new Error("status fetch aborted"))
  const written = fs.readFileSync(path.join(logs, "errors.log"), "utf8")
  assert.match(written, /uncaught exception: Error: setTypeOfService EINVAL/)
  assert.match(written, /unhandled rejection: Error: status fetch aborted/)
  assert.deepEqual(shown, [])
})
