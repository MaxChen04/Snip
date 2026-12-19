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
    if (prompt && Number.isInteger(index) && ((index >= 0 && index < prompt.count) || index === prompt.cancelId)) prompt.settle(index)
  })
  ipcMain.on("snip:prompt-size", (event, height) => {
    const prompt = owner(event)
    if (!prompt || !Number.isFinite(height) || prompt.window.isDestroyed()) return
    prompt.window.setContentSize(WIDTH, Math.min(Math.max(Math.ceil(height), 120), 600))
    if (!prompt.shown) prompt.window.center()
    prompt.show()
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
    // Shown first, so macOS has a window to activate; then Snip is made the frontmost app, even from behind another app (a Dock
    // or menu-bar quit), and the page gets keyboard focus, so Return answers the default button at once. The dock is not shown:
    // the main window's close hides it, and a prompt must not undo that.
    const front = () => {
      window.show()
      window.moveTop()
      app.focus({ steal: true })
      window.focus()
      window.webContents.focus()
    }
    const prompt = { window, settle, count: buttons.length, cancelId, shown: false, show: () => {
      if (prompt.shown || window.isDestroyed()) return
      prompt.shown = true
      front()
    } }
    open.set(id, prompt)
    window.on("closed", () => settle(cancelId))
    window.once("ready-to-show", () => setTimeout(prompt.show, 100))
    const query = { message, detail, buttons: JSON.stringify(buttons), defaultId: String(defaultId), cancelId: String(cancelId) }
    void window.loadFile(path.join(__dirname, "prompt.html"), { query }).catch(() => settle(cancelId))
    // Brought forward from behind other apps; one not laid out yet shows itself, centred, when it is ready.
    const focus = () => {
      if (prompt.shown && !window.isDestroyed()) front()
    }
    return { result, close: () => settle(cancelId), focus }
  }
}

module.exports = { promptWindows, WIDTH }
