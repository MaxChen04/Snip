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
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) }, extra: ["minilm-rerank"], progressIntervalMs: 0 })
  store.on("change", status => progress.push(status["minilm-rerank"].received))
  await store.init()
  const ready = await until(store, "ready")
  assert.equal(ready.received, ready.total)
  assert.ok(progress.some(n => n > 0 && n < ready.total), "reports partial progress")
  assert.deepEqual(await fs.readFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx")), weights)
  assert.equal(await exists(path.join(dir, "minilm-rerank/onnx/model_int8.onnx.part")), false)
  await store.close()

  files.close()
  const again = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) }, extra: ["minilm-rerank"] })
  await again.init()
  assert.equal(again.statusOf("minilm-rerank").state, "ready")
  await again.close()
})

test("a checksum mismatch deletes the file and reports an error", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": Buffer.from(weights).fill(1, 0, 10), "/tokenizer.json": tokenizer })
  t.after(files.close)
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
  await store.init()
  const failed = await until(store, "error")
  assert.match(failed.error ?? "", /onnx\/model_int8\.onnx failed its checksum/)
  assert.equal(await exists(path.join(dir, "minilm-rerank/onnx/model_int8.onnx.part")), false)
  assert.equal(await exists(path.join(dir, "minilm-rerank/onnx/model_int8.onnx")), false)
  await store.close()
})

test("an interrupted download resumes with an HTTP Range request on the next start", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  await fs.mkdir(path.join(dir, "minilm-rerank/onnx"), { recursive: true })
  await fs.writeFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx.part"), weights.subarray(0, 120_000))
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "minilm-rerank": { downloading: "test-1" } } }))
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
  await store.init()
  await until(store, "ready")
  assert.equal(files.ranges[0], "bytes=120000-")
  assert.deepEqual(await fs.readFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx")), weights)
  await store.close()
})

test("a model on by default fetches on first start; one config.json turns off explicitly has its files deleted at the next start", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
  await store.init()
  await until(store, "ready")
  await store.close()

  // config.json turns it off (accurateThemeSearch: false).
  const again = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) }, remove: ["minilm-rerank"] })
  await again.init()
  assert.equal(again.statusOf("minilm-rerank").state, "off")
  assert.equal(await exists(path.join(dir, "minilm-rerank")), false)
  await again.close()
})

test("a model that is off without an explicit false keeps its files, and turning it back on reuses them", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  const first = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) }, extra: ["minilm-rerank"] })
  await first.init()
  await until(first, "ready")
  await first.close()
  const requests = files.ranges.length
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, "state.json"), "utf8")).models, { "minilm-rerank": { ready: "test-1", on: true } }, "on beyond the defaults is recorded")

  // config.json no longer sets accurateThemeSearch (the key removed, or the file deleted).
  const off = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) } })
  await off.init()
  assert.equal(off.statusOf("minilm-rerank").state, "off")
  assert.deepEqual(await fs.readFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx")), weights, "its files stay")
  await off.close()

  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, "state.json"), "utf8")).models, { "minilm-rerank": { ready: "test-1" } }, "recorded as off: a later config.json Snip can't use keeps it off")
  const back = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url) }, extra: ["minilm-rerank"] })
  await back.init()
  assert.equal(back.statusOf("minilm-rerank").state, "ready", "ready at once, from the kept files")
  assert.equal(files.ranges.length, requests, "nothing downloaded again")
  await back.close()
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
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
  await store.init()
  await until(store, "ready")
  // save() runs after each download step; call it directly to block one write.
  const save = () => (store as unknown as { save(): Promise<void> }).save()
  await fs.rm(path.join(dir, "state.json"))
  await fs.mkdir(path.join(dir, "state.json"))
  await assert.rejects(save())
  await fs.rm(path.join(dir, "state.json"), { recursive: true })
  await save()
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, "state.json"), "utf8")).models["minilm-rerank"].ready, "test-1")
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
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "minilm-rerank": { downloading: "test-0" } } }))
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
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

test("repeated checksum failures stop the automatic retries until the next launch", async t => {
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
  await store.close()
  const next = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }) }, retryDelaysMs: [] })
  await next.init()
  await until(next, "error")
  assert.ok(files.ranges.length > attempts, "the next launch tries again")
  await next.close()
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

test("a model someone turned off in the old Settings comes back on: the saved choice no longer counts", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "minilm-rerank": { enabled: false }, "bge-small": { enabled: false } } }))
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec(files.url, { enabledByDefault: true }), "bge-small": spec(files.url, { id: "bge-small", enabledByDefault: true }) } })
  await store.init()
  await until(store, "ready")
  await new Promise<void>(resolve => { const check = () => { if (store.statusOf("bge-small").state === "ready") resolve(); else setTimeout(check, 10) }; check() })
  const saved = JSON.parse(await fs.readFile(path.join(dir, "state.json"), "utf8"))
  assert.deepEqual(saved.models, { "minilm-rerank": { ready: "test-1" }, "bge-small": { ready: "test-1" } }, "state.json records what is on disk, not a choice")
  await store.close()
})

test("no status is reported before the saved state is read, so a model on by default never reads as turned off", async t => {
  const dir = await tempDir(t)
  const files = await server({ "/onnx/model_int8.onnx": weights, "/tokenizer.json": tokenizer })
  t.after(files.close)
  // Search by look comes first, so its download starts while init is still going.
  const store = new ModelStore({ dir, specs: { "clip-b32": spec(files.url, { id: "clip-b32", enabledByDefault: true }), "minilm-rerank": spec(files.url, { enabledByDefault: true }) } })
  const seen: string[] = []
  store.on("change", (status: Record<string, ModelStatus>) => seen.push(status["minilm-rerank"]!.state))
  await store.init()
  await until(store, "ready")
  assert.ok(seen.length > 0)
  assert.ok(!seen.includes("off"), `the re-ranker was reported ${JSON.stringify(seen)}`)
  await store.close()
})
