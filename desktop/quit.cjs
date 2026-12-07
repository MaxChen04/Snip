// The app's quit, as stages run in order. A stage that throws is logged and the quit goes on; a stage still running at its
// bound is logged, its `force` runs (bounded too), and the quit goes on. So a quit always reaches its end: no stage can
// leave the app marked as quitting with nothing left that will finish it.

/** How long a stage's `force` may take before the quit goes on without it. */
const FORCE_MS = 5000

/** "done" when `work` settles in time, "timeout" when it has not after `ms`; rejects when `work` does. */
function bounded(work, ms) {
  let timer
  const expired = new Promise(resolve => {
    timer = setTimeout(() => resolve("timeout"), ms)
    timer.unref?.()
  })
  return Promise.race([Promise.resolve().then(work).then(() => "done"), expired]).finally(() => clearTimeout(timer))
}

const reason = error => (error instanceof Error ? error.message : String(error))

/**
 * Runs `stages` ({ name, run, ms, force? }) in order and logs one line as each starts and one as it ends. Never rejects.
 */
async function runQuit(stages, log, { now = Date.now } = {}) {
  for (const { name, run, ms, force } of stages) {
    const started = now()
    log(`quit: ${name}`)
    try {
      if ((await bounded(run, ms)) === "done") {
        log(`quit: ${name} done in ${now() - started} ms`)
        continue
      }
      log(`quit: ${name} still running after ${Math.round(ms / 1000)} s${force ? "; forcing it" : "; going on"}`)
      if (force && (await bounded(force, FORCE_MS)) === "timeout") log(`quit: forcing ${name} did not finish in ${FORCE_MS / 1000} s; going on`)
    } catch (error) {
      log(`quit: ${name} failed (${reason(error)}); going on`)
    }
  }
}

module.exports = { runQuit, bounded, FORCE_MS }
