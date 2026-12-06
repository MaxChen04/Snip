import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import sharp from "sharp"
import { MODELS, type ModelId } from "../src/models/registry"
import { modelFile } from "./model-files"
import { clipPixels } from "../src/models/runtime"
import { ClipTokenizer, SentencePieceBpeTokenizer, WordPieceTokenizer } from "../src/models/tokenizers"

// Ids from the Python `tokenizers` package (truncation 77 for CLIP, 256 for MiniLM pairs) on the pinned
// tokenizer.json files, which the tests fetch from their pinned URLs (see model-files.ts) rather than commit.
const expected = JSON.parse(readFileSync(new URL("./fixtures/model-tokenizer-ids.json", import.meta.url), "utf8")) as {
  clip: Array<{ text: string; ids: number[] }>
  minilm: Array<{ query: string; doc: string; ids: number[]; typeIds: number[] }>
}
const tokenizers = { "clip-b32": await modelFile("clip-b32"), "minilm-rerank": await modelFile("minilm-rerank") } as Partial<Record<ModelId, string>>
const tokenizerFile = (id: ModelId) => tokenizers[id]!

test("the tokenizer fixtures are the files the registry pins", () => {
  for (const id of ["clip-b32", "minilm-rerank"] as const) {
    const pinned = MODELS[id].files.find(file => file.path === "tokenizer.json")!
    const data = readFileSync(tokenizerFile(id))
    assert.equal(data.length, pinned.bytes, id)
    assert.equal(createHash("sha256").update(data).digest("hex"), pinned.sha256, id)
  }
})

test("CLIP tokenizer matches Python tokenizers, including 77-token truncation", () => {
  const tokenizer = new ClipTokenizer(JSON.parse(readFileSync(tokenizerFile("clip-b32"), "utf8")))
  for (const { text, ids } of expected.clip) assert.deepEqual(tokenizer.encode(text), ids, text)
  assert.ok(expected.clip.some(({ ids }) => ids.length === 77))
})

test("MiniLM tokenizer matches Python tokenizers for pairs, including longest-first truncation", () => {
  const tokenizer = new WordPieceTokenizer(JSON.parse(readFileSync(tokenizerFile("minilm-rerank"), "utf8")))
  for (const { query, doc, ids, typeIds } of expected.minilm) assert.deepEqual(tokenizer.encodePair(query, doc), { ids, typeIds }, query.slice(0, 40))
  assert.ok(expected.minilm.some(({ ids }) => ids.length === 256))
})

test("byte-level BPE merges by rank and keeps the end markers inside the length limit", () => {
  const vocab: Record<string, number> = { "<|startoftext|>": 0, "<|endoftext|>": 1, "a": 2, "b": 3, "c": 4, "a</w>": 5, "b</w>": 6, "c</w>": 7, "ab": 8, "abc</w>": 9, "ab</w>": 10, "!</w>": 11 }
  const tokenizer = new ClipTokenizer({ model: { type: "BPE", vocab, merges: ["a b", "ab c</w>", "a b</w>"], end_of_word_suffix: "</w>" }, added_tokens: [{ id: 0, content: "<|startoftext|>" }, { id: 1, content: "<|endoftext|>" }] }, 5)
  assert.deepEqual(tokenizer.encode("ABC"), [0, 9, 1])
  assert.deepEqual(tokenizer.encode("ab  c!"), [0, 10, 7, 11, 1])
  assert.deepEqual(tokenizer.encode("abc abc abc abc"), [0, 9, 9, 9, 1])
})

test("WordPiece strips accents, isolates punctuation and falls back to [UNK] per word", () => {
  const vocab: Record<string, number> = { "[PAD]": 0, "[UNK]": 1, "[CLS]": 2, "[SEP]": 3, "cafe": 4, "!": 5, "play": 6, "##ing": 7, "x": 8 }
  const tokenizer = new WordPieceTokenizer({ model: { type: "WordPiece", vocab, unk_token: "[UNK]", continuing_subword_prefix: "##" } }, 8)
  assert.deepEqual(tokenizer.tokens("Café! Playing zzz"), [4, 5, 6, 7, 1])
  assert.deepEqual(tokenizer.encodePair("cafe cafe cafe", "x x x x"), { ids: [2, 4, 4, 3, 8, 8, 8, 3], typeIds: [0, 0, 0, 0, 1, 1, 1, 1] })
})

