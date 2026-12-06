// ONNX Runtime sessions for the model service. One inference runs at a time behind a short queue, on at most
// `threads` intra-op threads, so encoding never competes with a capture for the whole CPU.
import fs from "node:fs/promises"
import path from "node:path"
import sharp from "sharp"
import type { InferenceSession as Session, Tensor as TensorType } from "onnxruntime-node"
import { MODELS, type ModelId } from "./registry"
import { ClipTokenizer, SentencePieceBpeTokenizer, WordPieceTokenizer } from "./tokenizers"

const CLIP_SIZE = 224
const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073]
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711]

export class BusyError extends Error {}
/** ONNX Runtime itself would not load: a service problem, never a reason to touch model files. */
export class RuntimeUnavailableError extends Error {}
export class InputError extends Error {}
/** The model stopped being ready (turned off, or its files failed to load) before the request ran. */
export class NotReadyError extends Error {
  constructor(readonly id: ModelId, readonly state: string, message = `${id} is not ready`) {
    super(message)
  }
}

/**
 * Runs jobs one at a time; refuses requests once `limit` are waiting. Internal jobs (releasing sessions) always
 * queue, so a busy queue can neither drop them nor push them outside the one-at-a-time rule.
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()
  private waiting = 0
  constructor(readonly limit = 16) {}

  /** `limit` lowers the refusal point for one kind of request (long text batches) below the queue's own. */
  run<T>(job: () => Promise<T>, { internal = false, limit = this.limit } = {}): Promise<T> {
    if (!internal && this.waiting >= Math.min(limit, this.limit)) return Promise.reject(new BusyError("The model service is busy. Try again shortly."))
    if (!internal) this.waiting++
    const start = () => {
      if (!internal) this.waiting--
      return job()
    }
    const result = this.tail.then(start, start)
    this.tail = result.catch(() => {})
    return result
  }
}

// Python's round(): halves go to the even neighbour, so resized sizes match the reference preprocessing.
function roundHalfEven(value: number) {
  const floor = Math.floor(value), diff = value - floor
  if (Math.abs(diff - 0.5) > 1e-9) return Math.round(value)
  return floor % 2 === 0 ? floor : floor + 1
}

const PRECISION_BITS = 22
/** 25 MP, 75 MB decoded: a 2x-DPR viewport thumbnail is about 5 MP. */
const MAX_PIXELS = 25_000_000

function bicubic(x: number) {
  const a = -0.5
  x = Math.abs(x)
  if (x < 1) return ((a + 2) * x - (a + 3)) * x * x + 1
  if (x < 2) return (((x - 5) * x + 8) * x - 4) * a
  return 0
}

/**
 * Pillow's bicubic weights (Image.resize with BICUBIC on an 8-bit image) for output positions `from`..`from+count`:
 * an antialiased a=-0.5 kernel widened by the downscale factor, normalised, then fixed-point with 22 bits.
 * The int8 CLIP graph is sensitive enough that libvips' cubic kernel moves embeddings by ~1%, so the
 * reference resampler is reproduced exactly.
 */
function coefficients(inSize: number, outSize: number, from: number, count: number) {
  const scale = inSize / outSize
  const filterScale = Math.max(scale, 1)
  const support = 2 * filterScale
  const ksize = Math.ceil(support) * 2 + 1
  const bounds = new Int32Array(count * 2)
  const weights = new Int32Array(count * ksize)
  const k = new Float64Array(ksize)
  for (let i = 0; i < count; i++) {
    const center = (from + i + 0.5) * scale
    const xmin = Math.max(Math.trunc(center - support + 0.5), 0)
    const xmax = Math.min(Math.trunc(center + support + 0.5), inSize) - xmin
    let sum = 0
    for (let x = 0; x < xmax; x++) {
      k[x] = bicubic((x + xmin - center + 0.5) / filterScale)
      sum += k[x]
    }
    for (let x = 0; x < xmax; x++) {
      const w = sum !== 0 ? k[x] / sum : k[x]
      weights[i * ksize + x] = w < 0 ? Math.trunc(-0.5 + w * (1 << PRECISION_BITS)) : Math.trunc(0.5 + w * (1 << PRECISION_BITS))
    }
    bounds[i * 2] = xmin
    bounds[i * 2 + 1] = xmax
  }
  return { bounds, weights, ksize }
}

