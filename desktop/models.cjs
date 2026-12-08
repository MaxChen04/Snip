// The desktop side of the local model service (capture/src/models): its per-launch endpoint, and the state the main
// window reads through main.cjs. The renderer never sees the token.
const crypto = require("node:crypto")
const net = require("node:net")
const path = require("node:path")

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
 * The models' state for the main window. `available()` says whether this library runs the service at all (local mode);
 * `service` is the desktop Service; `web()` is the local Worker's origin, asked whether search itself reaches the service.
 */
function modelsBridge({ service, endpoint, available, web = () => null, config = () => null, fetch = globalThis.fetch }) {
  const call = async (method, pathname, timeoutMs = 5000) => {
    const { token } = endpoint()
    const response = await fetch(`${service.url}${pathname}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : `The model service answered ${response.status}.`)
    return body
  }
  // The service answering doesn't mean search can use it: only the Worker knows whether its own calls get through.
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
  const serviceState = async () => {
    // A service that is stopping is not asked anything: a request racing its shutdown can make Node's fetch throw
    // outside its promise (setTypeOfService EINVAL), an error nothing can catch.
    if (!service.url || service.stopping) return { available: true, running: false, starting: service.status === "starting", error: service.status === "crashed" ? service.detail || "The model service stopped." : null }
    try {
      const [{ models }, search] = await Promise.all([call("GET", "/status"), searchReach()])
      return { available: true, running: true, models, ...(search ? { search } : {}) }
    } catch (error) {
      return { available: true, running: false, starting: false, error: error.message }
    }
  }
  return {
    async state() {
      if (!available()) return { available: false }
      const problem = config()
      return { ...(await serviceState()), ...(problem ? { config: problem } : {}) }
    },
  }
}

module.exports = { freePort, modelsEndpoint, endpointFor, modelsBridge }
