// The local model service as the app runs it: who gets its endpoint, and the service itself started through
// Service the way main.cjs starts it.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createRequire } = require("node:module")
const { Service } = require("../service.cjs")
const { serviceEnv, runsModels } = require("../cloud-state.cjs")
const { launchVars } = require("../local-server.cjs")
const { modelsEndpoint, modelsBridge } = require("../models.cjs")

const ROOT = path.resolve(__dirname, "../..")
const models = { url: "http://127.0.0.1:5999", token: "launch-token", port: 5999, dir: "/library/models" }

test("the endpoint reaches the local Worker and the model service only, and never in cloud mode", () => {
  const base = { PATH: process.env.PATH, SNIP_MODELS_URL: "http://127.0.0.1:1", SNIP_MODELS_TOKEN: "from-shell", SNIP_MODELS_DIR: "/elsewhere" }
  const web = serviceEnv({ key: "web", base, port: 5173, mode: "local", models })
  assert.equal(web.SNIP_MODELS_URL, models.url)
  assert.equal(web.SNIP_MODELS_TOKEN, models.token)
  const service = serviceEnv({ key: "models", base, port: 5173, mode: "local", models })
  assert.deepEqual([service.SNIP_MODELS_PORT, service.SNIP_MODELS_TOKEN, service.SNIP_MODELS_DIR, service.SNIP_MODELS_URL], ["5999", "launch-token", "/library/models", undefined])
  const capture = serviceEnv({ key: "capture", base, port: 5173, mode: "local", models })
  assert.equal(capture.SNIP_MODELS_TOKEN, undefined)
  const cloud = serviceEnv({ key: "web", base, port: 5173, mode: "cloud", models })
  assert.equal(cloud.SNIP_MODELS_URL, undefined)
  assert.equal(cloud.SNIP_MODELS_TOKEN, undefined)
  assert.deepEqual(["local", "enabling", "cloud", "unreadable"].map(runsModels), [true, true, false, false])
})

test("the local Worker gets the endpoint as vars, beside its public URL", () => {
  assert.deepEqual(launchVars({ SNIP_PUBLIC_URL: "http://localhost:5173", SNIP_MODELS_URL: models.url, SNIP_MODELS_TOKEN: models.token }), { PUBLIC_URL: "http://localhost:5173", SNIP_MODELS_URL: models.url, SNIP_MODELS_TOKEN: models.token })
  assert.deepEqual(launchVars({ SNIP_MODELS_URL: models.url }), {}, "a URL without its token is useless to the Worker")
  assert.deepEqual(launchVars({}), {})
})

test("each launch mints its own token and a models folder inside the library", async () => {
  const a = await modelsEndpoint({ dataRoot: "/library" })
  const b = await modelsEndpoint({ dataRoot: "/library" })
  assert.notEqual(a.token, b.token)
  assert.ok(a.token.length >= 40)
  assert.equal(a.dir, path.join("/library", "models"))
  assert.match(a.url, /^http:\/\/127\.0\.0\.1:\d+$/)
})

test("the model service starts as a Service, answers only with its token, and stops on request", { timeout: 60000 }, async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "snip-models-svc-"))
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }))
  const endpoint = await modelsEndpoint({ dataRoot })
  // Keep the default models off so the test never reaches Hugging Face.
  fs.mkdirSync(endpoint.dir, { recursive: true })
  fs.writeFileSync(path.join(endpoint.dir, "state.json"), JSON.stringify({ models: { "minilm-rerank": { enabled: false }, "bge-small": { enabled: false } } }))
  const service = new Service("models")
  const messages = []
  service.on("message", message => messages.push(message.type))
  const log = { write() {}, end: async () => {} }
  const env = serviceEnv({ key: "models", base: { ...process.env }, port: 5173, mode: "local", models: endpoint })
  service.start({ executable: process.execPath, args: ["--import", createRequire(path.join(ROOT, "package.json")).resolve("tsx"), path.join(ROOT, "capture/src/models/index.ts")], cwd: path.join(ROOT, "capture"), env, log })
  t.after(() => service.forceStop())
  await new Promise((resolve, reject) => {
    service.on("change", () => {
      if (service.status === "running") resolve()
      if (service.status === "crashed") reject(new Error(service.detail))
    })
  })
  assert.equal(service.url, endpoint.url)
  assert.ok(messages.includes("snip:models-status"))
  assert.equal((await fetch(`${endpoint.url}/status`)).status, 401)

  const bridge = modelsBridge({ service, endpoint: () => endpoint, available: () => true, start: () => {} })
  const state = await bridge.state()
  assert.equal(state.available, true)
  assert.equal(state.running, true)
  assert.equal(state.models["clip-b32"].state, "off")
  assert.equal(state.models["clip-b32"].total, 154943787)
  assert.equal(state.models["minilm-rerank"].state, "off")
  assert.deepEqual([state.models["bge-small"].state, state.models["bge-small"].dims], ["off", 384])
  assert.deepEqual([state.models["gemma2-text"].state, state.models["gemma2-text"].dims, state.models["gemma2-text"].total], ["off", 768, 346390603])
  assert.equal((await bridge.action("clip-b32", "cancel")).state, "off")
  assert.deepEqual(await bridge.action("../etc", "enable"), { error: "Unknown model." })
  assert.deepEqual(await modelsBridge({ service, endpoint: () => endpoint, available: () => false, start: () => {} }).state(), { available: false })

  await service.stop()
  assert.equal(service.status, "stopped")
})