const clip8 = (value: number) => Math.min(255, Math.max(0, Math.floor(value / (1 << PRECISION_BITS))))

/** The centre `size`x`size` crop of an RGB image resized to `width`x`height`, computed only where the crop needs it. */
function resizeCrop(rgb: Uint8Array, inW: number, inH: number, width: number, height: number, size: number) {
  const left = Math.floor((width - size) / 2), top = Math.floor((height - size) / 2)
  const h = coefficients(inW, width, left, size)
  const v = coefficients(inH, height, top, size)
  const rowFirst = v.bounds[0]
  const rowLast = v.bounds[(size - 1) * 2] + v.bounds[(size - 1) * 2 + 1]
  const temp = new Uint8Array((rowLast - rowFirst) * size * 3)
  const half = 1 << (PRECISION_BITS - 1)
  for (let y = rowFirst; y < rowLast; y++) {
    for (let x = 0; x < size; x++) {
      const xmin = h.bounds[x * 2], xmax = h.bounds[x * 2 + 1], base = x * h.ksize
      let r = half, g = half, b = half
      for (let i = 0; i < xmax; i++) {
        const w = h.weights[base + i], p = (y * inW + xmin + i) * 3
        r += rgb[p] * w
        g += rgb[p + 1] * w
        b += rgb[p + 2] * w
      }
      const o = ((y - rowFirst) * size + x) * 3
      temp[o] = clip8(r)
      temp[o + 1] = clip8(g)
      temp[o + 2] = clip8(b)
    }
  }
  const out = new Uint8Array(size * size * 3)
  for (let y = 0; y < size; y++) {
    const ymin = v.bounds[y * 2] - rowFirst, ymax = v.bounds[y * 2 + 1], base = y * v.ksize
    for (let x = 0; x < size; x++) {
      let r = half, g = half, b = half
      for (let i = 0; i < ymax; i++) {
        const w = v.weights[base + i], p = ((ymin + i) * size + x) * 3
        r += temp[p] * w
        g += temp[p + 1] * w
        b += temp[p + 2] * w
      }
      const o = (y * size + x) * 3
      out[o] = clip8(r)
      out[o + 1] = clip8(g)
      out[o + 2] = clip8(b)
    }
  }
  return out
}

/** CLIP's input: shorter side to 224 (bicubic), centre 224x224 crop, RGB scaled by CLIP's mean and std, CHW. */
export async function clipPixels(image: Buffer): Promise<Float32Array> {
  let decoded
  try {
    const input = sharp(image, { limitInputPixels: MAX_PIXELS })
    const meta = await input.metadata()
    if (!["jpeg", "png", "webp"].includes(meta.format ?? "")) throw new InputError("Expected a JPEG, PNG or WebP image")
    decoded = await input.removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true })
  } catch (error) {
    if (error instanceof InputError) throw error
    if (error instanceof Error && /pixel limit/i.test(error.message)) throw new InputError(`Image is too large (over ${MAX_PIXELS / 1e6} megapixels)`)
    throw new InputError("Unreadable image")
  }
  const { width: inW, height: inH, channels } = decoded.info
  if (channels !== 3) throw new InputError("Unsupported image colour format")
  const scale = CLIP_SIZE / Math.min(inW, inH)
  const width = Math.max(CLIP_SIZE, roundHalfEven(inW * scale)), height = Math.max(CLIP_SIZE, roundHalfEven(inH * scale))
  const data = resizeCrop(decoded.data, inW, inH, width, height, CLIP_SIZE)
  const area = CLIP_SIZE * CLIP_SIZE
  const out = new Float32Array(3 * area)
  const mean = CLIP_MEAN.map(Math.fround), std = CLIP_STD.map(Math.fround)
  // Each step rounds to float32 as the numpy reference does; a one-ulp difference can flip an int8 rounding.
  for (let i = 0; i < area; i++) {
    for (let c = 0; c < 3; c++) out[c * area + i] = Math.fround(Math.fround(data[i * 3 + c] / 255) - mean[c]) / std[c]
  }
  return out
}

