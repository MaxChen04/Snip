import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import type { CrawlState, Job, PageUpload } from "../shared/types"
import { ABANDONED, STOPPED_EMPTY, diagnoseCaptureError } from "../shared/capture-errors"
import { agentState } from "../shared/agent-state"

const page = (id: string, attempt: string, ord: number): PageUpload => {
  const key = `refs/${id}/${attempt}/p${ord}/desktop.jpg`
  return { url: `https://example.com/${ord}`, path: `/${ord}`, title: `Page ${ord}`, ord,
    desktopKey: key, desktopThumbKey: key, desktopWidth: 100, desktopHeight: 100,
    mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
    snapshotKey: null, stylesKey: null, tokens: null, animations: [] }
}

const state = (captured: number): CrawlState => ({
  version: 1, queue: ["https://example.com/next"], visited: ["https://example.com/"], captured, failures: 0, navLinksQueued: true,
  hoverSeen: ["nav a|Home"], meta: { title: "Example", description: "An example", favicon: null },
  tokens: { colors: [{ value: "#000", count: 3 }], fonts: [], fontSizes: [], spacing: [], radii: [], shadows: [], transitions: [], keyframes: [], cssVariables: {} },
})

/** Where an agent's crawl stands right after saving page `ord`: what a protocol 4 agent sends with every page. */
const checkpointAfter = (ord: number): CrawlState => ({
  version: 1, queue: [`https://example.com/${ord + 1}`], visited: Array.from({ length: ord + 1 }, (_, n) => `https://example.com/${n}`), captured: ord + 1,
  failures: 0, navLinksQueued: true, hoverSeen: [], meta: null, tokens: null,
})
/** A page as a protocol 4 agent saves it, with the crawl checkpoint. `page` alone is one saved without (protocol 3), or after a pause's checkpoint. */
const agentPage = (id: string, attempt: string, ord: number): PageUpload => ({ ...page(id, attempt, ord), state: checkpointAfter(ord) })

const done = { title: null, description: null, favicon: null, coverKey: null, tokens: null }

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = await mf.getD1Database("DB") as unknown as D1Database
  const files = await mf.getR2Bucket("FILES") as unknown as R2Bucket
  await applyMigrations(database)
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {} } as unknown as ExecutionContext
  const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max", CAPTURE_TOKEN: "test-token" } as unknown as Env
  /** Sets the capture's last heartbeat to `seconds` ago. The agent counts as gone after 90 seconds, three missed beats. */
  const quietFor = (id: string, seconds: number) => database.prepare("UPDATE refs SET claimed_at = ? WHERE id = ?").bind(new Date(Date.now() - seconds * 1000).toISOString(), id).run()
  /** Simulates an agent that died long ago: its last heartbeat is far older than 90 seconds. */
  const makeStale = (id: string) => quietFor(id, 40 * 60)
  const row = (id: string) => database.prepare("SELECT status, capture_control, capture_attempt, capture_lease, capture_run, crawl_state, page_count, error FROM refs WHERE id = ?").bind(id).first<{
    status: string; capture_control: string | null; capture_attempt: string | null; capture_lease: string | null; capture_run: number; crawl_state: string | null; page_count: number; error: string | null }>()
  const pageCount = async (id: string) => (await database.prepare("SELECT count(*) AS n FROM pages WHERE reference_id = ?").bind(id).first<{ n: number }>())!.n
  /** Waits for background work (file cleanup) so it never outlives the test's storage. */
  const settle = async () => { await Promise.allSettled(pending) }
  const dispose = async () => { await settle(); await mf.dispose() }
  return { mf: { dispose }, database, files, ctx, env, makeStale, quietFor, row, pageCount }
}

test("a resumed crawl whose agent dies keeps its pages when the stale lease is reclaimed", async () => {
  const { mf, database, makeStale, row, pageCount } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 5 })
    const first = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, first.lease, page(ref.id, first.attempt, 0)))
    assert.equal(await db.requestPause(database, ref.id), true)
    assert.equal(await db.pauseJob(database, ref.id, first.lease, state(1)), "paused")
    assert.equal(await db.resumeReference(database, ref.id), true)
    const resumed = (await db.claimJob(database))!
    assert.equal(resumed.attempt, first.attempt)
    assert.ok(await db.addPage(database, ref.id, resumed.lease, page(ref.id, resumed.attempt, 1)))
    assert.equal(await pageCount(ref.id), 2)

    // The agent dies without finishing; its lease goes stale and the job is claimed again.
    await makeStale(ref.id)
    const again = await db.claimJob(database)
    assert.ok(again, "the abandoned capture is picked up again")
    assert.equal(again.attempt, first.attempt, "it resumes in the same file namespace, not from zero")
    assert.equal(await pageCount(ref.id), 2, "pages captured so far are kept")
    assert.equal((await db.getReference(database, ref.id))!.reference.pageCount, 2)
    assert.equal((await row(ref.id))!.page_count, 2)
  } finally {
    await mf.dispose()
  }
})

test("a stop requested on a capturing row whose agent is gone settles at once and keeps the pages", async () => {
  const { mf, database, makeStale, row, pageCount } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 5 })
    const job = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 0)))
    assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 1)))
    await makeStale(ref.id)

    assert.equal(await db.requestStop(database, ref.id), true)
    // Nobody is left to see the stop, so the request itself ends the capture: it does not wait for another agent to poll.
    const after = (await row(ref.id))!
    assert.deepEqual({ status: after.status, control: after.capture_control }, { status: "ready", control: null }, "the stop settles the reference with what it has")
    assert.equal(await pageCount(ref.id), 2, "its pages are kept")
    assert.equal(after.page_count, 2)
    assert.equal(await db.claimJob(database), null, "a stopped capture is not handed out again")
  } finally {
    await mf.dispose()
  }
})

test("a pause requested on a capturing row whose agent is gone parks it at once and does not delete its pages", async () => {
  const { mf, database, makeStale, pageCount } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 5 })
    const job = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 0)))
    assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 1)))
    await makeStale(ref.id)

    assert.equal(await db.requestPause(database, ref.id), true)
    assert.equal((await db.getReference(database, ref.id))!.reference.status, "paused", "the pause takes effect without another agent")
    assert.equal(await db.claimJob(database), null, "a paused capture is not handed out")
    assert.equal(await pageCount(ref.id), 2, "the pages survive the next claim")
    assert.equal((await db.getReference(database, ref.id))!.reference.pageCount, 2)
  } finally {
    await mf.dispose()
  }
})

test("a stop or pause left pending by a dead agent is applied by the next claim: stopped-empty without pages, paused with them", async () => {
  const { mf, database, makeStale, row, pageCount } = await setup()
  try {
    const empty = await db.createReference(database, { url: "https://empty.example", mode: "crawl", maxPages: 5 })
    assert.ok(await db.claimJob(database))
    assert.equal(await db.requestStop(database, empty.id), true)
    await makeStale(empty.id)
    assert.equal(await db.claimJob(database), null)
    const stopped = (await row(empty.id))!
    assert.equal(stopped.status, "failed")
    assert.equal(stopped.error, STOPPED_EMPTY)

    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 5 })
    const job = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, job.lease, agentPage(ref.id, job.attempt, 0)))
    assert.equal(await db.requestPause(database, ref.id), true)
    await makeStale(ref.id)
    assert.equal(await db.claimJob(database), null, "a paused capture waits for the user")
    assert.equal((await db.getReference(database, ref.id))!.reference.status, "paused")

    // Resumed, it continues in the same files after the page it has.
    assert.equal(await db.resumeReference(database, ref.id), true)
    const resumed = (await db.claimJob(database))!
    assert.equal(resumed.attempt, job.attempt)
    assert.equal(resumed.resume?.captured, 1)
    assert.deepEqual(resumed.resume?.visited, ["https://example.com/0"])
    assert.equal(await pageCount(ref.id), 1)
  } finally {
    await mf.dispose()
  }
})

