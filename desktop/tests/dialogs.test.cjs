const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vm = require("node:vm")
const { EventEmitter } = require("node:events")
const { createDialogs } = require("../dialogs.cjs")
const { runQuit, bounded } = require("../quit.cjs")
const { stopServices } = require("../service.cjs")
const { createLog } = require("../rotating-log.cjs")

const DESKTOP = path.join(__dirname, "..")

/**
 * Electron's dialog module as it behaves on macOS: a message box with a window is a sheet that resolves when answered
 * or aborted; one without a window runs app-modal, freezing the event loop (it never answers here) and making AppKit
 * refuse quit.
 */
function macDialog() {
  const calls = []
  const state = { appModal: false }
  const isWindow = value => !!value && typeof value.isDestroyed === "function"
  return {
    calls, state,
    showMessageBox(...args) {
      const [window, options] = isWindow(args[0]) ? args : [null, args[0]]
      calls.push({ kind: "messageBox", window, options })
      if (!window) { state.appModal = true; return new Promise(() => {}) }
      return new Promise(resolve => options.signal?.addEventListener("abort", () => resolve({ response: options.cancelId ?? 0, checkboxChecked: false })))
    },
    showOpenDialog(...args) {
      const [window, options] = isWindow(args[0]) ? args : [null, args[0]]
      calls.push({ kind: "openDialog", window, options })
      if (!window) state.appModal = true
      return new Promise(() => {})
    },
  }
}
const fakeWindow = () => Object.assign(new EventEmitter(), { destroyed: false, isDestroyed() { return this.destroyed }, isMinimized: () => false, restore() {}, show() {}, focus() {} })

test("a message box is a sheet on the window it is given, and closeAll answers it as cancelled", async () => {
  const dialog = macDialog()
  const window = fakeWindow()
  const dialogs = createDialogs({ dialog, parent: () => window })
  const answer = dialogs.messageBox({ buttons: ["Update now", "Later"], cancelId: 1, message: "Update?" })
  assert.equal(dialog.calls[0].window, window)
  assert.equal(dialogs.open, 1)
  dialogs.closeAll()
  assert.deepEqual(await answer, { response: 1, checkboxChecked: false })
  assert.equal(dialogs.open, 0)
  assert.equal(dialog.state.appModal, false)
})

test("a box whose window is destroyed under it answers as cancelled rather than waiting forever", async () => {
  const dialog = macDialog()
  const window = fakeWindow()
  const dialogs = createDialogs({ dialog, parent: () => window })
  const answer = dialogs.messageBox({ buttons: ["Keep finishing", "Force quit"], cancelId: 0, message: "Interrupt?" })
  window.destroyed = true
  window.emit("closed")
  const settled = await Promise.race([answer, new Promise(resolve => setTimeout(resolve, 1000, "still open"))])
  assert.deepEqual(settled, { response: 0, checkboxChecked: false })
  assert.equal(dialogs.open, 0)
  assert.equal(window.listenerCount("closed"), 0)
})

test("an open-folder dialog is a sheet too, and counts as open while it is up", () => {
  const dialog = macDialog()
  const window = fakeWindow()
  const dialogs = createDialogs({ dialog, parent: () => window })
  void dialogs.openDialog({ properties: ["openDirectory"] })
  assert.equal(dialog.calls[0].window, window)
  assert.equal(dialogs.open, 1)
})

test("a dialog with no window to attach to is refused, never shown app-modal", async () => {
  const dialog = macDialog()
  const closed = fakeWindow()
  closed.destroyed = true
  const dialogs = createDialogs({ dialog, parent: () => closed })
  await assert.rejects(dialogs.messageBox({ message: "x" }), /needs a window/)
  await assert.rejects(dialogs.messageBox({ message: "x" }, null), /needs a window/)
  await assert.rejects(dialogs.openDialog({}), /needs a window/)
  assert.equal(dialog.calls.length, 0)
})

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return ["node_modules", "tests", "dist", "settings"].includes(entry.name) ? [] : sources(file)
    return /\.(c|m)?js$/.test(entry.name) ? [file] : []
  })
}

test("no desktop code raises a dialog except through the sheet wrapper, and nothing uses a blocking variant", () => {
  const files = sources(DESKTOP)
  assert.ok(files.includes(path.join(DESKTOP, "main.cjs")))
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8")
    const name = path.relative(DESKTOP, file)
    assert.doesNotMatch(text, /\b(showMessageBoxSync|showOpenDialogSync|showSaveDialogSync|showErrorBox|showCertificateTrustDialog)\b/, `${name} uses a blocking dialog`)
    if (name === "dialogs.cjs") continue
    assert.doesNotMatch(text, /\bdialog\s*\.\s*\w+/, `${name} calls Electron's dialog directly; use dialogs.messageBox or dialogs.openDialog`)
  }
})

