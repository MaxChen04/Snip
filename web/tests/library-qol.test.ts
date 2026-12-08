import { test } from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = await mf.getD1Database("DB") as unknown as D1Database
  const files = await mf.getR2Bucket("FILES") as unknown as R2Bucket
  const dir = new URL("../migrations/", import.meta.url)
  for (const migration of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(migration, dir), "utf8")
    const statements = sql.replace(/^--.*$/gm, "").split(/;(?!\s*END\b)/).map((s) => s.trim()).filter(Boolean)
    await database.batch(statements.map((statement) => database.prepare(statement)))
  }
  const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max" } as unknown as Env
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  const call = (path: string, method = "GET", body?: unknown) =>
    app.request(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } }, env, ctx)
  return { mf, database, files, call }
}

test("adding a saved URL again returns the saved reference unless duplicates are allowed", async () => {
  const { mf, call } = await setup()
  try {
    const first = await call("/api/references", "POST", { url: "linear.app", mode: "single" })
    assert.equal(first.status, 201)
    const again = await call("/api/references", "POST", { url: "https://linear.app/", mode: "crawl" })
    assert.equal(again.status, 409)
    const body = await again.json() as { existing: { id: string } }
    assert.equal(body.existing.id, (await first.json() as { id: string }).id)
    assert.equal((await call("/api/references", "POST", { url: "https://linear.app/", mode: "single", allowDuplicate: true })).status, 201)
  } finally {
    await mf.dispose()
  }
})

test("notes are saved, searchable and bounded", async () => {
  const { mf, database, call } = await setup()
  try {
    const ref = await (await call("/api/references", "POST", { url: "https://stripe.com", mode: "single", notes: "  pricing table tabs " })).json() as { id: string; notes: string }
    assert.equal(ref.notes, "pricing table tabs")
    assert.equal((await db.listReferences(database, { q: "table tabs" })).items.length, 1)
    assert.equal((await call(`/api/references/${ref.id}`, "PATCH", { notes: "hero gradient" })).status, 200)
    assert.equal((await db.getReferenceRecord(database, ref.id))!.notes, "hero gradient")
    assert.equal((await call(`/api/references/${ref.id}`, "PATCH", { notes: "" })).status, 200)
    assert.equal((await db.getReferenceRecord(database, ref.id))!.notes, null)
    assert.equal((await call(`/api/references/${ref.id}`, "PATCH", { notes: "x".repeat(db.MAX_NOTES + 1) })).status, 400)
    assert.equal((await call(`/api/references/missing`, "PATCH", { notes: "x" })).status, 404)
  } finally {
    await mf.dispose()
  }
})

test("capture options are cleaned and handed to the agent", async () => {
  const { mf, database, call } = await setup()
  try {
    assert.equal(db.cleanOptions({ colorScheme: "light", desktopWidth: 1440 }), null, "defaults are not stored")
    assert.deepEqual(db.cleanOptions({ colorScheme: "dark", desktopWidth: 999, signedIn: "yes", extra: 1 }), { colorScheme: "dark" })
    await call("/api/references", "POST", { url: "https://vercel.com", mode: "single", options: { colorScheme: "dark", desktopWidth: 1920, signedIn: true } })
    const job = await db.claimJob(database)
    assert.deepEqual(job!.options, { colorScheme: "dark", desktopWidth: 1920, signedIn: true })
  } finally {
    await mf.dispose()
  }
})

test("agent presence and storage usage for the gallery", async () => {
  const { mf, database, files, call } = await setup()
  try {
    assert.equal((await (await call("/api/agent")).json() as { freshness: string }).freshness, "never")
    await db.touchPresence(database, "idle", null)
    assert.equal((await (await call("/api/agent")).json() as { freshness: string }).freshness, "recent")
    await files.put("refs/a/b/p0/desktop.jpg", "12345")
    await files.put("refs/a/b/p0/mobile.jpg", "123")
    const usage = await (await call("/api/storage")).json() as { bytes: number; objects: number; partial: boolean }
    assert.deepEqual([usage.bytes, usage.objects, usage.partial], [8, 2, false])
  } finally {
    await mf.dispose()
  }
})

test("agents on an older protocol cannot claim optioned jobs or mutate capture state", async () => {
  const {mf,database,files,call} = await setup()
  try {
    const ref = await (await call('/api/references','POST',{url:'https://example.com',mode:'single',options:{colorScheme:'dark',desktopWidth:1920,signedIn:true}})).json() as {id:string}
    const env = {DB:database,FILES:files,CAPTURE_TOKEN:'test-token'} as unknown as Env
    const pending:Promise<unknown>[]=[]
    const ctx = {waitUntil(p:Promise<unknown>){pending.push(p)},passThroughOnException(){}} as unknown as ExecutionContext
    const agent = (protocol:string,path:string,method='POST') => app.request(`http://localhost/agent${path}`,{method,headers:{authorization:'Bearer test-token','x-snip-capture-protocol':protocol}},env,ctx)
    for(const protocol of ['2','3']) for(const [path,method] of [['/jobs/claim','POST'],['/heartbeat','POST'],['/files/no-write','PUT'],['/ping','GET']]) {
      const response=await agent(protocol,path!,method!)
      assert.equal(response.status,426)
      assert.match(await response.text(),/older than your cloud library.*Update the Snip app/)
    }
    assert.equal((await db.getReferenceRecord(database,ref.id))!.status,'queued')
    assert.equal((await db.getPresence(database)).freshness,'never')
    const claimed=await agent('4','/jobs/claim')
    assert.equal(claimed.status,200)
    assert.deepEqual((await claimed.json() as {options:unknown}).options,{colorScheme:'dark',desktopWidth:1920,signedIn:true})
    await Promise.all(pending)
  } finally { await mf.dispose() }
})

