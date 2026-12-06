import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { getPlatformProxy, unstable_readConfig, unstable_startWorker } from "wrangler"
import { migrate } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { LOOK_PROMPT } from "../worker/models"

// The other search tests run the Worker's code in Node, where fetch accepts options workerd refuses (redirect: "error"
// threw there, so search never reached the model service in the app). This one runs the real Worker in workerd, as the
// desktop app does (desktop/local-server.cjs), against a stand-in model service, and checks the vectors and the ranking.

const TOKEN = "test-token-0123456789"
const CONFIG = path.resolve(import.meta.dirname, "../wrangler.jsonc")

// Screenshots say what they show; CLIP-like text vectors read "dark", bge-like ones read bread.
const look = (dark: boolean) => (dark ? [0.32, Math.sqrt(1 - 0.32 ** 2), 0, 0] : [0.3, Math.sqrt(1 - 0.3 ** 2), 0, 0])
function bge(text: string) {
  const v = new Array(384).fill(0)
  v[383] = 0.5
  if (/bread|bakery/i.test(text)) v[0] = 1
  const n = Math.hypot(...v)
  return v.map((x) => x / n)
}

async function modelService(answer: "models" | "redirect") {
  const calls: { path: string; body: any }[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks)
    const send = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "no" })
    const asked = req.url!.split("?")[0]!
    // A redirecting service points at itself under /moved, where it would answer: only following it could get there.
    if (answer === "redirect" && !asked.startsWith("/moved")) return res.writeHead(302, { location: `/moved${asked}` }).end()
    calls.push({ path: asked, body: req.headers["content-type"] === "application/json" && raw.length ? JSON.parse(raw.toString()) : raw.toString() })
    const path = asked.replace(/^\/moved/, "")
    if (path === "/status")
      return send(200, {
        models: {
          "clip-b32": { state: "ready", version: "clip-test-1", dims: 4 },
          "bge-small": { state: "ready", version: "bge-test-1", dims: 384 },
          "minilm-rerank": { state: "ready", version: "rerank-test-1" },
        },
      })
    if (path === "/encode/text") {
      const { model, texts } = JSON.parse(raw.toString()) as { model: string; texts: string[] }
      if (model === "clip-b32") return send(200, { model, version: "clip-test-1", dims: 4, vectors: texts.map((t) => (/\bdark\b/.test(t) ? [1, 0, 0, 0] : [0, 1, 0, 0])) })
      return send(200, { model, version: "bge-test-1", dims: 384, vectors: texts.map(bge) })
    }
    if (path === "/encode/image") return send(200, { model: "clip-b32", version: "clip-test-1", dims: 4, vector: look(raw.toString() === "dark") })
    if (path === "/rerank") {
      const { docs } = JSON.parse(raw.toString()) as { docs: string[] }
      return send(200, { model: "minilm-rerank", version: "rerank-test-1", scores: docs.map((d) => (/recipes/i.test(d) ? 5 : -5)) })
    }
    send(404, { error: "unknown" })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, close: () => new Promise((resolve) => server.close(resolve)) }
}

const SITES = [
  { url: "https://night.test", title: "Night", shot: "dark", heading: "Calendars for teams" },
  { url: "https://bright.test", title: "Bright", shot: "light", heading: "A dark horse of a product" },
  { url: "https://crumb.test", title: "Crumb", shot: "light", heading: "Our bread blog" },
  { url: "https://loaf.test", title: "Loaf", shot: "light", heading: "Bread recipes every week, a bread blog" },
]

