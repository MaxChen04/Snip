// The main window reads the search models' state for its first-download notice; only Settings can turn models on or off.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const source = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
const functionSource = name => {
  const match = source.match(new RegExp(`^(?:async )?function ${name}\\([^\\n]*\\) \\{\\n[\\s\\S]*?\\n\\}`, "m"))
  assert.ok(match, `missing ${name}`)
  return match[0]
}
const plain = value => JSON.parse(JSON.stringify(value))

test("the main window's preload exposes the models' state and progress, and no action", () => {
  const invoked = [], listeners = new Map()
  let bridge
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../preload.cjs"), "utf8"), {
    process: { argv: [] },
    window: { addEventListener: () => {} },
    require: id => {
      assert.equal(id, "electron")
      return {
        contextBridge: { exposeInMainWorld: (name, value) => { if (name === "snipModels") bridge = value } },
        ipcRenderer: {
          invoke: (...args) => invoked.push(args),
          send: () => {},
          on: (channel, handler) => listeners.set(channel, handler),
          removeListener: (channel, handler) => { if (listeners.get(channel) === handler) listeners.delete(channel) },
        },
      }
    },
  })
  assert.ok(bridge, "snipModels is exposed")
  assert.deepEqual(Object.keys(bridge).sort(), ["onProgress", "state"])
  bridge.state("ignored")
  assert.deepEqual(plain(invoked), [["snip:models-state", {}]])
  const seen = []
  const stop = bridge.onProgress(state => seen.push(state))
  listeners.get("snip:models-progress")({}, { available: true, running: true })
  stop()
  assert.equal(listeners.has("snip:models-progress"), false)
  assert.deepEqual(seen, [{ available: true, running: true }])
})

function setup() {
  const handlers = new Map(), sent = [], calls = []
  const win = { isDestroyed: () => false, webContents: { getURL: () => "http://localhost:5199/", send: (channel, payload) => sent.push({ to: "main", channel, payload }) } }
  const context = vm.createContext({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    trustedSettingsSender: event => event?.from === "settings",
    trustedSender: event => event?.from === "main",
    modelsCalls: { state: async () => ({ available: true, running: true, models: {} }), action: async (id, verb) => { calls.push([id, verb]); return { state: "off" } } },
    sendToSettings: (channel, payload) => sent.push({ to: "settings", channel, payload }),
    win,
    services: { web: { url: "http://localhost:5199" } },
    isGallery: url => url.startsWith("http://localhost:5199/"),
    pins: new Map([[win, { role: "local", origin: "http://localhost:5199" }]]),
  })
  for (const name of ["registerModelsIpc", "sendModelsProgress"]) vm.runInContext(functionSource(name), context)
  context.registerModelsIpc()
  return { context, handlers, sent, calls, win }
}

test("the main window may read the models' state but not act on them; Settings may do both", async () => {
  const { handlers, calls } = setup()
  assert.deepEqual(plain(await handlers.get("snip:models-state")({ from: "main" }, {})), { available: true, running: true, models: {} })
  assert.deepEqual(plain(await handlers.get("snip:models-state")({ from: "settings" }, {})), { available: true, running: true, models: {} })
  assert.deepEqual(plain(await handlers.get("snip:models-state")({ from: "elsewhere" }, {})), { error: "untrusted" })
  for (const verb of ["enable", "cancel", "disable"]) {
    assert.deepEqual(plain(await handlers.get(`snip:models-${verb}`)({ from: "main" }, { id: "bge-small" })), { error: "untrusted" }, verb)
    assert.deepEqual(plain(await handlers.get(`snip:models-${verb}`)({ from: "settings" }, { id: "bge-small" })), { state: "off" }, verb)
  }
  assert.deepEqual(plain(calls), [["bge-small", "enable"], ["bge-small", "cancel"], ["bge-small", "disable"]])
})

test("model progress reaches Settings and the local main window on the gallery, never a cloud window", () => {
  const { context, sent, win } = setup()
  context.sendModelsProgress({ available: true, running: true })
  assert.deepEqual(sent.map(entry => `${entry.to}:${entry.channel}`), ["settings:snip:models-progress", "main:snip:models-progress"])
  sent.length = 0
  win.webContents.getURL = () => "http://localhost:5199/elsewhere"
  context.isGallery = () => false
  context.sendModelsProgress({ available: true, running: true })
  assert.deepEqual(sent.map(entry => entry.to), ["settings"], "not off the gallery")
  sent.length = 0
  context.isGallery = url => url.startsWith("http://localhost:5199/")
  context.pins.set(win, { role: "cloud", origin: "https://library.test" })
  context.sendModelsProgress({ available: true, running: true })
  assert.deepEqual(sent.map(entry => entry.to), ["settings"])
})