test("recapture is refused for capturing, queued and paused references, and allowed for ready and failed ones", async () => {
  const { mf, database, ctx, env, row, pageCount } = await setup()
  try {
    const recapture = (id: string) => app.request(`http://localhost/api/references/${id}/recapture`, { method: "POST", headers: { "content-type": "application/json" } }, env, ctx)

    // Capturing: the running agent's pages and lease must not be wiped.
    const capturing = await db.createReference(database, { url: "https://capturing.example", mode: "crawl" })
    const job = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, capturing.id, job.lease, page(capturing.id, job.attempt, 0)))
    const before = (await row(capturing.id))!
    assert.equal((await recapture(capturing.id)).status, 409)
    const after = (await row(capturing.id))!
    assert.equal(after.status, "capturing")
    assert.equal(after.capture_attempt, before.capture_attempt)
    assert.equal(after.capture_run, before.capture_run)
    assert.equal(await pageCount(capturing.id), 1)
    assert.equal(await db.setProgress(database, capturing.id, job.lease, "still mine"), true, "the agent's lease survives")

    // Paused: the saved pages and checkpoint must survive.
    const paused = await db.createReference(database, { url: "https://paused.example", mode: "crawl" })
    const pjob = (await db.claimJob(database))!
    assert.equal(pjob.id, paused.id)
    assert.ok(await db.addPage(database, paused.id, pjob.lease, page(paused.id, pjob.attempt, 0)))
    await db.requestPause(database, paused.id)
    assert.equal(await db.pauseJob(database, paused.id, pjob.lease, state(1)), "paused")
    const pausedBefore = (await row(paused.id))!
    assert.ok(pausedBefore.crawl_state)
    assert.equal((await recapture(paused.id)).status, 409)
    const pausedAfter = (await row(paused.id))!
    assert.equal(pausedAfter.crawl_state, pausedBefore.crawl_state, "the checkpoint is untouched")
    assert.equal(pausedAfter.capture_run, pausedBefore.capture_run)
    assert.equal(pausedAfter.status, "queued")
    assert.equal(pausedAfter.capture_control, "paused")
    assert.equal(await pageCount(paused.id), 1)

    // Queued: a second recapture of an already waiting job is refused too.
    const queued = await db.createReference(database, { url: "https://queued.example", mode: "single" })
    const queuedBefore = (await row(queued.id))!
    assert.equal((await recapture(queued.id)).status, 409)
    assert.equal((await row(queued.id))!.capture_run, queuedBefore.capture_run)

    // Ready and failed can be recaptured.
    const ready = await db.createReference(database, { url: "https://ready.example", mode: "single" })
    await database.prepare("UPDATE refs SET status = 'ready' WHERE id = ?").bind(ready.id).run()
    assert.equal((await recapture(ready.id)).status, 200)
    assert.equal((await row(ready.id))!.status, "queued")
    const failed = await db.createReference(database, { url: "https://failed.example", mode: "single" })
    await database.prepare("UPDATE refs SET status = 'failed', error = 'boom' WHERE id = ?").bind(failed.id).run()
    assert.equal((await recapture(failed.id)).status, 200)
    assert.equal((await row(failed.id))!.status, "queued")

    assert.equal((await recapture("0000000000000000")).status, 404)
  } finally {
    await mf.dispose()
  }
})

test("listing by name pages through titles that are not Latin-1 without throwing, skipping or repeating", async () => {
  const { mf, database } = await setup()
  try {
    const titles = ["Alpha", "Café — guide", "Delta", "日本語", "Zed", "Ωmega 日本"]
    const ids: string[] = []
    for (const [i, title] of titles.entries()) {
      const ref = await db.createReference(database, { url: `https://site${i}.example`, mode: "single" })
      await database.prepare("UPDATE refs SET title = ? WHERE id = ?").bind(title, ref.id).run()
      ids.push(ref.id)
    }
    const everything = (await db.listReferences(database, { sort: "name", limit: 100 })).items.map((r) => r.id)
    assert.equal(everything.length, titles.length)

    for (const limit of [1, 2, 4]) {
      const seen: string[] = []
      let cursor: string | null = null
      let pages = 0
      do {
        const result: Awaited<ReturnType<typeof db.listReferences>> = await db.listReferences(database, { sort: "name", limit, cursor })
        seen.push(...result.items.map((r) => r.id))
        cursor = result.nextCursor
        assert.ok(++pages <= titles.length + 1, "paging terminates")
      } while (cursor)
      assert.deepEqual(seen, everything, `limit ${limit}: every row exactly once, in order`)
    }
  } finally {
    await mf.dispose()
  }
})

test("an agent upload whose R2 write fails leaves no capture_uploads pin behind", async () => {
  const { mf, database, files, ctx, env } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single" })
    const job = (await db.claimJob(database))!
    const failingFiles = new Proxy(files, { get(target, name) {
      if (name === "put") return async () => { throw new Error("R2 put failed") }
      const value = Reflect.get(target, name, target)
      return typeof value === "function" ? value.bind(target) : value
    } })
    const key = `refs/${ref.id}/${job.attempt}/p0/desktop.jpg`
    let status: number | null = null
    try {
      status = (await app.request(`https://snip.test/agent/files/${key}`, { method: "PUT", body: "bytes",
        headers: { authorization: "Bearer test-token", "x-snip-capture-protocol": "4", "x-snip-capture-lease": job.lease } }, { ...env, FILES: failingFiles }, ctx)).status
    } catch { /* the failure may surface as a thrown error rather than a 5xx */ }
    assert.ok(status === null || status >= 500, `the failed write is not reported as success (got ${status})`)
    const pins = (await database.prepare("SELECT count(*) AS n FROM capture_uploads").first<{ n: number }>())!.n
    assert.equal(pins, 0, "no capture_uploads row remains for the failed upload")
  } finally {
    await mf.dispose()
  }
})

test("a capture whose agent keeps dying is failed after a few stale reclaims instead of retrying forever", async () => {
  const { mf, database, makeStale, row } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single" })
    assert.ok(await db.claimJob(database))
    for (let reclaim = 1; reclaim <= 3; reclaim++) {
      await makeStale(ref.id)
      if (!(await db.claimJob(database))) break // a budget of fewer than 3 reclaims is also fine
    }
    await makeStale(ref.id)
    assert.equal(await db.claimJob(database), null, "the budget is spent: no more claims")
    const after = (await row(ref.id))!
    assert.equal(after.status, "failed")
    assert.ok(after.error, "the failure carries an error message")
    const again = await db.claimJob(database)
    assert.equal(again, null)
    assert.ok(diagnoseCaptureError(after.error), "the error is one the app explains")

    // A Recapture starts the budget over.
    await db.requeueReference(database, ref.id)
    assert.ok(await db.claimJob(database))
    await makeStale(ref.id)
    assert.ok(await db.claimJob(database))
  } finally {
    await mf.dispose()
  }
})

