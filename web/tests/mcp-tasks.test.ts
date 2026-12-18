import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { mcpApiHandler } from "../worker/mcp"
import * as db from "../worker/db"
import { STOPPED_EMPTY, diagnoseCaptureError } from "../shared/capture-errors"
import type { PageUpload } from "../shared/types"

const V = "2026-07-28"
const refOf = (taskId: string) => taskId.split(".")[0]!
const TASKS = "io.modelcontextprotocol/tasks"

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const DB = (await mf.getD1Database("DB")) as unknown as D1Database
  const FILES = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
  const dir = new URL("../migrations/", import.meta.url)
  for (const migration of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(migration, dir), "utf8")
    const statements = sql.replace(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean)
    await DB.batch(statements.map((statement) => DB.prepare(statement)))
  }
  const env = { DB, FILES, SESSION_SECRET: "test-secret" } as unknown as Env

  /** A 2026-07-28 request, optionally declaring the Tasks extension. */
  async function rpc(method: string, params: Record<string, unknown>, { tasks = true, name }: { tasks?: boolean; name?: string } = {}) {
    const headers: Record<string, string> = {
      host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": V, "mcp-method": method,
    }
    if (name) headers["mcp-name"] = name
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": V,
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
      "io.modelcontextprotocol/clientCapabilities": tasks ? { extensions: { [TASKS]: {} } } : {},
    }
    const request = new Request("http://localhost/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } }) })
    const response = await mcpApiHandler.fetch(request, env, { waitUntil() {}, props: { ownerId: "max" } } as unknown as ExecutionContext)
    const body = await response.text()
    const line = body.split("\n").find((l) => l.startsWith("data: "))
    return JSON.parse(line ? line.slice(6) : body) as { result?: Record<string, any>; error?: { code: number; message: string; data?: any } }
  }
  const call = (name: string, args: Record<string, unknown>, opts?: { tasks?: boolean }) => rpc("tools/call", { name, arguments: args }, { ...opts, name })
  const task = (method: string, taskId: string, opts?: { tasks?: boolean }) => rpc(method, { taskId }, { ...opts, name: taskId })

  /** Claim the job and save one page with a stored thumbnail, leaving the capture running. */
  async function onePage(id: string) {
    const job = (await db.claimJob(DB))!
    assert.equal(job.id, id)
    const key = `refs/${id}/${job.attempt}/p0/desktop-thumb.jpg`
    await FILES.put(key, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { httpMetadata: { contentType: "image/jpeg" } })
    const page: PageUpload = {
      url: "https://example.com/", path: "/", title: "Home", ord: 0,
      desktopKey: key, desktopThumbKey: key, desktopWidth: 100, desktopHeight: 100,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
      snapshotKey: null, stylesKey: null, tokens: null, animations: [],
    }
    assert.ok(await db.addPage(DB, id, job.lease, page))
    return { job, key }
  }
  /** Capture one page and finish the job. */
  async function finish(id: string) {
    const { job, key } = await onePage(id)
    assert.ok(await db.completeJob(DB, id, job.lease, { title: "Example", description: null, favicon: null, coverKey: key, tokens: null }))
  }
  return { mf, DB, call, task, rpc, finish, onePage }
}

test("the server advertises the Tasks extension", async () => {
  const { mf, rpc } = await setup()
  try {
    const discover = await rpc("server/discover", {})
    assert.deepEqual(discover.result?.capabilities.extensions[TASKS], {})
  } finally {
    await mf.dispose()
  }
})

test("add_reference becomes a task that completes with thumbnails and a gallery link", async () => {
  const { mf, DB, call, task, finish } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const created = (await call("add_reference", { url: "https://example.com", mode: "crawl" })).result!
    assert.equal(created.resultType, "task")
    assert.equal(created.status, "working")
    assert.equal(created.ttlMs, null)
    assert.ok(created.pollIntervalMs > 0)
    assert.equal(created.statusMessage.match(/Waiting for the capture agent/g)?.length, 1)
    const id = refOf(created.taskId)
    assert.equal(created.taskId, `${id}.1`)

    const working = (await task("tasks/get", created.taskId)).result!
    assert.equal(working.status, "working")
    assert.equal(working.result, undefined)

    await finish(id)
    const done = (await task("tasks/get", created.taskId)).result!
    assert.equal(done.status, "completed")
    assert.equal(done.result.isError, undefined)
    assert.equal(done.result.structuredContent.galleryUrl, `http://localhost/r/${id}`)
    assert.equal(done.result.structuredContent.pageCount, 1)
    const images = done.result.content.filter((c: { type: string }) => c.type === "image")
    assert.equal(images.length, 1)
    assert.equal(images[0].mimeType, "image/jpeg")
  } finally {
    await mf.dispose()
  }
})

