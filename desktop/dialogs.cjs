/**
 * Every dialog Snip shows goes through here, and none of them is a native message box.
 * On macOS a native message box is either app-modal (-[NSAlert runModal] inside the calling JS stack, which stops node's
 * event loop: no child reaping, signals, timers or quit) or a sheet, and AppKit refuses the quit AppleEvent (Dock Quit,
 * logout, restart) while a sheet is up, before Electron's before-quit can close it. So a message box is an ordinary Snip
 * window (openPrompt), and the folder picker is a free-standing panel: Electron opens it with beginWithCompletionHandler
 * when it has no parent window, neither modal nor a sheet.
 */
function createDialogs({ dialog, openPrompt }) {
  const open = new Set()
  /** Resolves { response } with the button index, or cancelId when the window is closed or closeAll runs. */
  async function messageBox({ message, detail = "", buttons = [], defaultId = 0, cancelId = 0 }) {
    const labels = buttons.length ? buttons : ["OK"]
    const duplicate = [...open].find(entry => entry.message === message)
    if (duplicate) {
      duplicate.focus()
      return { response: cancelId }
    }
    const prompt = openPrompt({ message, detail, buttons: labels, defaultId, cancelId })
    const entry = { message, focus: () => prompt.focus(), close: () => prompt.close() }
    open.add(entry)
    try { return { response: await prompt.result } }
    finally { open.delete(entry) }
  }
  /** A folder or file the user picked, or { canceled: true }: also when the panel ended because Snip closed it or is quitting. */
  async function openDialog(options) {
    const entry = { cancelled: false, focus: () => {}, close: () => { entry.cancelled = true } }
    open.add(entry)
    try {
      const choice = await dialog.showOpenDialog(options)
      return entry.cancelled || choice.canceled || !choice.filePaths?.length ? { canceled: true, filePaths: [] } : choice
    } finally { open.delete(entry) }
  }
  function closeAll() {
    for (const entry of open) entry.close()
  }
  return { messageBox, openDialog, closeAll, get open() { return open.size } }
}

module.exports = { createDialogs }