test("a stale reclaim never hands the agent an ord, or a file prefix, that a saved page already has", async () => {
  const { mf, database, makeStale } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 9 })
    const first = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, first.lease, page(ref.id, first.attempt, 0)))
    await db.requestPause(database, ref.id)
    assert.equal(await db.pauseJob(database, ref.id, first.lease, state(1)), "paused")
    await db.resumeReference(database, ref.id)
    const resumed = (await db.claimJob(database))!
    // After the pause the agent visits three more URLs: two are skipped (ords 1 and 2), the third is saved as ord 3.
    assert.ok(await db.addPage(database, ref.id, resumed.lease, page(ref.id, resumed.attempt, 3)))
    await makeStale(ref.id)
    const again = (await db.claimJob(database))!
    assert.equal(again.resume!.captured, 2)
    // The agent gives its next page the ord `visited.length`.
    assert.ok(again.resume!.visited.length > 3, `next ord ${again.resume!.visited.length} would overwrite the page saved as 3`)
    assert.ok(again.resume!.visited.includes("https://example.com/3"))
  } finally {
    await mf.dispose()
  }
})

test("an agent that is stopping hands its crawl back to the queue, and the next claim resumes it", async () => {
  const { mf, database, row, pageCount } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 9 })
    const first = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, first.lease, page(ref.id, first.attempt, 0)))
    // Nobody asked for a pause: the agent itself is winding down.
    assert.equal(await db.pauseJob(database, ref.id, first.lease, state(1)), "changed", "an ordinary pause still needs a request")
    assert.equal(await db.pauseJob(database, ref.id, first.lease, state(1), true), "paused")
    assert.deepEqual({ status: (await row(ref.id))!.status, control: (await row(ref.id))!.capture_control }, { status: "queued", control: null })
    assert.equal(await db.setProgress(database, ref.id, first.lease, "late"), false, "the lease is released")
    const next = (await db.claimJob(database))!
    assert.equal(next.attempt, first.attempt)
    assert.deepEqual(next.resume!.queue, ["https://example.com/next"])
    assert.equal(next.resume!.captured, 1)
    assert.equal(await pageCount(ref.id), 1)

    // A stop the user asked for still wins over the hand-back.
    await db.requestStop(database, ref.id)
    assert.equal(await db.pauseJob(database, ref.id, next.lease, state(1), true), "changed")
  } finally {
    await mf.dispose()
  }
})

test("a crawl whose agent dies without ever pausing carries on from its last saved page", async () => {
  const { mf, database, makeStale, row } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 9 })
    const first = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, first.lease, { ...page(ref.id, first.attempt, 0), state: state(1) }))
    await makeStale(ref.id)
    const again = (await db.claimJob(database))!
    assert.equal(again.attempt, first.attempt)
    assert.deepEqual(again.resume, state(1), "the rest of the crawl, its title and its tokens are still known")

    // An older agent sends no state with its pages: the last one saved stays.
    assert.ok(await db.addPage(database, ref.id, again.lease, page(ref.id, again.attempt, 1)))
    assert.deepEqual(JSON.parse((await row(ref.id))!.crawl_state!), state(1))
    // A stop finds the title and tokens there too.
    await db.requestStop(database, ref.id)
    await makeStale(ref.id)
    assert.equal(await db.claimJob(database), null)
    assert.equal((await db.getReference(database, ref.id))!.reference.title, "Example")
  } finally {
    await mf.dispose()
  }
})

test("two agents on one library: the agent that reclaims a stale capture fences out the first, and their pages never collide", async () => {
  const { mf, database, files, ctx, env, makeStale, row, pageCount } = await setup()
  try {
    // The local R2 wants a body of known length; a request stream has none until it is read.
    const storage = new Proxy(files, { get(target, name) {
      if (name === "put") return async (key: string, body: ReadableStream, options: R2PutOptions) => target.put(key, await new Response(body).arrayBuffer(), options)
      const value = Reflect.get(target, name, target)
      return typeof value === "function" ? value.bind(target) : value
    } })
    const call = (path: string, lease: string | null, init: RequestInit = {}) => app.request(`https://snip.test/agent${path}`, { method: "POST", ...init,
      headers: { authorization: "Bearer test-token", "content-type": "application/json", "x-snip-capture-protocol": "4", ...(lease ? { "x-snip-capture-lease": lease } : {}) } }, { ...env, FILES: storage }, ctx)
    const claim = async (): Promise<Job> => (await call("/jobs/claim", null)).json() as Promise<Job>
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 9 })
    const refused = async (lease: string | null, id = ref.id) => {
      const attempt = (await row(id))!.capture_attempt!
      const key = `refs/${id}/${attempt}/p9/late.jpg`
      const results = {
        heartbeat: await call("/heartbeat", lease, { body: JSON.stringify({ jobId: id }) }),
        progress: await call(`/jobs/${id}/progress`, lease, { body: JSON.stringify({ message: "late" }) }),
        control: await call(`/jobs/${id}/control`, lease, { method: "GET", body: undefined }),
        pause: await call(`/jobs/${id}/pause?release`, lease, { body: JSON.stringify(state(1)) }),
        upload: await call(`/files/${key}`, lease, { method: "PUT", body: "late" }),
        page: await call(`/jobs/${id}/pages`, lease, { body: JSON.stringify(page(id, attempt, 9)) }),
        complete: await call(`/jobs/${id}/complete`, lease, { body: JSON.stringify(done) }),
        fail: await call(`/jobs/${id}/fail`, lease, { body: JSON.stringify({ error: "late" }) }),
      }
      assert.deepEqual(Object.fromEntries(Object.entries(results).map(([name, response]) => [name, response.status])),
        { heartbeat: 410, progress: 410, control: 410, pause: 410, upload: 410, page: 410, complete: 410, fail: 410 })
      assert.equal(await files.get(key), null, "a refused upload stores nothing")
    }

    const first = await claim()
    assert.match(first.lease, /^[a-f0-9]{32}$/)
    assert.notEqual(first.lease, first.attempt, "the lease is its own token, not the file namespace")
    const firstKey = `refs/${ref.id}/${first.attempt}/p0/desktop.jpg`
    assert.equal((await call(`/files/${firstKey}`, first.lease, { method: "PUT", body: "first" })).status, 200)
    assert.equal((await call(`/jobs/${ref.id}/pages`, first.lease, { body: JSON.stringify(agentPage(ref.id, first.attempt, 0)) })).status, 200)

    // The first agent goes silent past the stale window; a second one reclaims the capture in the same file namespace.
    await makeStale(ref.id)
    const second = await claim()
    assert.equal(second.id, ref.id)
    assert.equal(second.attempt, first.attempt, "pages and files continue in the same namespace")
    assert.notEqual(second.lease, first.lease, "a reclaim issues a new lease")
    assert.equal(second.resume?.captured, 1)

    // Everything the first agent still sends is refused with "job is gone", whatever it presents as the lease.
    await refused(first.lease)
    await refused(first.attempt)
    await refused(null)
    await refused("f".repeat(32))
    const held = (await row(ref.id))!
    assert.deepEqual({ status: held.status, lease: held.capture_lease, error: held.error }, { status: "capturing", lease: second.lease, error: null }, "the refused fail and pause did not touch the second agent's job")
    assert.equal(await pageCount(ref.id), 1)

    // The second agent's calls go through and its pages land after the first agent's.
    const ord = second.resume!.visited.length
    assert.equal((await call("/heartbeat", second.lease, { body: JSON.stringify({ jobId: ref.id }) })).status, 200)
    assert.equal((await call(`/jobs/${ref.id}/control`, second.lease, { method: "GET", body: undefined })).status, 200)
    const secondKey = `refs/${ref.id}/${second.attempt}/p${ord}/desktop.jpg`
    assert.equal((await call(`/files/${secondKey}`, second.lease, { method: "PUT", body: "second" })).status, 200)
    assert.equal((await call(`/jobs/${ref.id}/pages`, second.lease, { body: JSON.stringify(page(ref.id, second.attempt, ord)) })).status, 200)
    const saved = (await db.getReference(database, ref.id))!.pages
    assert.deepEqual(saved.map((p) => p.ord), [0, ord])
    assert.equal(new Set(saved.map((p) => p.desktopKey)).size, 2, "no two pages share a file")
    assert.equal(await (await files.get(firstKey))!.text(), "first", "the second agent did not overwrite the first agent's file")
    assert.equal(await (await files.get(secondKey))!.text(), "second")
    assert.equal((await call(`/jobs/${ref.id}/complete`, second.lease, { body: JSON.stringify(done) })).status, 200)
    const finished = (await row(ref.id))!
    assert.deepEqual({ status: finished.status, lease: finished.capture_lease }, { status: "ready", lease: null }, "the lease is cleared when the capture ends")
    await refused(second.lease)
  } finally {
    await mf.dispose()
  }
})

