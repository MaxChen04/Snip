import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { forgetModelStatus, indexLooks } from "../worker/models"
import { search, searchMatches, withSearch } from "../worker/search"
import { searchUpkeep } from "../worker/search-index"
import { lookText } from "../worker/search-route"

// A stand-in for the desktop model service: a screenshot's bytes say what it shows, and a query reads as dark when it
// says dark, so slang has to be described before it gets there. Like CLIP's, the similarities sit close together (0.32 for a dark page, 0.30 for a light one),
// so only their order tells pages apart. "broken" is a screenshot the service refuses.
function fakeService(state: { clip: string; dims?: number }) {
  const calls: string[] = []
  const texts: string[] = []
  const text = (dark: boolean) => (dark ? [1, 0, 0, 0] : [0, 1, 0, 0])
  const image = (dark: boolean) => (dark ? [0.32, Math.sqrt(1 - 0.32 ** 2), 0, 0] : [0.3, Math.sqrt(1 - 0.3 ** 2), 0, 0])
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    const send = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (req.headers.authorization !== "Bearer test-token-0123456789") return send(401, { error: "no" })
    calls.push(req.url!.split("?")[0]!)
    if (req.url === "/status") return send(200, { models: { "clip-b32": { state: state.clip, version: "clip-test-1", dims: state.dims ?? 4 } } })
    if (state.clip !== "ready") return send(503, { error: "not ready", state: state.clip })
    if (req.url === "/encode/text") {
      const { texts: asked } = JSON.parse(body.toString()) as { texts: string[] }
      texts.push(...asked)
      return send(200, { model: "clip-b32", version: "clip-test-1", dims: 4, vectors: asked.map((t) => text(/\bdark\b/.test(t))) })
    }
    if (req.url?.startsWith("/encode/image")) {
      if (body.toString() === "broken") return send(400, { error: "Unreadable image" })
      return send(200, { model: "clip-b32", version: "clip-test-1", dims: 4, vector: image(body.toString() === "dark") })
    }
    send(404, { error: "unknown" })
  })
  return { server, calls, texts }
}

const listen = (server: Server) => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))

const SITES = [
  { url: "https://bright.test", title: "Bright", shot: "light", body: "A dark horse of a product, minimal setup." },
  { url: "https://night.test", title: "Night", shot: "dark", body: "Calendars for teams." },
  { url: "https://plain.test", title: "Plain", shot: "light", body: "Invoices." },
  { url: "https://torn.test", title: "Torn", shot: "broken", body: "Receipts." },
]

async function setup(clip = "ready", sites = SITES) {
  const state: { clip: string; dims?: number } = { clip }
  const { server, calls, texts } = fakeService(state)
  const url = await listen(server)
  const { mf, database, files } = await migratedDatabase()
  for (const site of sites) {
    const ref = await db.createReference(database, { url: site.url, mode: "single", notes: null })
    const job = (await db.claimJob(database))!
    const thumb = `refs/${ref.id}/1/p0/desktop-thumb.jpg`
    await files.put(thumb, site.shot)
    await db.addPage(database, ref.id, job.lease, {
      url: site.url + "/", path: "/", title: site.title, ord: 0, desktopKey: null, desktopThumbKey: thumb, desktopWidth: 1440, desktopHeight: 900,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
      text: { body: site.body, headings: [], siteName: site.title },
    })
    await db.completeJob(database, ref.id, job.lease, { title: site.title, description: null, favicon: null, coverKey: null, tokens: null })
  }
  forgetModelStatus()
  const env = { FILES: files, SNIP_MODELS_URL: url, SNIP_MODELS_TOKEN: "test-token-0123456789" }
  const close = async () => {
    server.close()
    await mf.dispose()
  }
  return { database, files, env, state, calls, texts, close }
}

test("with search by look on, a design query finds the page that looks it, over one that only says it", async () => {
  const t = await setup()
  try {
    await searchUpkeep(t.database, t.files, { env: t.env })
    const res = await search(t.database, "dark minimal", { env: t.env, debug: true })
    assert.equal(res.pages[0]?.reference.domain, "night.test")
    assert.ok(res.pages[0]!.reasons.includes("looks: dark, minimal"), res.pages[0]!.reasons.join(" | "))
    assert.equal(res.route?.visual, 1)
    assert.equal(res.pages[0]!.ranks?.look, 0)
  } finally {
    await t.close()
  }
})

