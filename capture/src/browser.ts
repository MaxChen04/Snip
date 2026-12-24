import { spawn } from "node:child_process"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"

/** Chromium flags for every browser Snip launches: the capture browser and the sign-in refresh. */
export const CHROMIUM_ARGS = ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"]

/**
 * The capture browser's flags, shared by the agent, benchmark, and tests. A capture never needs a popup, and a popup opened
 * while a cross-site frame is loading can leave that frame loading for good in the headless shell (microsoft/playwright#43629),
 * so the page's load never fires: in the headless shell, pages open no new windows (window.open returns null, target=_blank
 * links do nothing). Full and unknown Chromium builds ignore this switch and use the browser-enforced document sandbox in
 * popup-guard.ts instead, with Playwright's --disable-popup-blocking removed as defense in depth.
 */
export const CAPTURE_ARGS = [...CHROMIUM_ARGS, "--block-new-web-contents"]

/** Playwright default switch removed for full, headed, and custom capture browsers as defense in depth. */
export const FULL_CAPTURE_IGNORED_ARGS = ["--disable-popup-blocking"]

export const FULL_CHROME_MIN_RAM_BYTES = 24 * 1024 ** 3
export const FULL_CHROME_MIN_DARWIN_MAJOR = 23 // macOS 14 (Sonoma)

export type CaptureBrowserKind = "shell" | "chromium" | "headed" | "custom"
export type InstallTarget = "shell" | "chromium"
export type CaptureBrowserPurpose = "agent" | "bench" | "test"

export type CaptureBrowserLaunchOptions = {
  headless: boolean
  channel?: "chromium"
  executablePath?: string
  args: string[]
  ignoreDefaultArgs?: string[]
  handleSIGINT: false
  handleSIGTERM: false
}

export type CaptureBrowserPolicy = {
  kind: CaptureBrowserKind
  headless: boolean
  launchOptions: CaptureBrowserLaunchOptions
  installTarget: InstallTarget | null
  canInstall: boolean
  guardRequired: boolean
  reason: string
}

export type ResolveCaptureBrowserInput = {
  env: NodeJS.ProcessEnv
  purpose: CaptureBrowserPurpose
  platform?: NodeJS.Platform
  arch?: string
  osRelease?: string
  totalmem?: number
  activeLanes?: number
  extraArgs?: string[]
}

const darwinMajor = (release: string) => Number(release.split(".")[0])

function assertManagedFullHost(
  platform: NodeJS.Platform,
  arch: string,
  osRelease: string,
  totalmem: number,
  activeLanes: number,
) {
  const ramGiB = (totalmem / 1024 ** 3).toFixed(1)
  if (platform !== "darwin" || arch !== "arm64" || !(darwinMajor(osRelease) >= FULL_CHROME_MIN_DARWIN_MAJOR)) {
    throw new Error(
      `SNIP_CAPTURE_BROWSER=chromium is experimental and source-only on Apple Silicon Macs running macOS 14 or later (got ${platform}/${arch}, release ${osRelease}). Unset SNIP_CAPTURE_BROWSER or set SNIP_CAPTURE_BROWSER=shell to use the headless shell.`,
    )
  }
  if (totalmem < FULL_CHROME_MIN_RAM_BYTES) {
    throw new Error(
      `SNIP_CAPTURE_BROWSER=chromium requires at least 24 GiB RAM for this trial (got ${ramGiB} GiB). Unset SNIP_CAPTURE_BROWSER or set SNIP_CAPTURE_BROWSER=shell to use the headless shell.`,
    )
  }
  if (activeLanes > 1) {
    throw new Error(
      `SNIP_CAPTURE_BROWSER=chromium allows only one active capture lane (got ${activeLanes}). Unset SNIP_CAPTURE_BROWSER or set SNIP_CAPTURE_BROWSER=shell.`,
    )
  }
}

/**
 * Pure capture browser policy resolver. Call after loading the env file in the agent; never infer the engine from a UA or
 * executable name. Precedence: nonempty CHROMIUM_PATH > HEADLESS=false > SNIP_CAPTURE_BROWSER (unset/empty/shell | chromium).
 */