test("no task is returned when the client did not declare Tasks or no capture agent is online", async () => {
  const { mf, DB, call, task } = await setup()
  try {
    // Nobody has run the capture agent: answer now so the agent can tell the user.
    const offline = (await call("add_reference", { url: "https://offline.example" })).result!
    assert.notEqual(offline.resultType, "task")
    assert.match(offline.structuredContent.capture.advice, /npm run capture/)
    assert.match(offline.structuredContent.next, /wait_for_capture/)

    await db.touchPresence(DB, "idle", null)
    const plain = (await call("add_reference", { url: "https://plain.example" }, { tasks: false })).result!
    assert.equal(plain.resultType, "complete")
    assert.ok(plain.structuredContent.id)

    const refused = await task("tasks/get", plain.structuredContent.id, { tasks: false })
    assert.equal(refused.error?.code, -32021)
    assert.deepEqual(refused.error?.data.requiredCapabilities.extensions[TASKS], {})
  } finally {
    await mf.dispose()
  }
})

test("tasks/get on an unknown id is invalid params, and tasks/cancel stops the capture", async () => {
  const { mf, DB, call, task } = await setup()
  try {
    assert.equal((await task("tasks/get", "missing")).error?.code, -32602)
    assert.equal((await task("tasks/get", "0123456789abcdef.1")).error?.code, -32602)
    await db.touchPresence(DB, "idle", null)
    const created = (await call("add_reference", { url: "https://example.com" })).result!
    const cancelled = (await task("tasks/cancel", created.taskId)).result!
    assert.equal(cancelled.taskId, created.taskId)
    assert.equal(cancelled.status, "cancelled")
    const ref = await db.getReferenceRecord(DB, refOf(created.taskId))
    assert.equal(ref?.error, STOPPED_EMPTY)
    assert.equal((await task("tasks/get", created.taskId)).result!.status, "cancelled")
    const waited = (await call("wait_for_capture", { reference_id: ref!.id })).result!
    assert.notEqual(waited.isError, true, "a cancellation is not a failure")
    assert.equal(waited.structuredContent.cancelled, true)
    assert.equal(waited.structuredContent.pageCount, 0)
    assert.match((await call("get_capture_status", { reference_id: ref!.id })).result!.structuredContent.advice, /^Cancelled before any page was saved/)
  } finally {
    await mf.dispose()
  }
})

test("tasks/cancel stops a running capture at once, keeps its pages, and every view says cancelled", async () => {
  const { mf, DB, call, task, onePage } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const created = (await call("add_reference", { url: "https://example.com", mode: "crawl", max_pages: 10 })).result!
    const id = refOf(created.taskId)
    const { job } = await onePage(id)

    const cancelled = (await task("tasks/cancel", created.taskId)).result!
    assert.equal(cancelled.taskId, created.taskId)
    assert.equal(cancelled.status, "cancelled")
    assert.match(cancelled.statusMessage, /Cancelled after 1 page, which was kept/)
    assert.equal(await db.getControl(DB, id, job.lease), null, "the agent's lease is revoked, not asked to stop after its page")

    const ref = (await db.getReferenceRecord(DB, id))!
    assert.equal(ref.status, "ready")
    assert.equal(ref.pageCount, 1)
    const got = (await task("tasks/get", created.taskId)).result!
    assert.equal(got.status, "cancelled")
    assert.equal(got.result, undefined)
    const waited = (await call("wait_for_capture", { reference_id: id })).result!.structuredContent
    assert.equal(waited.done, true)
    assert.equal(waited.cancelled, true)
    assert.equal(waited.pageCount, 1)
    assert.match((await call("get_capture_status", { reference_id: id })).result!.structuredContent.advice, /^Cancelled after 1 page/)

    assert.equal((await task("tasks/cancel", created.taskId)).error?.code, -32602, "a cancelled task has ended")
  } finally {
    await mf.dispose()
  }
})