test("the feeds keep what search shows: a page found by its look is in the gallery's result set, not only in the pill", async () => {
  const t = await setup()
  try {
    await indexLooks(t.database, t.files, t.env)
    const res = await search(t.database, "dark minimal", { env: t.env })
    const night = res.pages.find((p) => p.reference.domain === "night.test")!
    assert.equal(res.pages[0]?.page.id, night.page.id, "the pill leads with the page that looks dark")
    const m = (await searchMatches(t.database, "dark minimal", {}, t.env))!
    assert.ok(m.pages.includes(night.page.id), "the gallery keeps it too")
    const feed = await db.listPages(t.database, await withSearch(t.database, { q: "dark minimal" }, t.env))
    assert.ok(feed.items.some((p) => p.id === night.page.id), "and the pages feed lists it")
    assert.deepEqual(night.match.matched, [], "a look is still not a word match")
    // Looks add to what words find; they never push out the page that says a word.
    const torn = (await search(t.database, "dark receipts", { env: t.env })).pages.find((p) => p.reference.domain === "torn.test")!
    assert.ok((await searchMatches(t.database, "dark receipts", {}, t.env))!.pages.includes(torn.page.id), "the page that says receipts stays")
  } finally {
    await t.close()
  }
})

// More dark screenshots than the look list lifts, so the named site is outside it and has only its name to go on.
const DUSK = Array.from({ length: 11 }, (_, i) => ({ url: `https://dusk${i}.test`, title: `Dusk ${i}`, shot: "dark", body: "Notes." }))

test("a site the query names keeps its place over pages that only look the part", async () => {
  const t = await setup("ready", [...SITES, ...DUSK])
  try {
    await indexLooks(t.database, t.files, t.env)
    const res = await search(t.database, "plain dark minimal", { env: t.env })
    assert.equal(res.pages[0]?.reference.domain, "plain.test")
    assert.ok(res.pages.find((p) => p.reference.domain === "night.test")!.match.matched.every((term) => term !== "plain"))
    assert.ok(res.pages.every((p) => !p.reasons.some((r) => r.startsWith("looks:"))), "pages of other sites are not lifted by their look")
    assert.ok(t.texts.length > 0 && t.texts.every((x) => !/plain/i.test(x)), `the site's name is not described to the image search: ${t.texts.join(" | ")}`)
  } finally {
    await t.close()
  }
})

test("only the few closest looks say so in their reason", async () => {
  const t = await setup("ready", [...SITES, ...DUSK])
  try {
    await indexLooks(t.database, t.files, t.env)
    const res = await search(t.database, "dark minimal", { env: t.env })
    const shown = res.pages.filter((p) => p.reasons.some((r) => r.startsWith("looks:")))
    assert.ok(shown.length > 0 && shown.length <= 3, `${shown.length} pages say they look dark`)
  } finally {
    await t.close()
  }
})

test("search by look is absent until it is on, and a topic query never asks for it", async () => {
  const t = await setup("off")
  try {
    assert.deepEqual(await indexLooks(t.database, t.files, t.env), { done: 0, more: false })
    const off = await search(t.database, "dark minimal", { env: t.env, debug: true })
    assert.equal(off.pages[0]?.reference.domain, "bright.test", "without looks, the page that says dark wins")
    assert.equal(off.pages[0]!.ranks?.look, undefined)
    assert.ok(!t.calls.some((c) => c.startsWith("/encode")))
    const n = await t.database.prepare("SELECT count(*) AS n FROM search_vectors WHERE kind = 'look'").first<{ n: number }>()
    assert.equal(n?.n, 0)

    t.state.clip = "ready"
    forgetModelStatus()
    t.calls.length = 0
    await search(t.database, "invoices", { env: t.env })
    assert.ok(!t.calls.includes("/encode/text"), "no design word, no look query")
  } finally {
    await t.close()
  }
})

test("screenshot indexing skips a screenshot it can't read, stops when its time is up and resumes", async () => {
  const t = await setup()
  try {
    assert.deepEqual(await indexLooks(t.database, t.files, t.env, { until: Date.now() - 1 }), { done: 0, more: true })
    const first = await indexLooks(t.database, t.files, t.env, { limit: 2 })
    assert.equal(first.done, 1, "the newest screenshot is refused and skipped, the next is embedded")
    assert.equal(first.more, true)
    const rest = await indexLooks(t.database, t.files, t.env, { limit: 2 })
    assert.deepEqual(rest, { done: 2, more: true })
    assert.deepEqual(await indexLooks(t.database, t.files, t.env, { limit: 2 }), { done: 0, more: false }, "the refused one is not retried")
  } finally {
    await t.close()
  }
})