test("a note saved from the app never silently overwrites a newer one: the stale save is refused with the newer text", async () => {
  const { mf, database, call } = await setup()
  try {
    const ref = await (await call("/api/references", "POST", { url: "https://stripe.com", mode: "single" })).json() as { id: string }
    // The designer opened the note empty; meanwhile an agent saved one (MCP set_reference_notes writes through setNotes).
    await db.setNotes(database, ref.id, "Agent: approved blue palette")
    const stale = await call(`/api/references/${ref.id}`, "PATCH", { notes: "Designer: borrow the heading", notesBase: null })
    assert.equal(stale.status, 409)
    assert.deepEqual(await stale.json(), { error: "This note changed since you opened it", notes: "Agent: approved blue palette" })
    assert.equal((await db.getReferenceRecord(database, ref.id))!.notes, "Agent: approved blue palette", "the agent's note is kept")
    // Saving on top of the note as it now reads goes through.
    assert.equal((await call(`/api/references/${ref.id}`, "PATCH", { notes: "Designer: borrow the heading", notesBase: "Agent: approved blue palette" })).status, 200)
    assert.equal((await db.getReferenceRecord(database, ref.id))!.notes, "Designer: borrow the heading")
    // The app sends the note as it read it: "" for none, the stored (trimmed) text otherwise.
    assert.equal((await call(`/api/references/${ref.id}`, "PATCH", { notes: "", notesBase: "Designer: borrow the heading" })).status, 200)
    assert.equal((await call(`/api/references/${ref.id}`, "PATCH", { notes: "  spaced  ", notesBase: "" })).status, 200)
    assert.equal((await call(`/api/references/${ref.id}`, "PATCH", { notes: "next", notesBase: "spaced" })).status, 200)
    // A client that sends no base (older apps, scripts) still writes as before.
    assert.equal((await call(`/api/references/${ref.id}`, "PATCH", { notes: "plain" })).status, 200)
    assert.equal((await call(`/api/references/missing`, "PATCH", { notes: "x", notesBase: "" })).status, 404)
  } finally {
    await mf.dispose()
  }
})

test("the library revision moves when another writer changes what the app shows, not while a capture only reports progress", async () => {
  const { mf, database, call } = await setup()
  try {
    const revision = async () => ((await (await call("/api/library/revision")).json()) as { revision: string }).revision
    const r0 = await revision()
    const ref = await db.createReference(database, { url: "https://iana.org", mode: "crawl" })
    const r1 = await revision()
    assert.notEqual(r1, r0, "a capture an agent queued")
    const job = (await db.claimJob(database))!
    const r2 = await revision()
    await db.setProgress(database, ref.id, job.lease, "Capturing / (1 of 25)")
    assert.equal(await revision(), r2, "progress alone")
    const coll = await db.createCollection(database, "Agent board")
    const r3 = await revision()
    assert.notEqual(r3, r2, "a board an agent created")
    await db.updateCollection(database, coll, "Renamed board")
    assert.notEqual(await revision(), r3, "a renamed board")
    const r4 = await revision()
    await db.setNotes(database, ref.id, "agent note")
    const r5 = await revision()
    assert.notEqual(r5, r4, "a note")
    await db.setNotes(database, ref.id, "agent mote")
    assert.notEqual(await revision(), r5, "a one-letter change in the middle of a note")
    const r6 = await revision()
    await database.prepare("INSERT INTO reference_collections (reference_id, collection_id, added_at) VALUES (?, ?, ?)").bind(ref.id, coll, "2026-01-01").run()
    const r7 = await revision()
    assert.notEqual(r7, r6, "a website put on a board")
    await database.prepare("DELETE FROM reference_collections WHERE reference_id = ?").bind(ref.id).run()
    const r8 = await revision()
    assert.notEqual(r8, r7, "and taken off it")
    const image = (id: string) => database.prepare("INSERT INTO images (id, title, file_key, thumb_key, width, height, mime, created_at) VALUES (?, 'Moodboard', 'f', 't', 1, 1, 'image/png', '2026-01-01')").bind(id).run()
    await image("img1")
    const r9 = await revision()
    assert.notEqual(r9, r8, "an uploaded image")
    // The newest image deleted and another uploaded takes its row id: still a change.
    await database.prepare("DELETE FROM images WHERE id = 'img1'").run()
    await image("img2")
    assert.notEqual(await revision(), r9, "an image swapped for another")
  } finally {
    await mf.dispose()
  }
})
