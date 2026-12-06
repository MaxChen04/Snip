import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ModelSpec } from "../src/models/registry"
import { LIMITS, createModelsServer } from "../src/models/server"
import { ModelStore } from "../src/models/store"

const token = "t".repeat(43)
const file = Buffer.from("weights")
const spec = (id: ModelSpec["id"], dims?: number): ModelSpec => ({
  id, version: `${id}-test`, repo: "test/model", revision: "0", dims, enabledByDefault: false, totalBytes: file.length,
  files: [{ path: "model.onnx", url: "http://127.0.0.1:9/never", sha256: createHash("sha256").update(file).digest("hex"), bytes: file.length }],
})

/** A server whose re-ranker is on disk and ready, and whose CLIP model is off. */
async function setup(t: { after: (fn: () => Promise<void> | void) => void }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "snip-models-api-"))
  await fs.mkdir(path.join(dir, "minilm-rerank"))
  await fs.writeFile(path.join(dir, "minilm-rerank/model.onnx"), file)
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "minilm-rerank": { enabled: true, ready: "minilm-rerank-test" }, "clip-b32": { enabled: false } } }))
  const store = new ModelStore({ dir, specs: { "clip-b32": spec("clip-b32", 512), "minilm-rerank": spec("minilm-rerank") } })
  await store.init()
  const calls: string[] = []
  const runtime = {
    encodeTexts: async (texts: string[]) => { calls.push("text"); return texts.map(() => [1, 0]) },
    encodeImage: async () => { calls.push("image"); return [0, 1] },
    rerank: async (query: string, docs: string[]) => { calls.push(`rerank:${query}`); return docs.map((_, i) => i) },
  }
  const server = createModelsServer({ token, store, runtime })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  t.after(async () => {
    server.close()
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  const call = (pathname: string, init: RequestInit & { auth?: boolean } = {}) =>
    fetch(base + pathname, { ...init, headers: { ...(init.auth === false ? {} : { authorization: `Bearer ${token}` }), ...(init.body && typeof init.body === "string" ? { "content-type": "application/json" } : {}) } })
  return { call, calls, dir }
}

test("every route needs the launch's bearer token", async t => {
  const { call } = await setup(t)
  assert.equal((await call("/status", { auth: false })).status, 401)
  const wrong = await fetch((await call("/status")).url, { headers: { authorization: "Bearer nope" } })
  assert.equal(wrong.status, 401)
  assert.equal((await call("/rerank", { method: "POST", auth: false, body: "{}" })).status, 401)
  const status = await (await call("/status")).json()
  assert.deepEqual(status.models["clip-b32"], { state: "off", received: 0, total: file.length, version: "clip-b32-test", dims: 512 })
  assert.equal(status.models["minilm-rerank"].state, "ready")
})

test("a model that isn't ready answers 503 with its state", async t => {
  const { call, calls } = await setup(t)
  const text = await call("/encode/text", { method: "POST", body: JSON.stringify({ model: "clip-b32", texts: ["dark minimal"] }) })
  assert.equal(text.status, 503)
  assert.deepEqual(await text.json(), { error: "clip-b32 is not ready", state: "off" })
  const image = await call("/encode/image?model=clip-b32", { method: "POST", body: new Uint8Array([0xff, 0xd8]) })
  assert.equal(image.status, 503)
  assert.deepEqual(calls, [])
})

test("rerank returns one score per document, with the model's version", async t => {
  const { call, calls } = await setup(t)
  const reply = await call("/rerank", { method: "POST", body: JSON.stringify({ model: "minilm-rerank", query: "pricing table", docs: ["a", "b", "c"] }) })
  assert.equal(reply.status, 200)
  assert.deepEqual(await reply.json(), { model: "minilm-rerank", version: "minilm-rerank-test", scores: [0, 1, 2] })
  assert.deepEqual(calls, ["rerank:pricing table"])
})

test("requests are bounded: batch size, body size, unknown models and wrong capabilities", async t => {
  const { call } = await setup(t)
  const tooMany = await call("/rerank", { method: "POST", body: JSON.stringify({ model: "minilm-rerank", query: "q", docs: Array(LIMITS.docs + 1).fill("d") }) })
  assert.equal(tooMany.status, 413)
  const huge = await call("/rerank", { method: "POST", body: JSON.stringify({ model: "minilm-rerank", query: "x".repeat(LIMITS.jsonBytes), docs: [] }) })
  assert.equal(huge.status, 413)
  assert.equal((await call("/rerank", { method: "POST", body: JSON.stringify({ model: "nope", query: "q", docs: [] }) })).status, 404)
  assert.equal((await call("/encode/text", { method: "POST", body: JSON.stringify({ model: "minilm-rerank", texts: ["q"] }) })).status, 400)
  assert.equal((await call("/rerank", { method: "POST", body: "not json" })).status, 400)
  assert.equal((await call("/models/nope/enable", { method: "POST" })).status, 404)
})

test("disable over the API turns a model off and deletes its files", async t => {
  const { call, dir } = await setup(t)
  const reply = await call("/models/minilm-rerank/disable", { method: "POST" })
  assert.equal(reply.status, 200)
  assert.equal((await reply.json()).state, "off")
  await assert.rejects(fs.access(path.join(dir, "minilm-rerank")))
  assert.equal((await call("/rerank", { method: "POST", body: JSON.stringify({ model: "minilm-rerank", query: "q", docs: ["d"] }) })).status, 503)
})

test("work waits for the store to start; status answers at once", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "snip-models-api-"))
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec("minilm-rerank") } })
  const server = createModelsServer({ token, store, runtime: { encodeTexts: async () => [], encodeImage: async () => [], rerank: async () => [] } })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(async () => { server.close(); await fs.rm(dir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const headers = { authorization: `Bearer ${token}` }
  assert.equal((await fetch(`${base}/status`, { headers })).status, 200)
  const early = await fetch(`${base}/models/minilm-rerank/enable`, { method: "POST", headers })
  assert.equal(early.status, 503)
  assert.equal((await early.json()).state, "starting")
})

test("a model turned off while a request waited answers 503, and store failures say what failed", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "snip-models-api-"))
  await fs.mkdir(path.join(dir, "minilm-rerank"))
  await fs.writeFile(path.join(dir, "minilm-rerank/model.onnx"), file)
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "minilm-rerank": { enabled: true, ready: "minilm-rerank-test" } } }))
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec("minilm-rerank") } })
  await store.init()
  const { NotReadyError } = await import("../src/models/runtime")
  const runtime = { encodeTexts: async () => [], encodeImage: async () => [], rerank: async (): Promise<number[]> => { throw new NotReadyError("minilm-rerank", "off") } }
  const server = createModelsServer({ token, store, runtime })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(async () => { server.close(); await store.close(); await fs.rm(dir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }
  const raced = await fetch(`${base}/rerank`, { method: "POST", headers, body: JSON.stringify({ model: "minilm-rerank", query: "q", docs: ["d"] }) })
  assert.equal(raced.status, 503)
  assert.deepEqual(await raced.json(), { error: "minilm-rerank is not ready", state: "off" })

  await fs.rm(path.join(dir, "state.json"))
  await fs.mkdir(path.join(dir, "state.json"))
  const failed = await fetch(`${base}/models/minilm-rerank/disable`, { method: "POST", headers })
  assert.equal(failed.status, 500)
  assert.match((await failed.json()).error, /^Couldn’t disable minilm-rerank: /)
})

