// The saved Google sign-in as the app handles it: the gallery lists it from the file's header without reading a cookie, adds it
// through the sign-in child, cancels it, and removes it. Only the local gallery may ask; the capture agent alone gets the folder.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { EventEmitter } = require("node:events")
const { spawn } = require("node:child_process")
const { createRequire } = require("node:module")
const { accountsDir, listAccounts, accountsBridge, sweepProfiles } = require("../accounts.cjs")
const { serviceEnv } = require("../cloud-state.cjs")

const ROOT = path.resolve(__dirname, "../..")
const folder = t => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "snip-accounts-")), "accounts")
  fs.mkdirSync(dir, { mode: 0o700 })
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }))
  return dir
}
const write = (dir, name, body, mode = 0o600) => fs.writeFileSync(path.join(dir, name), typeof body === "string" ? body : JSON.stringify(body), { mode })
const google = (expiresAt = "2027-12-06T00:00:00.000Z") => ({ provider: "google", name: "Google", domains: ["google.com"], savedAt: "2026-12-06T00:00:00.000Z", expiresAt, state: { cookies: [{ name: "SID", value: "secret-cookie-value", domain: ".google.com" }], origins: [] } })

test("the gallery lists the account from its header, and never a cookie", t => {
  const dir = folder(t)
  assert.equal(accountsDir("/Users/me/Library/Application Support/Snip"), "/Users/me/Library/Application Support/Snip/accounts")
  assert.deepEqual(listAccounts(path.join(dir, "missing")), [])
  write(dir, "google.json", google())
  const listed = listAccounts(dir, Date.parse("2026-12-07T00:00:00Z"))
  assert.deepEqual(listed, [{ provider: "google", name: "Google", domains: ["google.com"], savedAt: "2026-12-06T00:00:00.000Z", expired: false }])
  assert.ok(!JSON.stringify(listed).includes("secret-cookie-value"))
  assert.equal(listAccounts(dir, Date.parse("2028-01-01T00:00:00Z"))[0].expired, true, "past its last sign-in cookie")
  write(dir, "google.json", google(null))
  assert.equal(listAccounts(dir, Date.parse("2030-01-01T00:00:00Z"))[0].expired, false, "a session sign-in has no date to pass")
})

test("a file others can read, a link, a misnamed file or a sign-in profile is not listed", t => {
  const dir = folder(t)
  write(dir, "google.json", google(), 0o644)
  assert.deepEqual(listAccounts(dir), [])
  fs.rmSync(path.join(dir, "google.json"))
  write(path.dirname(dir), "elsewhere.json", google())
  fs.symlinkSync(path.join(path.dirname(dir), "elsewhere.json"), path.join(dir, "google.json"))
  assert.deepEqual(listAccounts(dir), [])
  fs.rmSync(path.join(dir, "google.json"))
  write(dir, "other.json", google())
  write(dir, "broken.json", "{")
  fs.mkdirSync(path.join(dir, ".sign-in-abc"))
  assert.deepEqual(listAccounts(dir), [])
  write(dir, "google.json", { ...google(), domains: ["google.com", "evil example", 4] })
  assert.deepEqual(listAccounts(dir)[0].domains, ["google.com"])
})

function fakeChild() {
  const child = new EventEmitter()
  child.connected = true
  child.sent = []
  child.killed = []
  child.send = message => (child.sent.push(message), true)
  child.kill = signal => child.killed.push(signal)
  return child
}

