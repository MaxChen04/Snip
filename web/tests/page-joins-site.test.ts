import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import type { JobComplete, PageUpload, Reference } from "../shared/types"

// The page is the save: saving a page of a site that is already saved adds it to that site's one website, as a run of it,
// instead of making another website. A busy website saves it next. A crawl runs from the page asked for.

const done: JobComplete = { title: null, description: null, favicon: null, coverKey: null, tokens: null }

function page(id: string, attempt: string, ord: number, url: string, extra: Partial<PageUpload> = {}): PageUpload {
  const dir = `refs/${id}/${attempt}/p${ord}/`
  return { url, path: new URL(url).pathname, title: `Page ${new URL(url).pathname}`, ord,
    desktopKey: `${dir}desktop.jpg`, desktopThumbKey: `${dir}desktop-thumb.jpg`, desktopWidth: 100, desktopHeight: 100,
    mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: `${dir}page.html`, stylesKey: null, tokens: null, animations: [], ...extra }
}

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = (await mf.getD1Database("DB")) as unknown as D1Database
  await applyMigrations(database)
  const env = { DB: database, SESSION_SECRET: "test-secret", DEV_LOGIN: "max" } as unknown as Env
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  const add = async (url: string, extra: Record<string, unknown> = {}) => {
    const res = await app.request("http://localhost/api/references", { method: "POST", body: JSON.stringify({ url, mode: "single", ...extra }), headers: { "content-type": "application/json" } }, env, ctx)
    return { status: res.status, body: (await res.json()) as Reference & { run: number; pageUrl: string; error?: string; existing?: Reference } }
  }
  /** Runs the next capture to the end, saving the one page it was asked for. */
  const capture = async (title: string | null = null) => {
    const job = (await db.claimJob(database))!
    assert.ok(await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 0, job.url)))
    assert.ok(await db.completeJob(database, job.id, job.lease, { ...done, title, description: `About ${title}`, favicon: `refs/${job.id}/${job.attempt}/icon.png` }))
    return job
  }
  const websites = async () => (await database.prepare("SELECT id FROM refs").all<{ id: string }>()).results.length
  return { mf, database, add, capture, websites }
}

test("a second page of a saved site is saved into that site's website, not a new one, and keeps the website's name", async () => {
  const { mf, database, add, capture, websites } = await setup()
  try {
    const home = await add("https://www.w3.org/")
    assert.equal(home.status, 201)
    await capture("W3C")
    const standards = await add("https://w3.org/standards")
    assert.equal(standards.status, 201)
    assert.equal(standards.body.id, home.body.id, "the page joins the saved website, www. or not")
    assert.equal(standards.body.run, 2)
    assert.equal(standards.body.pageUrl, "https://w3.org/standards")
    assert.equal(standards.body.runUrl, "https://w3.org/standards")
    assert.equal(await websites(), 1)

    const job = (await db.claimJob(database))!
    assert.deepEqual([job.id, job.url, job.mode, job.maxPages], [home.body.id, "https://w3.org/standards", "single", 1], "the agent saves exactly the page asked for")
    assert.ok(await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 0, job.url)))
    assert.ok(await db.completeJob(database, job.id, job.lease, { ...done, title: "Standards | W3C", description: "Standards", favicon: `refs/${job.id}/${job.attempt}/icon.png` }))

    const { reference, pages } = (await db.getReference(database, home.body.id))!
    assert.deepEqual(pages.map((p) => [p.path, p.savedRun]).sort(), [["/", 1], ["/standards", 2]], "both pages, each with the run that saved it")
    assert.equal(reference.status, "ready")
    assert.equal(reference.title, "W3C", "a page added to the site doesn't rename the website")
    assert.equal(reference.description, "About W3C")
    assert.match(reference.favicon!, new RegExp(`^refs/${home.body.id}/[^/]+/icon.png$`))
    assert.notEqual(reference.favicon, `refs/${job.id}/${job.attempt}/icon.png`, "nor replaces its icon")
    assert.equal(reference.pageCount, 2)

    assert.equal((await add("https://w3.org/standards/")).status, 409, "the saved page opens instead of saving again")
    assert.equal((await add("https://app.w3.org/")).body.id !== home.body.id, true, "another host is its own website (Snip#147: a part of the site)")
    assert.equal(await websites(), 2)
  } finally {
    await mf.dispose()
  }
})

