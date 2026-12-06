// The model service's HTTP API, for the local Worker and the desktop app only: 127.0.0.1 and a bearer token
// that desktop/main.cjs mints per launch.
import { timingSafeEqual } from "node:crypto"
import http from "node:http"
import { TEXT_MODELS, isModelId, type ModelId } from "./registry"
import { BusyError, InputError, NotReadyError, RuntimeUnavailableError, type ModelRuntime } from "./runtime"
import type { ModelStore } from "./store"

export const LIMITS = {
  jsonBytes: 1024 * 1024,
  imageBytes: 8 * 1024 * 1024,
  texts: 64,
  docs: 50,
  /** Characters kept from each text before tokenizing; the tokenizers truncate long before this. */
  textChars: 8000,
}

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message)
  }
}

type Runtime = Pick<ModelRuntime, "encodeTexts" | "encodeImage" | "rerank">

function send(res: http.ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text), "cache-control": "no-store" })
  res.end(text)
}

function authorized(req: http.IncomingMessage, token: string) {
  const header = req.headers.authorization ?? ""
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "")
  const expected = Buffer.from(token)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

async function readBody(req: http.IncomingMessage, limit: number) {
  const declared = Number(req.headers["content-length"])
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, "Request body is too large")
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, "Request body is too large")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(req: http.IncomingMessage) {
  try {
    const value = JSON.parse((await readBody(req, LIMITS.jsonBytes)).toString("utf8"))
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
  } catch (error) {
    if (error instanceof HttpError) throw error
  }
  throw new HttpError(400, "Expected a JSON object")
}

function strings(value: unknown, name: string, max: number, allowEmpty = false) {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.some(item => typeof item !== "string")) throw new HttpError(400, `${name} must be a non-empty array of strings`)
  if (value.length > max) throw new HttpError(413, `At most ${max} ${name} per request`)
  return (value as string[]).map(text => text.slice(0, LIMITS.textChars))
}

export function createModelsServer({ token, store, runtime }: { token: string; store: ModelStore; runtime: Runtime }) {
  if (!token || token.length < 16) throw new Error("A bearer token of at least 16 characters is required")

  const ready = (id: unknown, capability: "text" | "image" | "rerank"): ModelId => {
    if (!isModelId(id) || !store.has(id)) throw new HttpError(404, "Unknown model")
    const fits = capability === "rerank" ? id === "minilm-rerank" : capability === "text" ? TEXT_MODELS.has(id) : id === "clip-b32"
    if (!fits) throw new HttpError(400, `${id} can’t do that`)
    const { state } = store.statusOf(id)
    if (state !== "ready") throw new HttpError(503, `${id} is not ready`, { state })
    return id
  }

  const routes = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    if (!authorized(req, token)) throw new HttpError(401, "Unauthorized")
    if (req.method === "GET" && url.pathname === "/status") return send(res, 200, { models: store.status() })
    if (!store.initialized) throw new HttpError(503, "The model service is starting", { state: "starting" })
    const action = url.pathname.match(/^\/models\/([a-z0-9-]+)\/(enable|cancel|disable)$/)
    if (req.method === "POST" && action) {
      const [, id, verb] = action
      if (!isModelId(id) || !store.has(id)) throw new HttpError(404, "Unknown model")
      let status
      try {
        status = await (verb === "enable" ? store.enable(id) : verb === "cancel" ? store.cancel(id) : store.disable(id))
      } catch (error) {
        throw new HttpError(500, `Couldn’t ${verb} ${id}: ${error instanceof Error ? error.message : String(error)}`)
      }
      return send(res, 200, { model: id, ...status })
    }
    if (req.method === "POST" && url.pathname === "/encode/text") {
      const body = await readJson(req)
      const id = ready(body.model, "text")
      const vectors = await runtime.encodeTexts(strings(body.texts, "texts", LIMITS.texts), id)
      const { version, dims } = store.statusOf(id)
      return send(res, 200, { model: id, version, dims, vectors })
    }
    if (req.method === "POST" && url.pathname === "/encode/image") {
      const id = ready(url.searchParams.get("model") ?? "clip-b32", "image")
      const image = await readBody(req, LIMITS.imageBytes)
      if (!image.length) throw new HttpError(400, "Expected image bytes")
      const vector = await runtime.encodeImage(image)
      const { version, dims } = store.statusOf(id)
      return send(res, 200, { model: id, version, dims, vector })
    }
    if (req.method === "POST" && url.pathname === "/rerank") {
      const body = await readJson(req)
      const id = ready(body.model, "rerank")
      if (typeof body.query !== "string") throw new HttpError(400, "query must be a string")
      const docs = strings(body.docs, "docs", LIMITS.docs, true)
      const scores = docs.length ? await runtime.rerank(body.query.slice(0, LIMITS.textChars), docs) : []
      return send(res, 200, { model: id, version: store.statusOf(id).version, scores })
    }
    throw new HttpError(404, "Not found")
  }

  return http.createServer((req, res) => {
    routes(req, res).catch(error => {
      if (res.headersSent) return res.destroy()
      if (error instanceof HttpError) return send(res, error.status, { error: error.message, ...error.extra })
      if (error instanceof InputError) return send(res, 400, { error: error.message })
      if (error instanceof RuntimeUnavailableError) return send(res, 500, { error: error.message })
      if (error instanceof NotReadyError) return send(res, 503, { error: error.message, state: error.state })
      if (error instanceof BusyError) return send(res, 429, { error: error.message })
      console.error(error)
      send(res, 500, { error: "Model inference failed" })
    })
  })
}
