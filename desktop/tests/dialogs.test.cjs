const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vm = require("node:vm")
const { EventEmitter } = require("node:events")
const { createDialogs } = require("../dialogs.cjs")
const { promptWindows } = require("../prompt-window.cjs")
const { runQuit, bounded } = require("../quit.cjs")
const { stopServices } = require("../service.cjs")
const { createLog } = require("../rotating-log.cjs")

const DESKTOP = path.join(__dirname, "..")
const within = (promise, ms = 1000) => Promise.race([promise, new Promise(resolve => setTimeout(resolve, ms, "still open"))])

/**
 * Electron's dialog module as it behaves on macOS. Any native message box is app-modal (no window) or a sheet, and either
 * makes AppKit refuse the quit AppleEvent. An open panel with no window is free-standing; one with a window is a sheet.
 * `pick` is what the panel returns when it ends: on a Mac a panel ended by its window closing returned ~/Downloads.
 */
function macDialog({ pick = { canceled: false, filePaths: ["/Users/me/Downloads"] } } = {}) {
  const calls = []
  const state = { blocksQuit: false }
  let endPanel
  return {
    calls, state, endPanel: () => endPanel(pick),
    showMessageBox(...args) { calls.push({ kind: "messageBox", args }); state.blocksQuit = true; return new Promise(() => {}) },
    showOpenDialog(...args) {
      calls.push({ kind: "openDialog", args })
      if (args.length > 1) state.blocksQuit = true
      return new Promise(resolve => (endPanel = resolve))
    },
  }
}
/** openPrompt as prompt-window.cjs provides it: a non-modal window answered by a click, or cancelled by close(). */
function fakePrompts() {
  const prompts = []
  const openPrompt = options => {
    let settle
    const result = new Promise(resolve => (settle = resolve))
    const prompt = { options, focused: 0, closed: false, answer: index => settle(index) }
    prompts.push(prompt)
    return { result, close: () => { prompt.closed = true; settle(options.cancelId) }, focus: () => prompt.focused++ }
  }
  return { prompts, openPrompt }
}

test("a message box is a prompt window answered by its button, and closeAll answers it with cancelId", async () => {
  const { prompts, openPrompt } = fakePrompts()
  const dialogs = createDialogs({ dialog: macDialog(), openPrompt })
  const clicked = dialogs.messageBox({ buttons: ["Update now", "Later"], defaultId: 0, cancelId: 1, message: "Update?" })
  prompts[0].answer(0)
  assert.deepEqual(await clicked, { response: 0 })
  const closed = dialogs.messageBox({ buttons: ["Update now", "Later"], defaultId: 0, cancelId: 1, message: "Update?" })
  assert.equal(dialogs.open, 1)
  dialogs.closeAll()
  assert.deepEqual(await within(closed), { response: 1 })
  assert.equal(prompts[1].closed, true)
  assert.equal(dialogs.open, 0)
})

test("a box with no buttons gets OK, and the same box asked twice focuses the open one instead of stacking", async () => {
  const { prompts, openPrompt } = fakePrompts()
  const dialogs = createDialogs({ dialog: macDialog(), openPrompt })
  void dialogs.messageBox({ message: "Snip is up to date" })
  assert.deepEqual(prompts[0].options.buttons, ["OK"])
  assert.deepEqual(await dialogs.messageBox({ message: "Snip is up to date", buttons: ["Update now", "Later"], defaultId: 0, cancelId: 1 }), { response: 1 })
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].focused, 1)
})

test("the folder picker is a free-standing panel, and a panel ended by closeAll counts as cancelled whatever it returns", async () => {
  const dialog = macDialog()
  const dialogs = createDialogs({ dialog, openPrompt: fakePrompts().openPrompt })
  const choice = dialogs.openDialog({ properties: ["openDirectory"] })
  assert.equal(dialog.calls[0].args.length, 1, "no parent window, so not a sheet")
  dialogs.closeAll()
  dialog.endPanel()
  assert.deepEqual(await choice, { canceled: true, filePaths: [] })
  assert.equal(dialog.state.blocksQuit, false)
})