test("the lease is issued on every claim and cleared whenever the capture leaves capturing", async () => {
  const { mf, database, makeStale, row } = await setup()
  try {
    const lease = async (id: string) => (await row(id))!.capture_lease
    const crawl = (url: string) => db.createReference(database, { url, mode: "crawl", maxPages: 5 })

    // A fresh claim, a pause and resume, and a stale reclaim each hand out a lease nobody held before.
    const a = await crawl("https://a.example")
    const claimed = (await db.claimJob(database))!
    assert.equal(await lease(a.id), claimed.lease)
    assert.ok(await db.addPage(database, a.id, claimed.lease, page(a.id, claimed.attempt, 0)))
    await db.requestPause(database, a.id)
    assert.equal(await db.pauseJob(database, a.id, claimed.lease, state(1)), "paused")
    assert.equal(await lease(a.id), null, "a pause releases it")
    await db.resumeReference(database, a.id)
    const resumed = (await db.claimJob(database))!
    assert.equal(resumed.attempt, claimed.attempt)
    await makeStale(a.id)
    const reclaimed = (await db.claimJob(database))!
    assert.equal(reclaimed.attempt, claimed.attempt)
    assert.equal(new Set([claimed.lease, resumed.lease, reclaimed.lease]).size, 3)
    assert.equal(await db.renewLease(database, a.id, resumed.lease), false, "the replaced holder cannot renew")
    assert.equal(await db.renewLease(database, a.id, reclaimed.lease), true)
    assert.equal(await db.renewLease(database, a.id, reclaimed.attempt), false, "the attempt is not a lease")
    assert.equal(await db.failJob(database, a.id, reclaimed.lease, "boom"), true)
    assert.equal(await lease(a.id), null, "a failure releases it")

    // Stop and a stale pause release it too, and so does a capture whose agents keep dying.
    const b = await crawl("https://b.example")
    const stopping = (await db.claimJob(database))!
    await db.requestStop(database, b.id)
    await makeStale(b.id)
    assert.equal(await db.claimJob(database), null)
    assert.equal(await lease(b.id), null, "a stop settled for a dead agent releases it")
    assert.equal(await db.setProgress(database, b.id, stopping.lease, "late"), false)

    const c = await crawl("https://c.example")
    assert.ok(await db.claimJob(database))
    await db.requestPause(database, c.id)
    await makeStale(c.id)
    assert.equal(await db.claimJob(database), null)
    assert.equal(await lease(c.id), null, "a pause parked for a dead agent releases it")

    const d = await crawl("https://d.example")
    for (let claims = 0; claims < 4; claims++) { // the claim and three reclaims
      assert.ok(await db.claimJob(database), `claim ${claims + 1} of the budget`)
      await makeStale(d.id)
    }
    assert.equal(await db.claimJob(database), null)
    assert.equal((await row(d.id))!.status, "failed")
    assert.equal(await lease(d.id), null, "an abandoned capture releases it")
  } finally {
    await mf.dispose()
  }
})

test("a stop or pause requested on an agent that is already gone settles at once: stopped-empty without pages, ready or paused with them", async () => {
  const { mf, database, makeStale, row, pageCount } = await setup()
  try {
    const crawl = (url: string) => db.createReference(database, { url, mode: "crawl", maxPages: 5 })
    const withPage = async (url: string) => {
      const ref = await crawl(url)
      const job = (await db.claimJob(database))!
      assert.ok(await db.addPage(database, ref.id, job.lease, { ...page(ref.id, job.attempt, 0), state: state(1) }))
      return { ref, job }
    }

    const empty = await crawl("https://empty.example")
    assert.ok(await db.claimJob(database))
    await makeStale(empty.id)
    assert.equal(await db.requestStop(database, empty.id), true)
    assert.deepEqual({ status: (await row(empty.id))!.status, error: (await row(empty.id))!.error, lease: (await row(empty.id))!.capture_lease }, { status: "failed", error: STOPPED_EMPTY, lease: null })

    const stopped = await withPage("https://stopped.example")
    await makeStale(stopped.ref.id)
    assert.equal(await db.requestStop(database, stopped.ref.id), true)
    const ready = (await db.getReference(database, stopped.ref.id))!.reference
    assert.deepEqual({ status: ready.status, title: ready.title, pages: ready.pageCount, control: ready.control }, { status: "ready", title: "Example", pages: 1, control: null }, "the title and tokens its last page saved are kept")
    assert.equal((await row(stopped.ref.id))!.capture_lease, null)
    assert.equal(await db.requestStop(database, stopped.ref.id), false, "a settled capture has nothing left to stop")

    const paused = await withPage("https://paused.example")
    await makeStale(paused.ref.id)
    assert.equal(await db.requestPause(database, paused.ref.id), true)
    assert.equal((await db.getReference(database, paused.ref.id))!.reference.status, "paused")
    assert.equal((await row(paused.ref.id))!.capture_lease, null)
    assert.equal(await db.claimJob(database), null, "nobody is handed a paused capture")
    assert.equal(await db.resumeReference(database, paused.ref.id), true)
    const resumed = (await db.claimJob(database))!
    assert.equal(resumed.attempt, paused.job.attempt, "it continues in its own files")
    assert.notEqual(resumed.lease, paused.job.lease, "under a lease of its own")
    assert.equal(resumed.resume?.captured, 1)
    assert.equal(await pageCount(paused.ref.id), 1)

    // A stop beats the reclaim budget: a capture on its last legs still ends with the pages it has.
    const spent = await withPage("https://spent.example")
    await database.prepare("UPDATE refs SET stale_reclaims = 3 WHERE id = ?").bind(spent.ref.id).run()
    await makeStale(spent.ref.id)
    assert.equal(await db.requestStop(database, spent.ref.id), true)
    assert.equal((await row(spent.ref.id))!.status, "ready")
  } finally {
    await mf.dispose()
  }
})

