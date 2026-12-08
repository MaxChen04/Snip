import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { fetchTextModel, indexSummaries, loadTextModel, nearest, SUMMARY, TEXT_MODELS, tokenize, embed, type TextModel } from "../worker/embeddings"
import { search, searchMatches } from "../worker/search"
import { searchUpkeep } from "../worker/search-index"
import { routeQuery } from "../worker/search-route"

// A four-dimensional static model in the real file formats: "ai", "machine" and "learning" share a direction, as do
// "bakery" and "bread", so a page can be found by what it is about without the query's words.
const VOCAB = ["[PAD]", "[UNK]", "ai", "machine", "learning", "blog", "##s", "bakery", "bread", "payments", "research", "cafe"]
const DIRS: Record<string, number[]> = { ai: [1, 0, 0, 0], machine: [1, 0, 0, 0], learning: [1, 0, 0, 0], research: [0.6, 0.2, 0, 0], blog: [0, 1, 0, 0], "##s": [0, 0.1, 0, 0], bakery: [0.6, 0, 0.8, 0], bread: [0, 0, 1, 0], cafe: [0, 0, 0.8, 0], payments: [0, 0, 0, 1] }
const tokenizer = Buffer.from(JSON.stringify({
  normalizer: { type: "BertNormalizer", lowercase: true, strip_accents: null },
  model: { type: "WordPiece", unk_token: "[UNK]", continuing_subword_prefix: "##", max_input_chars_per_word: 100, vocab: Object.fromEntries(VOCAB.map((w, i) => [w, i])) },
}))
function safetensors(rows: number[][]) {
  const data = Buffer.from(new Float32Array(rows.flat()).buffer)
  const header = Buffer.from(JSON.stringify({ embeddings: { dtype: "F32", shape: [rows.length, 4], data_offsets: [0, data.length] } }))
  const len = Buffer.alloc(8)
  len.writeBigUInt64LE(BigInt(header.length))
  return Buffer.concat([len, header, data])
}
const weights = safetensors(VOCAB.map((w) => DIRS[w] ?? [0, 0, 0, 0]))
const file = (name: string, buf: Buffer) => ({ name, url: `https://models.test/toy/${name}`, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length })
const TOY: TextModel = { id: "toy", version: 1, dims: 4, normalize: true, queryPrefix: "", documentPrefix: "", maxTokens: 64, minSimilarity: 0.3, kind: "static", files: { tokenizer: file("tokenizer.json", tokenizer), weights: file("model.safetensors", weights) } }
TEXT_MODELS.toy = TOY
const served: Record<string, Buffer> = { [TOY.files.tokenizer.url]: tokenizer, [TOY.files.weights.url]: weights }
const fetcher = (async (u: string | URL | Request) => (served[String(u)] ? new Response(served[String(u)]) : new Response("missing", { status: 404 }))) as typeof fetch

const SITES = [
  { url: "https://lab.test", title: "Lab", description: "Machine learning research notes", pages: [{ path: "/notes", title: "Notes from the lab", headings: ["Machine learning research"] }] },
  { url: "https://crumb.test", title: "Crumb", description: "Bread from our bakery", pages: [{ path: "/", title: "Crumb", headings: ["Fresh bread daily"] }] },
  { url: "https://pay.test", title: "Pay", description: "Payments for the internet", pages: [{ path: "/", title: "Pay", headings: ["Payments"] }] },
]

async function library(env: Record<string, unknown> = {}, sites = SITES) {
  const { mf, database, files } = await migratedDatabase()
  for (const site of sites) {
    const ref = await db.createReference(database, { url: site.url, mode: "crawl", notes: null })
    const job = (await db.claimJob(database))!
    for (const [ord, p] of site.pages.entries())
      await db.addPage(database, ref.id, job.lease, {
        url: site.url + p.path, path: p.path, title: p.title, ord, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
        mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
        text: { body: p.headings.join(" "), headings: p.headings, siteName: site.title, description: site.description },
      })
    await db.completeJob(database, ref.id, job.lease, { title: site.title, description: site.description, favicon: null, coverKey: null, tokens: null })
  }
  return { mf, database, env: { FILES: files, SNIP_TEXT_MODEL: "toy", ...env } }
}

test("the tokenizer splits words as BERT does and drops unknown ones", async () => {
  const { mf, env } = await library()
  try {
    assert.equal(await loadTextModel(env), null, "no model until its files are fetched")
    await fetchTextModel(env, fetcher)
    const l = (await loadTextModel(env))!
    assert.deepEqual(tokenize("AI blogs, by Café-Bakery!", l.wp, 64), [2, 5, 6, 11, 7])
    assert.equal(embed(l, "zzz", "query"), null)
  } finally {
    await mf.dispose()
  }
})