test("one sign-in at a time: a second Add joins the open window, and both callers get its result", async t => {
  const dir = folder(t)
  const children = []
  const notes = []
  const bridge = accountsBridge({ dir, spawn: () => { const c = fakeChild(); children.push(c); return c }, notify: p => notes.push(p.status) })
  const first = bridge.add("google")
  const again = bridge.add("google")
  assert.equal(children.length, 1, "no second Chrome window")
  assert.equal(bridge.list().adding, "google")
  assert.deepEqual(await bridge.add("nope/../x"), { status: "failed", error: "Unknown account type." })
  write(dir, "google.json", google())
  children[0].emit("message", { type: "snip:sign-in", status: "saved" })
  children[0].emit("close", 0)
  assert.deepEqual(await first, { status: "saved" })
  assert.deepEqual(await again, { status: "saved" })
  assert.deepEqual(notes, ["opening", "saved"])
  assert.deepEqual(bridge.list(), { accounts: listAccounts(dir), adding: null })
  assert.equal(bridge.list().accounts.length, 1)
})

test("the child's messages decide the result; a child that dies says so", async t => {
  const dir = folder(t)
  let child
  const notes = []
  const bridge = accountsBridge({ dir, spawn: () => (child = fakeChild()), notify: p => notes.push(p.status) })
  const added = bridge.add("google")
  child.emit("message", { type: "snip:sign-in", status: "waiting" })
  child.emit("message", { type: "other", status: "saved" })
  child.emit("message", { type: "snip:sign-in", status: "bogus" })
  assert.equal(bridge.cancel().cancelled, true)
  assert.deepEqual(child.sent, [{ type: "snip:cancel" }])
  child.emit("message", { type: "snip:sign-in", status: "cancelled" })
  child.emit("close", 0)
  assert.deepEqual(await added, { status: "cancelled" })
  assert.deepEqual(notes, ["opening", "waiting", "cancelled"])
  assert.equal(bridge.busy(), false)
  assert.deepEqual(bridge.cancel(), { cancelled: false })

  const crashed = bridge.add("google")
  child.connected = false
  bridge.cancel()
  assert.deepEqual(child.killed, ["SIGTERM"], "a child that lost its channel is stopped by signal")
  child.emit("close", null, "SIGKILL")
  assert.deepEqual(await crashed, { status: "failed", error: "The sign-in window stopped unexpectedly." })

  const missing = accountsBridge({ dir, spawn: () => { throw new Error("Snip is still starting. Try again in a moment.") } })
  assert.deepEqual(await missing.add("google"), { status: "failed", error: "Snip is still starting. Try again in a moment." })
})

test("an old throwaway sign-in profile is deleted when the app starts, and nothing else is, not the kept profile", t => {
  const dir = folder(t)
  write(dir, "google.json", google())
  fs.mkdirSync(path.join(dir, "google-profile", "Default"), { recursive: true })
  fs.mkdirSync(path.join(dir, ".sign-in-old", "Default"), { recursive: true })
  write(path.join(dir, ".sign-in-old", "Default"), "Cookies", "old session")
  write(dir, ".google-0123.tmp", "{")
  // A first sign-in that was killed leaves a profile with no saved copy: it goes too.
  fs.mkdirSync(path.join(dir, "other-profile", "Default"), { recursive: true })
  assert.equal(sweepProfiles(dir), 3)
  assert.deepEqual(fs.readdirSync(dir).sort(), ["google-profile", "google.json"])
  assert.equal(sweepProfiles(path.join(dir, "missing")), 0)
})

test("Remove deletes that account's saved copy and Chrome profile, and nothing else", async t => {
  const dir = folder(t)
  write(dir, "google.json", google())
  fs.mkdirSync(path.join(dir, "google-profile", "Default"), { recursive: true })
  write(path.join(dir, "google-profile", "Default"), "Login Data", "what Chrome saved")
  write(path.dirname(dir), "google.json", google())
  const notes = []
  const bridge = accountsBridge({ dir, spawn: fakeChild, notify: p => notes.push(p.status) })
  assert.deepEqual(await bridge.remove("../google"), { removed: false })
  assert.ok(fs.existsSync(path.join(path.dirname(dir), "google.json")))
  assert.deepEqual(await bridge.remove("google"), { removed: true })
  assert.deepEqual(fs.readdirSync(dir), [], "the file and the whole profile are gone")
  assert.deepEqual(await bridge.remove("google"), { removed: true }, "nothing is left, so it is removed")
  assert.deepEqual(bridge.list(), { accounts: [], adding: null })
  assert.deepEqual(notes, ["removed", "removed"])
  // A profile with no saved copy (a sign-in that never finished) is removed too.
  fs.mkdirSync(path.join(dir, "google-profile"))
  assert.deepEqual(await bridge.remove("google"), { removed: true })
})

