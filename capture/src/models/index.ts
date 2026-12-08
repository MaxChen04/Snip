// The local model service: CLIP image-text embeddings and a MiniLM re-ranker for the local Worker, which can't
// load ONNX Runtime itself. desktop/main.cjs runs it as the `models` service in local mode, below normal priority.
import os from "node:os"
import sharp from "sharp"
import { isModelId } from "./registry"
import { ModelRuntime } from "./runtime"
import { createModelsServer } from "./server"
import { ModelStore } from "./store"

const dir = process.env.SNIP_MODELS_DIR
const token = process.env.SNIP_MODELS_TOKEN ?? ""
const port = Number(process.env.SNIP_MODELS_PORT ?? 0)
// The models config.json turns on beyond the defaults, as desktop/main.cjs read it at launch.
const extra = (process.env.SNIP_MODELS_EXTRA ?? "").split(",").filter(isModelId)
// The models config.json turns off explicitly (false), whose files are deleted; any other model that is off keeps its files.
const remove = (process.env.SNIP_MODELS_REMOVE ?? "").split(",").filter(isModelId)
if (!dir || !token || !Number.isInteger(port) || port < 0 || port > 65535) {
  console.error("SNIP_MODELS_DIR, SNIP_MODELS_TOKEN and a valid SNIP_MODELS_PORT are required.")
  process.exit(1)
}

try {
  os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL)
} catch {}
sharp.concurrency(1)

const notify = (message: object) => {
  if (process.connected && process.send) {
    try { process.send(message, () => {}) } catch {}
  }
}

const runtime: ModelRuntime = new ModelRuntime({
  dirFor: id => store.dirFor(id),
  threads: 2,
  idleMs: 10 * 60_000,
  stateOf: id => store.statusOf(id).state,
  onLoadError: (id, error) => {
    console.error(`${id} failed to load: ${error instanceof Error ? error.message : String(error)}`)
    store.reportBroken(id, error instanceof Error ? error.message : String(error))
  },
})
const store: ModelStore = new ModelStore({ dir, extra, remove, onUnload: id => runtime.release(id) })
store.on("change", status => notify({ type: "snip:models-status", models: status }))
const server = createModelsServer({ token, store, runtime })

let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  server.close()
  server.closeAllConnections()
  await store.close().catch(() => {})
  await Promise.allSettled([runtime.unload("clip-b32"), runtime.unload("minilm-rerank")])
  process.exit(0)
}
process.on("SIGTERM", () => void stop())
process.on("SIGINT", () => void stop())
process.on("disconnect", () => void stop())
process.on("message", (message: { type?: string } | null) => { if (message?.type === "snip:stop") void stop() })

server.listen(port, "127.0.0.1", async () => {
  const address = server.address()
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : port}`
  await store.init().catch(error => console.error(`Models store failed to start: ${error instanceof Error ? error.message : String(error)}`))
  console.log(`Models service on ${url}`)
  notify({ type: "snip:models-ready", url })
})
server.on("error", error => {
  console.error(`Models service could not listen: ${error.message}`)
  process.exit(1)
})
