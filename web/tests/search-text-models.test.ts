import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { createHash } from "node:crypto"
import { fetchTextModel, indexSummaries, loadTextModel, TEXT_MODELS, type StaticModel } from "../worker/embeddings"
import { forgetModelStatus } from "../worker/models"
import { search } from "../worker/search"
import { searchUpkeep } from "../worker/search-index"

// A stand-in model service with the two text models. Each reads a text by its topic words, in its own directions (so a
// query embedded by one model finds nothing in the other's index), on top of a shared component, so unrelated texts
// still sit near 0.2, as real embeddings do.
const TOPICS = [/bread|bakery/i, /payment/i, /machine learning|ai\b|research/i]
function vector(text: string, dims: number, offset: number) {
  const v = new Array(dims).fill(0)
  v[dims - 1] = 0.5
  TOPICS.forEach((t, i) => t.test(text) && (v[offset + i] = 1))
  const n = Math.hypot(...v)
  return v.map((x) => x / n)
}
const MODELS = { "bge-small": { dims: 384, offset: 0 }, "gemma2-text": { dims: 768, offset: 10 } } as const

async function service(ready: Set<string>) {
  const asked: { model: string; texts: string[] }[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const send = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (req.url === "/status")
      return send(200, { models: Object.fromEntries(Object.entries(MODELS).map(([id, m]) => [id, { state: ready.has(id) ? "ready" : "off", version: `${id}-test-1`, dims: m.dims }])) })
    if (req.url === "/encode/text") {
      const { model, texts } = JSON.parse(Buffer.concat(chunks).toString()) as { model: keyof typeof MODELS; texts: string[] }
      if (!ready.has(model)) return send(503, { error: "not ready" })
      asked.push({ model, texts })
      return send(200, { model, version: `${model}-test-1`, dims: MODELS[model].dims, vectors: texts.map((t) => vector(t, MODELS[model].dims, MODELS[model].offset)) })
    }
    send(404, {})
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked, close: () => server.close() }
}

const SITES = [
  { url: "https://lab.test", title: "Lab", description: "Machine learning research notes", heading: "Notes" },
  { url: "https://crumb.test", title: "Crumb", description: "Bread from our bakery", heading: "Daily" },
  { url: "https://pay.test", title: "Pay", description: "Payments for the internet", heading: "Plans" },
]

async function library(ready: Set<string>, extra: { url: string; title: string; description: string; heading: string }[] = []) {
  const svc = await service(ready)
  const { mf, database, files } = await migratedDatabase()
  for (const site of [...SITES, ...extra]) {
    const ref = await db.createReference(database, { url: site.url, mode: "single", notes: null })
    const job = (await db.claimJob(database))!
    await db.addPage(database, ref.id, job.lease, {
      url: site.url + "/", path: "/", title: site.title, ord: 0, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
      text: { body: site.heading, headings: [site.heading], siteName: site.title, description: site.description },
    })
    await db.completeJob(database, ref.id, job.lease, { title: site.title, description: site.description, favicon: null, coverKey: null, tokens: null })
  }
  forgetModelStatus()
  const env = { FILES: files, SNIP_TEXT_MODEL: "auto", SNIP_MODELS_URL: svc.url, SNIP_MODELS_TOKEN: "test-token-0123456789" }
  const indexAll = async () => {
    while ((await indexSummaries(database, env)).more);
  }
  const count = async (kind: string) => (await database.prepare("SELECT count(*) AS n FROM search_vectors WHERE kind = ?").bind(kind).first<{ n: number }>())!.n
  const addSite = async (site: (typeof SITES)[number]) => {
    const ref = await db.createReference(database, { url: site.url, mode: "single", notes: null })
    const job = (await db.claimJob(database))!
    await db.addPage(database, ref.id, job.lease, {
      url: site.url + "/", path: "/", title: site.title, ord: 0, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
      text: { body: site.heading, headings: [site.heading], siteName: site.title, description: site.description },
    })
    await db.completeJob(database, ref.id, job.lease, { title: site.title, description: site.description, favicon: null, coverKey: null, tokens: null })
  }
  return { database, env, svc, indexAll, count, addSite, close: async () => { svc.close(); await mf.dispose() } }
}