test("a finished capture cannot be cancelled, and a recapture is not marked cancelled by the old run", async () => {
  const { mf, DB, call, task, finish, onePage } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const created = (await call("add_reference", { url: "https://example.com" })).result!
    const id = refOf(created.taskId)
    await onePage(id)
    await task("tasks/cancel", created.taskId)
    await db.requeueReference(DB, id)
    await finish(id)
    assert.equal((await task("tasks/get", `${id}.2`)).result!.status, "completed", "the new run finished on its own")
    assert.equal((await task("tasks/cancel", `${id}.2`)).error?.code, -32602)
    assert.equal((await db.getReferenceRecord(DB, id))!.cancelled, false)
  } finally {
    await mf.dispose()
  }
})

test("a failed capture completes its task with a tool error, not a failed task", async () => {
  const { mf, DB, call, task } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const created = (await call("add_reference", { url: "https://example.com" })).result!
    const job = (await db.claimJob(DB))!
    await db.failJob(DB, refOf(created.taskId), job.lease, "Navigation timeout")
    const done = (await task("tasks/get", created.taskId)).result!
    assert.equal(done.status, "completed")
    assert.equal(done.result.isError, true)
    assert.ok(done.result.content[0].text.includes(diagnoseCaptureError("Navigation timeout").summary))
    assert.equal(done.result.structuredContent.error, "Navigation timeout")
  } finally {
    await mf.dispose()
  }
})

test("a failed capture tells the caller, in plain language, what went wrong and what to do; the raw error is only a field", async () => {
  const { mf, DB, call, task } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const created = (await call("add_reference", { url: "https://nope.example" })).result!
    const id = refOf(created.taskId)
    const job = (await db.claimJob(DB))!
    const raw = "page.goto: net::ERR_NAME_NOT_RESOLVED at https://nope.example/"
    await db.failJob(DB, id, job.lease, raw)
    const expected = diagnoseCaptureError(raw)!
    for (const result of [(await task("tasks/get", created.taskId)).result!.result, (await call("wait_for_capture", { reference_id: id })).result!]) {
      assert.equal(result.isError, true)
      assert.ok(!result.content[0].text.includes("ERR_NAME_NOT_RESOLVED"), "the text an agent relays has no raw error")
      assert.ok(result.content[0].text.includes(expected.summary) && result.content[0].text.includes(expected.fix))
      assert.equal(result.structuredContent.error, raw)
      assert.deepEqual(result.structuredContent.diagnosis, expected)
    }
    const status = (await call("get_capture_status", { reference_id: id })).result!.structuredContent
    assert.deepEqual(status.diagnosis, expected)
    assert.equal(status.error, raw)
    const pdf = (await call("add_reference", { url: "https://example.org/report.pdf" })).result!
    const next = (await db.claimJob(DB))!
    await db.failJob(DB, next.id, next.lease, "This address opens a PDF file, not a web page")
    const result = (await task("tasks/get", pdf.taskId)).result!.result
    assert.equal(result.structuredContent.diagnosis.retry, false)
    assert.doesNotMatch(result.content[0].text, /retry/i)
  } finally {
    await mf.dispose()
  }
})

test("an expired certificate or an HTTP 429 reaches an agent as plain words in every message it relays, never as the raw error", async () => {
  const { mf, DB, call, task } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    for (const [url, raw] of [
      ["https://info.cern.ch/", "page.goto: net::ERR_CERT_DATE_INVALID at https://info.cern.ch/"],
      ["https://www.gnu.org/", "The site returned HTTP 429 for the requested page."],
    ]) {
      const created = (await call("add_reference", { url })).result!
      const id = refOf(created.taskId)
      const job = (await db.claimJob(DB))!
      await db.failJob(DB, id, job.lease, raw)
      const { summary, fix } = diagnoseCaptureError(raw)
      const status = (await call("get_capture_status", { reference_id: id })).result!.structuredContent
      const got = (await task("tasks/get", created.taskId)).result!
      const said = [
        got.result.content[0].text,
        (await call("wait_for_capture", { reference_id: id })).result!.content[0].text,
        status.advice,
        got.statusMessage,
      ]
      assert.ok(typeof got.statusMessage === "string" && got.statusMessage.length > 0)
      for (const text of said) {
        assert.ok(!text.includes(raw) && !/net::|ERR_|page\.goto|returned HTTP/.test(text), text)
      }
      assert.ok(said[0].includes(summary) && said[0].includes(fix), said[0])
      assert.ok(status.advice.includes(summary) && status.advice.includes(fix), status.advice)
      assert.equal(status.error, raw, "the raw error stays a field for the agent")
    }
  } finally {
    await mf.dispose()
  }
})

