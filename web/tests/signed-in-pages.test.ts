import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { mcpApiHandler, SIGNED_IN_WITHHELD } from "../worker/mcp"
import { app } from "../worker/app"
import * as db from "../worker/db"
import type { Animation, Page, PageUpload, Reference } from "../shared/types"
import { exportPlan } from "../src/lib/export-reference"
import { signedInPagesLine } from "../src/cloud-library/format"

// Pages captured with the agent's saved Google account can show the owner's account. They are marked at capture
// (and, for older captures, by a backfill), kept from agents over MCP and from the .zip export unless the owner allows it per
// website, and an agent still cannot start a signed-in capture.

const dir = new URL("../migrations/", import.meta.url)
async function migrate(DB: D1Database, pick: (file: string) => boolean) {
  for (const migration of (await readdir(dir)).filter((f) => f.endsWith(".sql") && pick(f)).sort()) {
    const sql = await readFile(new URL(migration, dir), "utf8")
    const statements = sql.replace(/^--.*$/gm, "").split(/;(?!\s*END\b)/).map((s) => s.trim()).filter(Boolean)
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

async function capture(DB: D1Database, url: string, signedIn: boolean, { title = "Inbox", body }: { title?: string; body?: string } = {}) {
  const ref = await db.createReference(DB, { url, mode: "single", options: signedIn ? { signedIn: true } : null })
  const job = (await db.claimJob(DB))!
  const pageId = (await db.addPage(DB, ref.id, job.lease, page(0, { url, path: "/", ...(body ? { text: { body, headings: [], siteName: null } } : {}) })))!
  await db.completeJob(DB, ref.id, job.lease, { title, description: null, favicon: null, coverKey: null, tokens: null })
  return { refId: ref.id, pageId }
}

const fresh = async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const DB = (await mf.getD1Database("DB")) as unknown as D1Database
  const FILES = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
  await migrate(DB, () => true)
  return { mf, DB, FILES }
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
  /** A Tasks-extension request (tasks/get), from a client that declares the extension. */
  async function task(method: string, taskId: string) {
    const V = "2026-07-28"
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": V,
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
      "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } },
    }
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": V, "mcp-method": method, "mcp-name": taskId },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { taskId, _meta } }),
    })
    const body = await (await mcpApiHandler.fetch(request, env, { waitUntil() {}, props: { ownerId: "max" } } as unknown as ExecutionContext)).text()
    const line = body.split("\n").find((l) => l.startsWith("data: "))
    return JSON.parse(line ? line.slice(6) : body) as { result?: Record<string, any>; error?: { code: number; message: string } }
  }
  return { call, http, task }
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
    await migrate(DB, (f) => f === BACKFILL)
    const marks = async () => (await DB.prepare("SELECT reference_id AS r, signed_in AS s FROM pages UNION ALL SELECT reference_id, signed_in FROM animations ORDER BY 1, 2").all<{ r: string; s: number }>()).results
    const first = await marks()
    assert.deepEqual(first.filter((m) => m.r === "signed").map((m) => m.s), [1, 1], "the signed-in website's page and recording")
    assert.deepEqual(first.filter((m) => m.r !== "signed").map((m) => m.s), [0, 0, 0, 0, 0, 0], "every other one, broken options included")
    // Running the backfill statements again changes nothing.
    const sql = (await readFile(new URL(BACKFILL, dir), "utf8")).replace(/^--.*$/gm, "").split(/;(?!\s*END\b)/).map((s) => s.trim()).filter((s) => s.startsWith("UPDATE"))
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
    const named = exportPlan({ ...detail.reference, siteName: "Sam's Mail", name: "Sam's Mail", tokens: { colors: [{ value: "#123456", count: 1 }] } as unknown as Reference["tokens"] }, detail.pages, detail.animations)
    assert.equal(named.name, "snip-mail-acme-test.zip", "named by its domain, not its title")
    const kept = named.metadata.reference as { siteName?: string; name?: string; tokens?: unknown; domain: string }
    assert.deepEqual([kept.siteName, kept.name, kept.tokens, kept.domain], [undefined, undefined, undefined, "mail.acme.test"])

    // The owner allows it for this website: agents and the export read it. Withdrawing it hides it again at once.
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ shareSignedIn: "yes" }), headers: { "content-type": "application/json" } })).status, 400)
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ shareSignedIn: true }), headers: { "content-type": "application/json" } })).status, 200)
    for (const [name, args] of byId) {
      const res = await call(name, args)
      assert.equal(res.error, null, name)
      assert.ok(JSON.stringify(res.data).includes(name === "get_page_styles" ? signed.pageId : signed.refId), name)
    }
    assert.equal(((await (await http("/api/cloud-status")).json()) as { signedInPages: number }).signedInPages, 0, "an allowed website's pages are not counted")
    assert.ok(JSON.stringify(await call("search_pages", {})).includes(signed.pageId))
    const allowed = (await (await http(`/api/references/${signed.refId}`)).json()) as { reference: Reference; pages: Page[]; animations: Animation[] }
    assert.equal(allowed.reference.shareSignedIn, true)
    assert.deepEqual(exportPlan(allowed.reference, allowed.pages, allowed.animations).withheld, { pages: 0, animations: 0 })
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ shareSignedIn: false }), headers: { "content-type": "application/json" } })).status, 200)
    await withheldNow()
    // Notes still save through the same route, alongside the permission when both are sent; a body that isn't an object is refused.
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ notes: "mine" }), headers: { "content-type": "application/json" } })).status, 200)
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: JSON.stringify({ notes: "both", shareSignedIn: true }), headers: { "content-type": "application/json" } })).status, 200)
    const both = (await db.getReferenceRecord(DB, signed.refId))!
    assert.deepEqual([both.notes, both.shareSignedIn], ["both", true])
    assert.equal((await http(`/api/references/${signed.refId}`, { method: "PATCH", body: "null", headers: { "content-type": "application/json" } })).status, 400)
    await db.setShareSignedIn(DB, signed.refId, false)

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

