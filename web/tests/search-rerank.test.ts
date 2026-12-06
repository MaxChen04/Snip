import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { forgetModelStatus } from "../worker/models"
import { search, searchPages } from "../worker/search"

type Site = { url: string; name?: string; pages: { path: string; title: string; headings: string[] }[] }

const bread = (domain: string, heading: string): Site => ({ url: `https://${domain}`, pages: [{ path: "/blog", title: "Bread blog", headings: [heading] }] })
const LIBRARY = [bread("a.test", "Our bread blog"), bread("b.test", "Bread recipes every week"), bread("c.test", "Bread news")]

// A stand-in re-ranker that prefers cards mentioning "recipes": enough to see what search does with its order.
async function setup(rerank: "ready" | "off", sites: Site[] = LIBRARY, replies: (() => [number, unknown])[] = []) {
  const asked: string[][] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const send = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (req.url === "/status") return send(200, { models: { "minilm-rerank": { state: rerank, version: "rerank-test-1" } } })
    if (req.url === "/rerank" && rerank === "ready") {
      const { docs } = JSON.parse(Buffer.concat(chunks).toString()) as { docs: string[] }
      asked.push(docs)
      const reply = replies.shift()
      if (reply) return send(...reply())
      return send(200, { model: "minilm-rerank", version: "rerank-test-1", scores: docs.map((d) => (/recipes/i.test(d) ? 5 : -5)) })
    }
    send(503, { error: "not ready" })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { mf, database, files } = await migratedDatabase()
  for (const site of sites) {
    const ref = await db.createReference(database, { url: site.url, mode: "single", notes: null })
    const job = (await db.claimJob(database))!
    for (const [ord, p] of site.pages.entries())
      await db.addPage(database, ref.id, job.lease, {
        url: site.url + p.path, path: p.path, title: p.title, ord, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
        mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
        text: { body: p.headings.join(" "), headings: p.headings, siteName: site.name ?? null },
      })
    await db.completeJob(database, ref.id, job.lease, { title: site.name ?? site.pages[0]!.title, description: null, favicon: null, coverKey: null, tokens: null })
  }
  forgetModelStatus()
  const env = { FILES: files, SNIP_MODELS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, SNIP_MODELS_TOKEN: "test-token-0123456789" }
  return { database, env, asked, close: async () => { server.close(); await mf.dispose() } }
}

async function both(sites: Site[], run: (t: Awaited<ReturnType<typeof setup>>) => Promise<string[]>) {
  const off = await setup("off", sites)
  const before = await run(off).finally(off.close)
  const on = await setup("ready", sites)
  const after = await run(on).finally(on.close)
  return { before, after, asked: on.asked }
}

const urls = (pages: { page: { url: string } }[]) => pages.map((p) => p.page.url)

test("the re-ranker re-orders the top results of a topic query and drops none", async () => {
  const r = await setup("ready")
  try {
    const res = await search(r.database, "bread blog", { env: r.env, debug: true })
    assert.equal(res.pages[0]!.reference.domain, "b.test")
    assert.equal(res.pages.length, 3)
    assert.equal(res.pages[0]!.ranks?.rerank, 0)
    assert.equal(r.asked.length, 1, "websites and pages of one query share one call")
  } finally {
    await r.close()
  }
})

test("websites follow the re-ranked order", async () => {
  const sites: Site[] = [
    { url: "https://alpha.test", pages: [{ path: "/", title: "Bread blog", headings: ["Bread blog home"] }, { path: "/x", title: "Archive", headings: ["Bread blog recipes"] }] },
    bread("beta.test", "Bread blog and bread news"),
  ]
  const r = await setup("ready", sites)
  try {
    const res = await search(r.database, "bread blog", { env: r.env })
    assert.equal(res.pages[0]!.page.url, "https://alpha.test/x")
    assert.deepEqual(res.sites.map((s) => s.reference.domain), ["alpha.test", "beta.test"])
  } finally {
    await r.close()
  }
})

test("a page that matches fewer words stays below, however the re-ranker reads it", async () => {
  const sites = [...LIBRARY, { url: "https://d.test", pages: [{ path: "/", title: "Recipes", headings: ["Bread recipes"] }] }]
  const r = await setup("ready", sites)
  try {
    const res = await search(r.database, "bread blog", { env: r.env })
    assert.equal(res.pages.at(-1)!.reference.domain, "d.test")
    assert.equal(res.pages[0]!.reference.domain, "b.test")
  } finally {
    await r.close()
  }
})

