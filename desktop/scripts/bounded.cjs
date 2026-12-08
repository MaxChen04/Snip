// Bounds for the desktop smokes. A step that never settles fails with its reason, and an app that will not quit is
// killed with every process it started, instead of holding the job until the runner's limit cancels it with no output.
const { execFile } = require("node:child_process")
const run = require("node:util").promisify(execFile)

/** Rejects with `reason` when `promise` has not settled after `ms`. */
function within(promise, ms, reason) {
  let timer
  const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${reason} (nothing after ${Math.round(ms / 1000)} s)`)), ms) })
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer))
}

/** `pid` and every process below it, from `ps`. */
async function processTree(pid) {
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,rss=,time=,comm="])
  const rows = stdout.trim().split("\n").map(line => {
    const [id, parent, rss, time, ...command] = line.trim().split(/\s+/)
    return { pid: +id, parent: +parent, rssKiB: +rss, time, command: command.join(" ") }
  })
  const ids = new Set([pid])
  for (let changed = true; changed;) {
    changed = false
    for (const row of rows) if (ids.has(row.parent) && !ids.has(row.pid)) { ids.add(row.pid); changed = true }
  }
  return rows.filter(row => ids.has(row.pid))
}

/** Where a stuck app's main thread is, from macOS `sample`: the main thread's call graph, heaviest frames first. */
async function mainThreadStack(pid) {
  if (process.platform !== "darwin") return ""
  const { stdout } = await run("/usr/bin/sample", [String(pid), "3", "-mayDie"], { maxBuffer: 64 * 1024 * 1024, timeout: 30000 }).catch(error => ({ stdout: error.stdout ?? "" }))
  const lines = stdout.split("\n")
  const start = lines.findIndex(line => /^\s+\d+ Thread_\d+\s+DispatchQueue_1: com\.apple\.main-thread/.test(line))
  if (start < 0) return stdout.slice(0, 4000)
  const end = lines.findIndex((line, index) => index > start && /^\s{4}\d+ Thread_\d+/.test(line))
  return lines.slice(start, end < 0 ? start + 120 : Math.min(end, start + 120)).join("\n")
}

/** Kills `pid` and every process below it; returns what was still running. */
async function killTree(pid) {
  const tree = await processTree(pid).catch(() => [])
  for (const p of tree) try { process.kill(p.pid, "SIGKILL") } catch {}
  try { process.kill(pid, "SIGKILL") } catch {}
  return tree
}

/**
 * Closes the app. One still running after `ms` is reported with the processes it left, then killed with all of them,
 * so a hung quit fails the step instead of hanging it.
 */
async function closeApp(application, ms = 60000) {
  const pid = application.process().pid
  try {
    await within(application.close(), ms, "the app did not quit")
  } catch (error) {
    console.error(`${error.message}; main thread:\n${await mainThreadStack(pid).catch(sampled => `(sample failed: ${sampled.message})`)}`)
    const tree = await killTree(pid)
    console.error(`killed what was still running:\n${tree.map(p => `  ${p.pid} ${p.command}`).join("\n")}`)
    throw error
  }
}

/**
 * The whole smoke's bound, for the steps no other bound covers (Playwright's evaluate takes no timeout). When it fires
 * it says so, kills the app `current()` returns with everything it started, and exits non-zero. Returns its cancel.
 */
function watchdog(name, ms, current) {
  const timer = setTimeout(async () => {
    console.error(`${name} did not finish in ${Math.round(ms / 60000)} min: the step after the last line above never returned`)
    const app = current()
    if (app) console.error("killed:", JSON.stringify(await killTree(app.process().pid)))
    process.exit(1)
  }, ms)
  // A run that already failed exits once nothing else is pending; a hung step holds Playwright's pipe open, so it still fires.
  timer.unref()
  return () => clearTimeout(timer)
}

/** The app records every error nothing caught in its main process in logs/errors.log; a smoke fails on any of them. */
async function noMainErrors(profile) {
  const errors = await require("node:fs/promises").readFile(require("node:path").join(profile, "logs", "errors.log"), "utf8").catch(() => "")
  if (errors.trim()) throw new Error(`the app's main process had errors nothing caught:\n${errors}`)
}

module.exports = { within, processTree, killTree, closeApp, watchdog, mainThreadStack, noMainErrors }
