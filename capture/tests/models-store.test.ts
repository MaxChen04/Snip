import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import type { ModelSpec } from "../src/models/registry"
import { ModelStore, type ModelStatus } from "../src/models/store"

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex")
const weights = Buffer.alloc(300_000, 7).map((_, i) => i % 251)
const tokenizer = Buffer.from(JSON.stringify({ model: "tiny" }))

/** A file server with Range support. `stall` holds a response open after its first chunk. */
async function server(files: Record<string, Buffer>, { stall = false } = {}) {
  const ranges: Array<string | undefined> = []
  const srv = http.createServer((req, res) => {
    const body = files[req.url ?? ""]
    if (!body) return void res.writeHead(404).end()
    ranges.push(req.headers.range)
    const match = req.headers.range?.match(/^bytes=(\d+)-$/)
    const start = match ? Number(match[1]) : 0
    res.writeHead(match ? 206 : 200, { "content-length": body.length - start, ...(match ? { "content-range": `bytes ${start}-${body.length - 1}/${body.length}` } : {}) })
    if (stall) return void res.write(body.subarray(start, start + 1024))
    res.end(body.subarray(start))
  })
  srv.listen(0, "127.0.0.1")
  await once(srv, "listening")
  const { port } = srv.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, ranges, close: () => { srv.closeAllConnections(); srv.close() } }
}

function spec(base: string, overrides: Partial<ModelSpec> = {}, files = [["onnx/model_int8.onnx", weights], ["tokenizer.json", tokenizer]] as Array<[string, Buffer]>): ModelSpec {
  const list = files.map(([file, data]) => ({ path: file, url: `${base}/${file}`, sha256: sha(data), bytes: data.length }))
  return { id: "minilm-rerank", version: "test-1", repo: "test/model", revision: "0", files: list, totalBytes: list.reduce((n, f) => n + f.bytes, 0), enabledByDefault: false, ...overrides }
}

async function tempDir(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "snip-models-"))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

function until(store: ModelStore, state: ModelStatus["state"]) {
  return new Promise<ModelStatus>(resolve => {
    const check = () => {
      const status = store.statusOf("minilm-rerank")
      if (status.state === state) { store.off("change", check); resolve(status) }
    }
    store.on("change", check)
    check()
  })
}

const exists = (file: string) => fs.access(file).then(() => true, () => false)

test("a model downloads with byte progress, verifies, and stays ready across restarts", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const progress: number[] = []
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) }, progressIntervalMs: 0 })
  store.on("change", status => progress.push(status["minilm-rerank"].received))
  await store.init()
  assert.equal(store.statusOf("minilm-rerank").state, "off")
  await store.enable("minilm-rerank")
  const ready = await until(store, "ready")
  assert.equal(ready.received, ready.total)
  assert.ok(progress.some(n => n > 0 && n < ready.total), "reports partial progress")
  assert.deepEqual(await fs.readFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx")), weights)
  assert.equal(await exists(path.join(dir, "minilm-rerank/onnx/model_int8.onnx.part")), false)
  await store.close()

  files.close()
  const again = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) } })
  await again.init()
  assert.equal(again.statusOf("minilm-rerank").state, "ready")
  await again.close()
})

test("a checksum mismatch deletes the file and reports an error", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": Buffer.from(weights).fill(1, 0, 10), "/tokenizer.json": tokenizer })
  t.after(files.close)
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) } })
  await store.init()
  await store.enable("minilm-rerank")
  const failed = await until(store, "error")
  assert.match(failed.error ?? "", /onnx\/model_int8\.onnx failed its checksum/)
  assert.equal(await exists(path.join(dir, "minilm-rerank/onnx/model_int8.onnx.part")), false)
  assert.equal(await exists(path.join(dir, "minilm-rerank/onnx/model_int8.onnx")), false)
  await store.close()
})

