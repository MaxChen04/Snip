import { test } from "node:test"
import assert from "node:assert/strict"
import os from "node:os"
import {
  CAPTURE_ARGS,
  CHROMIUM_ARGS,
  FULL_CAPTURE_IGNORED_ARGS,
  installArgsFor,
  isMissingBrowser,
  launchWithRepair,
  resolveCaptureBrowser,
} from "../src/browser"

const missing = new Error("browserType.launch: Executable doesn't exist at /Users/x/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell")
const darwinArm24 = { platform: "darwin" as const, arch: "arm64", osRelease: "24.3.0", totalmem: 24 * 1024 ** 3 }

test("a missing browser is installed once, then launch is retried", async () => {
  let launches = 0, installs = 0, notified = 0
  const browser = await launchWithRepair({
    launch: async () => { if (launches++ === 0) throw missing; return "browser" },
    install: async () => { installs++ },
    canInstall: true,
    onInstall: () => { notified++ },
  })
  assert.equal(browser, "browser")
  assert.deepEqual([launches, installs, notified], [2, 1, 1])
})

test("other launch errors, and bundled browsers, are not repaired", async () => {
  let installs = 0
  const install = async () => { installs++ }
  await assert.rejects(launchWithRepair({ launch: async () => { throw new Error("spawn EACCES") }, install, canInstall: true }), /EACCES/)
  await assert.rejects(launchWithRepair({ launch: async () => { throw missing }, install, canInstall: false }), /Executable doesn't exist/)
  assert.equal(installs, 0)
  assert.ok(isMissingBrowser(missing))
})

test("a browser that still fails after installing reports the real error", async () => {
  await assert.rejects(launchWithRepair({ launch: async () => { throw missing }, install: async () => {}, canInstall: true }), /Executable doesn't exist/)
  await assert.rejects(launchWithRepair({ launch: async () => { throw missing }, install: async () => { throw new Error("Browser install failed (exit 1)") }, canInstall: true }), /install failed/)
})

test("resolveCaptureBrowser defaults to managed headless shell with unchanged flags", () => {
  for (const selector of [undefined, "", "shell"]) {
    const policy = resolveCaptureBrowser({
      env: selector === undefined ? {} : { SNIP_CAPTURE_BROWSER: selector },
      purpose: "agent",
      ...darwinArm24,
    })
    assert.equal(policy.kind, "shell")
    assert.equal(policy.headless, true)
    assert.equal(policy.guardRequired, false)
    assert.equal(policy.installTarget, "shell")
    assert.equal(policy.canInstall, true)
    assert.equal(policy.launchOptions.channel, undefined)
    assert.equal(policy.launchOptions.executablePath, undefined)
    assert.equal(policy.launchOptions.ignoreDefaultArgs, undefined)
    assert.deepEqual(policy.launchOptions.args, CAPTURE_ARGS)
    assert.deepEqual(policy.launchOptions.handleSIGINT, false)
    assert.deepEqual(policy.launchOptions.handleSIGTERM, false)
  }
  assert.deepEqual(CHROMIUM_ARGS, ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"])
  assert.deepEqual(CAPTURE_ARGS, [...CHROMIUM_ARGS, "--block-new-web-contents"])
})

test("CHROMIUM_PATH takes highest precedence, preserves HEADLESS in agent, disables install, and requires guard", () => {
  const path = "/opt/custom/chrome-headless-shell"
  const agentHeaded = resolveCaptureBrowser({
    env: { CHROMIUM_PATH: path, HEADLESS: "false", SNIP_CAPTURE_BROWSER: "shell" },
    purpose: "agent",
    ...darwinArm24,
  })
  assert.equal(agentHeaded.kind, "custom")
  assert.equal(agentHeaded.headless, false)
  assert.equal(agentHeaded.guardRequired, true)
  assert.equal(agentHeaded.canInstall, false)
  assert.equal(agentHeaded.installTarget, null)
  assert.equal(agentHeaded.launchOptions.executablePath, path)
  assert.equal(agentHeaded.launchOptions.channel, undefined)
  assert.deepEqual(agentHeaded.launchOptions.ignoreDefaultArgs, FULL_CAPTURE_IGNORED_ARGS)

  const benchHeadless = resolveCaptureBrowser({
    env: { CHROMIUM_PATH: path, HEADLESS: "false", SNIP_CAPTURE_BROWSER: "shell" },
    purpose: "bench",
    platform: "linux",
    arch: "x64",
    osRelease: "6.1.0",
    totalmem: 8 * 1024 ** 3,
  })
  assert.equal(benchHeadless.kind, "custom")
  assert.equal(benchHeadless.headless, true)
  assert.equal(benchHeadless.guardRequired, true)
  assert.equal(benchHeadless.launchOptions.executablePath, path)

  // Blank/whitespace CHROMIUM_PATH is ignored.
  const blank = resolveCaptureBrowser({ env: { CHROMIUM_PATH: "   " }, purpose: "agent", ...darwinArm24 })
  assert.equal(blank.kind, "shell")
})

test("HEADLESS=false uses managed headed Chromium with guard and rejects explicit shell", () => {
  const headed = resolveCaptureBrowser({ env: { HEADLESS: "false" }, purpose: "agent", ...darwinArm24 })
  assert.equal(headed.kind, "headed")
  assert.equal(headed.headless, false)
  assert.equal(headed.guardRequired, true)
  assert.equal(headed.installTarget, "chromium")
  assert.equal(headed.canInstall, true)
  assert.equal(headed.launchOptions.channel, undefined)
  assert.deepEqual(headed.launchOptions.ignoreDefaultArgs, FULL_CAPTURE_IGNORED_ARGS)

  assert.throws(
    () => resolveCaptureBrowser({ env: { HEADLESS: "false", SNIP_CAPTURE_BROWSER: "shell" }, purpose: "agent", ...darwinArm24 }),
    /HEADLESS=false cannot be combined with SNIP_CAPTURE_BROWSER=shell/,
  )
  assert.throws(
    () => resolveCaptureBrowser({ env: { HEADLESS: "false", SNIP_CAPTURE_BROWSER: "typo" }, purpose: "agent", ...darwinArm24 }),
    /Unsupported SNIP_CAPTURE_BROWSER/,
  )
})

test("SNIP_CAPTURE_BROWSER=chromium enforces Darwin arm64 macOS>=14 >=24GiB single-lane in agent, allows test/bench on Linux", () => {
  const ok = resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "chromium" }, purpose: "agent", ...darwinArm24 })
  assert.equal(ok.kind, "chromium")
  assert.equal(ok.headless, true)
  assert.equal(ok.guardRequired, true)
  assert.equal(ok.installTarget, "chromium")
  assert.equal(ok.launchOptions.channel, "chromium")
  assert.equal(ok.launchOptions.executablePath, undefined)
  assert.deepEqual(ok.launchOptions.ignoreDefaultArgs, FULL_CAPTURE_IGNORED_ARGS)
  // No GL, ANGLE, Metal, rasterization, GPU-disable, or headless flags added.
  assert.deepEqual(ok.launchOptions.args, CAPTURE_ARGS)

  assert.throws(
    () => resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "chromium" }, purpose: "agent", platform: "linux", arch: "x64", osRelease: "6.1.0", totalmem: 64 * 1024 ** 3 }),
    /Apple Silicon/,
  )
  assert.throws(
    () => resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "chromium" }, purpose: "agent", platform: "darwin", arch: "x64", osRelease: "24.0.0", totalmem: 64 * 1024 ** 3 }),
    /Apple Silicon/,
  )
  assert.throws(
    () => resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "chromium" }, purpose: "agent", platform: "darwin", arch: "arm64", osRelease: "22.6.0", totalmem: 64 * 1024 ** 3 }),
    /macOS 14/,
  )
  assert.throws(
    () => resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "chromium" }, purpose: "agent", ...darwinArm24, totalmem: 16 * 1024 ** 3 }),
    /24 GiB/,
  )
  assert.throws(
    () => resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "chromium" }, purpose: "agent", ...darwinArm24, activeLanes: 2 }),
    /one active capture lane/,
  )

  for (const purpose of ["test", "bench"] as const) {
    const linux = resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "chromium" }, purpose, platform: "linux", arch: "x64", osRelease: "6.1.0", totalmem: 8 * 1024 ** 3 })
    assert.equal(linux.kind, "chromium")
    assert.equal(linux.launchOptions.channel, "chromium")
    assert.equal(linux.guardRequired, true)
  }
})

