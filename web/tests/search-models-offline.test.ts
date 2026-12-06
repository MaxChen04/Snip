// Search needs no model: with the desktop model service absent, unreachable, starting or with every model off or still
// downloading, keywords, page types and page text still find pages, each with the reason it matched.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import * as db from "../worker/db"
import { forgetModelStatus, modelServiceReach, readyVersion } from "../worker/models"
import { searchPages, type SearchEnv } from "../worker/search"

const SITES = [
  { url: "https://crumb.test", name: "Crumb", pages: [{ path: "/", title: "Crumb bakery", body: "Fresh sourdough every morning." }, { path: "/pricing", title: "Pricing", body: "Plans for every bakery." }] },
  { url: "https://ledger.test", name: "Ledger", pages: [{ path: "/", title: "Ledger", body: "Invoices for small teams." }] },
]

async function library() {
  const { mf, database, files } = await migratedDatabase()
  for (const site of SITES) {
    const ref = await db.createReference(database, { url: site.url, mode: "crawl", notes: null })
    const job = (await db.claimJob(database))!
    for (const [ord, p] of site.pages.entries())
      await db.addPage(database, ref.id, job.lease, {
        url: site.url + p.path, path: p.path, title: p.title, ord, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
        mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
        text: { body: p.body, headings: [p.title], siteName: site.name },
      })
    await db.completeJob(database, ref.id, job.lease, { title: site.name, description: null, favicon: null, coverKey: null, tokens: null })
  }
  return { mf, database, files }
}

/** A model service that answers but has nothing ready: every model off, or the default ones still downloading. */
async function service(state: "off" | "downloading" | "starting") {
  const server = createServer((req, res) => {
    const send = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (state === "starting") return send(503, { error: "The model service is starting", state: "starting" })
    const model = (id: string) => ({ state: id === "clip-b32" || state === "off" ? "off" : "downloading", received: 1000, total: 34_725_822, version: `${id}-1` })
    if (req.url === "/status") return send(200, { models: Object.fromEntries(["clip-b32", "bge-small", "minilm-rerank", "gemma2-text"].map((id) => [id, model(id)])) })
    send(503, { error: "not ready", state: "downloading" })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }
}

/** A port nothing listens on: the service is gone (crashed, or the app is offline). */
async function unreachable() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await new Promise((resolve) => server.close(resolve))
  return url
}

const found = async (database: D1Database, q: string, env: SearchEnv) =>
  (await searchPages(database, { q }, env)).items.map((hit) => ({ url: hit.page.url, reasons: hit.reasons }))

test("with no model service, an unreachable one, or one with nothing ready, keyword, page-type and text search still find pages with reasons", async () => {
  const { mf, database, files } = await library()
  const off = await service("off")
  const downloading = await service("downloading")
  const starting = await service("starting")
  const token = "test-token-0123456789"
  const envs: Record<string, SearchEnv> = {
    "no service": { FILES: files } as SearchEnv,
    unreachable: { FILES: files, SNIP_MODELS_URL: await unreachable(), SNIP_MODELS_TOKEN: token } as SearchEnv,
    "every model off": { FILES: files, SNIP_MODELS_URL: off.url, SNIP_MODELS_TOKEN: token } as SearchEnv,
    "default models downloading": { FILES: files, SNIP_MODELS_URL: downloading.url, SNIP_MODELS_TOKEN: token } as SearchEnv,
    starting: { FILES: files, SNIP_MODELS_URL: starting.url, SNIP_MODELS_TOKEN: token } as SearchEnv,
  }
  try {
    for (const [name, env] of Object.entries(envs)) {
      forgetModelStatus()
      const text = await found(database, "sourdough", env)
      assert.equal(text[0]?.url, "https://crumb.test/", name)
      assert.deepEqual(text[0]!.reasons, ["text: sourdough"], name)

      const pageType = await found(database, "pricing", env)
      assert.equal(pageType[0]?.url, "https://crumb.test/pricing", name)
      assert.ok(pageType[0]!.reasons.includes("pricing page"), `${name}: ${JSON.stringify(pageType[0]!.reasons)}`)

      const keywords = await found(database, "invoices small teams", env)
      assert.deepEqual(keywords.map((hit) => hit.url), ["https://ledger.test/"], name)
      assert.deepEqual(keywords[0]!.reasons, ["text: invoices, small, teams"], name)
    }
  } finally {
    off.close()
    downloading.close()
    starting.close()
    forgetModelStatus()
    await mf.dispose()
  }
})

test("a model service that comes back reads as reachable at once, though a failed status is cached for the others", async () => {
  let up = false
  const server = createServer((req, res) => {
    if (!up) return res.writeHead(503).end()
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ models: { "clip-b32": { state: "ready", version: "clip-test-1", dims: 4 } } }))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const env = { SNIP_MODELS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, SNIP_MODELS_TOKEN: "test-token-0123456789" }
  const quiet = console.error
  console.error = () => {}
  try {
    forgetModelStatus()
    assert.equal(await modelServiceReach({}), null, "a Worker given no service has nothing to report")
    assert.deepEqual(await modelServiceReach(env), { reachable: false })
    up = true
    assert.equal(await readyVersion(env, "clip-b32"), null, "search keeps the cached failure for a while")
    assert.deepEqual(await modelServiceReach(env), { reachable: true })
    assert.equal(await readyVersion(env, "clip-b32"), "clip-test-1")
  } finally {
    console.error = quiet
    server.close()
    forgetModelStatus()
  }
})
