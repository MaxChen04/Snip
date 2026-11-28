#!/usr/bin/env node
// Sets up a fresh Snip checkout in one step: start a new clone on the newest
// release, write web/.dev.vars and capture/.env with generated secrets (an
// existing file is never touched), install dependencies and the capture
// browser, create the local database, and build and install Snip.app.
//
//   npm run setup                        install Snip.app in /Applications (~/Applications if unwritable)
//   npm run setup -- --install-dir <dir> install Snip.app somewhere else
//   npm run setup -- --no-install        build Snip.app without installing it
//   npm run setup -- --main              follow main instead of releases

import { execFileSync, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { NODE_HELP, parseEnv, placeholder, supportedNode } from "./doctor.mjs"
import { appRunning, migrate, quitApp, readChannel, resolveTarget, terminalServices, writeChannel } from "./update.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const log = message => console.log(`\x1b[1m›\x1b[0m ${message}`)
const fail = message => { console.error(`\n\x1b[31m✗\x1b[0m ${message}`); process.exit(1) }
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim()
function run(label, cmd, args, options = {}) {
  log(label)
  if (spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", ...options }).status !== 0) fail(`${label} failed. Fix the error above, then run \`npm run setup\` again.`)
}
const npmBin = () => process.env.npm_execpath?.endsWith(".js") ? [process.execPath, [process.env.npm_execpath]] : ["npm", []]
const npm = (label, args) => { const [cmd, prefix] = npmBin(); run(label, cmd, [...prefix, ...args]) }

/**
 * Writes the two config files that are missing, sharing one CAPTURE_TOKEN. Returns the files written.
 * An existing file is kept as it is, and its token is reused so the pair still matches.
 */
export function writeEnvFiles(root = ROOT, secret = () => crypto.randomBytes(32).toString("hex")) {
  const web = path.join(root, "web/.dev.vars")
  const capture = path.join(root, "capture/.env")
  const read = file => fs.existsSync(file) ? parseEnv(fs.readFileSync(file, "utf8")) : {}
  const existing = read(web).CAPTURE_TOKEN || read(capture).CAPTURE_TOKEN
  const token = existing && !placeholder(existing) ? existing : secret()
  const written = []
  const write = (file, text) => {
    if (fs.existsSync(file)) return
    fs.writeFileSync(file, text, { flag: "wx", mode: 0o600 })
    written.push(path.relative(root, file))
  }
  write(web, fs.readFileSync(`${web}.example`, "utf8")
    .replace(/^(\w+)=generate-with-openssl-rand-hex-32$/gm, (_, key) => `${key}=${key === "CAPTURE_TOKEN" ? token : secret()}`)
    .replace(/^DEV_LOGIN=.*$/m, "DEV_LOGIN=local"))
  write(capture, fs.readFileSync(`${capture}.example`, "utf8").replace(/^CAPTURE_TOKEN=.*$/m, `CAPTURE_TOKEN=${token}`))
  return written
}

// A fresh clone of main starts on the newest release. Anything with local state stays where it is,
// and a release older than this script (it can't set itself up) is skipped.
function startOnRelease() {
  if (readChannel() === "main" || fs.existsSync(path.join(ROOT, "web/.wrangler/state"))) return false
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main" || git("status", "--porcelain", "--untracked-files=no")) return false
  if (git("rev-list", "--count", "origin/main..HEAD") !== "0") return false // local commits stay
  const { label, target, behind, ahead } = resolveTarget(git, "stable")
  if (!label || behind || !ahead) return false
  if (spawnSync("git", ["cat-file", "-e", `${target}:scripts/setup.mjs`], { cwd: ROOT }).status !== 0) return false
  log(`Starting on ${label}, the newest release. Use \`npm run setup -- --main\` to follow main instead.`)
  git("checkout", "--quiet", "-B", "main", target)
  return true
}

async function main(argv) {
  const build = []
  let followMain = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--main") followMain = true
    else if (argv[i] === "--no-install") build.push(argv[i])
    else if (argv[i] === "--install-dir" && argv[i + 1]) build.push(argv[i], argv[++i])
    else fail(`Unknown option ${argv[i]}. Use --install-dir <dir>, --no-install or --main.`)
  }
  if (!supportedNode(process.versions.node)) fail(`Node ${process.versions.node} is not supported. ${NODE_HELP}`)
  if (followMain) writeChannel("main")
  // The release's own setup runs the rest, so its steps match its code.
  if (startOnRelease()) process.exit(spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...argv], { cwd: ROOT, stdio: "inherit" }).status ?? 1)

  const written = writeEnvFiles()
  log(written.length ? `Wrote ${written.join(" and ")} with new secrets` : "Keeping your existing web/.dev.vars and capture/.env")
  npm("Installing dependencies (npm ci)", ["ci", "--no-audit", "--no-fund"])
  // A rerun on an existing install migrates its library, so nothing may be writing to it.
  if (appRunning()) await quitApp()
  if (terminalServices()) fail("A terminal `npm run dev` or `npm run capture` is still running and using the database. Stop it (Ctrl-C), then run `npm run setup` again.")
  run("Installing the capture browser", process.execPath, [path.join(ROOT, "node_modules/playwright/cli.js"), "install", "chromium"], { cwd: path.join(ROOT, "capture") })
  migrate()
  npm("Building the web app", ["run", "build", "-w", "web"])
  if (process.platform !== "darwin") { console.log("\n\x1b[32m✓\x1b[0m Snip is set up. Run `npm run dev` and `npm run capture`, then open http://localhost:5173."); return }
  npm("Installing Snip.app dependencies", ["ci", "--prefix", "desktop", "--no-audit", "--no-fund"])
  npm("Building Snip.app", ["run", "build", "--prefix", "desktop", ...(build.length ? ["--", ...build] : [])])
  console.log("\n\x1b[32m✓\x1b[0m Snip is set up. Open Snip.app; update it later with `npm run update`.")
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main(process.argv.slice(2))
