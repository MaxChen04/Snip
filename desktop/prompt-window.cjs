const path = require("node:path")

const WIDTH = 420

/**
 * A message box as an ordinary, non-modal Snip window (prompt.html). It never blocks the main process or quit:
 * closing the window, or close(), answers with cancelId.
 */
function promptWindows({ BrowserWindow, ipcMain, app, title, background }) {
  const open = new Map()
  const owner = event => open.get(event.sender.id)
  ipcMain.on("snip:prompt-answer", (event, index) => {
    const prompt = owner(event)
    if (prompt && Number.isInteger(index) && index >= 0 && index < prompt.count) prompt.settle(index)
  })
  ipcMain.on("snip:prompt-size", (event, height) => {
    const prompt = owner(event)
    if (prompt && Number.isFinite(height) && !prompt.window.isDestroyed()) prompt.window.setContentSize(WIDTH, Math.min(Math.max(Math.ceil(height), 120), 600))
  })
  return function openPrompt({ message, detail, buttons, defaultId, cancelId }) {
    const window = new BrowserWindow({
      width: WIDTH, height: 180, useContentSize: true, show: false, title: title(),
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false, backgroundColor: background(),
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, "preload-prompt.cjs") },
    })
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    window.webContents.on("will-navigate", event => event.preventDefault())
    const id = window.webContents.id
    let settle
    const result = new Promise(resolve => {
      settle = index => {
        if (!open.has(id)) return
        open.delete(id)
        resolve(index)
        if (!window.isDestroyed()) window.destroy()
      }
    })
    open.set(id, { window, settle, count: buttons.length })
    window.on("closed", () => settle(cancelId))
    window.once("ready-to-show", () => {
      app.dock?.show()
      window.show()
      window.focus()
    })
    const query = { message, detail, buttons: JSON.stringify(buttons), defaultId: String(defaultId), cancelId: String(cancelId) }
    void window.loadFile(path.join(__dirname, "prompt.html"), { query }).catch(() => settle(cancelId))
    return { result, close: () => settle(cancelId), focus: () => { if (!window.isDestroyed()) { window.show(); window.focus() } } }
  }
}

module.exports = { promptWindows, WIDTH }