test("Remove waits for a running sign-in or refresh to close its Chrome before deleting", async t => {
  const dir = folder(t)
  write(dir, "google.json", google())
  fs.mkdirSync(path.join(dir, "google-profile"))
  let child
  const bridge = accountsBridge({ dir, spawn: () => (child = fakeChild()) })
  void bridge.refresh("google")
  const removing = bridge.remove("google")
  assert.deepEqual(child.sent, [{ type: "snip:cancel" }])
  assert.ok(fs.existsSync(path.join(dir, "google-profile")), "nothing is deleted while its Chrome may still be writing")
  child.emit("message", { type: "snip:sign-in", status: "cancelled" })
  assert.deepEqual(await removing, { removed: true })
  assert.deepEqual(fs.readdirSync(dir), [])
})

test("the quiet refresh never shows a waiting state or a problem, tells the windows only of a newer copy or an ended session, and yields to Add", async t => {
  const dir = folder(t)
  const children = []
  const notes = []
  const modes = []
  const bridge = accountsBridge({ dir, spawn: (provider, mode) => { modes.push(mode); const c = fakeChild(); children.push(c); return c }, notify: p => notes.push(p.status) })
  const first = bridge.refresh("google")
  assert.equal(await bridge.refresh("google"), null, "one at a time")
  children[0].emit("message", { type: "snip:sign-in", status: "saved" })
  assert.deepEqual(await first, { status: "saved" })
  assert.deepEqual(notes, ["refreshed"])

  const second = bridge.refresh("google")
  assert.deepEqual(bridge.list().adding, null, "a refresh is not a sign-in the windows wait on")
  assert.deepEqual(bridge.cancel(), { cancelled: false }, "Cancel in the windows is for the sign-in window only")
  children[1].emit("message", { type: "snip:sign-in", status: "failed", error: "Chrome stopped answering." })
  await second
  const third = bridge.refresh("google")
  children[2].emit("message", { type: "snip:sign-in", status: "signed-out" })
  assert.deepEqual(await third, { status: "signed-out" })
  assert.deepEqual(notes, ["refreshed", "refreshed"], "a failed refresh changes nothing on screen; a signed-out one reloads the list")

  void bridge.refresh("google")
  const adding = bridge.add("google")
  await new Promise(r => setImmediate(r))
  assert.deepEqual(children[3].sent, [{ type: "snip:cancel" }], "Add stops the refresh, which uses the same profile")
  assert.equal(children.length, 4, "the window waits for the refresh's Chrome to close")
  children[3].emit("message", { type: "snip:sign-in", status: "cancelled" })
  await new Promise(r => setImmediate(r))
  assert.equal(children.length, 5)
  assert.equal(await bridge.refresh("google"), null, "no refresh while the window is open")
  children[4].emit("message", { type: "snip:sign-in", status: "saved" })
  assert.deepEqual(await adding, { status: "saved" })
  assert.deepEqual(modes, ["refresh", "refresh", "refresh", "refresh", undefined])
  assert.deepEqual(notes, ["refreshed", "refreshed", "opening", "saved"])
})

