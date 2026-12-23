import { existsSync } from "node:fs"
import { SnipApi } from "./api"
import { installBrowser, launchWithRepair, resolveCaptureBrowser } from "./browser"
import { CaptureRuntime } from "./runtime"

// Load capture settings before importing modules that read them at initialization.
const envFile = process.env.SNIP_CAPTURE_ENV_FILE || new URL("../.env", import.meta.url)
if (existsSync(envFile)) process.loadEnvFile(envFile)

const base = process.env.SNIP_URL
const token = process.env.CAPTURE_TOKEN
if (!base || !token) {
  console.error("Set SNIP_URL and CAPTURE_TOKEN in capture/.env (see .env.example).")
  process.exit(1)
}
const browserPolicy = resolveCaptureBrowser({ env: process.env, purpose: "agent" })
const seconds = (value: string | undefined, fallback: number) => {
  const n = Number(value ?? fallback)
  return Number.isFinite(n) && n > 0 ? n * 1000 : fallback * 1000
}
const pollMs = seconds(process.env.POLL_SECONDS, 5)
const api = new SnipApi(base, token)
// Imported once settings are loaded, like the capture itself (the helper page reads them at initialization).
let keyFramesLoaded: Promise<import("./keyframes-agent").KeyFramesWorker> | undefined
const keyFrames = () => (keyFramesLoaded ??= import("./keyframes-agent").then((m) => m.keyFramesWorker(api)))
const runtime = new CaptureRuntime({
  api,
  // A Playwright update can expect a browser build that was never downloaded.
  // Install it once and relaunch instead of failing every capture.
  launch: async (job) => {
    const { chromium } = await import("playwright")
    return launchWithRepair({
      // Playwright's own SIGINT/SIGTERM handlers would close the browser at once, cutting off the page the runtime is finishing
      // (and exit on SIGINT before the crawl is handed back). Our handlers below stop the runtime; a second signal exits and kills the browser.
      launch: () => chromium.launch(browserPolicy.launchOptions),
      install: () => {
        if (!browserPolicy.installTarget) throw new Error("Cannot install a custom capture browser executable")
        return installBrowser(browserPolicy.installTarget, (line) => console.log(`[browser install] ${line}`))
      },
      canInstall: browserPolicy.canInstall,
      onInstall: () => (job ? api.progress(job.id, "Installing the capture browser (one-time, about a minute)") : Promise.resolve()),
    })
  },
  capture: async (browser, job, signal, progress) => {
    try {
      await (await import("./capture")).captureJob(browser, api, job, signal, progress, { browserPolicy })
    } finally {
      void keyFrames().then((k) => k.nudge()) // its recordings get key frames as soon as the agent is idle
    }
  },
  idle: async (browser, signal) => (await keyFrames()).run(browser, signal),
  status: (status) => {
    if (process.connected && process.send) {
      try { process.send(status, () => {}) } catch { /* parent disconnected */ }
    }
  },
  pollMs,
  idleMs: seconds(process.env.BROWSER_IDLE_SECONDS, 120),
  once: process.argv.includes("--once"),
  logError: (message) => console.error(message),
})

let interrupted = false
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (interrupted) process.exit(1)
    interrupted = true
    console.log("\nStopping after the current page (Ctrl+C again to force)…")
    runtime.stop()
  })
}
process.on("disconnect", () => runtime.stop())
process.on("message", (message: unknown) => {
  if (!message || typeof message !== "object" || !("type" in message)) return
  if (message.type === "snip:stop") runtime.stop()
  if (message.type === "snip:retry") runtime.retry()
})

console.log(`Snip capture agent → ${base} (polling every ${pollMs / 1000}s, browser=${browserPolicy.kind}, reason=${browserPolicy.reason}, guard=${browserPolicy.guardRequired ? "sandbox" : "shell"})`)
await runtime.run()
if (process.connected) process.disconnect?.()