test("a download that fails its checksum is not kept", async () => {
  const { mf, env } = await library()
  try {
    const bad = (async () => new Response("tampered")) as typeof fetch
    await assert.rejects(fetchTextModel(env, bad), /checksum/)
    assert.equal(await loadTextModel(env), null)
  } finally {
    await mf.dispose()
  }
})

test("a page is found by what it is about, with the reason, once upkeep has embedded it", async () => {
  const { mf, database, env } = await library()
  try {
    assert.equal((await search(database, "ai", { env })).pages.length, 0, "no page says AI")
    await fetchTextModel(env, fetcher)
    await searchUpkeep(database, env.FILES, { env })
    const res = await search(database, "ai", { env, debug: true })
    assert.equal(res.pages[0]?.reference.domain, "lab.test")
    assert.ok(res.pages[0]!.reasons.includes("about: ai"), res.pages[0]!.reasons.join(" | "))
    assert.equal(res.pages[0]!.ranks?.summary, 0)
    assert.deepEqual(res.route, { visual: 0, design: [] })
    const blogs = await search(database, "bakery blogs", { env })
    assert.equal(blogs.pages[0]?.reference.domain, "crumb.test")
  } finally {
    await mf.dispose()
  }
})

test("being about a query ranks a page without claiming its words matched", async () => {
  const { mf, database, env } = await library()
  try {
    await fetchTextModel(env, fetcher)
    await indexSummaries(database, env)
    const pay = await search(database, "payments", { env })
    assert.deepEqual(pay.pages.map((p) => p.reference.domain), ["pay.test"], "pages with nothing in common are not neighbours")
    const ai = await search(database, "ai", { env })
    assert.deepEqual(ai.pages.map((p) => p.reference.domain), ["lab.test"], "a bakery at cosine 0.2 to AI is below the floor")
    assert.deepEqual(ai.pages[0]!.match.matched, [])
    assert.deepEqual(await searchMatches(database, "ai", {}, env), { pages: [ai.pages[0]!.page.id], refs: [ai.pages[0]!.reference.id] }, "the gallery keeps the page search shows for it, and its website")
  } finally {
    await mf.dispose()
  }
})

test("a site's name keeps meaning that site in the gallery: a page only about something like it from another site stays out", async () => {
  const cafe = { url: "https://cafe.test", title: "Cafe", description: "Coffee", pages: [{ path: "/", title: "Cafe", headings: ["Coffee"] }] }
  const { mf, database, env } = await library({}, [...SITES, cafe])
  try {
    await fetchTextModel(env, fetcher)
    await indexSummaries(database, env)
    const m = (await searchMatches(database, "cafe", {}, env))!
    const domains = (await db.listPages(database, { match: m })).items.map((p) => new URL(p.url).hostname)
    assert.deepEqual(domains, ["cafe.test"])
  } finally {
    await mf.dispose()
  }
})

test("changing the model re-embeds every page instead of mixing vectors", async () => {
  const { mf, database, env } = await library()
  try {
    await fetchTextModel(env, fetcher)
    assert.equal((await indexSummaries(database, env)).done, 3)
    assert.equal((await indexSummaries(database, env)).done, 0)
    TEXT_MODELS.toy = { ...TOY, version: 2 }
    const l = (await loadTextModel(env))!
    assert.equal((await nearest(database, SUMMARY, "toy@2", embed(l, "bread", "query")!, { where: [], args: [] })).length, 0, "old vectors are not read")
    assert.equal((await indexSummaries(database, env)).done, 3)
    const hits = await nearest(database, SUMMARY, "toy@2", embed(l, "bread", "query")!, { where: [], args: [] })
    assert.equal(hits.length, 1, "only the bakery shares a direction with bread")
    assert.ok(hits[0]!.score > 0.9)
  } finally {
    TEXT_MODELS.toy = TOY
    await mf.dispose()
  }
})

test("design words route a query to looks, unless they name a site", () => {
  assert.equal(routeQuery(["dark", "minimal"], ["dark", "minimal"]).visual, 1)
  assert.equal(routeQuery(["poppy", "designs"], ["poppy", "design"]).visual, 0.5)
  assert.equal(routeQuery(["design", "tool", "pricing"], ["design", "tool", "pricing"]).visual, 0)
  assert.equal(routeQuery(["bold", "careers"], ["bold", "career"], new Set([0])).visual, 0)
})