test("wait_for_capture returns the finished capture, or says whether to call again", async () => {
  const { mf, DB, call, finish } = await setup()
  try {
    const queued = (await call("add_reference", { url: "https://example.com" }, { tasks: false })).result!.structuredContent
    // No capture agent: return at once instead of waiting, and say not to call again.
    const offline = (await call("wait_for_capture", { reference_id: queued.id })).result!.structuredContent
    assert.equal(offline.done, false)
    assert.equal(offline.waitAgain, false)

    await db.touchPresence(DB, "idle", null)
    const started = Date.now()
    const pending = (await call("wait_for_capture", { reference_id: queued.id, timeout_seconds: 1 })).result!.structuredContent
    assert.equal(pending.done, false)
    assert.equal(pending.waitAgain, true)
    assert.ok(Date.now() - started < 4000)

    await finish(queued.id)
    const done = (await call("wait_for_capture", { reference_id: queued.id })).result!
    assert.equal(done.structuredContent.done, true)
    assert.equal(JSON.parse(done.content[0].text).done, true)
    assert.equal(done.structuredContent.galleryUrl, `http://localhost/r/${queued.id}`)
    assert.equal(done.content.filter((c: { type: string }) => c.type === "image").length, 1)

    const none = (await call("wait_for_capture", { reference_id: queued.id, max_images: 0 })).result!
    assert.equal(none.content.filter((c: { type: string }) => c.type === "image").length, 0)
  } finally {
    await mf.dispose()
  }
})

test("a Recapture ends the old run's task as cancelled, and cancelling it leaves the new run alone", async () => {
  const { mf, DB, call, task, finish } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const created = (await call("add_reference", { url: "https://example.com" })).result!
    const id = refOf(created.taskId)
    await finish(id)
    await db.requeueReference(DB, id)

    const old = (await task("tasks/get", created.taskId)).result!
    assert.equal(old.status, "cancelled")
    assert.match(old.statusMessage, /recaptured/)
    assert.equal(old.result, undefined)

    assert.equal((await task("tasks/cancel", created.taskId)).error?.code, -32602, "a task that has ended cannot be cancelled")
    const ref = (await db.getReferenceRecord(DB, id))!
    assert.equal(ref.status, "queued")
    assert.equal(ref.captureRun, 2)
    assert.equal(ref.error, null)

    // The new run is reachable as its own task id, and a run that was never issued is not.
    assert.equal((await task("tasks/get", `${id}.2`)).result!.status, "working")
    assert.equal((await task("tasks/get", `${id}.3`)).error?.code, -32602)
  } finally {
    await mf.dispose()
  }
})

test("a capture only the user can move is input_required for tasks/get exactly when wait_for_capture says not to wait", async () => {
  const { mf, DB, call, task, finish } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const created = (await call("add_reference", { url: "https://example.com" })).result!
    const id = refOf(created.taskId)
    const both = async () => ({
      task: (await task("tasks/get", created.taskId)).result!,
      wait: (await call("wait_for_capture", { reference_id: id, timeout_seconds: 1 })).result!.structuredContent,
    })

    // The user pauses it from the app.
    assert.equal(await db.requestPause(DB, id), true)
    const paused = await both()
    assert.equal(paused.task.status, "input_required")
    assert.match(paused.task.statusMessage, /paused/)
    assert.ok(paused.task.pollIntervalMs > 0)
    assert.equal(paused.wait.waitAgain, false)

    assert.equal(await db.resumeReference(DB, id), true)
    const resumed = await both()
    assert.equal(resumed.task.status, "working")
    assert.equal(resumed.wait.waitAgain, true)

    // The capture agent goes away.
    await DB.prepare("UPDATE worker_presence SET last_seen_at = ?").bind(new Date(Date.now() - 10 * 60_000).toISOString()).run()
    const offline = await both()
    assert.equal(offline.task.status, "input_required")
    assert.match(offline.task.statusMessage, /npm run capture/)
    assert.equal(offline.wait.waitAgain, false)

    // It comes back and finishes: the same task completes, and can no longer be cancelled.
    await db.touchPresence(DB, "idle", null)
    await finish(id)
    const done = await both()
    assert.equal(done.task.status, "completed")
    assert.equal(done.wait.done, true)
    const cancel = await task("tasks/cancel", created.taskId)
    assert.equal(cancel.error?.code, -32602)
    assert.equal((await db.getReferenceRecord(DB, id))!.status, "ready")
  } finally {
    await mf.dispose()
  }
})