function normalize(vector: Float32Array): number[] {
  let sum = 0
  for (const v of vector) sum += v * v
  const norm = Math.sqrt(sum) || 1
  return Array.from(vector, v => v / norm)
}

type Ort = typeof import("onnxruntime-node")

/**
 * A text embedder: bge-small pools the CLS row of last_hidden_state; Gemma's graph returns a pooled
 * sentence_embedding. `batch` marks a graph whose vectors don't depend on their batch-mates (Gemma's int8 export
 * quantises weights only: padded batches give the same vectors, cos 1.000000, about 3.7x faster); bge-small
 * quantises activations per tensor, so it runs one text at a time.
 */
interface Embedder {
  session: Session
  encode: (text: string) => number[]
  pool: "cls" | "sentence"
  batch: boolean
}

/** Text-embedding requests waiting beyond this are refused: one Gemma call of 64 texts can take several seconds. */
export const TEXT_QUEUE_LIMIT = 4

/** Padded tokens per batched run (rows x longest row), which bounds a batch's activation memory. */
const BATCH_TOKENS = 4096

interface Loaded {
  clip?: { vision: Session; text: Session; tokenizer: ClipTokenizer }
  rerank?: { session: Session; tokenizer: WordPieceTokenizer; typeIds: boolean }
  embedders: Map<ModelId, Embedder>
}

/** Text embedders truncate at this many tokens, start and end markers included. */
export const TEXT_MAX_TOKENS = 512
/** Gemma's text graph also takes image, video and audio features; text alone passes none, shape (0, 512). */
const MULTIMODAL_INPUTS = ["image_features", "video_features", "audio_features"]

export interface RuntimeOptions {
  /** Directory of a ready model's files. */
  dirFor: (id: ModelId) => string
  threads?: number
  /** Unload a model after this long without a request; 0 keeps it loaded. */
  idleMs?: number
  queueLimit?: number
  /** The store's state for a model; a job runs only while it is "ready". */
  stateOf?: (id: ModelId) => string
  /** A ready model's files failed to load. */
  onLoadError?: (id: ModelId, error: unknown) => void
  /** Opens an ONNX session; tests pass a fake. */
  createSession?: (file: string) => Promise<Session>
}

export class ModelRuntime {
  private ort: Ort | null = null
  private loaded: Loaded = { embedders: new Map() }
  private loading = new Map<ModelId, Promise<void>>()
  private idle = new Map<ModelId, NodeJS.Timeout>()
  readonly queue: SerialQueue
  readonly loadMs = new Map<ModelId, number>()

  constructor(private readonly options: RuntimeOptions) {
    this.queue = new SerialQueue(options.queueLimit ?? 16)
  }

  private async session(file: string): Promise<Session> {
    if (!this.ort) {
      try {
        this.ort = await import("onnxruntime-node")
      } catch (error) {
        throw new RuntimeUnavailableError(`ONNX Runtime couldn’t load (${error instanceof Error ? error.message : String(error)}).`)
      }
    }
    if (this.options.createSession) return this.options.createSession(file)
    return this.ort.InferenceSession.create(file, {
      intraOpNumThreads: this.options.threads ?? 2,
      interOpNumThreads: 1,
      executionMode: "sequential",
      graphOptimizationLevel: "all",
    })
  }

  private tensor(type: "float32" | "int64", data: Float32Array | BigInt64Array, dims: number[]): TensorType {
    return new this.ort!.Tensor(type, data, dims)
  }

