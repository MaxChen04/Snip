import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { mcpApiHandler } from "../worker/mcp"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"

// Ids an agent holds can outlive what they named: a capture merged into its site's one website (migration 0035) or a board
// the owner deleted. Each answers for itself, in plain words, and never as something else.

const TASKS = "io.modelcontextprotocol/tasks"

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const DB = (await mf.getD1Database("DB")) as unknown as D1Database
  await applyMigrations(DB)
  const env = { DB, SESSION_SECRET: "test-secret" } as unknown as Env
  async function rpc(method: string, params: Record<string, unknown>, name: string) {
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
      "io.modelcontextprotocol/clientCapabilities": { extensions: { [TASKS]: {} } },
    }
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": method, "mcp-name": name },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } }),
    })
    const body = await (await mcpApiHandler.fetch(request, env, { waitUntil() {}, props: { ownerId: "max" } } as unknown as ExecutionContext)).text()
    const line = body.split("\n").find((l) => l.startsWith("data: "))
    return JSON.parse(line ? line.slice(6) : body) as { result?: Record<string, any>; error?: { code: number; message: string } }
  }
  const call = async (name: string, args: Record<string, unknown>) => (await rpc("tools/call", { name, arguments: args }, name)).result!
  const getTask = (taskId: string) => rpc("tasks/get", { taskId }, taskId)
  /** A capture the way Snip saved it before migration 0035: its own website. */
  async function capture(url: string) {
    const ref = await db.createReference(DB, { url, mode: "single" })
    const job = (await db.claimJob(DB))!
    assert.ok(await db.completeJob(DB, ref.id, job.lease, { title: null, description: null, favicon: null, coverKey: null, tokens: null }))
    return ref.id
  }
  return { mf, DB, call, getTask, capture }
}

test("a merged capture's task keeps its own id and says it was merged; the kept website's task still reads as completed", async () => {
  const { mf, DB, getTask, capture } = await setup()
  try {
    const kept = await capture("https://svelte.dev/")
    const merged = await capture("https://svelte.dev/docs")
    await applyMigrations(DB, (f) => f === "0035_merge_site_runs.sql")
    assert.equal(await db.canonicalReferenceId(DB, merged), kept)

    for (const attempt of [1, 2]) {
      const old = (await getTask(`${merged}.1`)).result!
      assert.equal(old.taskId, `${merged}.1`, `the merged task keeps its id (read ${attempt})`)
      assert.equal(old.status, "cancelled")
      assert.match(old.statusMessage, new RegExp(`merged into website ${kept}`))
      assert.doesNotMatch(old.statusMessage, /recaptured/)
    }
    const survivor = (await getTask(`${kept}.1`)).result!
    assert.equal(survivor.taskId, `${kept}.1`)
    assert.equal(survivor.status, "completed")
  } finally {
    await mf.dispose()
  }
})

test("adding a website to a deleted board, or taking it off, says the board is gone, never SQL or a link to it", async () => {
  const { mf, DB, call, capture } = await setup()
  try {
    const site = await capture("https://example.com/")
    const board = JSON.parse((await call("create_collection", { name: "Throwaway" })).content[0].text).id as string
    const added = await call("set_collection_membership", { reference_id: site, collection_id: board, member: true })
    assert.notEqual(added.isError, true)
    const membership = () => DB.prepare("SELECT reference_id FROM reference_collections WHERE collection_id = ?").bind(board).first("reference_id")
    assert.equal(await membership(), site)
    await call("set_collection_membership", { reference_id: site, collection_id: board, member: false })
    assert.equal(await membership(), null)
    await call("set_collection_membership", { reference_id: site, collection_id: board, member: true })
    assert.equal(await membership(), site)
    await db.deleteCollection(DB, board)

    for (const id of [board, "0000000000000000"]) {
      for (const member of [true, false]) {
        const result = await call("set_collection_membership", { reference_id: site, collection_id: id, member })
        assert.equal(result.isError, true, `member ${member} on ${id}`)
        assert.equal(result.content[0].text, `No collection with id "${id}". Call list_collections, or create_collection first.`)
        assert.doesNotMatch(JSON.stringify(result), /D1_|SQLITE|appUrl/)
      }
    }
    const page = await call("set_page_collection_membership", { page_ids: ["x"], collection_id: board, member: true })
    assert.equal(page.content[0].text, `No collection with id "${board}". Call list_collections, or create_collection first.`, "the same sentence as page membership")

    const other = JSON.parse((await call("create_collection", { name: "Kept" })).content[0].text).id as string
    const missing = await call("set_collection_membership", { reference_id: "ffffffffffffffff", collection_id: other, member: true })
    assert.equal(missing.isError, true)
    assert.match(missing.content[0].text, /^No reference ffffffffffffffff\./)
    assert.deepEqual((await DB.prepare("SELECT count(*) AS n FROM reference_collections").first<{ n: number }>())!.n, 0)
  } finally {
    await mf.dispose()
  }
})

test("a database failure during a save never reaches the caller as SQL or URL advice", async () => {
  const { mf, DB, call } = await setup()
  try {
    await DB.prepare("ALTER TABLE refs RENAME TO unavailable_refs").run()
    const failed = await call("add_reference", { url: "https://example.com/" })
    assert.equal(failed.isError, true)
    assert.match(failed.content[0].text, /database error/)
    assert.doesNotMatch(JSON.stringify(failed), /D1_|SQLITE|no such table|full http/)
  } finally {
    await mf.dispose()
  }
})
