import { getPresence } from "./db"
import { quantize } from "./embeddings"

// The desktop app's local model service (capture/src/models): CLIP image-text embeddings for search by look and a
// cross-encoder for re-ranking, which the Worker can't run itself. It exists only beside a local Worker, when the
// app passes SNIP_MODELS_URL and SNIP_MODELS_TOKEN; everywhere else these features are simply absent. Every call is
// short and bounded, and any failure reads as "not available": search never waits long on or fails because of it.
// A service that is configured but can't be reached is logged and reported (modelServiceReach), not silently absent.

export interface ModelsEnv {
  SNIP_MODELS_URL?: string
  SNIP_MODELS_TOKEN?: string
}

export const LOOK_MODEL = "clip-b32"
export const RERANK_MODEL = "minilm-rerank"
export const LOOK = "look"
/** CLIP reads a query better as a caption of what it should see (SNIP-29 measured the template). */
export const LOOK_PROMPT = "a screenshot of a website: "

type Status = Record<string, { state: string; version: string; dims?: number }>
let statusCache: { key: string; at: number; models: Status | null } | null = null
const STATUS_TTL = 15_000

type Reply<T> = { ok: true; body: T } | { ok: false; status: number; error?: string }

async function call<T>(env: ModelsEnv, path: string, init: RequestInit & { timeoutMs: number }): Promise<Reply<T>> {
  if (!env.SNIP_MODELS_URL || !env.SNIP_MODELS_TOKEN) return { ok: false, status: 0 }
  try {
    const res = await fetch(new URL(path, env.SNIP_MODELS_URL), {
      ...init,
      // The token must never follow a redirect off the service, and workerd accepts only "follow" or "manual" here
      // (it throws on "error"), so a 3xx comes back as itself and fails like any other non-2xx answer.
      redirect: "manual",
      headers: { ...init.headers, authorization: `Bearer ${env.SNIP_MODELS_TOKEN}` },
      signal: AbortSignal.timeout(init.timeoutMs),
    })
    return res.ok ? { ok: true, body: (await res.json()) as T } : { ok: false, status: res.status }
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Why the last /status call failed, null when it answered, undefined before the first: only for logging changes. */
let lastFailure: string | null | undefined

/** Logs a /status result only when it changes, so a dead service is one line per isolate, not one per call. */
function noteReach(env: ModelsEnv, failure: string | null) {
  if (failure === null) {
    if (lastFailure) console.log("model service reachable again")
  } else if (failure !== lastFailure) {
    console.error(`model service at ${env.SNIP_MODELS_URL} unreachable (${failure}): search by look, model text vectors and re-ranking are off until it answers`)
  }
  lastFailure = failure
}

const statusKey = (env: ModelsEnv) => `${env.SNIP_MODELS_URL}|${env.SNIP_MODELS_TOKEN}`

async function status(env: ModelsEnv) {
  const key = statusKey(env)
  if (!statusCache || statusCache.key !== key || Date.now() - statusCache.at > STATUS_TTL) {
    const res = await call<{ models: Status }>(env, "/status", { method: "GET", timeoutMs: 1000 })
    const models = res.ok && res.body && typeof res.body.models === "object" ? res.body.models : null
    noteReach(env, models ? null : res.ok ? "unexpected reply" : res.status ? `HTTP ${res.status}` : (res.error ?? "no reply"))
    statusCache = { key, at: Date.now(), models }
  }
  return statusCache.models
}

/**
 * Whether this Worker can reach the model service it was given: null when it was given none (cloud, tests), else the
 * answer of a /status call. A cached failure is asked again, so a service that just came back never reads as away.
 */
export async function modelServiceReach(env: ModelsEnv): Promise<{ reachable: boolean } | null> {
  if (!env.SNIP_MODELS_URL || !env.SNIP_MODELS_TOKEN) return null
  if (statusCache?.key === statusKey(env) && !statusCache.models) statusCache = null
  return { reachable: (await status(env)) !== null }
}

async function ready(env: ModelsEnv, model: string) {
  if (!env.SNIP_MODELS_URL) return null
  const m = (await status(env))?.[model]
  return m?.state === "ready" && typeof m.version === "string" ? { version: m.version, dims: m.dims } : null
}

/** The version of a model when the service has it ready, else null. Cached briefly per isolate. */
export async function readyVersion(env: ModelsEnv, model: string): Promise<string | null> {
  return (await ready(env, model))?.version ?? null
}

let searchedAt = 0
/** Notes that a search is using the model service, so background indexing leaves it alone for a moment. */
export const noteSearch = () => {
  searchedAt = Date.now()
}
export const lastSearchAt = () => searchedAt

/** Forgets the cached status, so the next call asks the service again (tests, and after a failed call). */
export const forgetModelStatus = () => {
  statusCache = null
  rerankDownUntil = 0
}

/** A vector the service returned, if it is one: the right length and all finite. */
function vectorOf(v: unknown, dims: number | undefined) {
  if (!Array.isArray(v) || !v.length || (dims && v.length !== dims) || !v.every((x) => typeof x === "number" && Number.isFinite(x))) return null
  return Float32Array.from(v as number[])
}

/** The version and width of a model the service has ready, else null. */
export const serviceModel = (env: ModelsEnv, model: string) => ready(env, model)

/**
 * Text vectors from one of the service's text encoders (CLIP's text side, bge-small, EmbeddingGemma 2), in order, with
 * the model version they belong to; null when the model isn't ready, the reply is from another version, or any vector
 * is malformed.
 */
export async function encodeTexts(env: ModelsEnv, model: string, texts: string[], { timeoutMs = 1000 } = {}) {
  const m = await ready(env, model)
  if (!m || !texts.length) return null
  const { version, dims } = m
  const res = await call<{ version: string; vectors: unknown[] } | null>(env, "/encode/text", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, texts }),
    timeoutMs,
  })
  if (!res.ok || res.body?.version !== version || !Array.isArray(res.body.vectors) || res.body.vectors.length !== texts.length) return null
  const vectors = res.body.vectors.map((v) => vectorOf(v, dims))
  return vectors.every((v) => v) ? { version, vectors: vectors as Float32Array[] } : null
}