  private async load(id: ModelId) {
    if (this.isLoaded(id)) return
    let pending = this.loading.get(id)
    if (!pending) {
      pending = (async () => {
        const started = performance.now()
        const dir = this.options.dirFor(id)
        const tokenizer = JSON.parse(await fs.readFile(path.join(dir, "tokenizer.json"), "utf8"))
        if (id === "clip-b32") {
          const vision = await this.session(path.join(dir, "onnx/vision_model_int8.onnx"))
          const text = await this.session(path.join(dir, "onnx/text_model_int8.onnx")).catch(async error => {
            await vision.release().catch(() => {})
            throw error
          })
          this.loaded.clip = { vision, text, tokenizer: new ClipTokenizer(tokenizer, 77) }
        } else if (id === "minilm-rerank") {
          const session = await this.session(path.join(dir, "onnx/model_int8.onnx"))
          this.loaded.rerank = { session, tokenizer: new WordPieceTokenizer(tokenizer, 256), typeIds: session.inputNames.includes("token_type_ids") }
        } else if (id === "bge-small") {
          const words = new WordPieceTokenizer(tokenizer, TEXT_MAX_TOKENS)
          const session = await this.session(path.join(dir, "onnx/model_quantized.onnx"))
          this.loaded.embedders.set(id, { session, encode: text => words.encode(text).ids, pool: "cls", batch: false })
        } else {
          // Marker strings in page text ("<|image|>", "<bos>") stay text: as tokens they would ask the graph for
          // image features it doesn't have, or restart the sequence.
          const pieces = new SentencePieceBpeTokenizer(tokenizer, TEXT_MAX_TOKENS, { specialAsText: true })
          const session = await this.session(path.join(dir, "onnx/model_quantized.onnx"))
          this.loaded.embedders.set(id, { session, encode: text => pieces.encode(text), pool: "sentence", batch: true })
        }
        this.loadMs.set(id, performance.now() - started)
      })().finally(() => this.loading.delete(id))
      this.loading.set(id, pending)
    }
    await pending
  }

  private touch(id: ModelId) {
    clearTimeout(this.idle.get(id))
    if (!this.options.idleMs) return
    const timer = setTimeout(() => void this.release(id).catch(() => {}), this.options.idleMs)
    timer.unref()
    this.idle.set(id, timer)
  }

  /** Frees a model's sessions. Safe to call for a model that was never loaded. */
  async unload(id: ModelId) {
    clearTimeout(this.idle.get(id))
    this.idle.delete(id)
    await this.loading.get(id)?.catch(() => {})
    if (id === "clip-b32" && this.loaded.clip) {
      const { vision, text } = this.loaded.clip
      this.loaded.clip = undefined
      await Promise.allSettled([vision.release(), text.release()])
    }
    if (id === "minilm-rerank" && this.loaded.rerank) {
      const { session } = this.loaded.rerank
      this.loaded.rerank = undefined
      await session.release().catch(() => {})
    }
    const embedder = this.loaded.embedders.get(id)
    if (embedder) {
      this.loaded.embedders.delete(id)
      await embedder.session.release().catch(() => {})
    }
  }

  /** Unloads a model in turn with requests, never during an inference. */
  release(id: ModelId) {
    return this.queue.run(() => this.unload(id), { internal: true })
  }

  isLoaded(id: ModelId) {
    return !!(id === "clip-b32" ? this.loaded.clip : id === "minilm-rerank" ? this.loaded.rerank : this.loaded.embedders.get(id))
  }

  private job<T>(id: ModelId, work: () => Promise<T>, { limit }: { limit?: number } = {}) {
    return this.queue.run(async () => {
      const state = this.options.stateOf?.(id) ?? "ready"
      if (state !== "ready") throw new NotReadyError(id, state)
      try {
        await this.load(id)
      } catch (error) {
        await this.unload(id)
        if (error instanceof RuntimeUnavailableError) throw error
        this.options.onLoadError?.(id, error)
        throw new NotReadyError(id, "error", `${id} failed to load`)
      }
      try { return await work() } finally { this.touch(id) }
    }, { limit })
  }

  /**
   * L2-normalised text embeddings from `model` (CLIP's text tower, bge-small or EmbeddingGemma), one per text, each
   * text as given. CLIP and bge-small run each text as its own batch of one: their int8 graphs quantise activations
   * per tensor, so padding a batch would shift every row's embedding and make a vector depend on its batch-mates.
   * Gemma's graph is batch-invariant and runs in padded batches (see Embedder).
   */
  encodeTexts(texts: string[], model: ModelId = "clip-b32"): Promise<number[][]> {
    if (model !== "clip-b32") return this.embed(model, texts)
    return this.job("clip-b32", async () => {
      const { text, tokenizer } = this.loaded.clip!
      const vectors: number[][] = []
      for (const value of texts) {
        const row = tokenizer.encode(value)
        const out = await text.run({ input_ids: this.tensor("int64", BigInt64Array.from(row, BigInt), [1, row.length]) })
        vectors.push(normalize(out.text_embeds.data as Float32Array))
      }
      return vectors
    })
  }

