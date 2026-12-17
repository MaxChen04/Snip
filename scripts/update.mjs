#!/usr/bin/env node
// Updates a local Snip checkout in one step: quit Snip.app gracefully,
// fast-forward git to the newest release (or main), install dependencies and
// the capture browser, back up and migrate the local database, rebuild the web
// app (and Snip.app when desktop/ changed), then reopen the app.
//
//   npm run update                 move to the newest vX.Y.Z release, if newer
//   npm run update -- --main       follow main from now on (--stable goes back to releases)
//   npm run update -- --full       rerun every step, even when up to date
//   npm run update -- --stash      stash local edits instead of stopping
//   npm run update -- --relaunch   reopen Snip.app afterwards even if it was closed
//
// Untracked files (research/, output/, .env files, your library) are never touched.

import { execFileSync, spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { localConfigPath } from "../web/local-config.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const BRANCH = "main"
const APP_ID = "dev.snip.desktop"
const { newestRelease } = createRequire(import.meta.url)("../desktop/source-updates.cjs")
// npm rewrites these on `npm install`; they are safe to reset because the update reinstalls from the committed copy.
export const LOCKFILES = new Set(["package-lock.json", "desktop/package-lock.json"])

// The optional steps a set of changed paths requires; `full` forces them. Every update
// also installs the capture browser, applies pending migrations and rebuilds web/dist.
export function planSteps(changed, { full = false } = {}) {
  const any = test => full || changed.some(test)
  const deps = file => /(^|\/)package(-lock)?\.json$/.test(file) && !file.startsWith("desktop/")
  return {
    install: any(deps),
    rebuildApp: any(file => file.startsWith("desktop/") && !file.startsWith("desktop/tests/")),
  }
}

// Splits `git status --porcelain` output into lockfile churn and real local edits.
export function classifyChanges(porcelain) {
  const files = porcelain.split("\n").filter(Boolean).map(line => line.slice(3).replace(/^.* -> /, ""))
  return { lockfiles: files.filter(file => LOCKFILES.has(file)), edits: files.filter(file => !LOCKFILES.has(file)) }
}

/**
 * True when this Mac is using its cloud library. Read from cloud.json only: the
 * engine owns that file, and an unreadable one means "local", so an update never
 * deploys on a guess.
 */
export function cloudMode(dataRoot = ROOT) {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dataRoot, ".snip/cloud.json"), "utf8"))
    return state && state.mode === "cloud" && Boolean(state.cloud && state.cloud.url)
  } catch {
    return false
  }
}

const channelFile = root => path.join(root, ".snip/update.json")
/** "main" once `--main` was chosen, otherwise "stable" (releases). The in-app check reads the same file. */
export function readChannel(root = ROOT) {
  try { return JSON.parse(fs.readFileSync(channelFile(root), "utf8")).channel === "main" ? "main" : "stable" }
  catch { return "stable" }
}
export function writeChannel(channel, root = ROOT) {
  if (channel === "stable") { fs.rmSync(channelFile(root), { force: true }); return }
  fs.mkdirSync(path.dirname(channelFile(root)), { recursive: true })
  fs.writeFileSync(channelFile(root), `${JSON.stringify({ channel })}\n`)
}

/**
 * Where an update would move HEAD, from already-fetched refs. Releases are the newest vX.Y.Z tag;
 * `ahead` counts HEAD's commits the target lacks, so a checkout newer than the release is never moved back.
 */
export function resolveTarget(git, channel) {
  const label = channel === "main" ? BRANCH : newestRelease(git("tag", "--list", "v*").split("\n"))
  if (!label) return { label: null, behind: 0, ahead: 0 }
  const target = git("rev-parse", channel === "main" ? `origin/${BRANCH}` : `refs/tags/${label}^{commit}`)
  const count = range => Number(git("rev-list", "--count", range))
  return { label, target, behind: count(`HEAD..${target}`), ahead: count(`${target}..HEAD`) }
}