test("cancel stops a download and deletes its partial files", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer }, { stall: true })
  t.after(files.close)
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) }, progressIntervalMs: 0 })
  await store.init()
  await store.enable("minilm-rerank")
  await new Promise<void>(resolve => store.on("change", s => { if (s["minilm-rerank"].received > 0) resolve() }))
  assert.equal(await exists(path.join(dir, "minilm-rerank/onnx/model_int8.onnx.part")), true)
  const status = await store.cancel("minilm-rerank")
  assert.equal(status.state, "off")
  assert.equal(await exists(path.join(dir, "minilm-rerank")), false)
  const saved = JSON.parse(await fs.readFile(path.join(dir, "state.json"), "utf8"))
  assert.equal(saved.models["minilm-rerank"].enabled, false)
  await store.close()
})

test("an interrupted download resumes with an HTTP Range request on the next start", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  await fs.mkdir(path.join(dir, "minilm-rerank/onnx"), { recursive: true })
  await fs.writeFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx.part"), weights.subarray(0, 120_000))
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "minilm-rerank": { enabled: true } } }))
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) } })
  await store.init()
  await until(store, "ready")
  assert.equal(files.ranges[0], "bytes=120000-")
  assert.deepEqual(await fs.readFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx")), weights)
  await store.close()
})

test("a model on by default fetches on first start; turning it off frees it and deletes its files", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const unloaded: string[] = []
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) }, onUnload: id => { unloaded.push(id) } })
  await store.init()
  await until(store, "ready")
  const status = await store.disable("minilm-rerank")
  assert.equal(status.state, "off")
  assert.deepEqual(unloaded, ["minilm-rerank"])
  assert.equal(await exists(path.join(dir, "minilm-rerank")), false)
  await store.close()

  const again = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
  await again.init()
  assert.equal(again.statusOf("minilm-rerank").state, "off", "off survives a restart")
  await again.close()
})

test("a new model version replaces the old files", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const first = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
  await first.init()
  await until(first, "ready")
  await first.close()
  const requests = files.ranges.length
  const next = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true, version: "test-2" }) } })
  await next.init()
  await until(next, "ready")
  assert.equal(files.ranges.length, requests + 2, "fetches every file again")
  await next.close()
})

test("a failed state write rejects that call only; the next write still lands", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) } })
  await store.init()
  await fs.rm(path.join(dir, "state.json"))
  await fs.mkdir(path.join(dir, "state.json"))
  await assert.rejects(store.enable("minilm-rerank"))
  await fs.rm(path.join(dir, "state.json"), { recursive: true })
  await store.disable("minilm-rerank")
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, "state.json"), "utf8")).models["minilm-rerank"].enabled, false)
  await store.close()
})

test("an enabled model that fails retries with backoff until it is ready", async t => {
  const dir = await tempDir(t)
  let refusals = 2
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const flaky: typeof fetch = async (url, init) => (refusals-- > 0 ? new Response("down", { status: 503 }) : fetch(url, init))
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) }, fetch: flaky, retryDelaysMs: [20, 40] })
  const states: string[] = []
  store.on("change", s => { if (states.at(-1) !== s["minilm-rerank"].state) states.push(s["minilm-rerank"].state) })
  await store.init()
  await until(store, "ready")
  assert.equal(states.filter(s => s === "error").length, 2)
  await store.close()
})

test("a download that stops sending bytes is abandoned, then resumed by the retry", async t => {
  const dir = await tempDir(t)
  const stalled = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer }, { stall: true })
  const healthy = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(() => { stalled.close(); healthy.close() })
  let calls = 0
  const route: typeof fetch = (url, init) => fetch(calls++ === 0 ? String(url).replace(healthy.url, stalled.url) : url, init)
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(healthy.url, { enabledByDefault: true }) }, fetch: route, stallMs: 100, retryDelaysMs: [10] })
  await store.init()
  const failed = await until(store, "error")
  assert.match(failed.error ?? "", /stalled/)
  await until(store, "ready")
  assert.equal(healthy.ranges[0], "bytes=1024-", "keeps the bytes it got")
  await store.close()
})

