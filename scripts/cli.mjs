import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
export const log = message => console.log(`\x1b[1m›\x1b[0m ${message}`)
export const fail = message => { console.error(`\n\x1b[31m✗\x1b[0m ${message}`); process.exit(1) }
export const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim()

export function npmCommand() {
  if (process.env.npm_execpath?.endsWith(".js")) return [process.execPath, [process.env.npm_execpath]]
  const sibling = path.join(path.dirname(process.execPath), "npm")
  return [fs.existsSync(sibling) ? sibling : "npm", []]
}

export function createRunner(retryAdvice) {
  function run(label, cmd, args, options = {}) {
    log(label)
    if (spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", ...options }).status !== 0) {
      fail(`${label} failed. Fix the error above, ${retryAdvice}`)
    }
  }
  function npm(label, args, options) {
    const [cmd, prefix] = npmCommand()
    run(label, cmd, [...prefix, ...args], options)
  }
  return { run, npm }
}
