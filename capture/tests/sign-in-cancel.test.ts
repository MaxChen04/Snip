import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright"
import { GOOGLE, readAccount, saveAccount } from "../src/accounts"
import { profileOf, refreshSignIn, signIn } from "../src/sign-in"

const FAKE_CHROME_SOURCE = `#!/usr/bin/env node
const net = require("node:net")
const http = require("node:http")

const controlUrl = process.argv.find((arg) => arg.startsWith("http://127.0.0.1:"))
const input = new net.Socket({ fd: 3, readable: true, writable: false })
const output = new net.Socket({ fd: 4, readable: false, writable: true })
const expires = Math.floor(Date.now() / 1000) + 86400

const notify = (method) =>
  new Promise((resolve) => {
    if (!controlUrl) return resolve()
    const req = http.get(controlUrl + "/cdp?method=" + encodeURIComponent(method), (res) => {
      res.resume()
      res.on("end", resolve)
    })
    req.on("error", resolve)
  })

const reply = (id, result) => {
  if (!output.destroyed) output.write(JSON.stringify({ id, result }) + "\\0")
}

let buffer = ""
input.setEncoding("utf8")
input.on("data", (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf("\\0")) >= 0) {
    const message = JSON.parse(buffer.slice(0, end))
    buffer = buffer.slice(end + 1)
    void handle(message)
  }
})
input.on("close", () => process.exit(0))

async function handle({ id, method }) {
  await notify(method)
  if (method === "Target.getTargets") {
    reply(id, { targetInfos: [{ targetId: "t1", type: "page", url: "https://myaccount.google.com/" }] })
  } else if (method === "Storage.getCookies") {
    reply(id, {
      cookies: [{ name: "SID", value: "new-sid", domain: ".google.com", path: "/", expires, httpOnly: true, secure: true, session: false, sameSite: "Lax" }],
    })
  } else if (method === "Target.attachToTarget") {
    reply(id, { sessionId: "s1" })
  } else if (method === "DOMStorage.enable") {
    reply(id, {})
  } else if (method === "DOMStorage.getDOMStorageItems") {
    reply(id, { entries: [["seen", "1"]] })
  } else if (method === "Browser.close") {
    input.destroy()
    reply(id, {})
    output.end(() => process.exit(0))
  } else {
    reply(id, {})
  }
}
`

const sid = (value: string) => ({
  name: "SID",
  value,
  domain: ".google.com",
  path: "/",
  expires: Math.floor(Date.now() / 1000) + 86400,
  httpOnly: true,
  secure: true,
  sameSite: "Lax" as const,
})

async function withFakeChrome(
  run: (ctx: {
    dir: string
    chrome: string
    chromeArgs: string[]
    calls: string[]
    hold: (method: string) => { entered: Promise<void>; release: () => void }
    waitForCall: (method: string, count?: number) => Promise<void>
  }) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), "snip-sign-in-cancel-"))
  const dir = join(root, "accounts")
  const chrome = join(root, "fake-chrome.cjs")
  writeFileSync(chrome, FAKE_CHROME_SOURCE, { mode: 0o755 })
  chmodSync(chrome, 0o755)

  const calls: string[] = []
  const waiters: Array<() => void> = []
  const holds = new Map<string, { enteredResolve: () => void; releasePromise: Promise<void>; release: () => void }>()

  const server = http.createServer(async (req, res) => {
    const method = new URL(req.url!, "http://127.0.0.1").searchParams.get("method") ?? ""
    calls.push(method)
    for (const wake of waiters.splice(0)) wake()
    const gate = holds.get(method)
    if (gate) {
      holds.delete(method)
      gate.enteredResolve()
      await gate.releasePromise
    }
    res.writeHead(200).end("ok")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as { port: number }).port

  const hold = (method: string) => {
    let enteredResolve!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => (enteredResolve = resolve))
    const releasePromise = new Promise<void>((resolve) => (release = resolve))
    holds.set(method, { enteredResolve, releasePromise, release })
    return { entered, release }
  }

  const waitForCall = (method: string, count = 1) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (calls.filter((m) => m === method).length >= count) resolve()
        else waiters.push(check)
      }
      check()
    })

  try {
    await run({ dir, chrome, chromeArgs: [`http://127.0.0.1:${port}`], calls, hold, waitForCall })
  } finally {
    for (const gate of holds.values()) gate.release()
    holds.clear()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
}

test("signIn saves normally when not cancelled or expired", { timeout: 30_000 }, async () => {
  await withFakeChrome(async ({ dir, chrome, chromeArgs }) => {
    const result = await signIn({ provider: GOOGLE, chrome, dir, chromeArgs, pollMs: 10, settleMs: 10 })
    assert.equal(result, "saved")
    const saved = readAccount(dir, GOOGLE)!
    assert.equal(saved.state.cookies.find((c) => c.name === "SID")?.value, "new-sid")
    assert.deepEqual(saved.state.origins, [{ origin: "https://myaccount.google.com", localStorage: [{ name: "seen", value: "1" }] }])
    assert.equal(existsSync(profileOf(dir, GOOGLE)), true)
  })
})

test("signIn cancelled during settleMs does not save and deletes a first-sign-in profile", { timeout: 30_000 }, async () => {
  await withFakeChrome(async ({ dir, chrome, chromeArgs, calls, waitForCall }) => {
    const stop = new AbortController()
    const started = Date.now()
    const pending = signIn({ provider: GOOGLE, chrome, dir, chromeArgs, signal: stop.signal, pollMs: 10, settleMs: 5_000 })
    await waitForCall("Storage.getCookies", 1)
    await new Promise((resolve) => setTimeout(resolve, 40))
    stop.abort()
    assert.equal(await pending, "cancelled")
    assert.ok(Date.now() - started < 2_500, "abort wakes settleMs wait promptly")
    assert.equal(existsSync(join(dir, "google.json")), false)
    assert.equal(existsSync(profileOf(dir, GOOGLE)), false)
    assert.equal(calls.includes("DOMStorage.getDOMStorageItems"), false)
  })
})

