import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { indexSummaries } from "../worker/embeddings"
import { forgetModelStatus } from "../worker/models"
import { search } from "../worker/search"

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

async function library(ready: Set<string>) {
  const svc = await service(ready)
  const { mf, database, files } = await migratedDatabase()
  for (const site of SITES) {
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
  return { database, env, svc, indexAll, count, close: async () => { svc.close(); await mf.dispose() } }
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