test("pages asked for while the website is busy are saved next, in order, once each; cancelling one takes it out of line", async () => {
  const { mf, database, add, capture } = await setup()
  try {
    const home = await add("https://site.example/")
    const running = (await db.claimJob(database))!
    const a = await add("https://site.example/a")
    const b = await add("https://site.example/b")
    const c = await add("https://site.example/c")
    assert.deepEqual([a.body.run, b.body.run, c.body.run], [2, 3, 4])
    assert.deepEqual(a.body.pending, ["https://site.example/a"])
    const again = await add("https://site.example/b")
    assert.deepEqual([again.status, again.body.existing?.id], [409, home.body.id], "a waiting page counts as on its way, and asking again changes nothing")
    assert.equal((await db.saveToSite(database, { url: "https://site.example/b", mode: "single" })).run, 3, "even past the check")
    assert.deepEqual((await db.getReferenceRecord(database, home.body.id))!.pending, ["https://site.example/a", "https://site.example/b", "https://site.example/c"])
    assert.equal(await db.otherRun(database, home.body.id, 3), "waiting")

    assert.equal(await db.cancelReference(database, home.body.id, 3), true)
    assert.deepEqual((await db.getReferenceRecord(database, home.body.id))!.pending, ["https://site.example/a", "https://site.example/c"])

    assert.ok(await db.addPage(database, running.id, running.lease, page(running.id, running.attempt, 0, running.url)))
    assert.ok(await db.completeJob(database, running.id, running.lease, done))
    const next = (await db.getReferenceRecord(database, home.body.id))!
    assert.deepEqual([next.status, next.captureRun, next.runUrl, next.pending], ["queued", 2, "https://site.example/a", ["https://site.example/c"]], "the next page starts as soon as the website is free")
    assert.deepEqual(await db.otherRun(database, home.body.id, 1), { status: "ready", error: null, cancelled: false }, "how the earlier run ended is kept")

    const second = (await db.claimJob(database))!
    assert.equal(second.url, "https://site.example/a")
    assert.ok(await db.failJob(database, second.id, second.lease, "net::ERR_CONNECTION_RESET"))
    const afterFail = (await db.getReferenceRecord(database, home.body.id))!
    assert.deepEqual([afterFail.captureRun, afterFail.runUrl, afterFail.pending], [4, "https://site.example/c", []], "a failed page doesn't hold up the next")
    assert.deepEqual(await db.otherRun(database, home.body.id, 2), { status: "ready", error: "net::ERR_CONNECTION_RESET", cancelled: false }, "a page that failed on a website with pages leaves it ready, with the error")
    await capture()
    const { reference, pages } = (await db.getReference(database, home.body.id))!
    assert.deepEqual(pages.map((p) => p.path).sort(), ["/", "/c"])
    assert.deepEqual([reference.status, reference.error, reference.pending], ["ready", null, []])
  } finally {
    await mf.dispose()
  }
})

test("a page that can't be saved leaves the website as it was, ready, naming the page and the error", async () => {
  const { mf, database, add, capture } = await setup()
  try {
    const home = await add("https://site.example/")
    await capture("Site")
    await add("https://site.example/broken")
    const job = (await db.claimJob(database))!
    assert.ok(await db.failJob(database, job.id, job.lease, "HTTP 500"))
    const { reference, pages } = (await db.getReference(database, home.body.id))!
    assert.deepEqual([reference.status, reference.error, reference.runUrl, reference.title], ["ready", "HTTP 500", "https://site.example/broken", "Site"])
    assert.deepEqual(pages.map((p) => p.path), ["/"])
  } finally {
    await mf.dispose()
  }
})

test("saving linked pages crawls the saved website from the page asked for, and the website's own recapture runs its address again", async () => {
  const { mf, database, add, capture } = await setup()
  try {
    const home = await add("https://site.example/")
    await capture("Site")
    const crawl = await add("https://site.example/docs/intro", { mode: "crawl", maxPages: 25 })
    assert.equal(crawl.body.id, home.body.id)
    const job = (await db.claimJob(database))!
    assert.deepEqual([job.url, job.mode, job.maxPages], ["https://site.example/docs/intro", "crawl", 25], "starts at the page, never at /")
    assert.ok(await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 0, job.url)))
    assert.ok(await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 1, "https://site.example/docs/next")))
    assert.ok(await db.completeJob(database, job.id, job.lease, done))
    const { reference, pages } = (await db.getReference(database, home.body.id))!
    assert.deepEqual(pages.filter((p) => p.savedRun === crawl.body.run).map((p) => p.path).sort(), ["/docs/intro", "/docs/next"], "the crawl's own pages carry its run")
    assert.equal(reference.mode, "single", "the website's own capture is unchanged")

    assert.equal(await db.requeueReference(database, home.body.id), true)
    const again = (await db.claimJob(database))!
    assert.deepEqual([again.url, again.mode], ["https://site.example/", "single"])
  } finally {
    await mf.dispose()
  }
})

test("a page saved signed in on a public website is marked so, and the website is withheld from agents until allowed", async () => {
  const { mf, database, add, capture } = await setup()
  try {
    const home = await add("https://docs.google.com/")
    await capture("Docs")
    assert.equal((await db.withheldReferenceIds(database)).has(home.body.id), false)
    await add("https://docs.google.com/document/d/1", { options: { signedIn: true } })
    assert.equal((await db.withheldReferenceIds(database)).has(home.body.id), true, "withheld from the moment it is asked for")
    const job = (await db.claimJob(database))!
    assert.equal(job.options?.signedIn, true)
    assert.ok(await db.addPage(database, job.id, job.lease, page(job.id, job.attempt, 0, job.url)))
    assert.ok(await db.completeJob(database, job.id, job.lease, done))
    const pages = (await db.getReference(database, home.body.id))!.pages
    assert.deepEqual(pages.map((p) => [p.path, p.signedIn]).sort(), [["/", false], ["/document/d/1", true]])
    assert.equal((await db.withheldReferenceIds(database)).has(home.body.id), true)
  } finally {
    await mf.dispose()
  }
})