test("text embedders answer /encode/text with their own dims and take at most 64 texts", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "snip-models-api-"))
  const models = { "bge-small": 384, "gemma2-text": 768 } as const
  const state: Record<string, { enabled: boolean; ready: string }> = {}
  for (const id of Object.keys(models)) {
    await fs.mkdir(path.join(dir, id))
    await fs.writeFile(path.join(dir, id, "model.onnx"), file)
    state[id] = { enabled: true, ready: `${id}-test` }
  }
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: state }))
  const store = new ModelStore({ dir, specs: { "bge-small": spec("bge-small", 384), "gemma2-text": spec("gemma2-text", 768), "minilm-rerank": spec("minilm-rerank") } })
  await store.init()
  const calls: Array<[string, number]> = []
  const runtime = {
    encodeTexts: async (texts: string[], model?: string) => { calls.push([model ?? "clip-b32", texts.length]); return texts.map(() => Array(models[model as keyof typeof models]).fill(0)) },
    encodeImage: async () => [],
    rerank: async () => [],
  }
  const server = createModelsServer({ token, store, runtime })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(async () => { server.close(); await store.close(); await fs.rm(dir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const post = (body: unknown) => fetch(`${base}/encode/text`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) })

  const status = await (await fetch(`${base}/status`, { headers: { authorization: `Bearer ${token}` } })).json()
  assert.deepEqual([status.models["bge-small"].dims, status.models["gemma2-text"].dims], [384, 768])
  for (const [id, dims] of Object.entries(models)) {
    const reply = await post({ model: id, texts: Array(LIMITS.texts).fill("a summary line") })
    assert.equal(reply.status, 200, id)
    const body = await reply.json()
    assert.deepEqual([body.model, body.version, body.dims, body.vectors.length, body.vectors[0].length], [id, `${id}-test`, dims, 64, dims])
  }
  assert.deepEqual(calls, [["bge-small", 64], ["gemma2-text", 64]])
  assert.equal((await post({ model: "bge-small", texts: Array(LIMITS.texts + 1).fill("x") })).status, 413)
  assert.equal((await post({ model: "minilm-rerank", texts: ["x"] })).status, 400, "the re-ranker is not an embedder")
  assert.equal(LIMITS.texts, 64)
})

test("a full batch of long texts fits the body limit and each text keeps its first 8,000 characters", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "snip-models-api-"))
  await fs.mkdir(path.join(dir, "bge-small"))
  await fs.writeFile(path.join(dir, "bge-small/model.onnx"), file)
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify({ models: { "bge-small": { enabled: true, ready: "bge-small-test" } } }))
  const store = new ModelStore({ dir, specs: { "bge-small": spec("bge-small", 384) } })
  await store.init()
  const lengths: number[][] = []
  const runtime = { encodeTexts: async (texts: string[]) => { lengths.push(texts.map(text => text.length)); return texts.map(() => [1]) }, encodeImage: async () => [], rerank: async () => [] }
  const server = createModelsServer({ token, store, runtime })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(async () => { server.close(); await store.close(); await fs.rm(dir, { recursive: true, force: true }) })
  const post = (body: string) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/encode/text`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body })

  const full = JSON.stringify({ model: "bge-small", texts: Array(64).fill("x".repeat(8000)) })
  assert.ok(full.length > 512_000 && full.length < 1024 * 1024)
  assert.equal((await post(full)).status, 200)
  assert.deepEqual(lengths.pop(), Array(64).fill(8000), "no text is cut below 8,000 characters")
  assert.equal((await post(JSON.stringify({ model: "bge-small", texts: ["y".repeat(9000)] }))).status, 200)
  assert.deepEqual(lengths.pop(), [8000], "longer texts are cut to 8,000")

  const over = JSON.stringify({ model: "bge-small", texts: Array(64).fill("z".repeat(16_400)) })
  assert.ok(over.length > 1024 * 1024 && over.length < 1.1 * 1024 * 1024)
  assert.equal((await post(over)).status, 413)
})