test("a panel that returns no path is cancelled, and an explicit pick comes through", async () => {
  const empty = macDialog({ pick: { canceled: false, filePaths: [] } })
  const a = createDialogs({ dialog: empty, openPrompt: fakePrompts().openPrompt }).openDialog({})
  empty.endPanel()
  assert.deepEqual(await a, { canceled: true, filePaths: [] })
  const picked = macDialog({ pick: { canceled: false, filePaths: ["/Users/me/Snip"] } })
  const b = createDialogs({ dialog: picked, openPrompt: fakePrompts().openPrompt }).openDialog({})
  picked.endPanel()
  assert.deepEqual(await b, { canceled: false, filePaths: ["/Users/me/Snip"] })
})

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return ["node_modules", "tests", "dist", "cloud-library"].includes(entry.name) ? [] : sources(file)
    return /\.(c|m)?js$/.test(entry.name) ? [file] : []
  })
}

test("no desktop code shows a native message box, a sheet or a blocking dialog", () => {
  const files = sources(DESKTOP)
  assert.ok(files.includes(path.join(DESKTOP, "main.cjs")))
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8")
    const name = path.relative(DESKTOP, file)
    assert.doesNotMatch(text, /\b(showMessageBox|showMessageBoxSync|showOpenDialogSync|showSaveDialog|showSaveDialogSync|showErrorBox|showCertificateTrustDialog)\b/, `${name} uses a native message box or a blocking dialog`)
    const calls = [...text.matchAll(/\bdialog\s*\.\s*\w+\s*\([^)]*\)/g)].map(match => match[0])
    if (name === "dialogs.cjs") assert.deepEqual(calls, ["dialog.showOpenDialog(options)"], "the folder picker takes no parent window")
    else assert.deepEqual(calls, [], `${name} calls Electron's dialog directly; use dialogs.messageBox or dialogs.openDialog`)
  }
})

// prompt-window.cjs with stand-ins for BrowserWindow and ipcMain.
function promptHarness() {
  const ipc = new EventEmitter()
  const windows = []
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.destroyed = false
      this.size = null
      this.centered = 0
      this.webContents = Object.assign(new EventEmitter(), { id: 100 + windows.length, setWindowOpenHandler: handler => (this.openHandler = handler), focus: () => order.push("page focus") })
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit("closed") }
    setContentSize(width, height) { this.size = [width, height] }
    center() { this.centered++ }
    show() { this.shown = true; order.push("show") } moveTop() { order.push("moveTop") } focus() { order.push("focus") }
    loadFile(file, options) { this.loaded = { file, options }; return Promise.resolve() }
  }
  const stolen = [], order = []
  const openPrompt = promptWindows({ BrowserWindow: FakeWindow, ipcMain: ipc, app: { focus: options => { stolen.push(options); order.push("app focus") } }, title: () => "Snip", background: () => "#fff" })
  const send = (channel, window, value) => ipc.emit(channel, { sender: { id: window ? window.webContents.id : 999 } }, value)
  return { windows, openPrompt, send, stolen, order }
}

test("a prompt window is sandboxed, loads prompt.html, and only its own window can answer it", async () => {
  const { windows, openPrompt, send } = promptHarness()
  const prompt = openPrompt({ message: "Update?", detail: "• Fix a", buttons: ["Update now", "Later"], defaultId: 0, cancelId: 1 })
  const [window] = windows
  assert.equal(window.options.webPreferences.sandbox, true)
  assert.equal(window.options.webPreferences.contextIsolation, true)
  assert.equal(window.options.webPreferences.nodeIntegration, false)
  assert.equal(window.options.modal, undefined)
  assert.equal(window.options.parent, undefined)
  assert.equal(path.basename(window.loaded.file), "prompt.html")
  assert.deepEqual(JSON.parse(window.loaded.options.query.buttons), ["Update now", "Later"])
  assert.deepEqual(window.openHandler(), { action: "deny" })
  let prevented = false
  window.webContents.emit("will-navigate", { preventDefault: () => { prevented = true } }, "https://example.com")
  assert.equal(prevented, true, "a prompt never navigates")
  send("snip:prompt-answer", null, 0)
  send("snip:prompt-answer", window, 2)
  send("snip:prompt-answer", window, "0")
  assert.equal(await within(prompt.result, 50), "still open")
  send("snip:prompt-size", window, 151.2)
  assert.deepEqual(window.size, [420, 152])
  assert.deepEqual([window.centered, window.shown], [1, true], "sized, centred, then shown")
  send("snip:prompt-answer", window, 0)
  assert.equal(await within(prompt.result), 0)
  assert.equal(window.destroyed, true)
})

