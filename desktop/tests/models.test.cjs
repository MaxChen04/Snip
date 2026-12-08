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
const { modelChoices } = require("../config.cjs")

const ROOT = path.resolve(__dirname, "../..")
const models = { url: "http://127.0.0.1:5999", token: "launch-token", port: 5999, dir: "/library/models" }

test("the endpoint reaches the local Worker and the model service only, and never in cloud mode", () => {
  const base = { PATH: process.env.PATH, SNIP_MODELS_URL: "http://127.0.0.1:1", SNIP_MODELS_TOKEN: "from-shell", SNIP_MODELS_DIR: "/elsewhere" }
  const web = serviceEnv({ key: "web", base, port: 5173, mode: "local", models })
  assert.equal(web.SNIP_MODELS_URL, models.url)
  assert.equal(web.SNIP_MODELS_TOKEN, models.token)
  const service = serviceEnv({ key: "models", base, port: 5173, mode: "local", models })
  assert.deepEqual([service.SNIP_MODELS_PORT, service.SNIP_MODELS_TOKEN, service.SNIP_MODELS_DIR, service.SNIP_MODELS_EXTRA, service.SNIP_MODELS_URL], ["5999", "launch-token", "/library/models", "", undefined])
  assert.equal(serviceEnv({ key: "models", base, port: 5173, mode: "local", models, modelsExtra: ["gemma2-text"] }).SNIP_MODELS_EXTRA, "gemma2-text")
  assert.equal(service.SNIP_MODELS_REMOVE, "", "nothing is deleted unless config.json says false")
  assert.equal(serviceEnv({ key: "models", base, port: 5173, mode: "local", models, modelsRemove: ["gemma2-text"] }).SNIP_MODELS_REMOVE, "gemma2-text")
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
  // Every model is on, so a file where each one's folder goes keeps the test off Hugging Face: their downloads fail at once.
  fs.mkdirSync(endpoint.dir, { recursive: true })
  for (const id of ["clip-b32", "minilm-rerank", "bge-small"]) fs.writeFileSync(path.join(endpoint.dir, id), "")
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

  const bridge = modelsBridge({ service, endpoint: () => endpoint, available: () => true })
  const state = await bridge.state()
  assert.equal(state.available, true)
  assert.equal(state.running, true)
  // On by default, Search by look included: each one tried to download.
  assert.deepEqual(["clip-b32", "minilm-rerank", "bge-small"].map(id => state.models[id].state), ["error", "error", "error"])
  assert.equal(state.models["clip-b32"].total, 154943787)
  assert.equal(state.models["bge-small"].dims, 384)
  // More accurate theme search stays off unless config.json asks for it.
  assert.deepEqual([state.models["gemma2-text"].state, state.models["gemma2-text"].dims, state.models["gemma2-text"].total], ["off", 768, 346390603])
  assert.equal((await fetch(`${endpoint.url}/models/clip-b32/disable`, { method: "POST", headers: { authorization: `Bearer ${endpoint.token}` } })).status, 404, "nothing turns a model off")
  assert.deepEqual(await modelsBridge({ service, endpoint: () => endpoint, available: () => false }).state(), { available: false })
  const line = "Snip couldn’t use config.json, so More accurate theme search stays as it was. Fix the file and restart Snip."
  assert.equal((await modelsBridge({ service, endpoint: () => endpoint, available: () => true, config: () => line }).state()).config, line, "a config.json Snip can't use reaches the account menu")
  assert.equal("config" in state, false)

  await service.stop()
  assert.equal(service.status, "stopped")
})

test("config.json's accurateThemeSearch reaches the model service and turns EmbeddingGemma on", { timeout: 60000 }, async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "snip-models-extra-"))
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }))
  const endpoint = await modelsEndpoint({ dataRoot })
  fs.mkdirSync(endpoint.dir, { recursive: true })
  for (const id of ["clip-b32", "minilm-rerank", "bge-small", "gemma2-text"]) fs.writeFileSync(path.join(endpoint.dir, id), "")
  const service = new Service("models")
  const env = serviceEnv({ key: "models", base: { ...process.env }, port: 5173, mode: "local", models: endpoint, modelsExtra: modelChoices({ accurateThemeSearch: true }, endpoint.dir).extra })
  service.start({ executable: process.execPath, args: ["--import", createRequire(path.join(ROOT, "package.json")).resolve("tsx"), path.join(ROOT, "capture/src/models/index.ts")], cwd: path.join(ROOT, "capture"), env, log: { write() {}, end: async () => {} } })
  t.after(() => service.forceStop())
  await new Promise((resolve, reject) => service.on("change", () => (service.status === "running" ? resolve() : service.status === "crashed" ? reject(new Error(service.detail)) : null)))
  const { models } = await modelsBridge({ service, endpoint: () => endpoint, available: () => true }).state()
  assert.equal(models["gemma2-text"].state, "error", "it tried to download")
  await service.stop()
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

test("a stopping model service is not called: the state says it is not running", async () => {
  const { EventEmitter } = require("node:events")
  const service = Object.assign(new EventEmitter(), { url: "http://127.0.0.1:5999", status: "stopping", stopping: true })
  const seen = []
  const bridge = modelsBridge({ service, endpoint: () => models, available: () => true, web: () => "http://localhost:8787", fetch: async url => { seen.push(url); return new Response("{}") } })
  assert.deepEqual(await bridge.state(), { available: true, running: false, starting: false, error: null })
  assert.deepEqual(seen, [])
})