test("unknown selectors and case typos are rejected, and SNIP_BROWSER_AUTO_INSTALL=0 disables install only", () => {
  for (const bad of ["chrome", "Chromium", "full", "shell ", " chrome"]) {
    assert.throws(() => resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: bad }, purpose: "agent", ...darwinArm24 }), /Unsupported SNIP_CAPTURE_BROWSER/)
    assert.throws(() => resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: bad }, purpose: "bench", platform: os.platform() }), /Unsupported SNIP_CAPTURE_BROWSER/)
  }
  const preinstalled = resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "chromium", SNIP_BROWSER_AUTO_INSTALL: "0" }, purpose: "agent", ...darwinArm24 })
  assert.equal(preinstalled.kind, "chromium")
  assert.equal(preinstalled.canInstall, false)
  assert.equal(preinstalled.installTarget, "chromium")
  const shellPinned = resolveCaptureBrowser({ env: { SNIP_CAPTURE_BROWSER: "shell", SNIP_BROWSER_AUTO_INSTALL: "0" }, purpose: "agent", ...darwinArm24 })
  assert.equal(shellPinned.kind, "shell")
  assert.equal(shellPinned.canInstall, false)
})

test("installArgsFor keeps shell-only for shell and installs both for managed chromium", () => {
  assert.deepEqual(installArgsFor("shell"), ["install", "--only-shell", "chromium"])
  assert.deepEqual(installArgsFor("chromium"), ["install", "chromium"])
})
