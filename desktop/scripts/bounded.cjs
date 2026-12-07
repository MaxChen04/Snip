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
    const tree = await killTree(pid)
    console.error(`${error.message}; killed what was still running:\n${tree.map(p => `  ${p.pid} ${p.command}`).join("\n")}`)
    throw error
  }
}

module.exports = { within, processTree, killTree, closeApp }