test("MCP lists page past a withheld website without a short page or a cursor that names it", async () => {
  const { mf, DB, FILES } = await fresh()
  try {
    const { call } = harness(DB, FILES)
    const alpha = await capture(DB, "https://alpha.test/", false, { title: "Alpha" })
    const bravo = await capture(DB, "https://bravo.test/", true, { title: "Bravo" })
    const charlie = await capture(DB, "https://charlie.test/", false, { title: "Charlie" })
    const decode = (c: string) => new TextDecoder().decode(Uint8Array.from(atob(c), (ch) => ch.charCodeAt(0)))
    /** Every page of a listing, each page's item count and the decoded cursors that led to the next. */
    async function walk(name: string, args: Record<string, unknown>) {
      const sizes: number[] = []
      const cursors: string[] = []
      const ids: string[] = []
      let cursor: string | undefined
      do {
        const { error, data } = await call(name, { ...args, ...(cursor ? { cursor } : {}) })
        assert.equal(error, null)
        sizes.push(data.items.length)
        ids.push(...data.items.map((i: { id: string }) => i.id))
        cursor = data.nextCursor ?? undefined
        if (cursor) cursors.push(cursor)
      } while (cursor && sizes.length < 10)
      return { sizes, ids, cursors, text: cursors.map(decode).join(" ") }
    }
    for (const limit of [1, 2]) {
      const byName = await walk("search_references", { sort: "name", limit })
      assert.deepEqual(byName.ids, [alpha.refId, charlie.refId], `limit ${limit}`)
      assert.deepEqual(byName.sizes, limit === 1 ? [1, 1] : [2], `limit ${limit}: no short or empty page`)
      assert.ok(!byName.text.includes(bravo.refId) && !byName.text.toLowerCase().includes("bravo"), `limit ${limit}: ${byName.text}`)
    }
    const ranked = await walk("search_references", { query: "inbox", limit: 1 })
    assert.deepEqual([ranked.sizes, [...ranked.ids].sort()], [[1, 1], [alpha.refId, charlie.refId].sort()], "ranked search pages past it too")
    const pages = await walk("search_pages", { limit: 1 })
    assert.deepEqual([pages.sizes, pages.ids], [[1, 1], [charlie.pageId, alpha.pageId]])
    assert.ok(!pages.text.includes(bravo.pageId), pages.text)
    const rankedPages = await walk("search_pages", { query: "inbox", limit: 1 })
    assert.deepEqual([rankedPages.sizes, [...rankedPages.ids].sort()], [[1, 1], [alpha.pageId, charlie.pageId].sort()])
    const motion = await walk("search_animations", { limit: 1 })
    assert.deepEqual(motion.sizes, [1, 1])
    const bravoMotion = (await DB.prepare("SELECT id FROM animations WHERE reference_id = ?").bind(bravo.refId).first<{ id: string }>())!.id
    assert.ok(!motion.ids.includes(bravoMotion) && !motion.text.includes(bravoMotion), motion.text)
    // The app's own lists still show it.
    assert.equal((await db.listReferences(DB, { sort: "name" })).items.length, 3)
  } finally {
    await mf.dispose()
  }
})