test("bringing a prompt forward waits until it is laid out, then takes focus from other apps", () => {
  const { windows, openPrompt, send, stolen, order } = promptHarness()
  const prompt = openPrompt({ message: "Stopping the capture of raycast.com", detail: "", buttons: ["Wait", "Quit now"], defaultId: 0, cancelId: 0 })
  const [window] = windows
  prompt.focus()
  assert.equal(window.shown, undefined, "not shown before it is sized and centred")
  send("snip:prompt-size", window, 150)
  assert.deepEqual([window.centered, window.shown, stolen.length], [1, true, 1])
  prompt.focus()
  assert.equal(stolen.length, 2, "a later focus brings Snip in front of other apps")
  assert.deepEqual(stolen[1], { steal: true })
  // Shown first so macOS has a window to activate, then Snip is made frontmost and the page takes keyboard focus (Return answers).
  assert.deepEqual(order.slice(-5), ["show", "moveTop", "app focus", "focus", "page focus"])
})

test("closing a prompt window answers with cancelId", async () => {
  const { windows, openPrompt } = promptHarness()
  const prompt = openPrompt({ message: "Interrupt?", detail: "", buttons: ["Keep finishing", "Force quit"], defaultId: 0, cancelId: 0 })
  windows[0].destroy()
  assert.equal(await within(prompt.result), 0)
})

test("a prompt whose cancelId is no button (setup: close is not Quit) can be answered with it, by Escape", async () => {
  const { windows, openPrompt, send } = promptHarness()
  const prompt = openPrompt({ message: "Set up", detail: "", buttons: ["Use", "New", "Quit"], defaultId: 0, cancelId: -1 })
  send("snip:prompt-answer", windows[0], -2)
  assert.equal(await within(prompt.result, 50), "still open")
  send("snip:prompt-answer", windows[0], -1)
  assert.equal(await within(prompt.result), -1)
})

test("prompt.html gives the default button keyboard focus on load and whenever the window comes forward without one", () => {
  const html = fs.readFileSync(path.join(DESKTOP, "prompt.html"), "utf8")
  assert.match(html, /addEventListener\("focus", \(\) => \{ if \(!footer\.contains\(document\.activeElement\)\) footer\.querySelector\(`\[data-index="\$\{defaultId\}"\]`\)\?\.focus\(\) \}\)/)
  assert.match(html, /event\.key === "Enter" && !\(event\.target instanceof HTMLButtonElement\)\) window\.snipPrompt\.answer\(defaultId\)/)
})

test("prompt.html renders text only as text, under a CSP that loads nothing", () => {
  const html = fs.readFileSync(path.join(DESKTOP, "prompt.html"), "utf8")
  assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none';/)
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/)
  assert.match(html, /getElementById\("message"\)\.textContent = /)
  assert.match(html, /getElementById\("detail"\)\.textContent = /)
})

