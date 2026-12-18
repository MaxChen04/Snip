// A quit that waits for a running capture says so at once: the windows hide and one notification names the site and says
// Force quit is in the menu bar. A second quit changes nothing, and the capture still drains as before.
//
// main.cjs needs Electron to load, so beforeQuit and quitNotice are lifted out of its source and run against stand-ins.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const source = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
const lift = (name) => {
  const found = source.match(new RegExp(`^function ${name}\\(.*\\) \\{\\n[\\s\\S]*?\\n\\}`, "m"))
  assert.ok(found, `main.cjs has no ${name}`)
  return found[0]
}

function quitApp({ status = "busy", site = "lemonde.fr", notifications = true } = {}) {
  const windows = [{ hidden: false, destroyed: false }, { hidden: false, destroyed: true }].map((w) => ({ ...w, isDestroyed: () => w.destroyed, hide() { this.hidden = true } }))
  const shown = []
  const calls = { drains: 0, quits: 0, forceQuits: 0, stops: 0 }
  class Notification {
    constructor(options) {
      if (!notifications) throw new Error("notifications are not permitted")
      this.options = options
      this.handlers = {}
    }
    on(event, fn) { this.handlers[event] = fn }
    show() { shown.push(this) }
  }
  const context = vm.createContext({
    services: { capture: { status, site, stop: () => calls.stops++, forceStop: () => calls.stops++ } },
    identity: { name: "Snip Dev" },
    BrowserWindow: { getAllWindows: () => windows },
    Notification,
    console: { error: () => {} },
    accounts: { stopAll: () => {} },
    dialogs: { closeAll: () => {} },
    // The drain is the existing quit path; here it never ends, as while a capture finishes.
    drainForQuit: () => { calls.drains++; return new Promise(() => {}) },
    forceQuit: async () => { calls.forceQuits++ },
    app: { quit: () => calls.quits++ },
    quitting: false,
    finishedQuit: false,
    quitNote: null,
  })
  vm.runInContext(`${lift("quitNotice")}\n${lift("beforeQuit")}`, context)
  const quit = () => {
    const event = { prevented: false, preventDefault() { this.prevented = true } }
    context.beforeQuit(event)
    return event
  }
  return { quit, windows, shown, calls }
}

test("quitting while a capture runs hides the windows at once and posts one notification naming the site and Force quit", () => {
  const { quit, windows, shown, calls } = quitApp()
  assert.equal(quit().prevented, true, "the quit still waits for the capture")
  assert.deepEqual(windows.map((w) => w.hidden), [true, false], "every live window is hidden")
  assert.equal(shown.length, 1)
  assert.match(shown[0].options.body, /^Snip Dev is finishing the capture of lemonde\.fr before it quits\. Force quit is in the menu bar\.$/)
  assert.equal(calls.drains, 1)

  // Clicking it asks the menu's Force quit question; nothing is forced by the notification itself.
  shown[0].handlers.click()
  assert.equal(calls.forceQuits, 1)
})

test("a second Cmd+Q while the capture finishes changes nothing: no second notice, no force, the same single drain", () => {
  const { quit, shown, calls } = quitApp()
  quit()
  assert.equal(quit().prevented, true)
  assert.equal(shown.length, 1)
  assert.deepEqual(calls, { drains: 1, quits: 0, forceQuits: 0, stops: 0 })
})

test("a notification that cannot be made (it throws) still leaves the windows hidden and the quit going on", () => {
  const { quit, windows, shown, calls } = quitApp({ notifications: false })
  quit()
  assert.equal(windows[0].hidden, true)
  assert.equal(shown.length, 0)
  assert.equal(calls.drains, 1)
})

test("an idle quit shows nothing new and keeps the windows as they are until it ends", () => {
  for (const status of ["idle", "stopped", "connecting", "disconnected"]) {
    const { quit, windows, shown, calls } = quitApp({ status })
    quit()
    assert.equal(windows[0].hidden, false, status)
    assert.equal(shown.length, 0, status)
    assert.equal(calls.drains, 1, status)
  }
})

test("a stop already finishing a capture at quit gets the notice too; a stopped agent with a stale site does not", () => {
  const stopping = quitApp({ status: "stopping", site: "stripe.com" })
  stopping.quit()
  assert.match(stopping.shown[0].options.body, /capture of stripe\.com/)
  for (const [status, site] of [["stopping", null], ["stopped", "stripe.com"]]) {
    const { quit, shown, windows } = quitApp({ status, site })
    quit()
    assert.equal(shown.length, 0, status)
    assert.equal(windows[0].hidden, false, status)
  }
})

test("a capture agent that does not send its site is named plainly", () => {
  const { quit, shown } = quitApp({ site: null })
  quit()
  assert.match(shown[0].options.body, /finishing the capture of a site before it quits/)
})