test("a saved copy is refreshed once it is 6 hours old, at most every 6 hours, and not again after Google ended the session", async t => {
  const dir = folder(t)
  const six = 6 * 60 * 60 * 1000
  const children = []
  const bridge = accountsBridge({ dir, spawn: () => { const c = fakeChild(); children.push(c); return c } })
  assert.equal(await bridge.refreshIfDue("google", six), null, "nothing to refresh without a saved copy")
  write(dir, "google.json", google())
  const saved = Date.parse("2026-12-06T00:00:00.000Z")
  assert.equal(await bridge.refreshIfDue("google", six, saved + six - 1), null)
  const first = bridge.refreshIfDue("google", six, saved + six)
  children[0].emit("message", { type: "snip:sign-in", status: "failed", error: "Chrome stopped answering." })
  await first
  assert.equal(await bridge.refreshIfDue("google", six, saved + six + 30 * 60_000), null, "a failed attempt waits 6 hours, not 30 minutes")
  const second = bridge.refreshIfDue("google", six, saved + 2 * six)
  children[1].emit("message", { type: "snip:sign-in", status: "signed-out" })
  assert.deepEqual(await second, { status: "signed-out" })
  assert.equal(await bridge.refreshIfDue("google", six, saved + 10 * six), null, "after Google ended the session, nothing until a new sign-in")
  write(dir, "google.json", { ...google(), savedAt: new Date(saved + 10 * six).toISOString() })
  assert.equal(await bridge.refreshIfDue("google", six, saved + 10 * six + 1), null, "a new sign-in is fresh")
  const third = bridge.refreshIfDue("google", six, saved + 11 * six)
  assert.equal(children.length, 3, "a new sign-in starts the schedule again")
  children[2].emit("message", { type: "snip:sign-in", status: "saved" })
  assert.deepEqual(await third, { status: "saved" })
})

test("Remove reports what it could not delete, and still tells the windows", async t => {
  const dir = folder(t)
  write(dir, "google.json", google())
  fs.mkdirSync(path.join(dir, "google-profile", "Default"), { recursive: true })
  const notes = []
  const bridge = accountsBridge({ dir, spawn: fakeChild, notify: p => notes.push(p.status) })
  const rm = fs.promises.rm
  fs.promises.rm = async (target, options) => (target.endsWith("google-profile") ? undefined : rm(target, options))
  try {
    assert.deepEqual(await bridge.remove("google"), { removed: false, error: "Snip couldn’t delete everything. Try again." })
  } finally {
    fs.promises.rm = rm
  }
  assert.deepEqual(notes, ["removed"])
  assert.equal(bridge.list().accounts.length, 1, "the account, and its Remove, stay on screen while anything is left")
  assert.deepEqual(await bridge.remove("google"), { removed: true })
})

test("nothing starts while Remove runs: a refresh would save the copy again, a sign-in would lose its profile", async t => {
  const dir = folder(t)
  write(dir, "google.json", google())
  fs.mkdirSync(path.join(dir, "google-profile"))
  const children = []
  const bridge = accountsBridge({ dir, spawn: () => { const c = fakeChild(); children.push(c); return c } })
  const rm = fs.promises.rm
  let release
  const held = new Promise(resolve => (release = resolve))
  fs.promises.rm = async (target, options) => { await held; return rm(target, options) }
  let removed
  try {
    removed = bridge.remove("google")
    assert.equal(await bridge.refresh("google"), null)
    assert.equal(await bridge.refreshIfDue("google", 1, Date.now() + 1e12), null)
    const adding = bridge.add("google")
    await new Promise(r => setImmediate(r))
    assert.equal(children.length, 0, "Add waits for Remove")
    release()
    assert.deepEqual(await removed, { removed: true })
    await new Promise(r => setImmediate(r))
    assert.equal(children.length, 1, "then the window opens")
    children[0].emit("message", { type: "snip:sign-in", status: "cancelled" })
    await adding
  } finally {
    release()
    fs.promises.rm = rm
  }
})

test("a refresh that finds the session ended shows it in the account menu until the next sign-in", async t => {
  const dir = folder(t)
  write(dir, "google.json", google())
  const notes = []
  let child
  const bridge = accountsBridge({ dir, spawn: () => (child = fakeChild()), notify: p => notes.push(p.status) })
  const refreshing = bridge.refreshIfDue("google", 1, Date.now())
  child.emit("message", { type: "snip:sign-in", status: "signed-out" })
  await refreshing
  assert.deepEqual(notes, ["refreshed"], "the windows reload the list")
  assert.equal(bridge.list().accounts[0].signedOut, true)
  write(dir, "google.json", { ...google(), savedAt: new Date().toISOString() })
  assert.equal(bridge.list().accounts[0].signedOut, undefined, "a new sign-in clears it")
})