// The app's own code, lifted from main.cjs, run against the macOS model above.
function lift(source, pattern, what) {
  const found = source.match(pattern)
  assert.ok(found, `main.cjs has ${what}`)
  return found[0]
}
function app({ dialog = macDialog(), busy = null, hideThrows = false } = {}) {
  const source = fs.readFileSync(path.join(DESKTOP, "main.cjs"), "utf8")
  const chunks = [
    lift(source, /^const dialogs = createDialogs\(.*\)$/m, "the dialogs wrapper"),
    lift(source, /^async function chooseFolder\(title\) \{\n[\s\S]*?\n\}/m, "chooseFolder"),
    lift(source, /^async function sourceUpdateDialog\(check = false\) \{\n[\s\S]*?\n\}/m, "sourceUpdateDialog"),
    lift(source, /^async function forceQuit\(\) \{\n[\s\S]*?\n\}/m, "forceQuit"),
    lift(source, /^function forceQuitItem\(id\) \{\n[\s\S]*?\n\}/m, "forceQuitItem"),
    lift(source, /^async function drainForQuit\(\) \{\n[\s\S]*?\n\}/m, "drainForQuit"),
    lift(source, /^function quitQuestion\(\) \{\n[\s\S]*?\n\}/m, "quitQuestion"),
    lift(source, /^function showApp\(\) \{\n[\s\S]*?\n\}/m, "showApp"),
    lift(source, /^function beforeQuit\(event\) \{\n[\s\S]*?\n\}/m, "beforeQuit"),
  ]
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), "snip-dialogs-"))
  const { prompts, openPrompt } = fakePrompts()
  const forced = [], launched = [], created = []
  const service = name => ({ stop: async () => {}, forceStop: async () => { forced.push(name) } })
  const windows = [{ hidden: false, isDestroyed: () => false, hide() { this.hidden = true } }, { hidden: false, isDestroyed: () => true, hide() { this.hidden = true } }]
  const electronApp = {
    refused: 0, done: false,
    getPath: () => logs,
    // The quit AppleEvent (Dock Quit, logout, AppleScript quit): AppKit answers -128 while a native modal or sheet is up.
    quit() {
      if (dialog.state.blocksQuit) { this.refused++; return }
      let prevented = false
      context.beforeQuit({ preventDefault: () => { prevented = true } })
      if (!prevented) this.done = true
    },
    exit() { this.done = true },
  }
  const context = vm.createContext({
    createDialogs, promptWindows: () => openPrompt, runQuit, bounded, stopServices, createLog, path, Buffer, JSON, Promise, fs, clearTimeout,
    console: { log: () => {}, error: () => {} },
    dialog, app: electronApp, BrowserWindow: { getAllWindows: () => { if (hideThrows) throw new Error("window list gone"); return windows } }, quitWaiting: null, win: null, createWindow: () => { created.push("main") }, ipcMain: null, identity: { name: "Snip" }, nativeTheme: {},
    accounts: { stopAll: () => {} },
    sourceUpdates: { phase: "available", behind: 2, commits: ["Fix a", "Fix b"], target: "main", check: async () => {}, launch: async () => { launched.push("update") } },
    node: null, shell: { openPath: async () => {} },
    quitting: false, finishedQuit: false, idleTimer: undefined, readyTimer: undefined, refresh: () => {},
    cloudRun: null, shutdown: null, logs: new Set(), CANCELLATION_GRACE_MS: 10, CAPTURE_DRAIN_MS: 50,
    services: { capture: busy ? { ...service("capture"), status: "busy", site: busy.site, stop: () => busy.stopped } : service("capture"), web: service("web"), models: service("models") }, stopModels: async () => {},
    windowStateFile: path.join(logs, "state/window.json"), uiState: {}, position: null, lastUrl: null,
  })
  for (const chunk of chunks) vm.runInContext(chunk, context)
  const finished = async () => {
    for (let i = 0; i < 100 && !electronApp.done; i++) await new Promise(resolve => setTimeout(resolve, 10))
  }
  return { context, dialog, prompts, forced, launched, electronApp, finished, created, windows, run: code => vm.runInContext(code, context), quitLog: () => fs.readFileSync(path.join(logs, "quit.log"), "utf8") }
}

test("with the update offer open, a Dock or AppleScript quit completes and quit.log is written", async () => {
  const target = app()
  const offered = target.context.sourceUpdateDialog()
  assert.equal(target.prompts.length, 1, "the update offer is a prompt window")
  assert.deepEqual([...target.prompts[0].options.buttons], ["Update now", "Later"])
  target.electronApp.quit()
  await target.finished()
  assert.equal(target.electronApp.refused, 0, "the quit was not refused")
  assert.equal(target.electronApp.done, true, "the quit reached its end")
  assert.equal(await within(offered), undefined, "quit closed the update offer")
  assert.deepEqual(target.launched, [], "a closed offer is Later, not Update now")
  assert.match(target.quitLog(), /quit: window state done in \d+ ms/)
})