const log = message => console.log(`\x1b[1m›\x1b[0m ${message}`)
const fail = message => { console.error(`\n\x1b[31m✗\x1b[0m ${message}`); process.exit(1) }
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim()
function run(label, cmd, args, options = {}) {
  log(label)
  const result = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", ...options })
  if (result.status !== 0) {
    fail(`${label} failed. Fix the error above, then run \`npm run update\` again to finish.`)
  }
}
function npmCommand() {
  if (process.env.npm_execpath?.endsWith(".js")) return [process.execPath, [process.env.npm_execpath]]
  const sibling = path.join(path.dirname(process.execPath), "npm")
  return [fs.existsSync(sibling) ? sibling : "npm", []]
}
function npm(label, args, options) {
  const [cmd, prefix] = npmCommand()
  run(label, cmd, [...prefix, ...args], options)
}

const mac = process.platform === "darwin"
const installedApp = () => ["/Applications/Snip.app", path.join(os.homedir(), "Applications/Snip.app")].find(dir => fs.existsSync(dir))
export function appRunning() {
  if (!mac) return false
  return spawnSync("pgrep", ["-f", "Snip.app/Contents/MacOS/Snip"], { stdio: "ignore" }).status === 0
}
/** The checkout a folder belongs to: the nearest folder at or above it with a .git entry (a file, in a worktree). */
export function checkoutOf(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, ".git"))) return at
    if (at === path.dirname(at)) return null
  }
}
const workingDir = pid => spawnSync("lsof", ["-a", "-d", "cwd", "-Fn", "-p", pid], { encoding: "utf8" }).stdout?.match(/^n(.+)$/m)?.[1]
/**
 * Whether a dev server or capture agent found running belongs to this checkout. Snip Dev.app's engine, another
 * worktree's dev server and other checkouts have their own database, so they don't hold this update up. One whose
 * folder can't be read counts as ours: stopping is the safe mistake.
 */
export const usesCheckout = (cwd, root) => !cwd || checkoutOf(cwd) === root
// A terminal dev server or capture agent keeps writing to the database, so a
// backup or migration taken under it may be inconsistent. Run after Snip.app quits.
export function terminalServices() {
  const found = spawnSync("pgrep", ["-f", "tsx[^ ]*( --[^ ]+)* src/index\\.ts|capture/src/index\\.ts|node_modules/\\.bin/vite|node_modules/vite/bin/vite\\.js|scripts/dev\\.mjs"], { encoding: "utf8" })
  const root = fs.realpathSync(ROOT)
  return (found.stdout || "").split("\n").filter(Boolean).some(pid => usesCheckout(workingDir(pid), root))
}
export async function quitApp() {
  log("Quitting Snip.app (active captures finish first)…")
  spawnSync("osascript", ["-e", `tell application id "${APP_ID}" to quit`], { stdio: "ignore" })
  const deadline = Date.now() + 10 * 60 * 1000
  let waited = 0
  while (appRunning()) {
    if (Date.now() > deadline) fail("Snip.app is still running after 10 minutes. Quit it from the menu bar, then run `npm run update` again. Nothing was changed.")
    if (++waited % 15 === 0) log("Still waiting for Snip.app to finish its capture…")
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
}

const alive = pid => {
  try { process.kill(pid, 0); return true } catch (error) { return error.code === "EPERM" }
}
/**
 * One migration of a checkout's database at a time: `npm run dev`, setup, update and `npm run db:migrate:local` all take this
 * lock, so a second one waits for the first to finish instead of applying the same migrations again or serving a half-migrated
 * database. A lock whose process has exited is stale and taken over.
 */
export function holdMigrationLock(root = ROOT) {
  const lock = path.join(root, "web/.wrangler/migrating.pid")
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  let told = false
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" })
      break
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
    let holder = NaN
    try { holder = Number(fs.readFileSync(lock, "utf8")) } catch { continue }
    if (!Number.isInteger(holder) || !alive(holder)) { fs.rmSync(lock, { force: true }); continue }
    if (!told) { log(`Waiting for the database migration already running (process ${holder}) to finish…`); told = true }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
  }
  const release = () => {
    try { if (fs.readFileSync(lock, "utf8") === String(process.pid)) fs.rmSync(lock, { force: true }) } catch { /* already gone */ }
    process.off("exit", release)
  }
  process.on("exit", release)
  return release
}

