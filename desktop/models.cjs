// The desktop side of the local model service (capture/src/models): its per-launch endpoint, and the calls
// Settings makes through main.cjs. The renderer never sees the token.
const crypto = require("node:crypto")
const net = require("node:net")
const path = require("node:path")

const MODEL_ID = /^[a-z0-9-]{1,40}$/
const ACTIONS = new Set(["enable", "cancel", "disable"])

/** A port that was free on 127.0.0.1 a moment ago. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

/** The endpoint main.cjs hands to the model service and the local Worker for this launch. */
async function modelsEndpoint({ dataRoot, port, token = crypto.randomBytes(32).toString("base64url") }) {
  const chosen = port ?? (await freePort())
  return { port: chosen, url: `http://127.0.0.1:${chosen}`, token, dir: path.join(dataRoot, "models") }
}

/** The endpoint to use for `dataRoot`: the current one while it serves that library, else a fresh one. */
async function endpointFor(current, dataRoot) {
  return current?.dir === path.join(dataRoot, "models") ? current : modelsEndpoint({ dataRoot })
}

/**
 * What Settings' bridge calls. `available()` says whether this library runs the service at all (local mode);
 * `service` is the desktop Service; `start()` launches it again after it stopped; `web()` is the local Worker's
 * origin, asked whether search itself reaches the service.
 */
function modelsBridge({ service, endpoint, available, start, web = () => null, fetch = globalThis.fetch, readyTimeoutMs = 15000 }) {
  const call = async (method, pathname, timeoutMs = 5000) => {
    const { token } = endpoint()
    const response = await fetch(`${service.url}${pathname}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : `The model service answered ${response.status}.`)
    return body
  }
  const waitForReady = () => new Promise(resolve => {
    if (service.url) return resolve(true)
    const timer = setTimeout(done, readyTimeoutMs)
    function done() {
      clearTimeout(timer)
      service.off("change", check)
      resolve(!!service.url)
    }
    function check() {
      if (service.url || service.status === "crashed" || service.status === "stopped") done()
    }
    service.on("change", check)
  })
  // The service answering Settings doesn't mean search can use it: only the Worker knows whether its own calls get through.
  const searchReach = async () => {
    const origin = web()
    if (!origin) return null
    try {
      const response = await fetch(`${origin}/api/search-models`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(2000) })
      const reachable = response.ok ? (await response.json())?.service?.reachable : undefined
      return typeof reachable === "boolean" ? { reachable } : null
    } catch {
      return null
    }
  }
  return {
    async state() {
      if (!available()) return { available: false }
      // A service that is stopping is not asked anything: a request racing its shutdown can make Node's fetch throw
      // outside its promise (setTypeOfService EINVAL), an error nothing can catch.
      if (!service.url || service.stopping) return { available: true, running: false, starting: service.status === "starting", error: service.status === "crashed" ? service.detail || "The model service stopped." : null }
      try {
        const [{ models }, search] = await Promise.all([call("GET", "/status"), searchReach()])
        return { available: true, running: true, models, ...(search ? { search } : {}) }
      } catch (error) {
        return { available: true, running: false, starting: false, error: error.message }
      }
    },
    async action(id, verb) {
      if (!available()) return { error: "Search by look works with the library on this Mac." }
      if (typeof id !== "string" || !MODEL_ID.test(id) || !ACTIONS.has(verb)) return { error: "Unknown model." }
      if (service.stopping) return { error: "The model service is restarting. Try again in a moment." }
      if (!service.url) {
        start()
        if (!(await waitForReady())) return { error: service.detail || "The model service didn’t start. Check its log." }
      }
      try {
        // Turning off waits for an inference in flight and deletes ~155 MB, so it gets longer.
        return await call("POST", `/models/${id}/${verb}`, verb === "disable" ? 30000 : 5000)
      } catch (error) {
        return { error: error.message }
      }
    },
  }
}

module.exports = { freePort, modelsEndpoint, endpointFor, modelsBridge }
