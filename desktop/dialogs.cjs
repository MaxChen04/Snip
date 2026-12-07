/**
 * Every dialog Snip shows goes through here, attached to a window as a sheet.
 * On macOS a message box with no parent window runs app-modal (-[NSAlert runModal]) inside the calling JS stack, so node's
 * event loop stops while it is up: child exits are not reaped, signals and timers do not run, and quit is refused.
 * A sheet is asynchronous, and closeAll answers every open message box as cancelled so quit is never held by one.
 */
function createDialogs({ dialog, parent }) {
  const open = new Set()
  function attach(window) {
    if (!window || window.isDestroyed()) throw new Error("A dialog needs a window to attach to.")
    return window
  }
  async function messageBox(options, window = parent()) {
    const entry = { abort: new AbortController() }
    const sheet = attach(window)
    open.add(entry)
    const cancel = () => entry.abort.abort()
    sheet.once("closed", cancel)
    try { return await dialog.showMessageBox(sheet, { ...options, signal: entry.abort.signal }) }
    finally { open.delete(entry); sheet.removeListener("closed", cancel) }
  }
  async function openDialog(options, window = parent()) {
    const entry = {}
    const sheet = attach(window)
    open.add(entry)
    try { return await dialog.showOpenDialog(sheet, options) }
    finally { open.delete(entry) }
  }
  /** Open message boxes resolve as if cancelled; an open-folder sheet ends when its window closes at the end of quit. */
  function closeAll() {
    for (const entry of open) entry.abort?.abort()
  }
  return { messageBox, openDialog, closeAll, get open() { return open.size } }
}

module.exports = { createDialogs }