test("an action restarts a stopped model service before it calls it", async () => {
  const { EventEmitter } = require("node:events")
  const service = Object.assign(new EventEmitter(), { url: null, status: "crashed", detail: "boom" })
  const seen = []
  const bridge = modelsBridge({
    service,
    endpoint: () => models,
    available: () => true,
    start: () => setImmediate(() => { service.url = "http://127.0.0.1:5999"; service.status = "running"; service.emit("change") }),
    fetch: async (url, init) => { seen.push([url, init.method, init.headers.authorization]); return new Response(JSON.stringify({ model: "clip-b32", state: "downloading" })) },
  })
  assert.deepEqual(await bridge.state(), { available: true, running: false, starting: false, error: "boom" })
  assert.deepEqual(await bridge.action("clip-b32", "enable"), { model: "clip-b32", state: "downloading" })
  assert.deepEqual(seen, [["http://127.0.0.1:5999/models/clip-b32/enable", "POST", "Bearer launch-token"]])
})

test("the state carries whether the local Worker's search reaches the service, and leaves it out when the Worker can't say", async () => {
  const { EventEmitter } = require("node:events")
  const service = Object.assign(new EventEmitter(), { url: "http://127.0.0.1:5999", status: "running" })
  let worker = () => new Response(JSON.stringify({ service: { reachable: false } }))
  const seen = []
  const bridge = modelsBridge({
    service,
    endpoint: () => models,
    available: () => true,
    start: () => {},
    web: () => "http://localhost:8787",
    fetch: async url => {
      seen.push(url)
      return url.startsWith("http://localhost:8787") ? worker() : new Response(JSON.stringify({ models: { "clip-b32": { state: "ready" } } }))
    },
  })
  assert.deepEqual((await bridge.state()).search, { reachable: false })
  assert.ok(seen.includes("http://localhost:8787/api/search-models"))
  worker = () => new Response(JSON.stringify({ service: null }))
  assert.equal("search" in (await bridge.state()), false, "a Worker without a model service says nothing")
  worker = () => { throw new Error("Worker down") }
  assert.deepEqual(await bridge.state(), { available: true, running: true, models: { "clip-b32": { state: "ready" } } })
})

test("a different library gets a fresh endpoint; the same library keeps its own", async () => {
  const { endpointFor } = require("../models.cjs")
  const first = await endpointFor(null, "/library-a")
  assert.equal(await endpointFor(first, "/library-a"), first)
  const moved = await endpointFor(first, "/library-b")
  assert.equal(moved.dir, path.join("/library-b", "models"))
  assert.notEqual(moved.token, first.token)
})

test("a stopping model service is not called: the state says it is not running and an action asks to retry", async () => {
  const { EventEmitter } = require("node:events")
  const service = Object.assign(new EventEmitter(), { url: "http://127.0.0.1:5999", status: "stopping", stopping: true })
  const seen = []
  const bridge = modelsBridge({ service, endpoint: () => models, available: () => true, start: () => {}, web: () => "http://localhost:8787", fetch: async url => { seen.push(url); return new Response("{}") } })
  assert.deepEqual(await bridge.state(), { available: true, running: false, starting: false, error: null })
  assert.match((await bridge.action("clip-b32", "enable")).error, /restarting/)
  assert.deepEqual(seen, [])
})