// Mirrors the app's own pre-migration backup so CLI and app upgrades are equally safe.
export function migrate(root = ROOT) {
  const release = holdMigrationLock(root)
  try { migrateHeld(root) } finally { release() }
}

function migrateHeld(root) {
  const wrangler = path.join(ROOT, "node_modules/wrangler/bin/wrangler.js")
  const env = { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" }
  const web = path.join(root, "web")
  const localArgs = ["DB", "--local", "--config", localConfigPath(web), "--persist-to", path.join(web, ".wrangler/state")]
  const list = spawnSync(process.execPath, [wrangler, "d1", "migrations", "list", ...localArgs], { cwd: web, env, encoding: "utf8" })
  if (list.status !== 0) { process.stderr.write(list.stderr || ""); fail("Could not read the local database's migration status. Nothing was migrated.") }
  if (list.stdout.includes("No migrations to apply")) { log("Local database is already up to date"); return }
  const d1 = path.join(web, ".wrangler/state/v3/d1")
  if (fs.existsSync(d1)) {
    const backup = path.join(root, "backups", `d1-${new Date().toISOString().replace(/[:.]/g, "-")}`)
    fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 })
    fs.cpSync(d1, path.join(backup, "d1"), { recursive: true })
    log(`Backed up the local database to ${path.relative(root, backup)}`)
  }
  run("Migrating the local database", process.execPath, [wrangler, "d1", "migrations", "apply", ...localArgs], { cwd: web, env })
}