/** The CLIP text vector for a look query, with the model version it belongs to. */
export async function lookQueryVector(env: ModelsEnv, text: string) {
  const r = await encodeTexts(env, LOOK_MODEL, [LOOK_PROMPT + text])
  return r ? { version: r.version, vector: r.vectors[0]! } : null
}

/** Cross-encoder scores for (query, doc) pairs, in order; null when the re-ranker isn't available. */
let rerankDownUntil = 0
export async function rerankScores(env: ModelsEnv, query: string, docs: string[]) {
  if (!docs.length || Date.now() < rerankDownUntil || !(await readyVersion(env, RERANK_MODEL))) return null
  const res = await call<{ scores: unknown[] } | null>(env, "/rerank", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: RERANK_MODEL, query, docs }),
    timeoutMs: 1500,
  })
  const scores = res.ok ? vectorOf(res.body?.scores, docs.length) : null
  // A slow or failing re-ranker would cost every topic query its timeout: leave it alone for a while.
  if (!scores) rerankDownUntil = Date.now() + 30_000
  return scores ? Array.from(scores) : null
}

const upsert = (db: D1Database, pageId: string, model: string, dims: number, scale: number, bytes: Uint8Array) =>
  db
    .prepare(
      `INSERT INTO search_vectors (page_id, kind, model, dims, scale, vec) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM pages WHERE id = ?)
       ON CONFLICT (page_id, kind) DO UPDATE SET model = excluded.model, dims = excluded.dims, scale = excluded.scale, vec = excluded.vec`,
    )
    .bind(pageId, LOOK, model, dims, scale, bytes, pageId)
    .run()

/** What a page whose screenshot can't be embedded is marked with, so later passes move on to the rest. */
const unreadable = (version: string) => `unreadable:${version}`
/** Refusals in a row that say more about the machine than the screenshots: the pass stops without marking them. */
const REFUSALS = 3

/**
 * Embeds the top-fold screenshot (the desktop thumbnail) of pages that have no look vector from the current model,
 * one page at a time until `until`. Each page is its own write, so the pass stops anywhere and resumes. A screenshot
 * that is missing or that the service refuses (400, 413) is marked unreadable for this model version and skipped,
 * unless REFUSALS come in a row (a broken decoder, files not restored yet): then none of them is marked and the pass
 * stops, as it does when the service is away, busy or not ready. It waits while a capture runs, so the two never compete.
 */
export async function indexLooks(db: D1Database, files: R2Bucket | undefined, env: ModelsEnv, { until = Date.now() + 4000, limit = 32 } = {}) {
  const m = files ? await ready(env, LOOK_MODEL) : null
  if (!files || !m) return { done: 0, more: false }
  const { version, dims } = m
  const agent = await getPresence(db)
  if (agent.activity === "busy" && agent.freshness === "recent") return { done: 0, more: false }
  const { results } = await db
    .prepare(
      `SELECT p.id, p.desktop_thumb_key AS thumb FROM pages p LEFT JOIN search_vectors v ON v.page_id = p.id AND v.kind = ?
       WHERE p.desktop_thumb_key IS NOT NULL AND (v.page_id IS NULL OR v.model NOT IN (?, ?)) ORDER BY p.created_at DESC, p.id LIMIT ?`,
    )
    .bind(LOOK, version, unreadable(version), limit)
    .all<{ id: string; thumb: string }>()
  let done = 0
  let refused: string[] = []
  const markRefused = async () => {
    for (const id of refused) await upsert(db, id, unreadable(version), 0, 0, new Uint8Array())
    refused = []
  }
  const refuse = async (id: string) => {
    refused.push(id)
    if (refused.length < REFUSALS) return false
    forgetModelStatus()
    return true
  }
  for (const p of results) {
    if (Date.now() >= until) {
      await markRefused()
      return { done, more: true }
    }
    const obj = await files.get(p.thumb)
    if (!obj) {
      if (await refuse(p.id)) return { done, more: false }
      continue
    }
    const res = await call<{ version: string; vector: unknown }>(env, `/encode/image?model=${LOOK_MODEL}`, {
      method: "POST",
      body: await obj.arrayBuffer(),
      timeoutMs: Math.max(1000, Math.min(10_000, until - Date.now())),
    })
    if (!res.ok && (res.status === 400 || res.status === 413)) {
      if (await refuse(p.id)) return { done, more: false }
      continue
    }
    const vector = res.ok && res.body.version === version ? vectorOf(res.body.vector, dims) : null
    // The service went away, is busy, or changed model mid-pass: stop, and let a later pass start over.
    if (!vector) {
      forgetModelStatus()
      await markRefused()
      return { done, more: false }
    }
    await markRefused()
    const { scale, bytes } = quantize(vector)
    await upsert(db, p.id, version, vector.length, scale, bytes)
    done++
  }
  await markRefused()
  return { done, more: results.length === limit }
}