test("with bge-small ready, pages are found by meaning through the model service", async () => {
  const t = await library(new Set(["bge-small"]))
  try {
    await t.indexAll()
    const docs = t.svc.asked.flatMap((a) => a.texts)
    assert.ok(docs.includes("Lab. Machine learning research notes. Notes"), docs.join(" | "))
    const res = await search(t.database, "ai", { env: t.env })
    assert.deepEqual(res.pages.map((p) => p.reference.domain), ["lab.test"], "unrelated pages sit below the floor")
    assert.ok(res.pages[0]!.reasons.includes("about: ai"), res.pages[0]!.reasons.join(" | "))
    assert.ok(t.svc.asked.at(-1)!.texts[0]!.startsWith("Represent this sentence for searching relevant passages: "))
  } finally {
    await t.close()
  }
})

test("turning on EmbeddingGemma 2 keeps search on the bge-small index until the new one covers the library", async () => {
  const ready = new Set(["bge-small"])
  const t = await library(ready)
  try {
    await t.indexAll()
    ready.add("gemma2-text")
    forgetModelStatus()
    const queryModel = async () => {
      await search(t.database, "bakery", { env: t.env })
      return t.svc.asked.at(-1)!.model
    }
    assert.equal(await queryModel(), "bge-small", "no gemma vectors yet")
    assert.deepEqual((await search(t.database, "bakery", { env: t.env })).pages.map((p) => p.reference.domain), ["crumb.test"])
    await indexSummaries(t.database, t.env, { limit: 2 })
    assert.equal(await t.count("summary:gemma2-text"), 2)
    assert.equal(await queryModel(), "bge-small", "two of three pages is not the whole library")
    await t.indexAll()
    assert.equal(await queryModel(), "gemma2-text")
    assert.ok(t.svc.asked.some((a) => a.model === "gemma2-text" && a.texts.includes("title: Crumb | text: Bread from our bakery. Daily")))
    assert.deepEqual((await search(t.database, "bakery", { env: t.env })).pages.map((p) => p.reference.domain), ["crumb.test"])
    assert.equal(await t.count("summary:bge-small"), 3, "the default's index is kept current")
    ready.delete("gemma2-text")
    forgetModelStatus()
    assert.equal(await queryModel(), "bge-small", "turning it off falls back to a complete index at once")
  } finally {
    await t.close()
  }
})

test("indexes of models no longer configured are removed once the current ones are complete", async () => {
  const t = await library(new Set(["bge-small"]))
  try {
    const page = (await t.database.prepare("SELECT id FROM pages LIMIT 1").first<{ id: string }>())!.id
    await t.database.prepare("INSERT INTO search_vectors (page_id, kind, model, dims, scale, vec) VALUES (?, 'summary', 'potion-base-8M@1', 4, 0.01, X'01020304')").bind(page).run()
    await indexSummaries(t.database, t.env)
    assert.equal(await t.count("summary"), 1, "kept while the new index is built")
    await t.indexAll()
    assert.equal(await t.count("summary"), 0)
    assert.equal(await t.count("summary:bge-small"), 3)
  } finally {
    await t.close()
  }
})

test("the default model's index keeps up with new pages while the accurate one serves, and survives it being unavailable", async () => {
  const ready = new Set(["bge-small", "gemma2-text"])
  const t = await library(ready)
  try {
    await t.indexAll()
    await t.addSite({ url: "https://cafe.test", title: "Cafe", description: "Bread and coffee", heading: "Menu" })
    await t.indexAll()
    assert.equal(await t.count("summary:bge-small"), 4)
    assert.equal(await t.count("summary:gemma2-text"), 4)
    await search(t.database, "bakery", { env: t.env })
    assert.equal(t.svc.asked.at(-1)!.texts[0], "task: search result | query: bakery")
    ready.delete("gemma2-text")
    forgetModelStatus()
    await t.addSite({ url: "https://oven.test", title: "Oven", description: "Bread recipes", heading: "Loaves" })
    await t.indexAll()
    assert.equal(await t.count("summary:gemma2-text"), 4, "a configured model's index is kept while the model is away")
  } finally {
    await t.close()
  }
})