test("nothing settles a live capture: a stop or pause waits for its agent, whoever asks", async () => {
  const { mf, database, quietFor, row } = await setup()
  try {
    const crawl = (url: string) => db.createReference(database, { url, mode: "crawl", maxPages: 5 })
    const stopping = await crawl("https://stopping.example")
    const stopJob = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, stopping.id, stopJob.lease, page(stopping.id, stopJob.attempt, 0)))
    const pausing = await crawl("https://pausing.example")
    const pauseJob = (await db.claimJob(database))!
    const idle = await crawl("https://idle.example")
    const idleJob = (await db.claimJob(database))!
    // Just short of 90 seconds: a heartbeat 85 seconds ago still holds the capture.
    for (const id of [stopping.id, pausing.id, idle.id]) await quietFor(id, 85)

    assert.equal(await db.requestStop(database, stopping.id), true)
    assert.equal(await db.requestPause(database, pausing.id), true)
    await db.sweepAbandoned(database)
    assert.equal(await db.claimJob(database), null, "a live capture is not handed to a second agent")
    const held = async (id: string) => { const r = (await row(id))!; return { status: r.status, control: r.capture_control, lease: r.capture_lease } }
    assert.deepEqual(await held(stopping.id), { status: "capturing", control: "stop", lease: stopJob.lease })
    assert.deepEqual(await held(pausing.id), { status: "capturing", control: "pause", lease: pauseJob.lease })
    assert.deepEqual(await held(idle.id), { status: "capturing", control: null, lease: idleJob.lease })
    // The agent still sees the request and acts on it itself.
    assert.deepEqual(await db.getControl(database, stopping.id, stopJob.lease), { control: "stop" })
    assert.equal(await db.pauseJob(database, pausing.id, pauseJob.lease, state(0)), "paused")
  } finally {
    await mf.dispose()
  }
})

test("a capture goes to a new agent once its heartbeat is 90 seconds old, and the old agent is fenced out", async () => {
  const { mf, database, quietFor, row, pageCount } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 5 })
    const old = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, old.lease, agentPage(ref.id, old.attempt, 0)))

    await quietFor(ref.id, 85)
    assert.equal(await db.claimJob(database), null, "two missed heartbeats are not enough: the agent may just be slow to answer")
    assert.equal((await row(ref.id))!.capture_lease, old.lease)

    await quietFor(ref.id, 95)
    const next = (await db.claimJob(database))!
    assert.equal(next.id, ref.id, "three missed heartbeats hand the capture to the next agent that asks")
    assert.equal(next.attempt, old.attempt)
    assert.notEqual(next.lease, old.lease)
    assert.equal(next.resume?.captured, 1, "its page is kept")
    assert.equal(await pageCount(ref.id), 1)

    assert.equal(await db.renewLease(database, ref.id, old.lease), false, "the old agent is told its job is gone")
    assert.equal(await db.setProgress(database, ref.id, old.lease, "late"), false)
    assert.equal(await db.addPage(database, ref.id, old.lease, page(ref.id, old.attempt, 1)), null)
    assert.equal(await db.completeJob(database, ref.id, old.lease, done), false)
    assert.equal(await db.failJob(database, ref.id, old.lease, "late"), false)
    assert.equal(await pageCount(ref.id), 1)
    assert.equal(await db.renewLease(database, ref.id, next.lease), true)
  } finally {
    await mf.dispose()
  }
})

test("a heartbeat, not progress, keeps a capture: a hung agent that still beats is never reclaimed", async () => {
  const { mf, database, quietFor, row } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single" })
    const job = (await db.claimJob(database))!
    // No page and no progress report for ten minutes (the agent's own hang timeout is five), but it keeps beating.
    await database.prepare("UPDATE refs SET updated_at = ? WHERE id = ?").bind(new Date(Date.now() - 10 * 60_000).toISOString(), ref.id).run()
    await quietFor(ref.id, 60)
    assert.equal(await db.renewLease(database, ref.id, job.lease), true)
    assert.equal(await db.claimJob(database), null)
    await db.sweepAbandoned(database)
    assert.deepEqual({ status: (await row(ref.id))!.status, lease: (await row(ref.id))!.capture_lease }, { status: "capturing", lease: job.lease })
    assert.equal((await db.getReference(database, ref.id))!.reference.quietSince, null)
  } finally {
    await mf.dispose()
  }
})

test("a Mac that sleeps and wakes keeps its job: the same agent renews its lease, a restarted one resumes with the pages", async () => {
  const { mf, database, quietFor, row, pageCount } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 20 })
    let job = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, job.lease, agentPage(ref.id, job.attempt, 0)))

    // The lid closes for an hour. The same process wakes and its next heartbeat renews the lease nobody else took.
    await quietFor(ref.id, 3600)
    assert.equal(await db.renewLease(database, ref.id, job.lease), true)
    assert.equal((await row(ref.id))!.capture_lease, job.lease)

    // Eight more times: the agent is restarted on wake, claims its own capture back and saves the next page. That is never abandoned.
    for (let night = 1; night <= 8; night++) {
      await quietFor(ref.id, 3600)
      const woke = await db.claimJob(database)
      assert.ok(woke, `wake ${night}: the capture is handed back`)
      assert.equal(woke.id, ref.id)
      assert.equal(woke.resume?.captured, night, "the pages saved so far are kept")
      assert.equal((await row(ref.id))!.status, "capturing")
      assert.ok(await db.addPage(database, ref.id, woke.lease, agentPage(ref.id, woke.attempt, night)))
      job = woke
    }
    assert.equal(await pageCount(ref.id), 9)
    assert.equal(await database.prepare("SELECT stale_reclaims AS n FROM refs WHERE id = ?").bind(ref.id).first("n"), 0, "a saved page starts the reclaim count again")
  } finally {
    await mf.dispose()
  }
})

test("reclaims that saved no page in between still end in ABANDONED after three, and a page resets the count", async () => {
  const { mf, database, quietFor, row } = await setup()
  try {
    const reclaims = async (id: string) => (await database.prepare("SELECT stale_reclaims AS n FROM refs WHERE id = ?").bind(id).first<{ n: number }>())!.n
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 20 })
    let job = (await db.claimJob(database))!
    for (const wanted of [1, 2]) {
      await quietFor(ref.id, 600)
      job = (await db.claimJob(database))!
      assert.equal(await reclaims(ref.id), wanted)
    }
    assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 0)))
    assert.equal(await reclaims(ref.id), 0, "progress forgives the earlier reclaims")

    for (const wanted of [1, 2, 3]) {
      await quietFor(ref.id, 600)
      assert.ok(await db.claimJob(database), `reclaim ${wanted} is allowed`)
      assert.equal(await reclaims(ref.id), wanted)
    }
    await quietFor(ref.id, 600)
    assert.equal(await db.claimJob(database), null, "the fourth silent claim in a row is refused")
    const after = (await row(ref.id))!
    // The page it saved is kept: it ends ready with it, and says why it stopped.
    assert.deepEqual({ status: after.status, error: after.error }, { status: "ready", error: ABANDONED })
  } finally {
    await mf.dispose()
  }
})