test("a library folder panel ended by quit never names a library, even when the panel returns a path", async () => {
  const target = app()
  const chosen = target.context.chooseFolder("Locate your Snip library")
  target.electronApp.quit()
  target.dialog.endPanel()
  assert.equal(await chosen, null)
  await target.finished()
  assert.equal(target.electronApp.done, true)
})

test("a library folder the user picks is used", async () => {
  const target = app({ dialog: macDialog({ pick: { canceled: false, filePaths: ["/Users/me/Snip"] } }) })
  const chosen = target.context.chooseFolder("Choose your existing Snip project folder")
  target.dialog.endPanel()
  assert.equal(await chosen, "/Users/me/Snip")
})

test("a Force quit confirmation closed by quit keeps the capture running instead of killing it", async () => {
  const target = app()
  target.context.quitting = true
  const confirm = target.context.forceQuit()
  assert.equal(target.prompts.length, 1)
  target.run("dialogs.closeAll()")
  await within(confirm)
  assert.deepEqual(target.forced, [])
  assert.equal(target.context.finishedQuit, false)
})

test("the menu's Force quit question names the app by its own name", async () => {
  const target = app()
  target.context.identity = { name: "Snip Dev" }
  void target.context.forceQuit()
  assert.match(target.prompts[0].options.detail, /when Snip Dev starts again\.$/)
})

test("Force quit in its confirmation stops everything and exits", async () => {
  const target = app()
  const confirm = target.context.forceQuit()
  target.prompts[0].answer(1)
  await within(confirm)
  assert.deepEqual(target.forced.sort(), ["capture", "models", "web"])
  assert.equal(target.electronApp.done, true)
})

// A quit that waits for a running capture explains itself in Snip's own window, whatever the notification permission.
function waitingQuit({ site = "raycast.com", hideThrows = false } = {}) {
  let finish
  const stopped = new Promise(resolve => (finish = resolve))
  const target = app({ busy: { site, stopped }, hideThrows })
  target.context.CAPTURE_DRAIN_MS = 5000
  target.context.identity = { name: "Snip Dev" }
  target.electronApp.quit()
  return { ...target, finish }
}

test("quitting while a capture runs hides the main windows and at once asks, by name, whether to keep finishing", () => {
  const target = waitingQuit()
  assert.equal(target.windows[0].hidden, true, "the main windows go at once")
  assert.equal(target.windows[1].hidden, false, "a destroyed window is left alone")
  assert.equal(target.prompts.length, 1, "one question window")
  const { message, detail, buttons, defaultId } = target.prompts[0].options
  assert.equal(message, "Stopping the capture of raycast.com")
  assert.equal(detail, [
    "Snip Dev quits by itself once the page in progress is stopped. The capture carries on the next time Snip Dev opens, unless you had paused or stopped it.",
    "Quit now stops it at once; the capture carries on within a couple of minutes of quitting, once Snip Dev is open.",
    "A capture interrupted four times in a row without saving a page stops there and needs Retry.",
  ].join("\n\n"))
  assert.deepEqual([[...buttons], defaultId], [["Wait", "Quit now"], 0])
  assert.doesNotMatch(`${message} ${detail}`, /\bSnip\b(?! Dev)/, "one name throughout: the app's own")

  assert.equal(target.electronApp.done, false, "the quit waits for the capture")
})

test("Wait dismisses the question and the quit goes on waiting, then ends when the capture does", async () => {
  const target = waitingQuit()
  target.prompts[0].answer(0)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(target.electronApp.done, false)
  target.finish()
  await target.finished()
  assert.equal(target.electronApp.done, true)
  assert.deepEqual(target.forced, [])
})

test("Quit now in the quit's question stops everything and exits", async () => {
  const target = waitingQuit()
  target.prompts[0].answer(1)
  await target.finished()
  assert.equal(target.electronApp.done, true)
  assert.deepEqual(target.forced.sort(), ["capture", "models", "web"])
})

test("left unanswered, the question closes by itself when the capture ends and the app exits", async () => {
  const target = waitingQuit()
  target.finish()
  await target.finished()
  assert.equal(target.electronApp.done, true)
  assert.equal(target.prompts[0].closed, true, "closed as Wait")
  assert.deepEqual(target.forced, [])
})