test("add_reference and create_collection refuse what the API refuses, with the same sentences", async () => {
  const { mf, DB, call } = await setup()
  try {
    const refused = (await call("add_reference", { url: "https://user:pw@example.com" })).result!
    assert.equal(refused.isError, true)
    assert.match(refused.content[0].text, /^A web address cannot contain a username or password\. Pass a full http\(s\) URL/)
    assert.equal((await call("add_reference", { url: "file:///etc/passwd" })).result!.isError, true)
    const tooLong = (await call("add_reference", { url: `https://example.com/${"a".repeat(2030)}` })).result!
    assert.equal(tooLong.isError, true)
    assert.match(tooLong.content[0].text, /^That web address is too long\. Pass a full http\(s\) URL/, "one full stop, not two")

    // The same site URL written another way is the saved one, not a new capture.
    const first = (await call("add_reference", { url: "ando.so" }, { tasks: false })).result!
    const again = (await call("add_reference", { url: "https://www.ando.so/?utm_source=x" }, { tasks: false })).result!
    assert.equal(JSON.parse(again.content[0].text).alreadySaved, true)
    assert.equal(JSON.parse(again.content[0].text).id, JSON.parse(first.content[0].text).id)

    const long = (await call("create_collection", { name: "x".repeat(121) })).result!
    assert.deepEqual([long.isError, long.content[0].text], [true, "name must be at most 120 characters"])
    assert.equal((await call("create_collection", { name: "   " })).result!.isError, true)
    assert.ok(JSON.parse((await call("create_collection", { name: "x".repeat(120) })).result!.content[0].text).id)
    assert.equal((await DB.prepare("SELECT count(*) AS n FROM collections").first<{ n: number }>())!.n, 1)
  } finally {
    await mf.dispose()
  }
})

test("every MCP view of a page carries what the capture agent noticed about it", async () => {
  const { mf, DB, call } = await setup()
  try {
    const ref = await db.createReference(DB, { url: "https://example.com", mode: "crawl", maxPages: 5 })
    const job = (await db.claimJob(DB))!
    const expected: Record<string, string[]> = { "/0": [], "/1": ["blank"], "/2": ["truncated", "blank"] }
    for (const [ord, warnings] of Object.values(expected).map((w, i) => [i, w] as const))
      assert.ok(await db.addPage(DB, ref.id, job.lease, {
        url: `https://example.com/${ord}`, path: `/${ord}`, title: `Page ${ord}`, ord, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
        mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [], warnings: warnings as never,
      } satisfies PageUpload))
    assert.ok(await db.completeJob(DB, ref.id, job.lease, { title: "Example", description: null, favicon: null, coverKey: null, tokens: null }))

    type Listed = { id: string; path: string; warnings?: string[] }
    const seen = (pages: Listed[]) => Object.fromEntries(pages.map((p) => [p.path, p.warnings]))
    const sc = async (name: string, args: Record<string, unknown>) => (await call(name, args)).result!.structuredContent
    assert.deepEqual(seen((await sc("get_reference", { id: ref.id, part: "overview" })).pages), expected, "overview")
    assert.deepEqual(seen((await sc("get_reference", { id: ref.id, part: "pages" })).items), expected, "pages")
    assert.deepEqual(seen((await sc("get_reference", { id: ref.id, part: "full" })).pages), expected, "full")
    assert.deepEqual(seen((await sc("search_pages", {})).items), expected, "search_pages")
    assert.deepEqual(seen((await sc("wait_for_capture", { reference_id: ref.id })).pages), expected, "the finished capture's summary")
    for (const p of (await sc("get_reference", { id: ref.id, part: "pages" })).items as Listed[])
      assert.deepEqual((await sc("get_page", { page_id: p.id, image: "none" })).warnings, expected[p.path], `get_page ${p.path}`)
  } finally {
    await mf.dispose()
  }
})

test("add_reference answers 'is this URL saved?' like search: a page a crawl reached is saved, and a crawl from it is not refused", async () => {
  const { mf, DB, call } = await setup()
  try {
    const ref = await db.createReference(DB, { url: "https://acme.test/", mode: "crawl" })
    const job = (await db.claimJob(DB))!
    const pageId = await db.addPage(DB, ref.id, job.lease, {
      url: "https://acme.test/pricing", path: "/pricing", title: "Pricing", ord: 0, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
      text: { body: "Pricing", headings: [], siteName: null },
    })
    await db.completeJob(DB, ref.id, job.lease, { title: "Acme", description: null, favicon: null, coverKey: null, tokens: null })
    const again = JSON.parse((await call("add_reference", { url: "https://www.acme.test/pricing/" }, { tasks: false })).result!.content[0].text)
    assert.equal(again.alreadySaved, true)
    assert.equal(again.id, ref.id)
    assert.deepEqual(again.savedPage, { id: pageId, path: "/pricing" })
    assert.match(again.advice, /get_page/)
    const crawl = JSON.parse((await call("add_reference", { url: "https://acme.test/pricing", mode: "crawl" }, { tasks: false })).result!.content[0].text)
    assert.equal(crawl.alreadySaved, undefined, "a crawl asks for the linked pages too")
    assert.equal(crawl.id, ref.id, "and runs on the site's one website")
  } finally {
    await mf.dispose()
  }
})

