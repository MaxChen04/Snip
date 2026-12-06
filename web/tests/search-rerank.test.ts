import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { forgetModelStatus } from "../worker/models"
import { search } from "../worker/search"

// A stand-in re-ranker that prefers cards mentioning "recipes": enough to see what search does with its order.
async function setup(rerank: "ready" | "off") {
  const asked: string[][] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const send = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (req.url === "/status") return send(200, { models: { "minilm-rerank": { state: rerank, version: "rerank-test-1" } } })
    if (req.url === "/rerank" && rerank === "ready") {
      const { docs } = JSON.parse(Buffer.concat(chunks).toString()) as { docs: string[] }
      asked.push(docs)
      return send(200, { model: "minilm-rerank", version: "rerank-test-1", scores: docs.map((d) => (/recipes/i.test(d) ? 5 : -5)) })
    }
    send(503, { error: "not ready" })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { mf, database, files } = await migratedDatabase()
  const pages: [string, string, string[]][] = [
    ["https://a.test", "Bread blog", ["Our bread blog"]],
    ["https://b.test", "Bread blog", ["Bread recipes every week"]],
    ["https://c.test", "Bread blog", ["Bread news"]],
  ]
  for (const [url, title, headings] of pages) {
    const ref = await db.createReference(database, { url, mode: "single", notes: null })
    const job = (await db.claimJob(database))!
    await db.addPage(database, ref.id, job.lease, {
      url: url + "/blog", path: "/blog", title, ord: 0, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
      text: { body: headings.join(" "), headings, siteName: null },
    })
    await db.completeJob(database, ref.id, job.lease, { title, description: null, favicon: null, coverKey: null, tokens: null })
  }
  forgetModelStatus()
  const env = { FILES: files, SNIP_MODELS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, SNIP_MODELS_TOKEN: "test-token-0123456789" }
  return { database, env, asked, close: async () => { server.close(); await mf.dispose() } }
}

test("the re-ranker re-orders the top results of a topic query and drops none", async () => {
  const t = await setup("off")
  const before = (await search(t.database, "bread blog", { env: t.env })).pages.map((p) => p.reference.domain)
  await t.close()
  const r = await setup("ready")
  try {
    const res = await search(r.database, "bread blog", { env: r.env, debug: true })
    const after = res.pages.map((p) => p.reference.domain)
    assert.equal(after[0], "b.test")
    assert.deepEqual([...after].sort(), [...before].sort(), "same pages, new order")
    assert.equal(res.pages[0]!.ranks?.rerank, 0)
    assert.equal(r.asked.length, 1, "websites and pages of one query share one call")
  } finally {
    await r.close()
  }
})

test("the re-ranker is not asked about looks or about a site the query names", async () => {
  const t = await setup("ready")
  try {
    await search(t.database, "dark minimal", { env: t.env })
    await search(t.database, "a.test blog", { env: t.env })
    assert.equal(t.asked.length, 0)
  } finally {
    await t.close()
  }
})