test("pages past the top 20 keep their place and paging still covers every page", async () => {
  const many = Array.from({ length: 24 }, (_, i) => bread(`s${String(i).padStart(2, "0")}.test`, i === 22 ? "Bread blog recipes" : i === 5 ? "Bread blog recipes too" : "Bread blog post"))
  const { before, after } = await both(many, async (t) => urls((await search(t.database, "bread blog", { env: t.env, limit: 50 })).pages))
  assert.equal(after.length, 24)
  assert.deepEqual(after.slice(20), before.slice(20))
  assert.notDeepEqual(after.slice(0, 20), before.slice(0, 20))
  const on = await setup("ready", many)
  try {
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const res = await searchPages(on.database, { q: "bread blog", limit: 7, cursor }, on.env)
      seen.push(...res.items.map((h) => h.page.url))
      cursor = res.nextCursor ?? undefined
    } while (cursor)
    assert.deepEqual(seen, after)
  } finally {
    await on.close()
  }
})

test("the re-ranker is not asked about looks or about a site the query names", async () => {
  const t = await setup("ready", [...LIBRARY, bread("night.test", "Dark minimal bread blog"), bread("dusk.test", "Dark minimal recipes")])
  try {
    assert.ok((await search(t.database, "dark minimal", { env: t.env })).pages.length > 0)
    await search(t.database, "a.test blog", { env: t.env })
    assert.equal(t.asked.length, 0)
  } finally {
    await t.close()
  }
})

test("a domain that is not a saved site, or a file-like name, doesn't turn the re-ranker off", async () => {
  const t = await setup("ready")
  try {
    await search(t.database, "stripe.com bread", { env: t.env })
    await search(t.database, "next.js bread", { env: t.env })
    assert.equal(t.asked.length, 2)
  } finally {
    await t.close()
  }
})

test("a website whose name the query matches keeps its lead through the re-rank", async () => {
  const sites: Site[] = [
    { url: "https://breadly.test", name: "Breadly", pages: [{ path: "/", title: "Breadly", headings: ["Loaves"] }] },
    { url: "https://other.test", pages: [{ path: "/", title: "Kitchen", headings: ["Bread recipes every week"] }] },
  ]
  const t = await setup("ready", sites)
  try {
    const res = await search(t.database, "bread", { env: t.env })
    assert.equal(res.site?.reference.domain, "breadly.test")
    assert.equal(res.sites[0]?.reference.domain, "breadly.test")
  } finally {
    await t.close()
  }
})

test("keeping a named site's lead neither repeats nor drops a website", async () => {
  const sites: Site[] = [...LIBRARY, { url: "https://weekly.test", name: "Blog Weekly", pages: [{ path: "/", title: "Blog Weekly", headings: ["News"] }] }]
  const off = await setup("off", sites)
  const on = await setup("ready", sites)
  try {
    for (const t of [off, on]) {
      const domains = (await search(t.database, "blog", { env: t.env })).sites.map((s) => s.reference.domain)
      assert.equal(new Set(domains).size, domains.length)
      assert.deepEqual([...domains].sort(), ["a.test", "b.test", "c.test", "weekly.test"])
      assert.equal(domains[0], "weekly.test")
    }
  } finally {
    await off.close()
    await on.close()
  }
})

test("a word that only resembles a site's name doesn't turn the re-ranker off", async () => {
  const t = await setup("ready", [...LIBRARY, { url: "https://weekly.test", name: "Blog Weekly", pages: [{ path: "/", title: "Blog Weekly", headings: ["News"] }] }])
  try {
    await search(t.database, "bread blogs", { env: t.env })
    assert.equal(t.asked.length, 1)
  } finally {
    await t.close()
  }
})

test("an exact page-type word in a site's name doesn't turn the re-ranker off", async () => {
  const t = await setup("ready", [...LIBRARY, { url: "https://weekly.test", name: "Blog Weekly", pages: [{ path: "/", title: "Blog Weekly", headings: ["News"] }] }])
  try {
    await search(t.database, "bread blog", { env: t.env })
    assert.equal(t.asked.length, 1)
  } finally {
    await t.close()
  }
})

test("a failing or malformed re-ranker leaves the fused order and is left alone for a while", async () => {
  const fused = await setup("off")
  const before = urls((await search(fused.database, "bread blog", { env: fused.env })).pages)
  await fused.close()
  for (const reply of [() => [500, { error: "boom" }] as [number, unknown], () => [200, null] as [number, unknown]]) {
    const t = await setup("ready", LIBRARY, [reply])
    try {
      assert.deepEqual(urls((await search(t.database, "bread blog", { env: t.env })).pages), before)
      await search(t.database, "bread news", { env: t.env })
      assert.equal(t.asked.length, 1, "no call while backing off")
    } finally {
      await t.close()
    }
  }
})
