import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { TasksClientExtension } from "@modelcontextprotocol/client/ext/tasks"
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport as LegacyTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { mcpApiHandler } from "../worker/mcp"
import * as db from "../worker/db"

// Snip's MCP server driven by the real client SDKs, over its real HTTP handler: the Tasks client of the official
// TypeScript SDK (TasksClientExtension, protocol 2026-07-28), the same SDK without Tasks, and the v1 SDK on the
// initialize handshake that Codex, Cursor and older clients speak.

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
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    request.headers.set("host", "localhost")
    return mcpApiHandler.fetch(request, env, { waitUntil() {}, props: { ownerId: "max" } } as unknown as ExecutionContext)
  }
  const url = new URL("http://localhost/mcp")
  const clients: { close(): Promise<void> }[] = []

  async function tasksClient() {
    const tasks = new TasksClientExtension()
    const client = new Client({ name: "tasks-client", version: "0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } }, extensions: [tasks] })
    await client.connect(new StreamableHTTPClientTransport(url, { fetch }))
    clients.push(client)
    return tasks
  }
  async function modernClient() {
    const client = new Client({ name: "modern-client", version: "0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } })
    await client.connect(new StreamableHTTPClientTransport(url, { fetch }))
    clients.push(client)
    return client
  }
  async function legacyClient() {
    const client = new LegacyClient({ name: "legacy-client", version: "0" })
    await client.connect(new LegacyTransport(url, { fetch }))
    clients.push(client)
    return client
  }
  async function finish(id: string, beforeComplete?: () => Promise<void>) {
    const job = (await db.claimJob(DB))!
    assert.equal(job.id, id)
    const key = `refs/${id}/${job.attempt}/p0/desktop-thumb.jpg`
    await FILES.put(key, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { httpMetadata: { contentType: "image/jpeg" } })
    assert.ok(await db.addPage(DB, id, job.lease, {
      url: "https://example.com/", path: "/", title: "Home", ord: 0,
      desktopKey: key, desktopThumbKey: key, desktopWidth: 100, desktopHeight: 100,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
      snapshotKey: null, stylesKey: null, tokens: null, animations: [],
    }))
    await beforeComplete?.()
    assert.ok(await db.completeJob(DB, id, job.lease, { title: "Example", description: null, favicon: null, coverKey: key, tokens: null }))
  }
  const queued = async () => {
    const rows = (await DB.prepare("SELECT id, capture_run, pending_json FROM refs").all<{ id: string; capture_run: number; pending_json: string | null }>()).results
    return rows.map((r) => ({ id: r.id, run: r.capture_run, waiting: JSON.parse(r.pending_json ?? "[]").length }))
  }
  const dispose = async () => {
    for (const c of clients) await c.close()
    await mf.dispose()
  }
  return { DB, tasksClient, modernClient, legacyClient, finish, queued, dispose }
}

test("a Tasks client gets add_reference as a task it can follow to the finished capture, and asking again returns that task", async () => {
  const { DB, tasksClient, finish, queued, dispose } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const tasks = await tasksClient()
    const created = await tasks.callTool({ name: "add_reference", arguments: { url: "https://example.com" } })
    assert.equal(created.kind, "task")
    const taskId = created.kind === "task" ? created.task.taskId : ""
    assert.equal(created.kind === "task" && created.task.status, "working")

    // The caller lost the answer and asks again: the same job, not a second one.
    const again = await tasks.callTool({ name: "add_reference", arguments: { url: "https://example.com/" } })
    assert.equal(again.kind, "task")
    assert.equal(again.kind === "task" && again.task.taskId, taskId)
    assert.deepEqual(await queued(), [{ id: taskId.split(".")[0], run: 1, waiting: 0 }])

    // A capture only the user can move is input_required, which the client reads with no question for it to answer.
    const id = taskId.split(".")[0]!
    assert.equal(await db.requestPause(DB, id), true)
    const paused = await tasks.get(taskId)
    assert.equal(paused.status, "input_required")
    assert.deepEqual(paused.status === "input_required" && paused.inputRequests, {})
    const retry = async () => {
      const answer = await tasks.callTool({ name: "add_reference", arguments: { url: "https://example.com" } })
      assert.equal(answer.kind === "task" && answer.task.taskId, taskId)
    }
    await retry()
    assert.equal(await db.resumeReference(DB, id), true)

    await finish(id, retry)
    const done = await tasks.waitFor(taskId)
    assert.equal(done.status, "completed")
    const result = done.status === "completed" ? (done.result as { structuredContent: { galleryUrl: string; pageCount: number } }) : null
    assert.equal(result?.structuredContent.galleryUrl, `http://localhost/r/${id}`)
    assert.equal(result?.structuredContent.pageCount, 1)
  } finally {
    await dispose()
  }
})

test("concurrent retries share a waiting run without taking over a different capture", async () => {
  const { DB, tasksClient, queued, dispose } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const tasks = await tasksClient()
    const save = async (url: string, extra = {}) => {
      const answer = await tasks.callTool({ name: "add_reference", arguments: { url, ...extra } })
      assert.equal(answer.kind, "task")
      return answer.task.taskId
    }
    const home = "https://example.com/"
    const first = await save(home)
    const crawl = await save(home, { mode: "crawl", allow_duplicate: true })
    assert.notEqual(first, crawl)
    assert.equal(await save(home), first)
    const pages = await Promise.all([save(`${home}pricing`), save(`${home}pricing`)])
    assert.equal(pages[0], pages[1])
    assert.equal((await queued())[0]!.waiting, 2)
  } finally {
    await dispose()
  }
})

test("a page waiting behind a paused capture of its website is a task the Tasks client can read", async () => {
  const { DB, tasksClient, dispose } = await setup()
  try {
    await db.touchPresence(DB, "idle", null)
    const tasks = await tasksClient()
    const first = await tasks.callTool({ name: "add_reference", arguments: { url: "https://example.com" } })
    const id = first.kind === "task" ? first.task.taskId.split(".")[0]! : ""
    assert.equal(await db.requestPause(DB, id), true)
    const behind = await tasks.callTool({ name: "add_reference", arguments: { url: "https://example.com/pricing" } })
    assert.equal(behind.kind === "task" && behind.task.status, "input_required")
    const read = await tasks.get(behind.kind === "task" ? behind.task.taskId : "")
    assert.equal(read.status, "input_required")
    assert.match(read.statusMessage ?? "", /resume or stop/)
  } finally {
    await dispose()
  }
})

for (const [name, connect] of [
  ["the official SDK on protocol 2026-07-28 without Tasks", "modernClient"],
  ["the v1 SDK on the initialize handshake", "legacyClient"],
] as const) {
  test(`${name} gets the reference and wait_for_capture, and asking again while it is queued returns the same job`, async () => {
    const ctx = await setup()
    try {
      await db.touchPresence(ctx.DB, "idle", null)
      const client = await ctx[connect]()
      const call = async (args: Record<string, unknown>) => {
        const r = (await client.callTool({ name: "add_reference", arguments: args })) as { isError?: boolean; structuredContent?: Record<string, any> }
        assert.notEqual(r.isError, true)
        return r.structuredContent!
      }
      const first = await call({ url: "https://example.com" })
      assert.equal(first.capture.state, "queued")
      assert.equal(first.next, `wait_for_capture(reference_id "${first.id}")`)

      const again = await call({ url: "https://www.example.com/" })
      assert.equal(again.id, first.id)
      assert.equal(again.alreadyQueued, true)
      assert.equal(again.capture.state, "queued")
      assert.equal(again.next, first.next)
      assert.deepEqual(await ctx.queued(), [{ id: first.id, run: 1, waiting: 0 }])

      // A second page of the site waits its turn once; asking for it again does not line it up twice.
      const page = await call({ url: "https://example.com/pricing" })
      const pageAgain = await call({ url: "https://example.com/pricing" })
      assert.deepEqual([page.run, pageAgain.run, pageAgain.alreadyQueued], [2, 2, true])
      assert.equal(pageAgain.capture.state, "waiting")
      assert.deepEqual(await ctx.queued(), [{ id: first.id, run: 1, waiting: 1 }])

      const waited = (await client.callTool({ name: "wait_for_capture", arguments: { reference_id: first.id, timeout_seconds: 1 } })) as { structuredContent: { done: boolean } }
      assert.equal(waited.structuredContent.done, false)
      await ctx.finish(first.id)
      const saved = await call({ url: "https://example.com" })
      assert.equal(saved.alreadySaved, true, "once captured, the page is saved rather than queued")
      assert.equal(saved.alreadyQueued, undefined)
    } finally {
      await ctx.dispose()
    }
  })
}