  private embed(model: ModelId, texts: string[]): Promise<number[][]> {
    return this.job(model, async () => {
      const embedder = this.loaded.embedders.get(model)
      if (!embedder) throw new Error(`${model} is not a text embedder`)
      const { session, encode, pool, batch } = embedder
      const rows = texts.map((text, index) => ({ index, ids: encode(text) }))
      // Shortest first, so each batch pads little; a batch closes once rows x longest row would pass the budget.
      const groups: Array<typeof rows> = []
      for (const row of batch ? [...rows].sort((a, b) => a.ids.length - b.ids.length) : rows) {
        const group = groups.at(-1)
        if (batch && group && (group.length + 1) * row.ids.length <= BATCH_TOKENS) group.push(row)
        else groups.push([row])
      }
      const vectors: number[][] = new Array(texts.length)
      for (const group of groups) {
        const width = Math.max(...group.map(row => row.ids.length))
        const dims = [group.length, width]
        const ids = new BigInt64Array(group.length * width), mask = new BigInt64Array(group.length * width)
        group.forEach((row, r) => row.ids.forEach((id, j) => {
          ids[r * width + j] = BigInt(id)
          mask[r * width + j] = 1n
        }))
        const feeds: Record<string, TensorType> = { input_ids: this.tensor("int64", ids, dims), attention_mask: this.tensor("int64", mask, dims) }
        if (session.inputNames.includes("token_type_ids")) feeds.token_type_ids = this.tensor("int64", new BigInt64Array(ids.length), dims)
        for (const name of MULTIMODAL_INPUTS) if (session.inputNames.includes(name)) feeds[name] = this.tensor("float32", new Float32Array(0), [0, 512])
        const out = await session.run(feeds)
        group.forEach((row, r) => {
          if (pool === "sentence") {
            const size = out.sentence_embedding.dims[1]
            vectors[row.index] = normalize((out.sentence_embedding.data as Float32Array).subarray(r * size, (r + 1) * size))
          } else {
            const hidden = out.last_hidden_state
            const [, seq, size] = hidden.dims
            vectors[row.index] = normalize((hidden.data as Float32Array).subarray(r * seq * size, r * seq * size + size))
          }
        })
      }
      return vectors
    }, { limit: TEXT_QUEUE_LIMIT })
  }

  /** L2-normalised CLIP image embedding of a JPEG, PNG or WebP. */
  encodeImage(image: Buffer): Promise<number[]> {
    // Decoding runs inside the job too: one decoded image at a time, and a full queue refuses before decoding.
    return this.job("clip-b32", async () => {
      const pixels = await clipPixels(image)
      const out = await this.loaded.clip!.vision.run({ pixel_values: this.tensor("float32", pixels, [1, 3, CLIP_SIZE, CLIP_SIZE]) })
      return normalize(out.image_embeds.data as Float32Array)
    })
  }

  /** One relevance logit per document for `query`, each pair as its own batch of one (see encodeTexts). */
  rerank(query: string, docs: string[]): Promise<number[]> {
    return this.job("minilm-rerank", async () => {
      const { session, tokenizer, typeIds } = this.loaded.rerank!
      const scores: number[] = []
      for (const doc of docs) {
        const row = tokenizer.encodePair(query, doc)
        const dims = [1, row.ids.length]
        const feeds: Record<string, TensorType> = {
          input_ids: this.tensor("int64", BigInt64Array.from(row.ids, BigInt), dims),
          attention_mask: this.tensor("int64", new BigInt64Array(row.ids.length).fill(1n), dims),
        }
        if (typeIds) feeds.token_type_ids = this.tensor("int64", BigInt64Array.from(row.typeIds, BigInt), dims)
        const out = await session.run(feeds)
        scores.push((out.logits.data as Float32Array)[0])
      }
      return scores
    })
  }
}