test("bge-small pins the same tokenizer.json as MiniLM and encodes single texts like Python, truncating at 512", () => {
  const bge = MODELS["bge-small"].files.find(file => file.path === "tokenizer.json")!
  const minilm = MODELS["minilm-rerank"].files.find(file => file.path === "tokenizer.json")!
  assert.deepEqual([bge.sha256, bge.bytes], [minilm.sha256, minilm.bytes])
  const tokenizer = new WordPieceTokenizer(JSON.parse(readFileSync(tokenizerFile("minilm-rerank"), "utf8")), 512)
  const cases = JSON.parse(readFileSync(new URL("./fixtures/bge-tokenizer-ids.json", import.meta.url), "utf8")) as Array<{ text: string; ids: number[] }>
  for (const { text, ids } of cases) assert.deepEqual(tokenizer.encode(text).ids, ids, text.slice(0, 40))
  assert.ok(cases.some(({ ids }) => ids.length === 512))
})

// Gemma's tokenizer.json is 32 MB, so the fixture is a subset: every vocabulary entry and merge that can apply to
// these strings (anything that is a substring of them, plus the byte tokens), with the original ids and merge
// order. Python `tokenizers` gives identical ids on the subset and the full file for each string.
test("Gemma's byte-fallback BPE matches Python, with special tokens parsed or read as text", () => {
  const json = JSON.parse(readFileSync(new URL("./fixtures/tokenizers/gemma2-text-subset/tokenizer.json", import.meta.url), "utf8"))
  const cases = JSON.parse(readFileSync(new URL("./fixtures/gemma-tokenizer-ids.json", import.meta.url), "utf8")) as Record<"parse" | "text", Array<{ text: string; ids: number[] }>>
  const parse = new SentencePieceBpeTokenizer(json, 512)
  const text = new SentencePieceBpeTokenizer(json, 512, { specialAsText: true })
  for (const { text: value, ids } of cases.parse) assert.deepEqual(parse.encode(value), ids, value.slice(0, 40))
  for (const { text: value, ids } of cases.text) assert.deepEqual(text.encode(value), ids, value.slice(0, 40))
  assert.ok(cases.parse.some(({ ids }) => ids.includes(258880)), "a marker string becomes its special token when parsed")
  assert.ok(!cases.text.some(({ ids }) => ids.includes(258880)), "and stays text otherwise")
  assert.ok(cases.parse.some(({ ids }) => ids.length === 512))
})

test("Gemma's prefix cut keeps exactly the tokens a whole-text BPE would keep", () => {
  const tokenizer = new SentencePieceBpeTokenizer(JSON.parse(readFileSync(new URL("./fixtures/tokenizers/gemma2-text-subset/tokenizer.json", import.meta.url), "utf8")), 512)
  const long = [
    "Snip captures design references from websites, with screenshots, styles and motion. ".repeat(80),
    "dark minimal landing page    ".repeat(200),
    "a".repeat(9000),
    "日本語のウェブサイト 🚀✨ ".repeat(300),
  ]
  for (const text of long) {
    const whole = [tokenizer.bos, ...tokenizer.tokens(text).slice(0, 510), tokenizer.eos]
    assert.deepEqual(tokenizer.encode(text), whole, text.slice(0, 30))
    assert.equal(whole.length, 512)
  }
})

// sha256 of the float32 CHW tensor Pillow (BICUBIC) and numpy produce for the same synthetic image.
const reference: Array<[number, number, string]> = [
  [320, 200, "99b580e23cd09b1c57a37a31f6e406d089fb1764246f3e104fa551d9c22d1d4d"],
  [150, 330, "b200cad2ce74b096996c680c6848dd87344facf7320bc5a7760bb063767189e3"],
  [1440, 900, "1ebac473e8979063c0f57a70e93118ff652e327afefb612117961ecefc762dc7"],
]

test("CLIP preprocessing reproduces Pillow's bicubic resize and centre crop bit for bit", async () => {
  for (const [width, height, hash] of reference) {
    const raw = Buffer.alloc(width * height * 3)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3
        raw[i] = (x * 7 + y * 3) % 256
        raw[i + 1] = (x * x + y * 5) % 256
        raw[i + 2] = (Math.floor(x / 5) * Math.floor(y / 3) * 11) % 256
      }
    }
    const png = await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer()
    const pixels = await clipPixels(png)
    assert.equal(createHash("sha256").update(Buffer.from(pixels.buffer)).digest("hex"), hash, `${width}x${height}`)
  }
  await assert.rejects(clipPixels(Buffer.from("not an image")), /Unreadable image/)
})