test("partial files from an older version are discarded, not resumed", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  await fs.mkdir(path.join(dir, "minilm-rerank/onnx"), { recursive: true })
  await fs.writeFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx.part"), Buffer.alloc(1000, 9))
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "minilm-rerank": { enabled: true, downloading: "test-0" } } }))
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) } })
  await store.init()
  await until(store, "ready")
  assert.equal(files.ranges[0], undefined)
  await store.close()
})

test("a ready model whose files changed on disk and won't load is fetched again, once per launch", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const unloaded: string[] = []
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) }, onUnload: id => { unloaded.push(id) } })
  await store.init()
  await until(store, "ready")
  const requests = files.ranges.length
  const model = path.join(dir, "minilm-rerank/onnx/model_int8.onnx")
  await fs.writeFile(model, Buffer.alloc(weights.length, 3))
  assert.equal(store.reportBroken("minilm-rerank", "bad graph"), true)
  assert.equal(store.statusOf("minilm-rerank").state, "error")
  await until(store, "ready")
  assert.deepEqual(unloaded, ["minilm-rerank"])
  assert.equal(files.ranges.length, requests + 2)

  await fs.writeFile(model, Buffer.alloc(weights.length, 4))
  store.reportBroken("minilm-rerank", "bad graph again")
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(store.statusOf("minilm-rerank").state, "error")
  assert.equal(files.ranges.length, requests + 2, "no second refetch this launch")
  await store.close()
})

test("repeated checksum failures stop the automatic retries until the user retries", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": Buffer.from(weights).fill(1, 0, 10), "/tokenizer.json": tokenizer })
  t.after(files.close)
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) }, retryDelaysMs: [5] })
  await store.init()
  await new Promise(resolve => setTimeout(resolve, 300))
  const attempts = files.ranges.length
  assert.equal(store.statusOf("minilm-rerank").state, "error")
  // Three attempts: the first fetches both files, the next two only the model (the tokenizer part is complete).
  assert.equal(attempts, 4)
  await store.enable("minilm-rerank")
  await until(store, "error")
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.ok(files.ranges.length > attempts, "Retry tries again")
  await store.close()
})

test("an unusable models folder leaves enabled models in error instead of crashing", async t => {
  const dir = await tempDir(t)
  const blocked = path.join(dir, "file")
  await fs.writeFile(blocked, "")
  const store = new ModelStore({ dir: blocked, specs: { "minilm-rerank": spec("http://127.0.0.1:9", { enabledByDefault: true }) }, retryDelaysMs: [] })
  await store.init()
  assert.equal(store.initialized, true)
  await until(store, "error")
  await store.close()
})

test("turning both default models off keeps them off, and unfetched, across restarts", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const specs = () => ({
    "minilm-rerank": spec(files.url, { enabledByDefault: true }),
    "bge-small": spec(files.url, { id: "bge-small", enabledByDefault: true }),
  })
  const store = new ModelStore({ dir, specs: specs() })
  await store.init()
  await store.disable("minilm-rerank")
  await store.disable("bge-small")
  await store.close()
  const fetched = files.ranges.length

  for (let launch = 0; launch < 2; launch++) {
    const again = new ModelStore({ dir, specs: specs() })
    await again.init()
    assert.deepEqual([again.statusOf("minilm-rerank").state, again.statusOf("bge-small").state], ["off", "off"])
    await again.close()
  }
  assert.equal(files.ranges.length, fetched, "nothing is fetched on the next launches")
  assert.equal(await exists(path.join(dir, "bge-small")), false)
})

test("no status is reported before the saved state is read, so a model on by default never reads as turned off", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  // Search by look was turned on earlier and comes first, so its download starts while init is still going.
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "clip-b32": { enabled: true } } }))
  const store = new ModelStore({ dir, specs: { "clip-b32": spec(files.url, { id: "clip-b32" }), "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
  const seen: string[] = []
  store.on("change", (status: Record<string, ModelStatus>) => seen.push(status["minilm-rerank"]!.state))
  await store.init()
  await until(store, "ready")
  assert.ok(seen.length > 0)
  assert.ok(!seen.includes("off"), `the re-ranker was reported ${JSON.stringify(seen)}`)
  await store.close()
})
