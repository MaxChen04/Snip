import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { mcpApiHandler, SIGNED_IN_WITHHELD } from "../worker/mcp"
import { app } from "../worker/app"
import * as db from "../worker/db"
import type { Animation, Page, PageUpload, Reference } from "../shared/types"
import { exportPlan } from "../src/lib/export-reference"
import { signedInPagesLine } from "../src/settings/format"

// Pages captured with the agent's saved sign-in (STORAGE_STATE) can show the owner's account. They are marked at capture
// (and, for older captures, by a backfill), kept from agents over MCP and from the .zip export unless the owner allows it per
// website, and an agent still cannot start a signed-in capture.

const dir = new URL("../migrations/", import.meta.url)
async function migrate(DB: D1Database, pick: (file: string) => boolean) {
  for (const migration of (await readdir(dir)).filter((f) => f.endsWith(".sql") && pick(f)).sort()) {
    const sql = await readFile(new URL(migration, dir), "utf8")
    const statements = sql.replace(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean)
    await DB.batch(statements.map((statement) => DB.prepare(statement)))
  }
}
const BACKFILL = "0030_signed_in_pages.sql"

const page = (ord: number, extra: Partial<PageUpload> = {}): PageUpload => ({
  url: `https://acme.test/${ord}`, path: `/${ord}`, title: `Inbox ${ord}`, ord,
  desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null, mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
  snapshotKey: null, stylesKey: null, tokens: null,
  animations: [{ kind: "scroll", label: "Scroll", selector: null, viewport: "desktop", gifKey: "x.webm", width: 10, height: 10 }],
  text: { body: `Welcome back sam@example.com inbox ${ord}`, headings: [], siteName: null },
  ...extra,
})

async function capture(DB: D1Database, url: string, signedIn: boolean) {
  const ref = await db.createReference(DB, { url, mode: "single", options: signedIn ? { signedIn: true } : null })
  const job = (await db.claimJob(DB))!
  const pageId = (await db.addPage(DB, ref.id, job.lease, page(0, { url, path: "/" })))!
  await db.completeJob(DB, ref.id, job.lease, { title: "Inbox", description: null, favicon: null, coverKey: null, tokens: null })
  return { refId: ref.id, pageId }
}

function harness(DB: D1Database, FILES: R2Bucket) {
  const env = { DB, FILES, SESSION_SECRET: "test", DEV_LOGIN: "max" } as unknown as Env
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  async function call(name: string, args: Record<string, unknown>) {
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
    const response = await mcpApiHandler.fetch(request, env, { waitUntil() {}, props: { ownerId: "max" } } as unknown as ExecutionContext)
    const body = await response.text()
    const line = body.split("\n").find((l) => l.startsWith("data: "))
    const result = JSON.parse(line ? line.slice(6) : body).result as { isError?: boolean; structuredContent?: Record<string, any>; content: { type: string; text?: string }[] }
    return { error: result.isError ? result.content.map((c) => c.text).join(" ") : null, data: result.structuredContent ?? {} }
  }
  const http = (path: string, init?: RequestInit) => app.request(`http://localhost${path}`, init, env, ctx)
  return { call, http }
}

test("older signed-in pages and recordings are marked by a backfill that can run again", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"] }))
  try {
    const DB = (await mf.getD1Database("DB")) as unknown as D1Database
    await migrate(DB, (f) => f < BACKFILL)
    // Captured before the mark existed: one with the saved sign-in, one without, one with options that aren't JSON.
    const row = async (id: string, options: string | null) => {
      await DB.prepare(`INSERT INTO refs (id, url, domain, mode, status, capture_options, created_at, updated_at) VALUES (?, ?, ?, 'single', 'ready', ?, '', '')`).bind(id, `https://${id}.test/`, `${id}.test`, options).run()
      await DB.prepare(`INSERT INTO pages (id, reference_id, url, path, created_at) VALUES (?, ?, ?, '/', '')`).bind(`p-${id}`, id, `https://${id}.test/`).run()
      await DB.prepare(`INSERT INTO animations (id, reference_id, page_id, kind, viewport, gif_key, width, height, created_at) VALUES (?, ?, ?, 'scroll', 'desktop', 'x', 1, 1, '')`).bind(`a-${id}`, id, `p-${id}`).run()
    }
    await row("signed", '{"signedIn":true}')
    await row("plain", '{"colorScheme":"dark"}')
    await row("odd", "not json")
    await row("none", null)
    const signed = { refId: "signed" }
    const plain = { refId: "plain" }
    await migrate(DB, (f) => f === BACKFILL)
    const marks = async () => (await DB.prepare("SELECT reference_id AS r, signed_in AS s FROM pages UNION ALL SELECT reference_id, signed_in FROM animations ORDER BY 1, 2").all<{ r: string; s: number }>()).results
    const first = await marks()
    assert.deepEqual(first.filter((m) => m.r === signed.refId).map((m) => m.s), [1, 1], "the signed-in website's page and recording")
    assert.deepEqual(first.filter((m) => m.r !== signed.refId).map((m) => m.s), [0, 0, 0, 0, 0, 0], "every other one, broken options included")
    void plain
    // Running the backfill statements again changes nothing.
    const sql = (await readFile(new URL(BACKFILL, dir), "utf8")).replace(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter((s) => s.startsWith("UPDATE"))
    assert.equal(sql.length, 2)
    for (const statement of sql) await DB.prepare(statement).run()
    assert.deepEqual(await marks(), first)
  } finally {
    await mf.dispose()
  }
})

