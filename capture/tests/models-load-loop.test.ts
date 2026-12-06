import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import type { ModelSpec } from "../src/models/registry"
import { ModelRuntime, NotReadyError } from "../src/models/runtime"
import { ModelStore } from "../src/models/store"

// Checksum-valid files that ONNX Runtime refuses: refetching can never help, so nothing may be downloaded again.
test("a model whose intact files won't load stays in error and is never refetched", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "snip-models-loop-"))
  const model = Buffer.from("this is not an onnx graph")
  const tokenizer = readFileSync(new URL("./fixtures/tokenizers/minilm-rerank/tokenizer.json", import.meta.url))
  let downloads = 0
  const files = http.createServer((req, res) => {
    downloads++
    res.end(req.url?.endsWith(".onnx") ? model : tokenizer)
  })
  files.listen(0, "127.0.0.1")
  await once(files, "listening")
  const base = `http://127.0.0.1:${(files.address() as { port: number }).port}`
  const list = ([["onnx/model_int8.onnx", model], ["tokenizer.json", tokenizer]] as const).map(([file, data]) => ({ path: file, url: `${base}/${file}`, sha256: createHash("sha256").update(data).digest("hex"), bytes: data.length }))
  const spec: ModelSpec = { id: "minilm-rerank", version: "loop-1", repo: "test/model", revision: "0", files: list, totalBytes: list.reduce((n, f) => n + f.bytes, 0), enabledByDefault: true }
  let runtime!: ModelRuntime
  const store = new ModelStore({ dir, specs: { "minilm-rerank": spec }, onUnload: id => runtime.release(id), retryDelaysMs: [5] })
  runtime = new ModelRuntime({ dirFor: id => store.dirFor(id), stateOf: id => store.statusOf(id).state, onLoadError: (id, error) => store.reportBroken(id, String(error)) })
  t.after(async () => { files.close(); await store.close(); await fs.rm(dir, { recursive: true, force: true }) })
  await store.init()
  while (store.statusOf("minilm-rerank").state !== "ready") await new Promise(resolve => setTimeout(resolve, 5))
  const fetched = downloads
  for (let i = 0; i < 4; i++) await assert.rejects(runtime.rerank("q", ["d"]), NotReadyError)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(downloads, fetched, "no refetch")
  const status = store.statusOf("minilm-rerank")
  assert.equal(status.state, "error")
  assert.match(status.error ?? "", /^minilm-rerank wouldn’t load: /)
  assert.equal((await fs.readFile(path.join(dir, "minilm-rerank/onnx/model_int8.onnx"))).toString(), model.toString(), "files kept")
})
