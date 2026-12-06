import { quantize } from "./embeddings"

// The desktop app's local model service (capture/src/models): CLIP image-text embeddings for search by look and a
// cross-encoder for re-ranking, which the Worker can't run itself. It exists only beside a local Worker, when the
// app passes SNIP_MODELS_URL and SNIP_MODELS_TOKEN; everywhere else these features are simply absent. Every call is
// short and bounded, and any failure reads as "not available": search never waits on or fails because of it.

export interface ModelsEnv {
  SNIP_MODELS_URL?: string
  SNIP_MODELS_TOKEN?: string
}

export const LOOK_MODEL = "clip-b32"
export const RERANK_MODEL = "minilm-rerank"
export const LOOK = "look"
/** CLIP reads a query better as a caption of what it should see (SNIP-29 measured the template). */
export const LOOK_PROMPT = "a screenshot of a website: "

type Status = Record<string, { state: string; version: string }>
let statusCache: { url: string; at: number; models: Status | null } | null = null
const STATUS_TTL = 15_000

async function call<T>(env: ModelsEnv, path: string, init: RequestInit & { timeoutMs: number }): Promise<T | null> {
  if (!env.SNIP_MODELS_URL || !env.SNIP_MODELS_TOKEN) return null
  try {
    const res = await fetch(new URL(path, env.SNIP_MODELS_URL), {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${env.SNIP_MODELS_TOKEN}` },
      signal: AbortSignal.timeout(init.timeoutMs),
    })
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

/** The version of a model when the service has it ready, else null. Cached briefly per isolate. */
export async function readyVersion(env: ModelsEnv, model: string): Promise<string | null> {
  if (!env.SNIP_MODELS_URL) return null
  if (!statusCache || statusCache.url !== env.SNIP_MODELS_URL || Date.now() - statusCache.at > STATUS_TTL) {
    const res = await call<{ models: Status }>(env, "/status", { method: "GET", timeoutMs: 1000 })
    statusCache = { url: env.SNIP_MODELS_URL, at: Date.now(), models: res?.models ?? null }
  }
  const m = statusCache.models?.[model]
  return m?.state === "ready" ? m.version : null
}

/** Forgets the cached status, so the next call asks the service again (tests, and after a failed call). */
export const forgetModelStatus = () => {
  statusCache = null
}

/** The CLIP text vector for a look query, with the model version it belongs to. */
export async function lookQueryVector(env: ModelsEnv, text: string) {
  if (!(await readyVersion(env, LOOK_MODEL))) return null
  const res = await call<{ version: string; vectors: number[][] }>(env, "/encode/text", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: LOOK_MODEL, texts: [LOOK_PROMPT + text] }),
    timeoutMs: 2000,
  })
  return res?.vectors?.[0] ? { version: res.version, vector: Float32Array.from(res.vectors[0]) } : null
}

/** Cross-encoder scores for (query, doc) pairs, in order; null when the re-ranker isn't available. */
export async function rerankScores(env: ModelsEnv, query: string, docs: string[]) {
  if (!docs.length || !(await readyVersion(env, RERANK_MODEL))) return null
  const res = await call<{ scores: number[] }>(env, "/rerank", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: RERANK_MODEL, query, docs }),
    timeoutMs: 3000,
  })
  return res?.scores?.length === docs.length ? res.scores : null
}

/**
 * Embeds the top-fold screenshot (the desktop thumbnail) of pages that have no look vector from the current model,
 * one page at a time until `until`. Each page is its own write, so the pass stops anywhere and resumes; a page whose
 * image can't be read or encoded is skipped this pass and tried again later.
 */
export async function indexLooks(db: D1Database, files: R2Bucket | undefined, env: ModelsEnv, { until = Date.now() + 4000, limit = 32 } = {}) {
  const version = files ? await readyVersion(env, LOOK_MODEL) : null
  if (!files || !version) return { done: 0, more: false }
  const { results } = await db
    .prepare(
      `SELECT p.id, p.desktop_thumb_key AS thumb FROM pages p LEFT JOIN search_vectors v ON v.page_id = p.id AND v.kind = ?
       WHERE p.desktop_thumb_key IS NOT NULL AND (v.page_id IS NULL OR v.model <> ?) ORDER BY p.created_at DESC, p.id LIMIT ?`,
    )
    .bind(LOOK, version, limit)
    .all<{ id: string; thumb: string }>()
  let done = 0
  let stopped = false
  for (const p of results) {
    if (Date.now() >= until) {
      stopped = true
      break
    }
    const obj = await files.get(p.thumb)
    if (!obj) continue
    const res = await call<{ version: string; vector: number[] }>(env, `/encode/image?model=${LOOK_MODEL}`, { method: "POST", body: await obj.arrayBuffer(), timeoutMs: 10_000 })
    // The service went away or changed model mid-pass: stop, and let a later pass start over.
    if (!res?.vector || res.version !== version) {
      forgetModelStatus()
      return { done, more: false }
    }
    const { scale, bytes } = quantize(Float32Array.from(res.vector))
    await db
      .prepare(
        `INSERT INTO search_vectors (page_id, kind, model, dims, scale, vec) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM pages WHERE id = ?)
         ON CONFLICT (page_id, kind) DO UPDATE SET model = excluded.model, dims = excluded.dims, scale = excluded.scale, vec = excluded.vec`,
      )
      .bind(p.id, LOOK, version, res.vector.length, scale, bytes, p.id)
      .run()
    done++
  }
  return { done, more: stopped || results.length === limit }
}
