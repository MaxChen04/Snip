import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { mcpApiHandler } from "../worker/mcp"
import { forgetModelStatus, indexLooks } from "../worker/models"
import { search } from "../worker/search"

// A stand-in desktop model service, CLIP-like: similarities in a narrow band (0.32 dark, 0.30 light).
async function service() {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString()
    const send = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (req.url === "/status") return send({ models: { "clip-b32": { state: "ready", version: "clip-test-1", dims: 4 }, "minilm-rerank": { state: "ready", version: "rerank-test-1" } } })
    if (req.url === "/rerank") return send({ scores: (JSON.parse(body) as { docs: string[] }).docs.map((d) => (/plain/i.test(d) ? 5 : -5)) })
    const v = (dark: boolean) => (dark ? [0.32, Math.sqrt(1 - 0.32 ** 2), 0, 0] : [0.3, Math.sqrt(1 - 0.3 ** 2), 0, 0])
    if (req.url === "/encode/text") return send({ version: "clip-test-1", vectors: (JSON.parse(body) as { texts: string[] }).texts.map((t) => (/\bdark\b/.test(t) ? [1, 0, 0, 0] : [0, 1, 0, 0])) })
    if (req.url?.startsWith("/encode/image")) return send({ version: "clip-test-1", vector: v(body === "dark") })
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

test("MCP search tools return the app's results, look reasons included", async () => {
  const { server, url } = await service()
  const { mf, database, files } = await migratedDatabase()
  try {
    for (const [site, shot, body] of [["bright", "light", "A dark horse of a product, minimal setup."], ["night", "dark", "Calendars for teams."], ["plain", "light", "Invoices."]]) {
      const ref = await db.createReference(database, { url: `https://${site}.test`, mode: "single", notes: null })
      const job = (await db.claimJob(database))!
      const thumb = `refs/${ref.id}/1/p0/desktop-thumb.jpg`
      await files.put(thumb, shot!)
      await db.addPage(database, ref.id, job.lease, {
        url: `https://${site}.test/`, path: "/", title: site!, ord: 0, desktopKey: null, desktopThumbKey: thumb, desktopWidth: 1440, desktopHeight: 900,
        mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
        text: { body: body!, headings: [], siteName: site! },
      })
      await db.completeJob(database, ref.id, job.lease, { title: site!, description: null, favicon: null, coverKey: null, tokens: null })
    }
    forgetModelStatus()
    const env = { DB: database, FILES: files, SESSION_SECRET: "test", SNIP_MODELS_URL: url, SNIP_MODELS_TOKEN: "test-token-0123456789" } as unknown as Env
    await indexLooks(database, files, env)
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await mcpApiHandler.fetch(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        }),
        env,
        { waitUntil() {}, props: { ownerId: "max" } } as unknown as ExecutionContext,
      )
      const data = (await response.text()).split("\n").find((l) => l.startsWith("data: "))!
      return JSON.parse(data.slice(6)).result.structuredContent as { items: { title: string; reasons: string[]; domain?: string; reference?: { domain: string } }[] }
    }
    const app = await search(database, "dark minimal", { env })
    const pages = await call("search_pages", { query: "dark minimal" })
    assert.deepEqual(pages.items.map((p) => p.title), app.pages.map((p) => p.page.title))
    assert.deepEqual(pages.items.map((p) => p.reasons), app.pages.map((p) => p.reasons))
    assert.ok(pages.items[0]!.reasons.some((r) => r.startsWith("looks:")), JSON.stringify(pages.items[0]))
    const topic = await call("search_pages", { query: "invoices calendars" })
    assert.deepEqual(topic.items.map((p) => p.title), (await search(database, "invoices calendars", { env })).pages.map((p) => p.page.title), "re-ranked topic results match too")
    const refs = await call("search_references", { query: "dark minimal" })
    assert.deepEqual(refs.items.map((r) => r.reasons), app.sites.map((s) => s.reasons))
    assert.ok(refs.items[0]!.reasons.some((r) => r.startsWith("looks:")), JSON.stringify(refs.items[0]))
  } finally {
    server.close()
    await mf.dispose()
  }
})
