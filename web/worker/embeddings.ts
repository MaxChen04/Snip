// Text embeddings for search: a static (model2vec) model over each page's summary line, the title, description and
// first headings, stored per page in search_vectors and scanned by cosine at query time. No ONNX: a static model is a
// token table, so it runs in the Worker, locally and in the cloud. The weights are fetched once from Hugging Face at a
// pinned revision, checked against their sha256 and kept in the files bucket under models/. Vectors are derived:
// each row records the model it came from, so changing the model re-indexes every page in the background.

export interface ModelFile {
  name: string
  url: string
  sha256: string
  bytes: number
}

/** One text embedding model. Swapping the default is a new entry here and a new DEFAULT_TEXT_MODEL. */
export interface TextModel {
  /** Stored with every vector; bump the version to re-embed with the same files. */
  id: string
  version: number
  dims: number
  normalize: boolean
  /** Prepended to queries and documents (e5/bge-style models want "query: " and "passage: "). */
  queryPrefix: string
  documentPrefix: string
  maxTokens: number
  /**
   * Cosine below which a page is not a neighbour of the query at all. Static models score unrelated text well above
   * zero, so each model needs its own floor (potion-base-8M's was set on SNIP-29's category labels).
   */
  minSimilarity: number
  kind: "static"
  files: { tokenizer: ModelFile; weights: ModelFile }
}

const POTION_8M_REV = "bf8b056651a2c21b8d2565580b8569da283cab23"
const hf = (repo: string, rev: string, name: string) => `https://huggingface.co/${repo}/resolve/${rev}/${name}`

export const TEXT_MODELS: Record<string, TextModel> = {
  "potion-base-8M": {
    id: "potion-base-8M",
    version: 1,
    dims: 256,
    normalize: true,
    queryPrefix: "",
    documentPrefix: "",
    maxTokens: 512,
    minSimilarity: 0.25,
    kind: "static",
    files: {
      tokenizer: { name: "tokenizer.json", url: hf("minishlab/potion-base-8M", POTION_8M_REV, "tokenizer.json"), sha256: "e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50", bytes: 683666 },
      weights: { name: "model.safetensors", url: hf("minishlab/potion-base-8M", POTION_8M_REV, "model.safetensors"), sha256: "f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2", bytes: 30236760 },
    },
  },
}
export interface EmbedEnv {
  FILES?: R2Bucket
  /** The text model by id, set in wrangler.jsonc vars; unset or unknown ("off") means no summary retriever. */
  SNIP_TEXT_MODEL?: string
}

export const textModel = (env: EmbedEnv): TextModel | null => TEXT_MODELS[env.SNIP_TEXT_MODEL ?? ""] ?? null
/** What a vector row records as its source; rows with another tag are stale. */
export const modelTag = (m: { id: string; version: number }) => `${m.id}@${m.version}`
const fileKey = (m: TextModel, f: ModelFile) => `models/${m.id}/${f.sha256.slice(0, 16)}/${f.name}`

// ---------- Tokenizer (BERT WordPiece, as tokenizer.json describes it) ----------

interface WordPiece {
  vocab: Map<string, number>
  unk: number
  prefix: string
  maxChars: number
  lowercase: boolean
  stripAccents: boolean
}

function readTokenizer(json: string): WordPiece {
  const t = JSON.parse(json) as { normalizer?: { lowercase?: boolean; strip_accents?: boolean | null }; model: { type: string; vocab: Record<string, number>; unk_token: string; continuing_subword_prefix?: string; max_input_chars_per_word?: number } }
  if (t.model.type !== "WordPiece") throw new Error(`Unsupported tokenizer: ${t.model.type}`)
  const vocab = new Map(Object.entries(t.model.vocab))
  const lowercase = t.normalizer?.lowercase ?? true
  return {
    vocab,
    unk: vocab.get(t.model.unk_token) ?? -1,
    prefix: t.model.continuing_subword_prefix ?? "##",
    maxChars: t.model.max_input_chars_per_word ?? 100,
    lowercase,
    // BertNormalizer strips accents whenever it lowercases, unless told otherwise.
    stripAccents: t.normalizer?.strip_accents ?? lowercase,
  }
}

const isControl = (c: string) => c !== "\t" && c !== "\n" && c !== "\r" && /[\p{Cc}\p{Cf}]/u.test(c)
const isCjk = (cp: number) =>
  (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x20000 && cp <= 0x2a6df) || (cp >= 0x2a700 && cp <= 0x2b73f) ||
  (cp >= 0x2b740 && cp <= 0x2b81f) || (cp >= 0x2b820 && cp <= 0x2ceaf) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x2f800 && cp <= 0x2fa1f)
