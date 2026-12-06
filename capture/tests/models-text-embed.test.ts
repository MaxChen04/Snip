import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { InferenceSession, Tensor } from "onnxruntime-node"
import { ModelRuntime } from "../src/models/runtime"

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/tokenizers/${name}/tokenizer.json`, import.meta.url))

/** A fake ONNX session: records its feeds and answers with the given outputs. */
function fakeSession(inputNames: string[], outputs: (seq: number) => Record<string, { data: Float32Array; dims: number[] }>) {
  const feeds: Array<Record<string, Tensor>> = []
  const session = {
    inputNames,
    outputNames: [],
    run: async (input: Record<string, Tensor>) => {
      feeds.push(input)
      return outputs(Number(input.input_ids.dims[1]))
    },
    release: async () => {},
  } as unknown as InferenceSession
  return { session, feeds }
}

async function runtimeFor(t: { after: (fn: () => Promise<void>) => void }, id: "bge-small" | "gemma2-text", tokenizer: string, session: InferenceSession) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "snip-text-embed-"))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await fs.copyFile(fixture(tokenizer), path.join(dir, "tokenizer.json"))
  const opened: string[] = []
  const runtime = new ModelRuntime({ dirFor: () => dir, createSession: async file => { opened.push(path.relative(dir, file)); return session } })
  return { runtime, opened, id }
}

test("bge-small pools the CLS row of last_hidden_state, L2-normalised, with zero token types", async t => {
  const { session, feeds } = fakeSession(["input_ids", "attention_mask", "token_type_ids"], seq => {
    const hidden = new Float32Array(seq * 4).fill(9)
    hidden.set([3, 4, 0, 0], 0)
    return { last_hidden_state: { data: hidden, dims: [1, seq, 4] } }
  })
  const { runtime, opened } = await runtimeFor(t, "bge-small", "minilm-rerank", session)
  const [vector, long] = await runtime.encodeTexts(["Dark minimal landing page", "word ".repeat(2000)], "bge-small")
  assert.deepEqual(opened, ["onnx/model_quantized.onnx"])
  assert.deepEqual(vector, [0.6, 0.8, 0, 0])
  assert.equal(long.length, 4)
  const [first, second] = feeds
  const ids = Array.from(first.input_ids.data as BigInt64Array, Number)
  assert.equal(ids[0], 101)
  assert.equal(ids.at(-1), 102)
  assert.deepEqual(Array.from(first.token_type_ids.data as BigInt64Array, Number), ids.map(() => 0))
  assert.deepEqual(Array.from(first.attention_mask.data as BigInt64Array, Number), ids.map(() => 1))
  assert.deepEqual(second.input_ids.dims, [1, 512], "truncated at 512 tokens")
})

test("EmbeddingGemma uses the pooled sentence_embedding and passes empty image, video and audio features", async t => {
  const { session, feeds } = fakeSession(["input_ids", "attention_mask", "image_features", "video_features", "audio_features"], seq => ({
    last_hidden_state: { data: new Float32Array(seq * 4).fill(7), dims: [1, seq, 4] },
    sentence_embedding: { data: Float32Array.from([0, 0, 5, 12]), dims: [1, 4] },
  }))
  const { runtime } = await runtimeFor(t, "gemma2-text", "gemma2-text-subset", session)
  const [vector] = await runtime.encodeTexts(["<bos> literal special <eos> tokens <|image|> inside"], "gemma2-text")
  assert.deepEqual(vector, [0, 0, 5 / 13, 12 / 13])
  const [feed] = feeds
  for (const name of ["image_features", "video_features", "audio_features"]) {
    assert.equal(feed[name].type, "float32", name)
    assert.deepEqual(feed[name].dims, [0, 512], name)
    assert.equal(feed[name].data.length, 0, name)
  }
  assert.equal(feed.token_type_ids, undefined)
  const ids = Array.from(feed.input_ids.data as BigInt64Array, Number)
  assert.deepEqual([ids[0], ids.at(-1)], [2, 1], "<bos> … <eos>")
  assert.ok(!ids.slice(1, -1).some(id => id === 2 || id === 1 || id === 258880), "marker strings in the text stay text")
})

test("EmbeddingGemma batches texts shortest first and returns each vector in its text's place; bge-small never batches", async t => {
  const gemma = fakeSession(["input_ids", "attention_mask", "image_features", "video_features", "audio_features"], () => ({}))
  // Each row's vector is [its real token count, 1]: a vector that lands on the wrong text shows it.
  ;(gemma.session as unknown as { run: (feeds: Record<string, Tensor>) => Promise<unknown> }).run = async feeds => {
    gemma.feeds.push(feeds)
    const [rows, width] = feeds.attention_mask.dims as number[]
    const mask = Array.from(feeds.attention_mask.data as BigInt64Array, Number)
    const data = new Float32Array(rows * 2)
    for (let r = 0; r < rows; r++) data.set([mask.slice(r * width, (r + 1) * width).reduce((a, b) => a + b, 0), 1], r * 2)
    return { sentence_embedding: { data, dims: [rows, 2] } }
  }
  const { runtime } = await runtimeFor(t, "gemma2-text", "gemma2-text-subset", gemma.session)
  const texts = ["a much longer line of text that has many more tokens in it than the others", "a", "dark minimal landing page"]
  const vectors = await runtime.encodeTexts(texts, "gemma2-text")
  const lengths = vectors.map(([x, y]) => Math.round(x / y))
  assert.ok(lengths[1] < lengths[2] && lengths[2] < lengths[0], `vectors follow their texts: ${lengths}`)
  assert.equal(gemma.feeds.length, 1, "one padded batch")
  assert.deepEqual((gemma.feeds[0].input_ids.dims as number[])[0], 3)
  const firstRow = Array.from(gemma.feeds[0].attention_mask.data as BigInt64Array, Number).slice(0, Number(gemma.feeds[0].input_ids.dims[1]))
  assert.ok(firstRow.includes(0), "the shortest text comes first, padded")

  const bge = fakeSession(["input_ids", "attention_mask", "token_type_ids"], seq => ({ last_hidden_state: { data: new Float32Array(seq * 2).fill(1), dims: [1, seq, 2] } }))
  const { runtime: small } = await runtimeFor(t, "bge-small", "minilm-rerank", bge.session)
  await small.encodeTexts(texts, "bge-small")
  assert.deepEqual(bge.feeds.map(feed => (feed.input_ids.dims as number[])[0]), [1, 1, 1])
})

test("Gemma's padded batches stay within 4,096 tokens each", async t => {
  const gemma = fakeSession(["input_ids", "attention_mask", "image_features", "video_features", "audio_features"], () => ({}))
  ;(gemma.session as unknown as { run: (feeds: Record<string, Tensor>) => Promise<unknown> }).run = async feeds => {
    gemma.feeds.push(feeds)
    const rows = Number(feeds.input_ids.dims[0])
    return { sentence_embedding: { data: new Float32Array(rows * 2).fill(1), dims: [rows, 2] } }
  }
  const { runtime } = await runtimeFor(t, "gemma2-text", "gemma2-text-subset", gemma.session)
  const texts = Array.from({ length: 16 }, (_, i) => `text ${i}: ` + "dark minimal landing page ".repeat(200))
  const vectors = await runtime.encodeTexts(texts, "gemma2-text")
  assert.equal(vectors.length, 16)
  const shapes = gemma.feeds.map(feed => feed.input_ids.dims.map(Number))
  assert.ok(shapes.every(([, width]) => width === 512), `every text fills 512 tokens: ${JSON.stringify(shapes)}`)
  assert.ok(shapes.every(([rows, width]) => rows * width <= 4096), JSON.stringify(shapes))
  assert.equal(shapes.reduce((n, [rows]) => n + rows, 0), 16)
  assert.ok(shapes.length >= 2 && shapes.some(([rows]) => rows > 1), "batched, in more than one run")
})