test("a recapture that fails keeps the website's pages, and wait_for_capture says it failed instead of reporting success", async () => {
  const { mf, DB, call, finish } = await setup()
  try {
    const ref = await db.createReference(DB, { url: "https://example.com", mode: "single" })
    await finish(ref.id)
    assert.ok(await db.requeueReference(DB, ref.id))
    const job = (await db.claimJob(DB))!
    assert.ok(await db.failJob(DB, ref.id, job.lease, "net::ERR_NAME_NOT_RESOLVED"))
    const waited = (await call("wait_for_capture", { reference_id: ref.id })).result!
    assert.notEqual(waited.isError, true, "the website still has its pages")
    assert.equal(waited.structuredContent.state, "ready")
    assert.equal(waited.structuredContent.pageCount, 1)
    assert.equal(waited.structuredContent.error, "net::ERR_NAME_NOT_RESOLVED")
    assert.match(waited.structuredContent.message, /did not finish, so the website keeps the pages it had/)
    assert.match((await call("get_capture_status", { reference_id: ref.id })).result!.structuredContent.advice, /^This capture failed/)
  } finally {
    await mf.dispose()
  }
})

test("a page of a website that is still capturing is a working task that starts next; the earlier task still reads how it ended", async () => {
  const { mf, DB, call, task, finish } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const first = (await call("add_reference", { url: "https://example.com" })).result!
    const id = refOf(first.taskId)
    const second = (await call("add_reference", { url: "https://www.example.com/pricing" })).result!
    const third = (await call("add_reference", { url: "https://example.com/about" })).result!
    assert.deepEqual([second.resultType, second.taskId, second.status], ["task", `${id}.2`, "working"], "the page joins the website, as its next run")
    assert.equal(third.taskId, `${id}.3`)
    assert.match(second.statusMessage, /earlier capture of the same website/)
    assert.equal((await task("tasks/get", second.taskId)).result!.status, "working")

    const cancelled = (await task("tasks/cancel", third.taskId)).result!
    assert.equal(cancelled.status, "cancelled")
    assert.equal((await db.getReferenceRecord(DB, id))!.pending?.length, 1)
    assert.equal((await task("tasks/get", third.taskId)).result!.status, "cancelled", "a cancelled waiting page stays cancelled")

    await finish(id)
    const ended = (await task("tasks/get", first.taskId)).result!
    assert.equal(ended.status, "completed", "a later run of the website doesn't turn the finished one into a cancellation")
    assert.equal(ended.result.structuredContent.referenceId, id)
    const next = (await task("tasks/get", second.taskId)).result!
    assert.equal(next.status, "working")
    assert.equal((await db.getReferenceRecord(DB, id))!.runUrl, "https://www.example.com/pricing")
    const text = JSON.parse((await call("add_reference", { url: "https://example.com/team" }, { tasks: false })).result!.content[0].text)
    assert.deepEqual([text.id, text.run, text.capture.state], [id, 4, "waiting"], "never the cancelled page's run number")

    // The page that fails reads as failed, though the website is ready and busy with the next page by then.
    const pricing = (await db.claimJob(DB))!
    assert.ok(await db.failJob(DB, id, pricing.lease, "HTTP 500"))
    const failed = (await task("tasks/get", second.taskId)).result!
    assert.equal(failed.status, "completed")
    assert.match(failed.statusMessage, /without finishing/)
    assert.equal(failed.result.structuredContent.state, "ready")
    assert.equal(failed.result.structuredContent.error, "HTTP 500", "its own error, not the next run's state")

    // Behind a paused capture, a waiting page only the user can move.
    assert.equal(await db.requestPause(DB, id), true)
    const behind = (await call("add_reference", { url: "https://example.com/jobs" })).result!
    assert.equal(behind.status, "input_required")
    assert.match(behind.statusMessage, /resume or stop/)
  } finally {
    await mf.dispose()
  }
})