// BERT counts every non-alphanumeric ASCII character as punctuation, plus Unicode P*.
const isPunct = (c: string, cp: number) => (cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 126) || /\p{P}/u.test(c)

function preTokenize(text: string, wp: WordPiece): string[] {
  let s = ""
  for (const c of text) {
    const cp = c.codePointAt(0)!
    if (cp === 0 || cp === 0xfffd || isControl(c)) continue
    s += isCjk(cp) ? ` ${c} ` : /\s/u.test(c) ? " " : c
  }
  if (wp.lowercase) s = s.toLowerCase()
  if (wp.stripAccents) s = s.normalize("NFD").replace(/\p{Mn}/gu, "")
  const words: string[] = []
  for (const chunk of s.split(" ")) {
    let cur = ""
    for (const c of chunk) {
      if (isPunct(c, c.codePointAt(0)!)) {
        if (cur) words.push(cur)
        words.push(c)
        cur = ""
      } else cur += c
    }
    if (cur) words.push(cur)
  }
  return words
}

/** Token ids without special tokens, unknown words dropped (as model2vec does), cut to `max`. */
export function tokenize(text: string, wp: WordPiece, max: number): number[] {
  const out: number[] = []
  for (const word of preTokenize(text, wp)) {
    const chars = [...word]
    if (chars.length > wp.maxChars) continue
    const pieces: number[] = []
    let start = 0
    let bad = false
    while (start < chars.length) {
      let end = chars.length
      let id: number | undefined
      while (start < end) {
        const sub = (start ? wp.prefix : "") + chars.slice(start, end).join("")
        id = wp.vocab.get(sub)
        if (id !== undefined) break
        end--
      }
      if (id === undefined) {
        bad = true
        break
      }
      pieces.push(id)
      start = end
    }
    if (!bad) for (const id of pieces) if (id !== wp.unk) out.push(id)
    if (out.length >= max) return out.slice(0, max)
  }
  return out
}

// ---------- Static model ----------

interface Loaded {
  model: TextModel
  wp: WordPiece
  table: Float32Array
}

function readSafetensors(buf: ArrayBuffer, dims: number) {
  const view = new DataView(buf)
  const n = Number(view.getBigUint64(0, true))
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n))) as Record<string, { dtype: string; shape: number[]; data_offsets: [number, number] }>
  const t = header.embeddings ?? Object.entries(header).find(([k]) => k !== "__metadata__")?.[1]
  if (!t || t.dtype !== "F32" || t.shape[1] !== dims) throw new Error("Unexpected embedding tensor")
  const start = 8 + n + t.data_offsets[0]
  const length = (t.data_offsets[1] - t.data_offsets[0]) / 4
  // A view when the data is 4-byte aligned (it is in the pinned file), so the 30 MB table is never held twice.
  return start % 4 === 0 ? new Float32Array(buf, start, length) : new Float32Array(buf.slice(start, start + length * 4))
}

async function sha256(buf: ArrayBuffer) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("")
}

/** A model file from the bucket, or null when it isn't there yet. */
async function readFile(files: R2Bucket, m: TextModel, f: ModelFile) {
  const obj = await files.get(fileKey(m, f))
  return obj ? obj.arrayBuffer() : null
}

/**
 * Fetches the model's files into the bucket when they are missing, verifying each against its sha256.
 * Background work only: queries never wait on a download.
 */
export async function fetchTextModel(env: EmbedEnv, fetcher: typeof fetch = fetch) {
  const m = textModel(env)
  if (!m || !env.FILES) return false
  for (const f of Object.values(m.files)) {
    if (await env.FILES.head(fileKey(m, f))) continue
    const res = await fetcher(f.url)
    if (!res.ok) throw new Error(`${f.name}: HTTP ${res.status}`)
    const buf = await res.arrayBuffer()
    if ((await sha256(buf)) !== f.sha256) throw new Error(`${f.name}: checksum mismatch`)
    await env.FILES.put(fileKey(m, f), buf)
  }
  return true
}

const loaded = new WeakMap<R2Bucket, Map<string, Promise<Loaded | null>>>()

/** The model, loaded once per isolate from the bucket; null until its files are there. */
export function loadTextModel(env: EmbedEnv): Promise<Loaded | null> {
  const m = textModel(env)
  const files = env.FILES
  if (!m || !files) return Promise.resolve(null)
  const key = modelTag(m)
  const cache = loaded.get(files) ?? new Map<string, Promise<Loaded | null>>()
  loaded.set(files, cache)
  let p = cache.get(key)
  if (!p) {
    p = (async () => {
      const [tok, weights] = await Promise.all([readFile(files, m, m.files.tokenizer), readFile(files, m, m.files.weights)])
      if (!tok || !weights) return null
      return { model: m, wp: readTokenizer(new TextDecoder().decode(tok)), table: readSafetensors(weights, m.dims) }
    })()
    cache.set(key, p)
    // A miss is retried on a later call, once the files may have arrived.
    p.then(
      (v) => {
        if (v) ready.set(files, { ...ready.get(files), [key]: v })
        else cache.delete(key)
      },
      () => cache.delete(key),
    )
  }
  return p
}