test("a model that keeps failing doesn't hold back the other's index", async () => {
  const ready = new Set(["bge-small", "gemma2-text"])
  const t = await library(ready)
  try {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) =>
      String(u).endsWith("/encode/text") && String(init?.body).includes("gemma2-text") ? new Response("{}", { status: 500 }) : realFetch(u, init)) as typeof fetch
    try {
      await indexSummaries(t.database, t.env)
      forgetModelStatus()
      await indexSummaries(t.database, t.env)
    } finally {
      globalThis.fetch = realFetch
    }
    assert.equal(await t.count("summary:gemma2-text"), 0)
    assert.equal(await t.count("summary:bge-small"), 3)
  } finally {
    await t.close()
  }
})

// A two-word static model standing in for potion, to test the upgrade from a potion index.
const VOCAB = ["[PAD]", "[UNK]", "bread", "bakery", "payments"]
const toyTokenizer = Buffer.from(JSON.stringify({ normalizer: { type: "BertNormalizer", lowercase: true, strip_accents: null }, model: { type: "WordPiece", unk_token: "[UNK]", continuing_subword_prefix: "##", max_input_chars_per_word: 100, vocab: Object.fromEntries(VOCAB.map((w, i) => [w, i])) } }))
const rows = [[0, 0, 0, 0], [0, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 0]]
const data = Buffer.from(new Float32Array(rows.flat()).buffer)
const header = Buffer.from(JSON.stringify({ embeddings: { dtype: "F32", shape: [rows.length, 4], data_offsets: [0, data.length] } }))
const len = Buffer.alloc(8)
len.writeBigUInt64LE(BigInt(header.length))
const toyWeights = Buffer.concat([len, header, data])
const file = (name: string, buf: Buffer) => ({ name, url: `https://models.test/potion/${name}`, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length })

test("after the update from potion, its index answers until bge-small covers the library", async () => {
  const potion = TEXT_MODELS["potion-base-8M"]!
  TEXT_MODELS["potion-base-8M"] = { ...(potion as StaticModel), dims: 4, minSimilarity: 0.3, files: { tokenizer: file("tokenizer.json", toyTokenizer), weights: file("model.safetensors", toyWeights) } }
  const t = await library(new Set(["bge-small"]))
  try {
    const old = { ...t.env, SNIP_TEXT_MODEL: "potion-base-8M" }
    const served: Record<string, Buffer> = { "https://models.test/potion/tokenizer.json": toyTokenizer, "https://models.test/potion/model.safetensors": toyWeights }
    await fetchTextModel(old, (async (u: string) => new Response(served[String(u)])) as unknown as typeof fetch)
    while ((await indexSummaries(t.database, old)).more);
    assert.equal(await t.count("summary"), 3)
    await loadTextModel(old)
    await indexSummaries(t.database, t.env, { limit: 1 })
    const asked = t.svc.asked.length
    assert.deepEqual((await search(t.database, "bakery", { env: t.env })).pages.map((p) => p.reference.domain), ["crumb.test"])
    assert.equal(t.svc.asked.length, asked, "the query was answered from the potion index")
    await t.indexAll()
    await search(t.database, "bakery", { env: t.env })
    assert.equal(t.svc.asked.at(-1)!.model, "bge-small")
    assert.equal(await t.count("summary"), 0)
  } finally {
    TEXT_MODELS["potion-base-8M"] = potion
    await t.close()
  }
})

test("indexing leaves the model service to searches for a moment", async () => {
  const t = await library(new Set(["bge-small"]))
  try {
    await search(t.database, "bakery", { env: t.env })
    const asked = t.svc.asked.length
    await searchUpkeep(t.database, t.env.FILES, { env: t.env })
    assert.equal(t.svc.asked.length, asked, "no embedding right after a search")
    assert.equal(await t.count("summary:bge-small"), 0)
  } finally {
    await t.close()
  }
})

test("while searches hold the service, an old index is not retired", async () => {
  const t = await library(new Set(["bge-small"]))
  try {
    const page = (await t.database.prepare("SELECT id FROM pages LIMIT 1").first<{ id: string }>())!.id
    await t.database.prepare("INSERT INTO search_vectors (page_id, kind, model, dims, scale, vec) VALUES (?, 'summary', 'potion-base-8M@1', 4, 0.01, X'01020304')").bind(page).run()
    assert.deepEqual(await indexSummaries(t.database, t.env, { service: false }), { done: 0, more: true, ready: true })
    assert.equal(await t.count("summary"), 1)
  } finally {
    await t.close()
  }
})