async function main(argv) {
  const flags = new Set(argv)
  for (const flag of flags) if (!["--full", "--stash", "--relaunch", "--main", "--stable"].includes(flag)) fail(`Unknown option ${flag}. Use --main, --stable, --full, --stash or --relaunch.`)
  if (flags.has("--main") && flags.has("--stable")) fail("Use either --main or --stable, not both.")

  const channel = flags.has("--main") ? "main" : flags.has("--stable") ? "stable" : readChannel()
  const branch = git("rev-parse", "--abbrev-ref", "HEAD")
  // A release checkout may sit detached on its tag; following main needs the branch.
  if (branch !== BRANCH && !(channel === "stable" && branch === "HEAD")) fail(`You're on branch "${branch}". Switch with \`git switch ${BRANCH}\`, then run the update again.`)
  if (flags.has("--main") || flags.has("--stable")) { writeChannel(channel); log(channel === "main" ? "Following main from now on. Go back to releases with `npm run update -- --stable`." : "Following releases from now on.") }

  const { lockfiles, edits } = classifyChanges(execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8" }))
  if (edits.length && !flags.has("--stash")) {
    fail(`You have local edits that an update could overwrite:\n  ${edits.join("\n  ")}\nCommit them, or run \`npm run update -- --stash\` to set them aside (restore later with \`git stash pop\`).`)
  }

  log(`Checking ${channel === "main" ? BRANCH : "releases"} on GitHub…`)
  run("Fetching", "git", ["fetch", "--quiet", "--tags", "origin", BRANCH])
  const before = git("rev-parse", "HEAD")
  const { label, target, behind, ahead } = resolveTarget(git, channel)
  const short = before.slice(0, 7)
  if (!label) log(`There is no release yet; you stay on ${short}. Run \`npm run update -- --main\` to follow main.`)
  else if (ahead > 0 && (channel === "main" || behind > 0)) fail(`Your checkout has ${ahead} commit(s) that aren't in ${label}. Push or rebase them first; the update only fast-forwards.`)
  else if (ahead > 0) log(`Your checkout (${short}) is newer than the latest release, ${label}, so it stays here until a newer one. Run \`npm run update -- --main\` to follow main instead.`)
  // A failed update leaves this marker so the next run finishes every step.
  const marker = path.join(git("rev-parse", "--absolute-git-dir"), "snip-update-incomplete") // .git is a file in worktrees
  const resume = fs.existsSync(marker)
  if (resume) log("Finishing the previous update that didn't complete")
  if (!behind && !resume && !flags.has("--full")) { if (label && !ahead) log(`Snip is up to date (${channel === "main" ? short : `${label}, ${short}`}).`); return }

  const wasRunning = appRunning()
  if (wasRunning) await quitApp()
  if (terminalServices()) {
    fail(`A terminal \`npm run dev\` or \`npm run capture\` is still running and using the database. Stop it (Ctrl-C), then run \`npm run update\` again. Nothing was changed.${wasRunning ? " Snip.app was quit; reopen it if you need it now." : ""}`)
  }

  if (lockfiles.length) { log(`Resetting npm lockfile churn: ${lockfiles.join(", ")}`); git("checkout", "--", ...lockfiles) }
  if (edits.length) { git("stash", "push", "--message", `snip-update ${new Date().toISOString()}`); log("Stashed your local edits. Restore them with `git stash pop`.") }

  if (behind) {
    console.log(git("log", "--oneline", "--no-decorate", `HEAD..${target}`).split("\n").map(line => `    ${line}`).join("\n"))
    const step = `Updating to ${channel === "main" ? target.slice(0, 7) : label} (${behind} new commit${behind === 1 ? "" : "s"})`
    run(step, "git", branch === BRANCH ? ["merge", "--ff-only", "--quiet", target] : ["checkout", "--quiet", "--detach", target])
  }
  const changed = behind ? git("diff", "--name-only", before, target).split("\n").filter(Boolean) : []
  const steps = planSteps(changed, { full: flags.has("--full") || resume })
  fs.writeFileSync(marker, `${new Date().toISOString()}\n`)
  if (!fs.existsSync(path.join(ROOT, "node_modules"))) steps.install = true

  if (steps.install) npm("Installing dependencies (npm ci)", ["ci", "--no-audit", "--no-fund"])
  run("Installing the capture browser", process.execPath, [path.join(ROOT, "node_modules/playwright/cli.js"), "install", "chromium"], { cwd: path.join(ROOT, "capture") })
  migrate()
  npm("Building the web app", ["run", "build", "-w", "web"])
  // Cloud mode: the hosted Worker runs the same bundle, so it must be migrated
  // and redeployed before the new capture protocol starts. Migrations are
  // additive, so an old Worker with the new schema is safe; the reverse is not.
  if (cloudMode()) {
    run("Deploying the cloud Worker", process.execPath, [path.join(ROOT, "desktop/provision/cli.cjs"), "deploy", "--root", ROOT, "--data-root", ROOT, "--json"], { cwd: ROOT })
  }
  const app = mac && installedApp()
  if (app && steps.rebuildApp) {
    npm("Installing Snip.app dependencies", ["ci", "--prefix", "desktop", "--no-audit", "--no-fund"])
    npm("Rebuilding Snip.app", ["run", "build", "--prefix", "desktop"])
  }

  fs.rmSync(marker, { force: true })
  console.log(`\n\x1b[32m✓\x1b[0m Snip is updated to ${channel === "main" || !label ? "" : `${label}, `}${git("rev-parse", "--short", "HEAD")}.`)
  if (app && (wasRunning || flags.has("--relaunch"))) {
    log("Reopening Snip.app")
    spawnSync("open", ["-b", APP_ID], { stdio: "inherit" })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main(process.argv.slice(2))