test("signed-in captures are marked, withheld from MCP and the export until the owner allows them, and MCP can't start one", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  try {
    const DB = (await mf.getD1Database("DB")) as unknown as D1Database
    const FILES = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
    await migrate(DB, () => true)
    const { call, http } = harness(DB, FILES)
    const signed = await capture(DB, "https://mail.acme.test/", true)
    const plain = await capture(DB, "https://acme.test/", false)

    // Marked at capture, page and recording alike; the app shows it.
    const detail = (await (await http(`/api/references/${signed.refId}`)).json()) as { reference: Reference; pages: Page[]; animations: Animation[] }
    assert.deepEqual([detail.pages[0]!.signedIn, detail.animations[0]!.signedIn, detail.reference.shareSignedIn], [true, true, false])
    const other = (await (await http(`/api/references/${plain.refId}`)).json()) as { pages: Page[]; animations: Animation[] }
    assert.deepEqual([other.pages[0]!.signedIn, other.animations[0]!.signedIn], [false, false])
    const status = (await (await http("/api/cloud-status")).json()) as { signedInPages: number }
    assert.equal(status.signedInPages, 1, "the enable-cloud sheet can say how many")
    assert.equal(signedInPagesLine(12), "12 pages were captured while signed in. They move to your cloud library and stay hidden from agents.")
    assert.equal(signedInPagesLine(1), "1 page was captured while signed in. It moves to your cloud library and stays hidden from agents.")

    // Every MCP read keeps it out: by id it says why, in lists and searches it is absent. The plain website reads as before.
    const animationId = detail.animations[0]!.id
    const byId: [string, Record<string, unknown>][] = [
      ["get_reference", { id: signed.refId }],
      ["get_reference", { id: signed.refId, part: "overview" }],
      ["get_reference", { id: signed.refId, part: "pages" }],
      ["get_page", { page_id: signed.pageId }],
      ["get_page_styles", { page_id: signed.pageId }],
      ["get_animation", { animation_id: animationId }],
      ["get_motion_profile", { reference_id: signed.refId }],
      ["resolve_selection", { reference_id: signed.refId, capture_run: 1, pages: [{ page_id: signed.pageId, path: "/" }] }],
    ]
    const withheldNow = async () => {
      for (const [name, args] of byId) assert.equal((await call(name, args)).error, SIGNED_IN_WITHHELD, `${name} ${JSON.stringify(args)}`)
      const listed = JSON.stringify([
        await call("search_references", {}),
        await call("search_references", { query: "inbox" }),
        await call("search_pages", {}),
        await call("search_pages", { query: "inbox sam" }),
        await call("search_animations", {}),
      ])
      assert.ok(!listed.includes(signed.refId) && !listed.includes(signed.pageId) && !listed.includes(animationId), "absent from every list")
      assert.ok(listed.includes(plain.refId) && listed.includes(plain.pageId), "the plain website is still listed")
      const existing = await call("add_reference", { url: "https://mail.acme.test/" })
      assert.deepEqual([existing.data.alreadySaved, existing.data.withheld, existing.data.title, existing.data.coverUrl], [true, SIGNED_IN_WITHHELD, undefined, undefined])
    }
    await withheldNow()
    assert.equal((await call("get_page", { page_id: plain.pageId })).error, null)

    // The export leaves the signed-in page and recording out, and says so.
    const plan = exportPlan(detail.reference, detail.pages, detail.animations)
    assert.deepEqual([plan.files.length, plan.withheld], [0, { pages: 1, animations: 1 }])
    assert.equal(plan.metadata.pages.length, 0)
    assert.equal((plan.metadata.reference as { title?: string }).title, undefined, "nor its title")

    // The owner allows it for this website: agents and the export read it. Withdrawing it hides it again at once.
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ shareSignedIn: "yes" }), headers: { "content-type": "application/json" } })).status, 400)
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ shareSignedIn: true }), headers: { "content-type": "application/json" } })).status, 200)
    for (const [name, args] of byId) assert.notEqual((await call(name, args)).error, SIGNED_IN_WITHHELD, name)
    assert.ok(JSON.stringify(await call("search_pages", {})).includes(signed.pageId))
    const allowed = (await (await http(`/api/references/${signed.refId}`)).json()) as { reference: Reference; pages: Page[]; animations: Animation[] }
    assert.equal(allowed.reference.shareSignedIn, true)
    assert.deepEqual(exportPlan(allowed.reference, allowed.pages, allowed.animations).withheld, { pages: 0, animations: 0 })
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ shareSignedIn: false }), headers: { "content-type": "application/json" } })).status, 200)
    await withheldNow()
    // Notes still save through the same route.
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ notes: "mine" }), headers: { "content-type": "application/json" } })).status, 200)

    // An agent can't ask for a signed-in capture, however it phrases it.
    let queuedByAgent = 0
    for (const args of [{ signedIn: true }, { signed_in: true }, { options: { signedIn: true } }]) {
      const res = await call("add_reference", { url: `https://new-${Object.keys(args)[0]}.test/`, allow_duplicate: true, ...args })
      const id = (res.data.id ?? res.data.referenceId) as string | undefined
      if (!id) continue
      queuedByAgent++
      const ref = (await db.getReferenceRecord(DB, id))!
      assert.ok(!ref.options?.signedIn, JSON.stringify(args))
    }
    assert.equal(queuedByAgent, 3, "the extra arguments are ignored, not refused, and each capture is queued without the sign-in")
    const queued = await DB.prepare("SELECT count(*) AS n FROM refs WHERE (CASE WHEN json_valid(capture_options) THEN json_extract(capture_options, '$.signedIn') END) = 1").first<{ n: number }>()
    assert.equal(queued!.n, 1, "the only signed-in website is the owner's")
  } finally {
    await mf.dispose()
  }
})
