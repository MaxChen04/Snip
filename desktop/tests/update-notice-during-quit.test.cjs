// An update found while a quit waits for a capture is not announced: the app is about to exit, and a notification would only
// reopen it. Outside a quit it is announced once, as before. main.cjs needs Electron to load, so both update setups are lifted.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const { EventEmitter } = require("node:events")

const source = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
const lift = name => {
  const found = source.match(new RegExp(`^function ${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}`, "m"))
  assert.ok(found, `main.cjs has ${name}`)
  return found[0]
}

function setup({ source: fromSource }) {
  const shown = []
  class Notification { constructor(options) { this.options = options } on() {} show() { shown.push(this.options) } }
  class Checker extends EventEmitter { start() {} resume() {} }
  const context = vm.createContext({
    SourceUpdates: Checker, Updates: Checker, Notification, ROOT: "/snip", fs: { existsSync: () => fromSource }, path,
    app: { getVersion: () => "0.0.40", getPath: () => "/tmp" }, powerMonitor: { on: () => {} }, refresh: () => {},
    releaseConfig: null, releaseBuild: !fromSource, nightly: !fromSource, development: false, identity: { name: "Snip Dev" },
    sourceUpdates: null, updates: null, quitting: false, sourceUpdateDialog: () => {}, updateDialog: () => {},
  })
  vm.runInContext(`${lift("configureSourceUpdates")}\n${lift("configureUpdates")}`, context)
  context.configureUpdates()
  const checker = fromSource ? context.sourceUpdates : context.updates
  const found = () => {
    Object.assign(checker, { phase: "available", head: "abc", target: "main", behind: 2, release: { version: "0.0.41" } })
    checker.emit("change")
  }
  return { context, shown, found }
}

for (const fromSource of [true, false]) {
  test(`${fromSource ? "a source update" : "a nightly download"} found while a quit waits is not announced; outside a quit it is`, () => {
    const quitting = setup({ source: fromSource })
    quitting.context.quitting = true
    quitting.found()
    assert.equal(quitting.shown.length, 0)

    const running = setup({ source: fromSource })
    running.found()
    assert.equal(running.shown.length, 1)
  })
}