const ready = new WeakMap<R2Bucket, Record<string, Loaded>>()

/**
 * The model if this isolate has it loaded, else null, starting the load. Queries use this, so none waits on reading
 * 30 MB: the first query in a fresh isolate goes without the summary retriever, and background upkeep warms it.
 */
export function peekTextModel(env: EmbedEnv): Loaded | null {
  const m = textModel(env)
  if (!m || !env.FILES) return null
  const hit = ready.get(env.FILES)?.[modelTag(m)]
  if (!hit) loadTextModel(env).catch(() => {})
  return hit ?? null
}

/** Mean of the token vectors, normalised when the model says so; null for text with no known tokens. */
export function embed(l: Loaded, text: string, as: "query" | "document"): Float32Array | null {
  const { model, wp, table } = l
  const ids = tokenize((as === "query" ? model.queryPrefix : model.documentPrefix) + text, wp, model.maxTokens)
  if (!ids.length) return null
  const rows = table.length / model.dims
  const known = ids.filter((id) => id < rows)
  if (!known.length) return null
  const v = new Float32Array(model.dims)
  for (const id of known) for (let j = 0, o = id * model.dims; j < model.dims; j++) v[j]! += table[o + j]!
  for (let j = 0; j < model.dims; j++) v[j]! /= known.length
  if (model.normalize) {
    const n = Math.hypot(...v)
    if (n > 0) for (let j = 0; j < model.dims; j++) v[j]! /= n
  }
  return v
}

// ---------- Stored vectors ----------

/** int8 with one scale per vector: a quarter of the size, and cosine order is all but unchanged. */
export function quantize(v: Float32Array) {
  let max = 0
  for (const x of v) max = Math.max(max, Math.abs(x))
  const scale = max / 127 || 1
  const q = new Int8Array(v.length)
  for (let i = 0; i < v.length; i++) q[i] = Math.round(v[i]! / scale)
  return { scale, bytes: new Uint8Array(q.buffer) }
}

/** The line a page is embedded by: its title, description and first eight headings. */
export function summaryLine(p: { title: string | null; description: string | null; headings: string | null }) {
  const heads = (p.headings ?? "").split("\n").filter(Boolean).slice(0, 8).join(", ")
  return [p.title, p.description, heads].map((s) => s?.replace(/\s+/g, " ").trim()).filter(Boolean).join(". ")
}

export const SUMMARY = "summary"
const DESCRIPTION = "coalesce(x.description, CASE WHEN p.ord = 0 THEN r.description END)"

/**
 * Embeds pages that have no summary vector from the current model (new captures, and every page after a model
 * change), a batch at a time; each batch is one transaction, so the pass can stop anywhere and resume. A start page
 * waits for its capture to finish, since it falls back to the site's description; and each write holds only if the
 * page's title, description and headings
 * are still what was embedded, so a backfill that changes them meanwhile wins and the page is embedded again.
 */
export async function indexSummaries(db: D1Database, env: EmbedEnv, { limit = 200 } = {}) {
  const l = await loadTextModel(env)
  if (!l) return { done: 0, more: false, ready: false }
  const tag = modelTag(l.model)
  const { results } = await db
    .prepare(
      `SELECT p.id, p.title, ${DESCRIPTION} AS description, x.headings
       FROM pages p JOIN refs r ON r.id = p.reference_id LEFT JOIN page_text x ON x.page_id = p.id
       LEFT JOIN search_vectors v ON v.page_id = p.id AND v.kind = ?
       WHERE (r.status = 'ready' OR p.ord > 0) AND (v.page_id IS NULL OR v.model <> ?) ORDER BY p.created_at, p.id LIMIT ?`,
    )
    .bind(SUMMARY, tag, limit)
    .all<{ id: string; title: string | null; description: string | null; headings: string | null }>()
  if (!results.length) return { done: 0, more: false, ready: true }
  const stmts = results.map((p) => {
    const v = embed(l, summaryLine(p), "document") ?? new Float32Array(l.model.dims)
    const { scale, bytes } = quantize(v)
    return db
      .prepare(
        `INSERT INTO search_vectors (page_id, kind, model, dims, scale, vec) SELECT ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM pages p JOIN refs r ON r.id = p.reference_id LEFT JOIN page_text x ON x.page_id = p.id
           WHERE p.id = ? AND p.title IS ? AND ${DESCRIPTION} IS ? AND x.headings IS ?)
         ON CONFLICT (page_id, kind) DO UPDATE SET model = excluded.model, dims = excluded.dims, scale = excluded.scale, vec = excluded.vec`,
      )
      .bind(p.id, SUMMARY, tag, l.model.dims, scale, bytes, p.id, p.title, p.description, p.headings)
  })
  await db.batch(stmts)
  return { done: results.length, more: results.length === limit, ready: true }
}