test("quietSince is the last heartbeat once it is older than 90 seconds, and null in every other state", async () => {
  const { mf, database, quietFor, makeStale } = await setup()
  try {
    const quiet = async (id: string) => (await db.getReference(database, id))!.reference.quietSince
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single" })
    assert.equal(await quiet(ref.id), null, "queued")
    const job = (await db.claimJob(database))!
    assert.equal(await quiet(ref.id), null, "a fresh claim is a heartbeat")

    await quietFor(ref.id, 85)
    assert.equal(await quiet(ref.id), null, "still inside the window")
    await quietFor(ref.id, 95)
    const since = (await db.getReference(database, ref.id))!.reference.claimedAt!
    assert.equal(await quiet(ref.id), since, "past it: the time of the last heartbeat")
    assert.ok(Math.abs(Date.now() - Date.parse(since) - 95_000) < 5_000)
    assert.equal((await db.listReferences(database, { status: "capturing" })).items[0]!.quietSince, since, "lists carry it too")

    assert.equal(await db.renewLease(database, ref.id, job.lease), true)
    assert.equal(await quiet(ref.id), null, "a heartbeat ends it")

    await makeStale(ref.id)
    assert.equal(await db.requestStop(database, ref.id), true)
    assert.equal(await quiet(ref.id), null, "ready after a stop")
    await db.requeueReference(database, ref.id)
    assert.equal(await quiet(ref.id), null, "queued again")
  } finally {
    await mf.dispose()
  }
})

test("one threshold for the agent being there: the offline banner, quietSince, reclaim, Stop and Pause all turn at 90 seconds", async () => {
  const { mf, database, ctx, env, row } = await setup()
  try {
    const crawl = async (url: string) => {
      const ref = await db.createReference(database, { url, mode: "crawl", maxPages: 5 })
      const job = (await db.claimJob(database))!
      assert.equal(job.id, ref.id)
      assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 0)))
      return { id: ref.id, job }
    }
    /** The agent's last sign of life, the heartbeat that renewed the capture and touched presence, was `seconds` ago. */
    const lastBeat = async (id: string, seconds: number) => {
      const at = new Date(Date.now() - seconds * 1000).toISOString()
      await database.prepare("UPDATE refs SET claimed_at = ? WHERE id = ?").bind(at, id).run()
      await database.prepare("UPDATE worker_presence SET last_seen_at = ?").bind(at).run()
    }
    /** What the gallery shows: the capture agent offline banner (presence) and the capture card going quiet. */
    const shown = async (id: string) => {
      const status = await db.getCaptureStatus(database, (await db.getReference(database, id))!.reference)
      const quiet = (await db.getReference(database, id))!.reference.quietSince !== null
      const apiAgent = (await (await app.request("http://localhost/api/agent", {}, env, ctx)).json()) as { freshness: string }
      const presence = await db.getPresence(database)
      assert.equal(status.worker.freshness, presence.freshness, "every reader of presence agrees")
      assert.equal(apiAgent.freshness, status.worker.freshness)
      assert.deepEqual(status.worker.refused, presence.refused, "and of the last agent turned away for its version")
      // The banner, the MCP status and the setup check read one state: an agent that is checking in is online whatever else was refused.
      const kind = agentState(presence).kind
      assert.equal(kind === "online", status.worker.freshness === "recent", "online is exactly a recent agent")
      return { banner: kind === "online" ? "online" : "offline", quiet }
    }

    const a = await crawl("https://a.example")
    await db.touchPresence(database, "busy", a.id)
    assert.deepEqual(await shown(a.id), { banner: "online", quiet: false }, "just beat")
    await lastBeat(a.id, 85)
    assert.deepEqual(await shown(a.id), { banner: "online", quiet: false }, "85 s: the card is healthy and so is the banner")
    assert.equal(await db.claimJob(database), null, "and nobody may take the capture")
    await lastBeat(a.id, 95)
    assert.deepEqual(await shown(a.id), { banner: "offline", quiet: true }, "95 s: the banner and the card turn together")
    assert.equal((await db.getReference(database, a.id))!.reference.quietSince, (await db.getReference(database, a.id))!.reference.claimedAt)

    // An agent turned away for its version in that silence is not presence: the readers still see no agent checking in, and all of them know why.
    assert.equal(agentState(await db.getPresence(database)).kind, "offline")
    await db.noteRefusedAgent(database, 3)
    assert.deepEqual(await shown(a.id), { banner: "offline", quiet: true }, "turned away is not online")
    assert.equal((await db.getPresence(database)).refused?.outdated, "app")
    assert.equal(agentState(await db.getPresence(database)).kind, "refused")

    // Reclaim: the next agent that asks gets it at once, with a new lease; the first is fenced.
    const next = (await db.claimJob(database))!
    assert.equal(next.id, a.id)
    assert.notEqual(next.lease, a.job.lease)
    assert.equal(await db.renewLease(database, a.id, a.job.lease), false)
    await db.touchPresence(database, "busy", a.id) // what the claim route does
    assert.deepEqual(await shown(a.id), { banner: "online", quiet: false }, "the claim is itself a sign of life")
    assert.equal(agentState(await db.getPresence(database)).kind, "online", "an agent that is checking in wins over the refusal still on record")
    assert.ok((await db.getPresence(database)).refused, "which is still reported")

    // Stop and Pause settle on a silent agent at the same threshold, and wait for a live one.
    const live = await crawl("https://live.example")
    const gone = await crawl("https://gone.example")
    const pausing = await crawl("https://pausing.example")
    await lastBeat(live.id, 85)
    await lastBeat(gone.id, 95)
    await lastBeat(pausing.id, 95)
    assert.equal(await db.requestStop(database, live.id), true)
    assert.deepEqual({ status: (await row(live.id))!.status, control: (await row(live.id))!.capture_control }, { status: "capturing", control: "stop" }, "85 s: the agent is asked to stop, and Stop waits for it")
    assert.equal(await db.requestStop(database, gone.id), true)
    assert.deepEqual({ status: (await row(gone.id))!.status, control: (await row(gone.id))!.capture_control, lease: (await row(gone.id))!.capture_lease }, { status: "ready", control: null, lease: null }, "95 s: Stop settles with the pages saved")
    assert.equal(await db.requestPause(database, pausing.id), true)
    assert.deepEqual({ status: (await row(pausing.id))!.status, control: (await row(pausing.id))!.capture_control }, { status: "queued", control: "paused" }, "95 s: Pause parks it")
  } finally {
    await mf.dispose()
  }
})