// The app's own update dialog, before-quit and drainForQuit, run against the macOS dialog model above.
function lift(source, pattern, what) {
  const found = source.match(pattern)
  assert.ok(found, `main.cjs has ${what}`)
  return found[0]
}
function app() {
  const source = fs.readFileSync(path.join(DESKTOP, "main.cjs"), "utf8")
  const chunks = [
    lift(source, /^function frontWindow\(\) \{\n[\s\S]*?\n\}/m, "frontWindow"),
    lift(source, /^const dialogs = createDialogs\(.*\)$/m, "the dialogs wrapper"),
    lift(source, /^async function sourceUpdateDialog\(check = false\) \{\n[\s\S]*?\n\}/m, "sourceUpdateDialog"),
    lift(source, /^async function drainForQuit\(\) \{\n[\s\S]*?\n\}/m, "drainForQuit"),
    lift(source, /^function beforeQuit\(event\) \{\n[\s\S]*?\n\}/m, "beforeQuit"),
    lift(source, /^async function forceQuit\(\) \{\n[\s\S]*?\n\}/m, "forceQuit"),
  ]
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), "snip-dialogs-"))
  const dialog = macDialog()
  const window = fakeWindow()
  const service = () => ({ stop: async () => {}, forceStop: async () => {} })
  const electronApp = {
    quits: 0, refused: 0, done: false,
    getPath: () => logs,
    dock: { show() {} },
    quit() {
      if (dialog.state.appModal) { this.refused++; return } // AppKit: "User canceled. (-128)"
      this.quits++
      let prevented = false
      context.beforeQuit({ preventDefault: () => { prevented = true } })
      if (!prevented) this.done = true
    },
  }
  const context = vm.createContext({
    createDialogs, runQuit, bounded, stopServices, createLog, path, Buffer, JSON, Promise, fs, setTimeout, clearTimeout,
    console: { log: () => {}, error: () => {} },
    dialog, app: electronApp, win: window, createWindow: () => { throw new Error("the window exists") },
    accounts: { stopAll: () => {} },
    sourceUpdates: { phase: "available", behind: 2, commits: ["Fix a", "Fix b"], target: "main", check: async () => {}, launch: async () => { throw new Error("launched") } },
    node: null, shell: { openPath: async () => {} },
    quitting: false, finishedQuit: false, idleTimer: undefined, readyTimer: undefined, refresh: () => {},
    cloudRun: null, shutdown: null, logs: new Set(), CANCELLATION_GRACE_MS: 10, CAPTURE_DRAIN_MS: 50,
    services: { capture: service(), web: service(), models: service() }, stopModels: async () => {},
    windowStateFile: path.join(logs, "state/window.json"), uiState: {}, position: null, lastUrl: null,
  })
  for (const chunk of chunks) vm.runInContext(chunk, context)
  const finished = async () => {
    for (let i = 0; i < 100 && !electronApp.done; i++) await new Promise(resolve => setTimeout(resolve, 10))
  }
  return { context, dialog, window, electronApp, finished, quitLog: () => fs.readFileSync(path.join(logs, "quit.log"), "utf8") }
}

// SIGTERM needs no handler of Snip's: Electron's own signal handler calls Browser::Quit, the same before-quit as app.quit.
{
  const request = target => target.electronApp.quit()
  test("with the update dialog open, a quit request (Cmd+Q, AppleScript quit or SIGTERM) completes and quit.log is written", async () => {
    const target = app()
    const offered = target.context.sourceUpdateDialog()
    assert.equal(target.dialog.calls.length, 1)
    assert.equal(target.dialog.calls[0].window, target.window, "the update offer is a sheet on the main window")
    request(target)
    await target.finished()
    assert.equal(target.electronApp.refused, 0, "the quit was not refused")
    assert.equal(target.electronApp.done, true, "the quit reached its end")
    assert.equal(await Promise.race([offered.then(() => "answered"), new Promise(resolve => setTimeout(resolve, 1000, "still open"))]), "answered", "quit closed the update dialog")
    assert.match(target.quitLog(), /quit: window state done in \d+ ms/)
  })
}

test("a Force quit confirmation closed by quit keeps the capture running instead of killing it", async () => {
  const target = app()
  const forced = []
  for (const key of ["capture", "web", "models"]) target.context.services[key].forceStop = () => forced.push(key)
  target.context.quitting = true
  const confirm = target.context.forceQuit()
  assert.equal(target.dialog.calls[0].window, target.window)
  vm.runInContext("dialogs.closeAll()", target.context)
  await confirm
  assert.deepEqual(forced, [])
  assert.equal(target.context.finishedQuit, false)
})