/** A migrated library on disk with SITES captured, served by the real Worker in workerd with the model service given. */
async function worker(answer: "models" | "redirect") {
  const service = await modelService(answer)
  const persist = await mkdtemp(path.join(tmpdir(), "snip-workerd-"))
  // wrangler's dev server keeps its state under v3/ of the persist path; the proxy is pointed at the same files.
  const proxy = await getPlatformProxy<{ DB: D1Database; FILES: R2Bucket }>({ configPath: CONFIG, persist: { path: path.join(persist, "v3") } })
  const { DB, FILES } = proxy.env
  await migrate(DB)
  for (const site of SITES) {
    const ref = await db.createReference(DB, { url: site.url, mode: "single", notes: null })
    const job = (await db.claimJob(DB))!
    const thumb = `refs/${ref.id}/1/p0/desktop-thumb.jpg`
    await FILES.put(thumb, site.shot)
    await db.addPage(DB, ref.id, job.lease, {
      url: site.url + "/", path: "/", title: site.title, ord: 0, desktopKey: null, desktopThumbKey: thumb, desktopWidth: 1440, desktopHeight: 900,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
      text: { body: site.heading, headings: [site.heading], siteName: site.title },
    })
    await db.completeJob(DB, ref.id, job.lease, { title: site.title, description: null, favicon: null, coverKey: null, tokens: null })
  }
  // The Worker alone: the built assets aren't needed to answer the API.
  const { assets: _, ...config } = unstable_readConfig({ config: CONFIG })
  const running = await unstable_startWorker({
    config: config as never,
    dev: { remote: false, watch: false, inspector: false, logLevel: "error", server: { hostname: "127.0.0.1", port: 0 }, persist, testScheduled: true },
    bindings: Object.fromEntries(
      Object.entries({ SNIP_MODELS_URL: service.url, SNIP_MODELS_TOKEN: TOKEN, DEV_LOGIN: "local-dev" }).map(([name, value]) => [name, { type: "plain_text", value }]),
    ) as never,
  })
  await running.ready
  const api = async (pathname: string) => {
    const res = await running.fetch(new URL(pathname, "http://localhost"))
    assert.equal(res.status, 200, pathname)
    return (await res.json()) as any
  }
  // The hourly cron, as wrangler's dev server fires it; it answers once the handler (and so search upkeep) is done.
  const cron = async () => {
    const res = await fetch(new URL("/cdn-cgi/handler/scheduled", await running.url))
    assert.equal(res.status, 200, await res.text())
  }
  const vectors = async (kind: string) => (await DB.prepare("SELECT count(*) AS n FROM search_vectors WHERE kind = ? AND dims > 0").bind(kind).first<{ n: number }>())!.n
  const close = async () => {
    await running.dispose()
    await proxy.dispose()
    await service.close()
    await rm(persist, { recursive: true, force: true })
  }
  return { service, api, cron, vectors, close }
}

test("in workerd, upkeep writes look and summary vectors through the model service, and look and theme queries rank by them", { timeout: 120_000 }, async () => {
  const w = await worker("models")
  try {
    assert.deepEqual(await w.api("/api/search-models"), { service: { reachable: true } })
    await w.cron()
    assert.equal(await w.vectors("look"), SITES.length, "every screenshot has a look vector")
    assert.equal(await w.vectors("summary:bge-small"), SITES.length, "every page has a bge-small summary vector")

    const dark = await w.api("/api/search?q=" + encodeURIComponent("dark minimal") + "&debug=1")
    assert.equal(dark.pages[0]?.reference.domain, "night.test", "the page that looks dark beats the one that only says it")
    assert.equal(dark.pages[0].ranks.look, 0)
    assert.ok(w.service.calls.some((c) => c.path === "/encode/text" && c.body.model === "clip-b32" && c.body.texts.every((t: string) => t.startsWith(LOOK_PROMPT))))

    const theme = await w.api("/api/search?q=" + encodeURIComponent("bread blog") + "&debug=1")
    assert.equal(theme.pages[0]?.reference.domain, "loaf.test", "the re-ranker's pick leads")
    assert.equal(theme.pages[0].ranks.rerank, 0)
    assert.ok(theme.pages.some((p: any) => p.ranks.summary !== undefined), "the summary vectors retrieve")
    assert.ok(w.service.calls.some((c) => c.path === "/rerank"))
  } finally {
    await w.close()
  }
})

test("in workerd, a model service that redirects is never followed and reads as unreachable", { timeout: 120_000 }, async () => {
  const w = await worker("redirect")
  try {
    assert.deepEqual(await w.api("/api/search-models"), { service: { reachable: false } })
    await w.cron()
    assert.deepEqual(w.service.calls, [], "nothing follows the redirect")
    assert.equal(await w.vectors("look"), 0)
    assert.equal(await w.vectors("summary:bge-small"), 0)
    const dark = await w.api("/api/search?q=" + encodeURIComponent("dark minimal") + "&debug=1")
    assert.equal(dark.pages[0]?.reference.domain, "bright.test", "without the service, the page that says dark wins")
  } finally {
    await w.close()
  }
})