test("a busy agent's presence is never older than its capture's heartbeat, so the banner cannot go offline before the card goes quiet", async () => {
  const { mf, database, ctx, env } = await setup()
  try {
    const call = (path: string, lease: string, body: unknown) => app.request(`https://snip.test/agent${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { authorization: "Bearer test-token", "content-type": "application/json", "x-snip-capture-protocol": "4", "x-snip-capture-lease": lease } }, env, ctx)
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single" })
    const job = (await db.claimJob(database))!
    await db.touchPresence(database, "busy", ref.id)
    // Presence was written 10 s ago, inside the idle throttle. A heartbeat and a progress report after it still move it.
    const tenAgo = new Date(Date.now() - 10_000).toISOString()
    await database.prepare("UPDATE worker_presence SET last_seen_at = ?").bind(tenAgo).run()
    for (const [path, body] of [["/heartbeat", { jobId: ref.id }], [`/jobs/${ref.id}/progress`, { message: "Capturing 1/1: /" }]] as const) {
      await database.prepare("UPDATE worker_presence SET last_seen_at = ?").bind(tenAgo).run()
      assert.equal((await call(path, job.lease, body)).status, 200)
      const seen = (await db.getPresence(database)).lastSeenAt!
      const claimed = (await db.getReference(database, ref.id))!.reference.claimedAt!
      assert.ok(seen >= claimed, `${path}: presence ${seen} is not older than the heartbeat ${claimed}`)
    }
    // Idle polling stays throttled: a second poll within 20 s writes nothing.
    await db.touchPresence(database, "idle", null)
    const idleAt = (await db.getPresence(database)).lastSeenAt
    await db.touchPresence(database, "idle", null)
    assert.equal((await db.getPresence(database)).lastSeenAt, idleAt)
  } finally {
    await mf.dispose()
  }
})

// ---------- A crawl with pages and no checkpoint is never resumed as if it had finished ----------

test("an in-flight crawl left by a protocol 3 agent, which saved pages but no checkpoint, is restarted from the root when it is reclaimed", async () => {
  const { mf, database, files, makeStale, row, pageCount } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 4 })
    const old = (await db.claimJob(database))!
    // A protocol 3 agent: two of four pages saved, and no `state` with either (the field is new in protocol 4).
    const first = page(ref.id, old.attempt, 0), second = page(ref.id, old.attempt, 1)
    for (const p of [first, second]) {
      assert.ok(await db.addPage(database, ref.id, old.lease, p))
      await files.put(p.desktopKey!, "x")
    }
    assert.equal((await row(ref.id))!.crawl_state, null, "nothing says where the crawl stood")
    // The Worker is upgraded; the old agent's next call is refused with 426 and the job goes stale.
    await makeStale(ref.id)

    const next = (await db.claimJob(database))!
    assert.equal(next.id, ref.id)
    // Never resumed from an empty queue, which an agent reads as "nothing left to visit" and completes with what it had.
    assert.equal(next.resume, null, "the crawl starts over from the root")
    assert.notEqual(next.attempt, old.attempt, "in files of its own")
    assert.notEqual(next.lease, old.lease)
    const after = (await row(ref.id))!
    assert.deepEqual({ status: after.status, pages: await pageCount(ref.id), counted: after.page_count }, { status: "capturing", pages: 2, counted: 2 }, "the pages of the cut-off attempt stay until the restart saves them again")
    const cover = await database.prepare("SELECT cover_key FROM refs WHERE id = ?").bind(ref.id).first<{ cover_key: string | null }>()
    assert.equal(cover!.cover_key, first.desktopThumbKey)
    assert.equal((await db.getReference(database, ref.id))!.reference.progress, "Starting capture")

    // Their files are kept through a sweep of the old attempt.
    await database.prepare("UPDATE capture_cleanup SET next_attempt = NULL").run()
    await db.cleanupRetiredFiles(database, files)
    assert.ok(await files.head(first.desktopKey!))
    assert.ok(await files.head(second.desktopKey!))

    // The restart can be finished like any capture: each page it saves replaces the old one at its path, and the old agent is fenced out.
    assert.equal(await db.addPage(database, ref.id, old.lease, page(ref.id, old.attempt, 2)), null)
    for (let ord = 0; ord < 4; ord++) assert.ok(await db.addPage(database, ref.id, next.lease, agentPage(ref.id, next.attempt, ord)))
    assert.equal(await pageCount(ref.id), 4)
    assert.equal((await database.prepare("SELECT count(*) AS n FROM pages WHERE reference_id = ? AND capture_attempt = ?").bind(ref.id, next.attempt).first<{ n: number }>())!.n, 4)
    await database.prepare("UPDATE capture_cleanup SET next_attempt = NULL").run()
    await db.cleanupRetiredFiles(database, files)
    assert.equal(await files.head(first.desktopKey!), null)
    assert.equal(await files.head(second.desktopKey!), null)
  } finally {
    await mf.dispose()
  }
})

test("a pause nobody saw, on a crawl with pages and no checkpoint, resumes as a restart from the root", async () => {
  const { mf, database, makeStale, pageCount } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 4 })
    const job = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, ref.id, job.lease, page(ref.id, job.attempt, 0)))
    assert.equal(await db.requestPause(database, ref.id), true)
    await makeStale(ref.id)
    // The pause settles on the next claim, from the pages and no checkpoint: the capture is parked, not handed out.
    assert.equal(await db.claimJob(database), null)
    assert.equal((await db.getReference(database, ref.id))!.reference.status, "paused")
    assert.equal(await db.resumeReference(database, ref.id), true)

    const resumed = (await db.claimJob(database))!
    assert.equal(resumed.resume, null)
    assert.notEqual(resumed.attempt, job.attempt)
    assert.equal(await pageCount(ref.id), 1, "the page stays until the restart saves its path again")
  } finally {
    await mf.dispose()
  }
})

test("a protocol 4 crawl whose checkpoint was lost is restarted too, and one whose checkpoint is stored is not", async () => {
  const { mf, database, makeStale, row, pageCount } = await setup()
  try {
    // The page and its checkpoint are one statement batch: a refused page stores neither.
    const kept = await db.createReference(database, { url: "https://kept.example", mode: "crawl", maxPages: 4 })
    const job = (await db.claimJob(database))!
    assert.equal(await db.addPage(database, kept.id, "not-the-lease", agentPage(kept.id, job.attempt, 0)), null)
    assert.equal((await row(kept.id))!.crawl_state, null)
    assert.ok(await db.addPage(database, kept.id, job.lease, agentPage(kept.id, job.attempt, 0)))
    assert.deepEqual(JSON.parse((await row(kept.id))!.crawl_state!), checkpointAfter(0), "saved with the page")
    await makeStale(kept.id)
    const resumed = (await db.claimJob(database))!
    assert.equal(resumed.attempt, job.attempt, "a stored checkpoint resumes in the same files")
    assert.deepEqual(resumed.resume?.queue, ["https://example.com/1"])
    assert.equal(resumed.resume?.captured, 1)
    assert.equal(await pageCount(kept.id), 1)

    // Whatever lost it (a page stored without one, a checkpoint cleared by hand), the rule is on what is stored: pages and no checkpoint restart.
    await db.completeJob(database, kept.id, resumed.lease, done)
    const lost = await db.createReference(database, { url: "https://lost.example", mode: "crawl", maxPages: 4 })
    const lostJob = (await db.claimJob(database))!
    assert.equal(lostJob.id, lost.id)
    assert.ok(await db.addPage(database, lost.id, lostJob.lease, agentPage(lost.id, lostJob.attempt, 0)))
    await database.prepare("UPDATE refs SET crawl_state = NULL WHERE id = ?").bind(lost.id).run()
    await makeStale(lost.id)
    const again = (await db.claimJob(database))!
    assert.equal(again.resume, null)
    assert.notEqual(again.attempt, lostJob.attempt)
    assert.equal(await pageCount(lost.id), 1, "the page stays until the restart saves its path again")
  } finally {
    await mf.dispose()
  }
})

// ---------- Many agents, crashing browsers and a failing claim ----------

/** Agent calls through the real routes, as the capture agent makes them. */
const agentCaller = (env: Env, ctx: ExecutionContext) => (path: string, lease: string | null, body: unknown = {}) =>
  app.request(`https://snip.test/agent${path}`, { method: "POST", body: JSON.stringify(body),
    headers: { authorization: "Bearer test-token", "content-type": "application/json", "x-snip-capture-protocol": "4", ...(lease ? { "x-snip-capture-lease": lease } : {}) } }, env, ctx)

for (const agents of [2, 4]) {
  test(`${agents} agents draining one queue at once: every capture is claimed exactly once, none is lost, and a lease that is no longer held is refused`, async () => {
    const { mf, database, ctx, env, makeStale, row } = await setup()
    try {
      const call = agentCaller(env, ctx)
      const jobs = 40
      const ids = new Set<string>()
      for (let n = 0; n < jobs; n++) ids.add((await db.createReference(database, { url: `https://example.com/${n}`, mode: "single" })).id)
      const claims: { agent: number; id: string; lease: string }[] = []
      await Promise.all(Array.from({ length: agents }, async (_, agent) => {
        for (;;) {
          const response = await call("/jobs/claim", null)
          if (response.status === 204) return
          assert.equal(response.status, 200)
          const job = (await response.json()) as Job
          claims.push({ agent, id: job.id, lease: job.lease })
          assert.equal((await call(`/jobs/${job.id}/complete`, job.lease, done)).status, 200, `agent ${agent} completes ${job.id}`)
        }
      }))
      const counts = new Map<string, number>()
      for (const { id } of claims) counts.set(id, (counts.get(id) ?? 0) + 1)
      assert.equal(claims.length, jobs, "one claim per capture")
      assert.deepEqual([...counts.values()].filter((n) => n !== 1), [], "no capture was handed to two agents")
      assert.deepEqual(new Set(counts.keys()), ids, "no capture was lost")
      for (const id of ids) assert.equal((await row(id))!.status, "ready")
      assert.ok(new Set(claims.map((c) => c.agent)).size > 1, "the agents really did share the queue")

      // A finished lease is fenced out.
      const late = claims[0]!
      assert.equal((await call(`/jobs/${late.id}/complete`, late.lease, done)).status, 410)
      assert.equal((await call(`/jobs/${late.id}/fail`, late.lease, { error: "late" })).status, 410)

      // One stale capture, every agent reclaiming it at the same moment: exactly one gets it, and the old lease is refused.
      const stale = await db.createReference(database, { url: "https://stale.example", mode: "single" })
      const old = (await db.claimJob(database))!
      await makeStale(stale.id)
      const raced = await Promise.all(Array.from({ length: agents }, () => call("/jobs/claim", null)))
      const winners = raced.filter((r) => r.status === 200)
      assert.equal(winners.length, 1, `${raced.map((r) => r.status)}: one agent wins the reclaim`)
      const winner = (await winners[0]!.json()) as Job
      assert.equal(winner.id, stale.id)
      assert.equal((await call(`/jobs/${stale.id}/complete`, old.lease, done)).status, 410, "the fenced-out agent's write is refused")
      assert.equal((await call(`/jobs/${stale.id}/complete`, winner.lease, done)).status, 200)
    } finally {
      await mf.dispose()
    }
  })
}

test("a crawl whose browser keeps dying before it saves a page is failed after three hand-backs, and the captures behind it run", async () => {
  const { mf, database, row } = await setup()
  try {
    const crasher = await db.createReference(database, { url: "https://crash.example", mode: "crawl", maxPages: 9 })
    const next = await db.createReference(database, { url: "https://next.example", mode: "single" })
    // The browser dies mid-page every time: the agent hands the crawl back (release) with nothing saved, and claims again.
    const seen: string[] = []
    for (let cycle = 0; cycle < 10; cycle++) {
      const job = await db.claimJob(database)
      if (!job || job.id !== crasher.id) { seen.push(job?.id ?? "none"); break }
      seen.push("crasher")
      assert.equal(await db.pauseJob(database, crasher.id, job.lease, state(0), true), "paused")
    }
    assert.deepEqual(seen, ["crasher", "crasher", "crasher", "crasher", next.id], "four tries, as for an agent that dies, then the queue moves on")
    const after = (await row(crasher.id))!
    assert.deepEqual({ status: after.status, error: after.error, lease: after.capture_lease }, { status: "failed", error: ABANDONED, lease: null })
  } finally {
    await mf.dispose()
  }
})

test("hand-backs that each saved a page, and a pause the user asked for, never count toward giving up", async () => {
  const { mf, database, row } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 20 })
    for (let ord = 0; ord < 6; ord++) {
      const job = (await db.claimJob(database))!
      assert.equal(job.id, ref.id)
      assert.ok(await db.addPage(database, ref.id, job.lease, agentPage(ref.id, job.attempt, ord)))
      assert.equal(await db.pauseJob(database, ref.id, job.lease, checkpointAfter(ord), true), "paused")
      assert.equal((await row(ref.id))!.status, "queued", `hand-back ${ord + 1} with a page goes back to the queue`)
    }
    for (let n = 0; n < 6; n++) {
      const job = (await db.claimJob(database))!
      assert.equal(await db.requestPause(database, ref.id), true)
      assert.equal(await db.pauseJob(database, ref.id, job.lease, checkpointAfter(5)), "paused")
      assert.equal((await db.getReference(database, ref.id))!.reference.status, "paused", `pause ${n + 1} parks it`)
      assert.equal(await db.resumeReference(database, ref.id), true)
    }
    assert.equal((await row(ref.id))!.page_count, 6)
  } finally {
    await mf.dispose()
  }
})

test("an agent whose claim fails on the server is still reported as running, not offline", async () => {
  const { mf, database, ctx, env } = await setup()
  try {
    const call = agentCaller(env, ctx)
    await db.createReference(database, { url: "https://example.com", mode: "single" })
    await database.prepare("UPDATE worker_presence SET last_seen_at = ?").bind(new Date(Date.now() - 10 * 60_000).toISOString()).run()
    await db.touchPresence(database, "idle", null)
    await database.prepare("UPDATE worker_presence SET last_seen_at = ?").bind(new Date(Date.now() - 10 * 60_000).toISOString()).run()
    assert.equal(agentState(await db.getPresence(database)).kind, "offline", "the agent has been quiet for ten minutes")
    // A server-side fault in the claim: the table it records retired files in is gone.
    await database.prepare("DROP TABLE capture_cleanup").run()
    const original = console.error
    console.error = () => {}
    try {
      assert.equal((await call("/jobs/claim", null)).status, 500)
    } finally {
      console.error = original
    }
    assert.equal(agentState(await db.getPresence(database)).kind, "online", "the agent that just asked for work is running")
  } finally {
    await mf.dispose()
  }
})
