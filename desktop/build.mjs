// Builds Snip.app for this Mac and installs it in /Applications.
// The app runs this repo in place, so rebuild only if you move the repo
// or change files in desktop/. Run from the repo root: npm run app

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { packager } from "@electron/packager"
import { installApp } from "./install.mjs"
import { adHocSign, packagerDefaults } from "./release-contract.mjs"
import channels from "./channels.cjs"

if (process.platform !== "darwin") {
  console.error("Snip.app can only be built on macOS.")
  process.exit(1)
}
if (process.arch !== "arm64") {
  console.error("Snip.app supports Apple Silicon only; Intel Macs are unsupported. If you are using Rosetta, run this build with native arm64 Node.js.")
  process.exit(1)
}

let outputDir
let installDir
let noInstall = false
let channel = "stable"
for (let i = 0; i < process.argv.slice(2).length; i++) {
  const args = process.argv.slice(2)
  const arg = args[i]
  if (arg === "--no-install") noInstall = true
  else if (arg === "--nightly") channel = "nightly"
  else if (arg === "--out" || arg === "--install-dir") {
    const value = args[++i]
    if (!value || value.startsWith("--")) throw new Error(`${arg} requires a directory`)
    if (arg === "--out") outputDir = path.resolve(value)
    else installDir = path.resolve(value)
  } else throw new Error(`Unknown argument: ${arg}`)
}
if (noInstall && installDir) throw new Error("Use either --no-install or --install-dir, not both.")

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "..")
const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" })

const identity = channels.channelConfig(channel)

// 3. Package.
const [outDir] = await packager({
  ...packagerDefaults({ desktopDir: here, identity }),
  dir: here,
  out: outputDir ?? path.join(here, "dist"),
  // The launcher has no runtime dependencies, so ship only its own files.
  ignore: [/^\/(dist|build|assets|node_modules|tests|scripts)(\/|$)/, /^\/(repo\.json|build\.mjs|install\.mjs|release\.mjs|release-contract\.mjs|package-lock\.json|\.gitignore|README[^/]*|RELEASING\.md)$/i],
  afterCopy: [async ({ buildPath }) => {
    fs.writeFileSync(path.join(buildPath, "repo.json"), JSON.stringify({ root, channel }) + "\n")
  }],
})
const built = path.join(outDir, `${identity.name}.app`)

// 4. Ad-hoc sign so Apple Silicon will launch it (no Apple developer account needed).
adHocSign(built, run)

// 5. Install.
if (noInstall) {
  console.log(`\nBuilt ${built}`)
} else {
  let appsDir = installDir ?? "/Applications"
  if (!installDir) {
    try { fs.accessSync(appsDir, fs.constants.W_OK) } catch { appsDir = path.join(os.homedir(), "Applications") }
  }
  const target = installApp(built, appsDir, { channel })
  console.log(`\nInstalled ${target}\nOpen it from Launchpad or Spotlight, or drag it to your Dock.`)
}