test("the Dock icon during the wait brings the question forward, or asks it again once dismissed, and opens no main window", async () => {
  const target = waitingQuit()
  target.context.showApp()
  assert.equal(target.prompts.length, 1, "the open question is not stacked")
  assert.equal(target.prompts[0].focused, 1, "it is brought to the front")
  target.prompts[0].answer(0)
  await new Promise(resolve => setTimeout(resolve, 10))
  target.context.showApp()
  assert.equal(target.prompts.length, 2, "dismissed, the Dock asks it again")
  assert.equal(target.prompts[1].options.message, "Stopping the capture of raycast.com")
  assert.deepEqual(target.created, [], "no main window during the quit")
  target.finish()
  await target.finished()
  assert.equal(target.electronApp.done, true)
})

test("quitting again during the wait (Cmd+Q, Dock or AppleScript) kills nothing and keeps the question up, in front", async () => {
  const target = waitingQuit()
  target.electronApp.quit()
  assert.equal(target.prompts[0].closed, false, "the question stays")
  assert.equal(target.prompts[0].focused, 1)
  assert.equal(target.prompts.length, 1)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(target.forced, [])
  assert.equal(target.electronApp.done, false)
  target.finish()
  await target.finished()
  assert.equal(target.electronApp.done, true)
})

test("the question still shows when the windows cannot be listed to hide", () => {
  const target = waitingQuit({ hideThrows: true })
  assert.equal(target.prompts[0].options.message, "Stopping the capture of raycast.com")
})

test("while a quit waits for a capture, the app menu's Quit stays enabled so Cmd+Q brings the question back", () => {
  const source = fs.readFileSync(path.join(DESKTOP, "main.cjs"), "utf8")
  assert.match(source, /\{ label: `Quit \$\{identity\.name\}`, enabled: !quitting \|\| !!quitWaiting, accelerator: "Cmd\+Q"/)
})

test("a capture agent that did not send its site still gets a plain question", () => {
  const target = waitingQuit({ site: null })
  assert.equal(target.prompts[0].options.message, "Stopping a capture")
})

test("a quit with no capture running asks nothing, hides nothing and exits as before", async () => {
  for (const status of [undefined, "idle", "connecting", "disconnected", "stopped"]) {
    const target = app()
    target.context.services.capture.status = status
    target.electronApp.quit()
    assert.equal(target.prompts.length, 0, String(status))
    assert.equal(target.windows[0].hidden, false, String(status))
    await target.finished()
    assert.equal(target.electronApp.done, true, String(status))
  }
})

test("a stop already finishing a capture at quit gets the question too; a stopped agent with a stale site does not", async () => {
  const stopping = app()
  Object.assign(stopping.context.services.capture, { status: "stopping", site: "stripe.com" })
  stopping.electronApp.quit()
  assert.equal(stopping.prompts[0].options.message, "Stopping the capture of stripe.com")
  for (const [status, site] of [["stopping", null], ["stopped", "stripe.com"]]) {
    const target = app()
    Object.assign(target.context.services.capture, { status, site })
    target.electronApp.quit()
    assert.equal(target.prompts.length, 0, status)
  }
})

test("a library folder panel opened after quit began is cancelled too", async () => {
  const target = app()
  target.context.quitting = true
  const chosen = target.context.chooseFolder("Locate your Snip library")
  target.dialog.endPanel()
  assert.equal(await chosen, null)
})

test("the Force quit item is always in both menus by id, shown only while a quit or stop is finishing", () => {
  const source = fs.readFileSync(path.join(DESKTOP, "main.cjs"), "utf8")
  assert.match(source, /forceQuitItem\("snip-force-quit"\)/)
  assert.match(source, /forceQuitItem\("snip-force-quit-tray"\)/)
  const target = app()
  target.context.services.capture.stopping = false
  const idle = target.context.forceQuitItem("snip-force-quit")
  assert.deepEqual([idle.id, idle.visible], ["snip-force-quit", false])
  target.context.quitting = true
  assert.equal(target.context.forceQuitItem("snip-force-quit").visible, true)
})
