// The saved Google sign-in as the app handles it: Settings lists it from the file's header without reading a cookie, adds it
// through the sign-in child, cancels it, and removes it. Only Settings can remove; the capture agent alone gets the folder.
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

test("Settings lists the account from its header, and never a cookie", t => {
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

test("a sign-in profile left by a killed sign-in is deleted when the app starts, and nothing else is", t => {
  const dir = folder(t)
  write(dir, "google.json", google())
  fs.mkdirSync(path.join(dir, ".sign-in-old", "Default"), { recursive: true })
  write(path.join(dir, ".sign-in-old", "Default"), "Cookies", "old session")
  write(dir, ".google-0123.tmp", "{")
  assert.equal(sweepProfiles(dir), 2)
  assert.deepEqual(fs.readdirSync(dir), ["google.json"])
  assert.equal(sweepProfiles(path.join(dir, "missing")), 0)
})

test("Remove deletes only that account's file", t => {
  const dir = folder(t)
  write(dir, "google.json", google())
  write(path.dirname(dir), "google.json", google())
  const notes = []
  const bridge = accountsBridge({ dir, spawn: fakeChild, notify: p => notes.push(p.status) })
  assert.deepEqual(bridge.remove("../google"), { removed: false })
  assert.ok(fs.existsSync(path.join(path.dirname(dir), "google.json")))
  assert.deepEqual(bridge.remove("google"), { removed: true })
  assert.equal(fs.existsSync(path.join(dir, "google.json")), false)
  assert.deepEqual(bridge.remove("google"), { removed: false })
  assert.deepEqual(bridge.list(), { accounts: [], adding: null })
  assert.deepEqual(notes, ["removed", "removed"])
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

test("the gallery can list and add but not remove; the account folder is the app's, not the library's", () => {
  const main = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
  assert.match(main, /ipcMain\.handle\("snip:accounts-list", guard\(local\(/, "nothing is offered in cloud mode")
  assert.match(main, /ipcMain\.handle\("snip:accounts-add", guard\(local\(/)
  assert.match(main, /ipcMain\.handle\("snip:accounts-remove", guard\(\(\{ provider \}\) => accounts\.remove\(provider\), trustedSettingsSender\)\)/)
  assert.match(main, /const ACCOUNTS_DIR = accountsDir\(app\.getPath\("userData"\)\)/)
  const gallery = fs.readFileSync(path.join(__dirname, "../preload.cjs"), "utf8")
  assert.doesNotMatch(gallery, /accounts-remove/)
  assert.match(fs.readFileSync(path.join(__dirname, "../preload-settings.cjs"), "utf8"), /accounts-remove/)
})