/** Takes a page's vectors out so the next pass embeds it again (its title, description or headings changed). */
export const reembed = (db: D1Database, pageId: string) => db.prepare("DELETE FROM search_vectors WHERE page_id = ?").bind(pageId)

/** A hex string (SQLite's hex(blob)) as bytes: D1 hands back a BLOB as an array of numbers, ten times slower to read. */
function fromHex(h: string) {
  const out = new Uint8Array(h.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16)
  return out
}

interface VectorSet {
  signature: string
  ids: string[]
  scales: Float32Array
  vecs: Int8Array
  dims: number
}
const vectorSets = new WeakMap<D1Database, Map<string, VectorSet>>()
const loadingSets = new WeakMap<D1Database, Map<string, Promise<VectorSet>>>()

/**
 * Every vector of one kind and model, read once per isolate and kept while their count and scales are unchanged
 * (a cheap check that any insert, update or delete moves).
 */
async function vectorSet(db: D1Database, kind: string, tag: string): Promise<VectorSet> {
  const sig = await db.prepare("SELECT count(*) AS n, total(scale) AS s, max(dims) AS d FROM search_vectors WHERE kind = ? AND model = ?").bind(kind, tag).first<{ n: number; s: number; d: number | null }>()
  const signature = `${sig?.n ?? 0}:${sig?.s ?? 0}`
  const cache = vectorSets.get(db) ?? new Map<string, VectorSet>()
  vectorSets.set(db, cache)
  const key = `${kind}|${tag}`
  const hit = cache.get(key)
  if (hit?.signature === signature) return hit
  // Concurrent searches in one isolate share one read.
  const loading = loadingSets.get(db) ?? new Map<string, Promise<VectorSet>>()
  loadingSets.set(db, loading)
  const inflight = loading.get(key + signature)
  if (inflight) return inflight
  const p = readSet(db, kind, tag, signature, sig?.d ?? 0).then((set) => {
    cache.set(key, set)
    return set
  })
  loading.set(key + signature, p)
  p.finally(() => loading.delete(key + signature)).catch(() => {})
  return p
}

async function readSet(db: D1Database, kind: string, tag: string, signature: string, dims: number): Promise<VectorSet> {
  const { results } = await db.prepare("SELECT page_id AS id, scale, hex(vec) AS hex FROM search_vectors WHERE kind = ? AND model = ?").bind(kind, tag).all<{ id: string; scale: number; hex: string }>()
  const set: VectorSet = { signature, ids: [], scales: new Float32Array(results.length), vecs: new Int8Array(results.length * dims), dims }
  results.forEach((r, i) => {
    set.ids.push(r.id)
    set.scales[i] = r.scale
    const b = fromHex(r.hex)
    set.vecs.set(new Int8Array(b.buffer, 0, Math.min(b.length, dims)), i * dims)
  })
  return set
}

/** Pages by cosine similarity of their stored vector of `kind` to `q`, best first, within the scope. */
export async function nearest(db: D1Database, kind: string, tag: string, q: Float32Array, scope: { where: string[]; args: unknown[] }, { floor = 0, limit = 100 } = {}) {
  const [set, allowed] = await Promise.all([
    vectorSet(db, kind, tag),
    scope.where.length
      ? db
          .prepare(`SELECT t.id FROM pages t JOIN refs r ON r.id = t.reference_id WHERE ${scope.where.join(" AND ")}`)
          .bind(...scope.args)
          .all<{ id: string }>()
          .then(({ results }) => new Set(results.map((r) => r.id)))
      : null,
  ])
  const out: { id: string; score: number }[] = []
  const d = set.dims
  for (let i = 0; i < set.ids.length; i++) {
    if (allowed && !allowed.has(set.ids[i]!)) continue
    let s = 0
    for (let j = 0, o = i * d; j < d && j < q.length; j++) s += q[j]! * set.vecs[o + j]!
    const score = s * set.scales[i]!
    if (score > floor) out.push({ id: set.ids[i]!, score })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}
