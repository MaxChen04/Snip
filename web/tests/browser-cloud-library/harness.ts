// Shared harness for the Cloud library window browser tests. main.tsx installs its dev fixture only when
// `window.snipCloud` is unset, so the tests define it first with fake-main.js, a small model of desktop/main.cjs,
// and drive the "engine" through window.__sim (see `sim()` below).
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { chromium, type Browser, type Page } from "playwright"

const here = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(here, "../..")
const fakeMain = fs.readFileSync(path.join(here, "fake-main.js"), "utf8")
// The workspace's own Vite, started directly as the gallery's harness does: no npx resolving it first.
const viteBin = path.resolve(webRoot, "../node_modules/.bin/vite")

export interface Server {
  url: string
  stop(): Promise<void>
}

export async function startVite(): Promise<Server> {
  if (process.env.SNIP_TEST_CLOUD_URL) {
    return { url: process.env.SNIP_TEST_CLOUD_URL, stop: async () => {} }
  }
  // Port 0: the OS picks a free port and Vite prints the one it bound. A port picked here instead could be taken by the
  // time Vite binds it, or be one fetch and Chromium refuse to open (6566, 6665-6669, 6697: "bad port").
  const child: ChildProcess = spawn(viteBin, ["--config", "vite.cloud-library.config.ts", "--port", "0", "--strictPort", "--host", "127.0.0.1", "--logLevel", "info"], {
    cwd: webRoot,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  })
  let output = ""
  const kill = () => {
    // A detached child left running keeps the test process alive long after the failure.
    try { process.kill(-child.pid!, "SIGKILL") } catch {}
  }
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => fail("printed no address in 60 s"), 60_000)
    const fail = (why: string) => {
      clearTimeout(timer)
      kill()
      reject(new Error(`vite did not start: ${why}\n${output}`))
    }
    const read = (chunk: Buffer) => {
      output += chunk
      // Vite colours the address on CI (picocolors reads CI), splitting it with escape codes.
      const local = stripVTControlCharacters(output).match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)\//)
      if (local) {
        clearTimeout(timer)
        child.off("exit", exited)
        resolve(local[1]!)
      }
    }
    const exited = (code: number | null) => fail(`exited with code ${code}`)
    child.stdout?.on("data", read)
    child.stderr?.on("data", read)
    child.once("exit", exited)
    child.once("error", error => fail(`could not be spawned: ${error.message}`))
  })
  // Vite prints its address once it is listening, so one request answers whether the page is served.
  const response = await fetch(`${url}/cloud-library.html`).catch((error: Error) => error)
  if (!(response instanceof Response) || !response.ok) {
    kill()
    throw new Error(`vite did not serve cloud-library.html at ${url}: ${response instanceof Response ? `HTTP ${response.status}` : `${response.message} (${String(response.cause)})`}\n${output}`)
  }
  return {
    url,
    async stop() {
      try {
        process.kill(-child.pid!, "SIGTERM")
      } catch {}
      await new Promise<void>(resolve => {
        if (child.exitCode !== null) return resolve()
        child.once("exit", () => resolve())
        setTimeout(resolve, 3000)
      })
    },
  }
}

export async function launch(): Promise<Browser> {
  if (process.env.SNIP_TEST_BROWSER_WS) {
    return chromium.connect(process.env.SNIP_TEST_BROWSER_WS)
  }
  return chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
}

export interface Opened {
  page: Page
  pageErrors: string[]
  close(): Promise<void>
}

/**
 * Opens /cloud-library.html with the fake main process installed before any app script runs.
 * `mode` is what cloud.json says at start; `detached` adds a detached cloud copy to a local one;
 * `recordedError` puts an error in cloud.json from before this session (main has no command to retry).
 * `search` is the page's query string; `awaitFirstPaint: false` returns before the first
 * state() reply has rendered anything.
 */
export async function openCloudLibrary(browser: Browser, server: Server, config: { mode?: "local" | "enabling" | "cloud" | "unreadable"; detached?: boolean; recordedError?: boolean; stateDelayMs?: number; cancelKillMs?: number; search?: string; awaitFirstPaint?: boolean } = {}): Promise<Opened> {
  const context = await browser.newContext({ viewport: { width: 900, height: 900 } })
  const page = await context.newPage()
  const pageErrors: string[] = []
  page.on("pageerror", error => pageErrors.push(String(error)))
  await page.addInitScript({ content: `window.__SIM_CONFIG__ = ${JSON.stringify(config)};\n${fakeMain}` })
  await page.goto(`${server.url}/cloud-library.html${config.search ?? ""}`)
  // The dev entry must have kept our bridge (not the fixture) and rendered the app.
  const installed = await page.evaluate(() => typeof (window as any).__sim === "object")
  if (!installed) throw new Error("fake bridge was not installed")
  if (config.awaitFirstPaint !== false) await page.getByRole("heading", { level: 1 }).first().waitFor()
  return { page, pageErrors, close: () => context.close() }
}

/** Call a method of the fake main process: `await sim(page, "step", "preflight", "started")`. */
export async function sim(page: Page, method: string, ...args: unknown[]): Promise<void> {
  await page.evaluate(([name, rest]) => (window as any).__sim[name as string](...(rest as unknown[])), [method, args] as const)
}

export async function calls(page: Page, method?: string): Promise<{ method: string; args: unknown[] }[]> {
  const all = (await page.evaluate("window.__sim.calls")) as { method: string; args: unknown[] }[]
  return method ? all.filter(entry => entry.method === method) : all
}

/** Text currently visible OUTSIDE sonner toasts (toasts are transient, a toast is not UI state). */
export async function pageTextOutsideToasts(page: Page): Promise<string> {
  return page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement
    clone.querySelectorAll("[data-sonner-toaster], [data-sonner-toast]").forEach(node => node.remove())
    return clone.innerText ?? clone.textContent ?? ""
  })
}

export async function toastTexts(page: Page): Promise<string[]> {
  return page.locator("[data-sonner-toast]").allInnerTexts()
}

/**
 * Records, from inside the page, every moment `predicate` (a JS expression string) was
 * true, so a transient element cannot slip between two Playwright polls.
 */
export async function watch(page: Page, name: string, predicateSource: string): Promise<void> {
  // A plain string, evaluated in the page: tsx would inject helpers into a function body.
  await page.evaluate(`(function () {
    var w = window; w.__watch = w.__watch || {}
    var key = ${JSON.stringify(name)}
    w.__watch[key] = { seen: false, firstAt: 0 }
    function tick() {
      try {
        if (${predicateSource}) { if (!w.__watch[key].seen) w.__watch[key].firstAt = Date.now(); w.__watch[key].seen = true }
      } catch (e) {}
    }
    new MutationObserver(tick).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true })
    window.setInterval(tick, 20)
  })()`)
}

export async function watched(page: Page, name: string): Promise<boolean> {
  return page.evaluate((key) => !!(window as any).__watch?.[key]?.seen, name)
}

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