test("design slang is described before the image search, and the description is the reason", async () => {
  assert.equal(lookText(["poppy", "designs"]), "vibrant, saturated, bold colours designs")
  assert.equal(lookText(["bold", "red"]), "bold red", "words CLIP already reads as looks stay as they are")
  assert.equal(lookText(["poppy", "dark"], new Set([0])), "dark", "a word that names a site is not described")
  const t = await setup()
  try {
    await indexLooks(t.database, t.files, t.env)
    const res = await search(t.database, "moody sites", { env: t.env })
    assert.equal(res.pages[0]?.reference.domain, "night.test")
    assert.ok(res.pages[0]!.reasons.includes("looks: dark, low light, dramatic contrast"), res.pages[0]!.reasons.join(" | "))
  } finally {
    await t.close()
  }
})

test("screenshot indexing waits while a capture runs", async () => {
  const t = await setup()
  try {
    await db.touchPresence(t.database, "busy", null)
    assert.deepEqual(await indexLooks(t.database, t.files, t.env), { done: 0, more: false })
    assert.ok(!t.calls.includes("/encode/image"))
  } finally {
    await t.close()
  }
})

test("refusals in a row stop indexing without marking those screenshots unreadable", async () => {
  const torn = Array.from({ length: 3 }, (_, i) => ({ url: `https://torn${i}.test`, title: `Torn ${i}`, shot: "broken", body: "Receipts." }))
  const t = await setup("ready", [SITES[1]!, ...torn])
  try {
    assert.deepEqual(await indexLooks(t.database, t.files, t.env), { done: 0, more: false })
    const marked = await t.database.prepare("SELECT count(*) AS n FROM search_vectors WHERE model LIKE 'unreadable:%'").first<{ n: number }>()
    assert.equal(marked?.n, 0)
  } finally {
    await t.close()
  }
})

test("a look reason names each thing once, and a vague look word still gives a reason", async () => {
  const t = await setup()
  try {
    await indexLooks(t.database, t.files, t.env)
    const reason = async (q: string) => (await search(t.database, q, { env: t.env })).pages.find((p) => p.reference.domain === "night.test")!.reasons.find((r) => r.startsWith("looks:"))
    assert.equal(await reason("moody dark"), "looks: dark, low light, dramatic contrast")
    assert.equal(await reason("dark vibe"), "looks: dark")
    assert.equal(await reason("dark vibes only"), "looks: dark")
  } finally {
    await t.close()
  }
})

test("a query of only a vague look word still says why each result is there", async () => {
  const t = await setup()
  try {
    await indexLooks(t.database, t.files, t.env)
    const res = await search(t.database, "vibe", { env: t.env })
    assert.ok(res.pages.length > 0)
    assert.ok(res.pages[0]!.reasons.includes("looks: vibe"), res.pages.map((p) => `${p.reference.domain} ${p.reasons.join("|")}`).join("; "))
  } finally {
    await t.close()
  }
})

test("a look word that only happens to be in a site's name doesn't filter the looks", async () => {
  const t = await setup("ready", [...SITES, { url: "https://minimal.test", title: "Minimal", shot: "light", body: "Pens." }])
  try {
    await indexLooks(t.database, t.files, t.env)
    const res = await search(t.database, "dark minimal", { env: t.env })
    assert.ok(res.pages.find((p) => p.reference.domain === "night.test")!.reasons.some((r) => r.startsWith("looks:")))
  } finally {
    await t.close()
  }
})

test("vectors of the wrong length are neither stored nor used", async () => {
  const t = await setup()
  try {
    t.state.dims = 3
    assert.deepEqual(await indexLooks(t.database, t.files, t.env), { done: 0, more: false })
    const n = await t.database.prepare("SELECT count(*) AS n FROM search_vectors WHERE kind = 'look' AND dims > 0").first<{ n: number }>()
    assert.equal(n?.n, 0)
    t.state.dims = undefined
    forgetModelStatus()
    await indexLooks(t.database, t.files, t.env)
    t.state.dims = 3
    forgetModelStatus()
    const res = await search(t.database, "dark minimal", { env: t.env, debug: true })
    assert.ok(res.pages.every((p) => p.ranks?.look === undefined))
  } finally {
    await t.close()
  }
})