test("the real sign-in child answers over IPC the way the bridge reads it", async t => {
  const dir = folder(t)
  const tsx = createRequire(path.join(ROOT, "package.json")).resolve("tsx")
  // An unknown account type stops before Chrome is looked for, so no browser opens here.
  const bridge = accountsBridge({ dir, spawn: provider => spawn(process.execPath, ["--import", tsx, path.join(ROOT, "capture/src/sign-in-main.ts"), provider, dir], { cwd: path.join(ROOT, "capture"), stdio: ["ignore", "ignore", "pipe", "ipc"] }) })
  assert.deepEqual(await bridge.add("unknown"), { status: "failed", error: "Unknown account type." })
})

test("only the local capture agent is told where the accounts are, and never by the shell that launched the app", () => {
  const base = { PATH: process.env.PATH, SNIP_ACCOUNTS_DIR: "/somewhere/else" }
  assert.equal(serviceEnv({ key: "capture", base, port: 5173, mode: "local", accountsDir: "/app/accounts" }).SNIP_ACCOUNTS_DIR, "/app/accounts")
  assert.equal(serviceEnv({ key: "capture", base, port: 5173, mode: "cloud", accountsDir: "/app/accounts" }).SNIP_ACCOUNTS_DIR, undefined, "in cloud mode any signed-in device could queue a capture")
  assert.equal(serviceEnv({ key: "web", base, port: 5173, mode: "local", accountsDir: "/app/accounts" }).SNIP_ACCOUNTS_DIR, undefined)
  assert.equal(serviceEnv({ key: "models", base, port: 5173, mode: "local", accountsDir: "/app/accounts" }).SNIP_ACCOUNTS_DIR, undefined)
  assert.equal(serviceEnv({ key: "capture", base, port: 5173, mode: "local" }).SNIP_ACCOUNTS_DIR, undefined)
})

test("only the local gallery lists, adds and removes it; the account folder is the app's, not the library's", () => {
  const main = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
  assert.match(main, /ipcMain\.handle\("snip:accounts-list", guard\(local\(/, "nothing is offered in cloud mode")
  assert.match(main, /ipcMain\.handle\("snip:accounts-add", guard\(local\(/)
  assert.match(main, /if \(!node \|\| mode\(\) === "cloud"\) return\n  void accounts\.refreshIfDue\("google", ACCOUNT_REFRESH_MS\)/, "the quiet refresh runs in local mode only")
  assert.match(main, /ACCOUNT_REFRESH_MS = 6 \* 60 \* 60 \* 1000/)
  assert.match(main, /ipcMain\.handle\("snip:accounts-remove", guard\(\(\{ provider \}\) => accounts\.remove\(provider\)\)\)/)
  assert.match(main, /function guardedHandler\(trusted, handler\) \{\n  return async \(event, payload = \{\}\) => \{\n    if \(!trusted\(event\)\) return \{ error: "untrusted" \}/, "guardedHandler rejects untrusted senders")
  assert.match(main, /function registerAccountsIpc\(\) \{\n  const guard = handler => guardedHandler\(trustedSender, handler\)/, "every accounts call needs the local main window")
  assert.match(main, /const ACCOUNTS_DIR = accountsDir\(app\.getPath\("userData"\)\)/)
  assert.match(fs.readFileSync(path.join(__dirname, "../preload.cjs"), "utf8"), /remove: provider => ipcRenderer\.invoke\("snip:accounts-remove", \{ provider \}\)/)
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "../preload-cloud-library.cjs"), "utf8"), /accounts/)
})