test("a signed-in capture's progress and error never reach MCP", async () => {
  const { mf, DB, FILES } = await fresh()
  try {
    const { call, task } = harness(DB, FILES)
    const ref = await db.createReference(DB, { url: "https://mail.acme.test/", mode: "crawl", maxPages: 3, options: { signedIn: true } })
    const job = (await db.claimJob(DB))!
    await db.touchPresence(DB, "busy", ref.id)
    assert.ok(await db.setProgress(DB, ref.id, job.lease, "Capturing 2/3: /u/sam/billing"))
    const status = await call("get_capture_status", { reference_id: ref.id })
    assert.equal(status.data.progress, "Capturing page 2 of 3")
    const waited = await call("wait_for_capture", { reference_id: ref.id, timeout_seconds: 1 })
    assert.deepEqual([waited.data.done, waited.data.progress], [false, "Capturing page 2 of 3"])
    const got = (await task("tasks/get", `${ref.id}.1`)).result!
    assert.equal(got.status, "working")
    assert.match(got.statusMessage, /^Capturing page 2 of 3\. /)
    assert.ok(![status, waited, got].some((r) => JSON.stringify(r).includes("/u/sam")), "no crawl path anywhere")

    // A plain capture still reports its path.
    await db.setShareSignedIn(DB, ref.id, true)
    assert.equal((await call("get_capture_status", { reference_id: ref.id })).data.progress, "Capturing 2/3: /u/sam/billing")
    await db.setShareSignedIn(DB, ref.id, false)

    assert.ok(await db.failJob(DB, ref.id, job.lease, "Timed out loading https://mail.acme.test/u/sam/billing"))
    const failed = await call("wait_for_capture", { reference_id: ref.id, timeout_seconds: 1 })
    assert.equal(failed.data.state, "failed")
    assert.ok(failed.error?.startsWith("Capture of https://mail.acme.test/ did not finish."), failed.error ?? "")
    assert.equal(failed.data.error, null)
    const failedStatus = await call("get_capture_status", { reference_id: ref.id })
    assert.match(failedStatus.data.advice, /^Capture failed\. /)
    const failedTask = (await task("tasks/get", `${ref.id}.1`)).result!
    assert.ok(![failed, failedStatus, failedTask].some((r) => JSON.stringify(r).includes("/u/sam")), "no error text anywhere")
  } finally {
    await mf.dispose()
  }
})

test("search never corrects a word to one found only on a withheld website", async () => {
  const { mf, DB, FILES } = await fresh()
  try {
    const { call } = harness(DB, FILES)
    await capture(DB, "https://acme.test/", false, { title: "Acme", body: "Pricing plans for teams" })
    const signed = await capture(DB, "https://mail.acme.test/", true, { title: "Mail", body: "Your marmalade order shipped" })
    for (const name of ["search_pages", "search_references"]) assert.equal((await call(name, { query: "marmelade" })).data.corrected, undefined, name)
    await db.setShareSignedIn(DB, signed.refId, true)
    for (const name of ["search_pages", "search_references"]) assert.deepEqual((await call(name, { query: "marmelade" })).data.corrected, { marmelade: "marmalade" }, `${name} once allowed`)
  } finally {
    await mf.dispose()
  }
})