test("signIn cancelled during providerStorage does not save and preserves first-sign-in cleanup", { timeout: 30_000 }, async () => {
  await withFakeChrome(async ({ dir, chrome, chromeArgs, hold }) => {
    const stop = new AbortController()
    const storage = hold("DOMStorage.getDOMStorageItems")
    const pending = signIn({ provider: GOOGLE, chrome, dir, chromeArgs, signal: stop.signal, pollMs: 10, settleMs: 10 })
    await storage.entered
    stop.abort()
    storage.release()
    assert.equal(await pending, "cancelled")
    assert.equal(existsSync(join(dir, "google.json")), false)
    assert.equal(existsSync(profileOf(dir, GOOGLE)), false)
  })
})

test("signIn cancelled during providerStorage preserves an existing account and profile", { timeout: 30_000 }, async () => {
  await withFakeChrome(async ({ dir, chrome, chromeArgs, hold }) => {
    saveAccount(dir, GOOGLE, { cookies: [sid("existing-sid")], origins: [] })
    const file = join(dir, "google.json")
    const before = readFileSync(file, "utf8")
    const profile = profileOf(dir, GOOGLE)
    mkdirSync(join(profile, "Default"), { recursive: true, mode: 0o700 })
    writeFileSync(join(profile, "Default", "sentinel"), "keep")

    const stop = new AbortController()
    const storage = hold("DOMStorage.getDOMStorageItems")
    const pending = signIn({ provider: GOOGLE, chrome, dir, chromeArgs, signal: stop.signal, pollMs: 10, settleMs: 10 })
    await storage.entered
    stop.abort()
    storage.release()
    assert.equal(await pending, "cancelled")
    assert.equal(readFileSync(file, "utf8"), before)
    assert.equal(readFileSync(join(profile, "Default", "sentinel"), "utf8"), "keep")
  })
})

test("signIn deadline expiring during settleMs or providerStorage returns timed-out without saving", { timeout: 30_000 }, async () => {
  await withFakeChrome(async ({ dir, chrome, chromeArgs }) => {
    const result = await signIn({ provider: GOOGLE, chrome, dir, chromeArgs, pollMs: 10, settleMs: 300, timeoutMs: 120 })
    assert.equal(result, "timed-out")
    assert.equal(existsSync(join(dir, "google.json")), false)
    assert.equal(existsSync(profileOf(dir, GOOGLE)), false)
  })

  await withFakeChrome(async ({ dir, chrome, chromeArgs, hold }) => {
    const storage = hold("DOMStorage.getDOMStorageItems")
    const pending = signIn({ provider: GOOGLE, chrome, dir, chromeArgs, pollMs: 10, settleMs: 10, timeoutMs: 250 })
    await storage.entered
    await new Promise((resolve) => setTimeout(resolve, 350))
    storage.release()
    assert.equal(await pending, "timed-out")
    assert.equal(existsSync(join(dir, "google.json")), false)
    assert.equal(existsSync(profileOf(dir, GOOGLE)), false)
  })
})

test("refreshSignIn cancelled before launch or while storageState resolves leaves saved account unchanged", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "snip-refresh-cancel-"))
  const dir = join(root, "accounts")
  const originalLaunchDesc = Object.getOwnPropertyDescriptor(chromium, "launch")
  try {
    saveAccount(dir, GOOGLE, { cookies: [sid("existing-sid")], origins: [] })
    const file = join(dir, "google.json")
    const before = readFileSync(file, "utf8")

    let launched = 0
    let closed = 0
    let mockUrl = "https://myaccount.google.com/"
    let mockState = { cookies: [sid("refreshed-sid")], origins: [] }
    let activeController = new AbortController()

    chromium.launch = (async () => {
      launched++
      return {
        newContext: async () => ({
          newPage: async () => ({
            goto: async () => {},
            waitForTimeout: async () => {},
            url: () => mockUrl,
          }),
          storageState: async () => {
            activeController.abort()
            return mockState
          },
        }),
        close: async () => {
          closed++
        },
      }
    }) as typeof chromium.launch

    const preAborted = new AbortController()
    preAborted.abort()
    assert.equal(await refreshSignIn({ provider: GOOGLE, dir, signal: preAborted.signal }), "cancelled")
    assert.equal(launched, 0)
    assert.equal(readFileSync(file, "utf8"), before)

    // storageState resolves with valid renewed state after signal.abort() fires.
    activeController = new AbortController()
    assert.equal(await refreshSignIn({ provider: GOOGLE, dir, signal: activeController.signal }), "cancelled")
    assert.equal(launched, 1)
    assert.ok(closed >= 1)
    assert.equal(readFileSync(file, "utf8"), before)

    // storageState resolves on a signed-out page after abort: report cancelled, not signed-out.
    mockUrl = "https://accounts.google.com/ServiceLogin"
    mockState = { cookies: [], origins: [] }
    activeController = new AbortController()
    assert.equal(await refreshSignIn({ provider: GOOGLE, dir, signal: activeController.signal }), "cancelled")
    assert.equal(launched, 2)
    assert.ok(closed >= 2)
    assert.equal(readFileSync(file, "utf8"), before)
  } finally {
    if (originalLaunchDesc) Object.defineProperty(chromium, "launch", originalLaunchDesc)
    else delete (chromium as { launch?: unknown }).launch
    rmSync(root, { recursive: true, force: true })
  }
})