export function resolveCaptureBrowser({
  env,
  purpose,
  platform = process.platform,
  arch = process.arch,
  osRelease = os.release(),
  totalmem = os.totalmem(),
  activeLanes = 1,
  extraArgs = [],
}: ResolveCaptureBrowserInput): CaptureBrowserPolicy {
  const rawPath = env.CHROMIUM_PATH
  const executablePath = rawPath && rawPath.trim() ? rawPath : undefined
  const rawSelector = env.SNIP_CAPTURE_BROWSER ?? ""
  const selector = rawSelector
  const autoInstallOff = env.SNIP_BROWSER_AUTO_INSTALL === "0"
  const args = [...CAPTURE_ARGS, ...extraArgs]
  const base = { handleSIGINT: false as const, handleSIGTERM: false as const }

  if (executablePath) {
    const headless = purpose === "agent" ? env.HEADLESS !== "false" : true
    return {
      kind: "custom",
      headless,
      launchOptions: {
        ...base,
        headless,
        executablePath,
        args,
        ignoreDefaultArgs: [...FULL_CAPTURE_IGNORED_ARGS],
      },
      installTarget: null,
      canInstall: false,
      guardRequired: true,
      reason: "CHROMIUM_PATH",
    }
  }

  if (purpose === "agent" && env.HEADLESS === "false") {
    if (selector === "shell") {
      throw new Error(
        "HEADLESS=false cannot be combined with SNIP_CAPTURE_BROWSER=shell (the headless shell cannot show a window, and packaged Snip builds ship shell only). Set HEADLESS=true, or in a source checkout unset SNIP_CAPTURE_BROWSER or set CHROMIUM_PATH.",
      )
    }
    if (selector !== "" && selector !== "chromium") {
      throw new Error(
        `Unsupported SNIP_CAPTURE_BROWSER=${JSON.stringify(selector)}. Expected unset, "shell", or "chromium".`,
      )
    }
    return {
      kind: "headed",
      headless: false,
      launchOptions: {
        ...base,
        headless: false,
        args,
        ignoreDefaultArgs: [...FULL_CAPTURE_IGNORED_ARGS],
      },
      installTarget: "chromium",
      canInstall: !autoInstallOff,
      guardRequired: true,
      reason: "HEADLESS=false",
    }
  }

  if (selector === "" || selector === "shell") {
    return {
      kind: "shell",
      headless: true,
      launchOptions: {
        ...base,
        headless: true,
        args,
      },
      installTarget: "shell",
      canInstall: !autoInstallOff,
      guardRequired: false,
      reason: selector === "shell" ? "SNIP_CAPTURE_BROWSER=shell" : "default-shell",
    }
  }

  if (selector === "chromium") {
    if (purpose === "agent") assertManagedFullHost(platform, arch, osRelease, totalmem, activeLanes)
    return {
      kind: "chromium",
      headless: true,
      launchOptions: {
        ...base,
        headless: true,
        channel: "chromium",
        args,
        ignoreDefaultArgs: [...FULL_CAPTURE_IGNORED_ARGS],
      },
      installTarget: "chromium",
      canInstall: !autoInstallOff,
      guardRequired: true,
      reason: purpose === "agent" ? "SNIP_CAPTURE_BROWSER=chromium" : `${purpose}-chromium`,
    }
  }

  throw new Error(
    `Unsupported SNIP_CAPTURE_BROWSER=${JSON.stringify(selector)}. Expected unset, "shell", or "chromium".`,
  )
}

/** Playwright's error when its pinned browser build was never downloaded (e.g. after a Playwright update). */
export const isMissingBrowser = (error: unknown) =>
  error instanceof Error && /Executable doesn't exist at/i.test(error.message)

/** Exact Playwright CLI install arguments for a managed target (full installs both so shell stays available for refresh/rollback). */
export function installArgsFor(target: InstallTarget): string[] {
  if (target === "shell") return ["install", "--only-shell", "chromium"]
  if (target === "chromium") return ["install", "chromium"]
  throw new Error(`Unsupported browser install target: ${String(target)}`)
}

/** Download the browser build this Playwright version expects for `target`. */
export function installBrowser(target: InstallTarget, log: (line: string) => void = () => {}) {
  const cli = path.join(path.dirname(createRequire(import.meta.url).resolve("playwright/package.json")), "cli.js")
  const args = [cli, ...installArgsFor(target)]
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env })
    let tail = ""
    const data = (chunk: Buffer) => {
      const text = chunk.toString().replace(/\x1b\[[0-9;]*m/g, "")
      tail = (tail + text).slice(-2000)
      for (const line of text.split(/\r?\n/)) if (line.trim()) log(line.trim())
    }
    child.stdout.on("data", data)
    child.stderr.on("data", data)
    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) return resolve()
      const reason = tail.split("\n").map((line) => line.trim()).find((line) => line.startsWith("Error:"))?.slice(0, 300) ?? `exit ${code}`
      reject(new Error(`Browser install failed: ${reason}`))
    })
  })
}

type LaunchOptions<B> = {
  launch: () => Promise<B>
  install: () => Promise<void>
  /** False when the browser is bundled read-only (release app) or a custom executable is configured. */
  canInstall: boolean
  onInstall?: () => Promise<void> | void
}

/** Launch the browser, installing it once first if Playwright reports it missing. */
export async function launchWithRepair<B>({ launch, install, canInstall, onInstall }: LaunchOptions<B>): Promise<B> {
  try {
    return await launch()
  } catch (error) {
    if (!canInstall || !isMissingBrowser(error)) throw error
    await onInstall?.()
    await install()
    return await launch()
  }
}
