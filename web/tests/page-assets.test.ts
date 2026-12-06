import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import type { AssetStorage, Job, Page, PageAsset, PageAssetUpload, PageUpload, SavedImage } from "../shared/types"
import { DEFAULT_ASSET_LIMIT_BYTES } from "../shared/types"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { UNSAFE_SVG } from "../worker/assets"
import { applyMigrations } from "./helpers/d1"

// A page's assets end to end on real local D1 and R2: what the agent may store and send, what the app reads back, the storage limit
// that stops collection, sign-in captures that keep nothing, and deletion taking everything with the website.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")
const WEBP = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64")
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>')
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex")

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = (await mf.getD1Database("DB")) as unknown as D1Database
  const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
  await applyMigrations(database)
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max", CAPTURE_TOKEN: "test-token" } as unknown as Env
  const agentHeaders = (lease: string) => ({ authorization: "Bearer test-token", "x-snip-capture-protocol": "4", "x-snip-capture-lease": lease })
  const claim = async () => {
    const res = await app.request("https://snip.test/agent/jobs/claim", { method: "POST", headers: agentHeaders("") }, env, ctx)
    assert.equal(res.status, 200)
    return (await res.json()) as Job
  }
  const put = (job: Job, key: string, body: Uint8Array, type = "text/html") =>
    app.request(`https://snip.test/agent/files/${key}`, { method: "PUT", body, headers: { ...agentHeaders(job.lease), "content-type": type } }, env, ctx)
  const addPage = (job: Job, page: PageUpload) =>
    app.request(`https://snip.test/agent/jobs/${job.id}/pages`, { method: "POST", body: JSON.stringify(page), headers: { ...agentHeaders(job.lease), "content-type": "application/json" } }, env, ctx)
  const get = async <T>(path: string, init?: RequestInit) => {
    const res = await app.request(`http://localhost${path}`, init, env, ctx)
    assert.ok(res.ok, `${path}: ${res.status} ${await res.clone().text()}`)
    return (await res.json()) as T
  }
  return { mf, database, files, env, ctx, claim, put, addPage, get }
}

const page = (ord: number, extra: Partial<PageUpload> = {}): PageUpload => ({
  url: `https://example.com/${ord}`, path: `/${ord}`, title: `Page ${ord}`, ord,
  desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null, mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
  snapshotKey: null, stylesKey: null, tokens: null, animations: [], ...extra,
})

const asset = (prefix: string, bytes: Uint8Array, ext: string, extra: Partial<PageAssetUpload> = {}): PageAssetUpload => ({
  sha256: sha(bytes), key: `${prefix}assets/${sha(bytes)}.${ext}`, thumbKey: null, mime: ext === "svg" ? "image/svg+xml" : `image/${ext}`, bytes: bytes.length, thumbBytes: 0,
  width: 1, height: 1, role: "image", source: "img", url: `https://cdn.example.com/a.${ext}`, alt: null, section: 0, rect: [0, 0, 10, 10], visible: true, uses: 1, ...extra,
})

test("the agent stores a page's assets under its capture, checked, and the app reads them back by page, section and website", async () => {
  const { mf, database, files, claim, put, addPage, get, env, ctx } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 5 })
    const job = await claim()
    assert.ok(job.features?.includes("assets"), "the Worker advertises assets")
    assert.equal(job.assetBudget, DEFAULT_ASSET_LIMIT_BYTES, "an empty library has its whole default limit to spend")
    const prefix = `refs/${ref.id}/${job.attempt}/`

    // Files: named by their own hash, typed by their name, SVG without anything active, within the cap.
    assert.equal((await put(job, `${prefix}assets/${sha(PNG)}.png`, PNG)).status, 200)
    const stored = await files.get(`${prefix}assets/${sha(PNG)}.png`)
    assert.equal(stored?.httpMetadata?.contentType, "image/png", "the agent's content type is not trusted")
    assert.equal((await put(job, `${prefix}assets/${sha(SVG)}.svg`, SVG)).status, 200)
    assert.equal((await put(job, `${prefix}assets/${sha(WEBP)}-thumb.webp`, WEBP)).status, 200)
    assert.deepEqual([(await put(job, `${prefix}assets/${sha(WEBP)}.png`, PNG)).status], [400], "bytes that don't hash to the name are refused")
    const evil = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
    assert.equal((await put(job, `${prefix}assets/${sha(evil)}.svg`, evil)).status, 400, "active SVG is refused")
    assert.equal(await files.get(`${prefix}assets/${sha(evil)}.svg`), null)
    const huge = new Uint8Array(4 * 1024 * 1024 + 1)
    assert.equal((await put(job, `${prefix}assets/${sha(huge)}.png`, huge)).status, 413)
    for (const key of [`${prefix}assets/${sha(PNG)}.html`, `${prefix}assets/sub/${sha(PNG)}.png`, `${prefix}assets/${sha(PNG).toUpperCase()}.png`])
      assert.ok([400, 404].includes((await put(job, key, PNG)).status), key)

    // Served as an inert file with no scripts, even an SVG opened on its own.
    const served = await app.request(`http://localhost/files/${prefix}assets/${sha(SVG)}.svg`, {}, env, ctx)
    assert.equal(served.status, 200)
    assert.match(served.headers.get("content-security-policy") ?? "", /sandbox/)
    assert.equal(served.headers.get("content-type"), "image/svg+xml")

    const logo = asset(prefix, SVG, "svg", { role: "logo", source: "svg", url: null, section: 0, alt: "Example" })
    const hero = asset(prefix, PNG, "png", { thumbKey: `${prefix}assets/${sha(WEBP)}-thumb.webp`, thumbBytes: WEBP.length, section: 1 })
    const video: PageAssetUpload = { ...asset(prefix, PNG, "png"), sha256: null, key: null, bytes: 0, mime: "video/mp4", role: "video", source: "video", url: "https://cdn.example.com/v.mp4", section: 1 }
    assert.equal((await addPage(job, page(0, { assets: [logo, hero, video], assetsStatus: "collected" }))).status, 200)
    // The second page shares the hero file: stored once, listed once for the website with both pages counted.
    assert.equal((await addPage(job, page(1, { assets: [{ ...hero, section: null, visible: false, rect: null }], assetsStatus: "collected" }))).status, 200)
    // A page from an older agent says nothing about assets.
    assert.equal((await addPage(job, page(2))).status, 200)

    const { pages } = await get<{ pages: Page[] }>(`/api/references/${ref.id}`)
    assert.deepEqual(pages.map((p) => [p.assetsStatus, p.assetCount]), [["collected", 3], ["collected", 1], [null, 0]])
    const first = await get<{ status: string; items: PageAsset[] }>(`/api/pages/${pages[0]!.id}/assets`)
    assert.equal(first.status, "collected")
    assert.deepEqual(first.items.map((a) => [a.role, a.source, a.section, a.key === null]), [["logo", "svg", 0, false], ["image", "img", 1, false], ["video", "video", 1, true]])
    assert.deepEqual(first.items[1]!.rect, [0, 0, 10, 10])
    assert.deepEqual((await get<{ items: PageAsset[] }>(`/api/pages/${pages[0]!.id}/assets?section=1`)).items.map((a) => a.role), ["image", "video"])
    assert.deepEqual((await get<{ items: PageAsset[] }>(`/api/pages/${pages[0]!.id}/assets?role=logo`)).items.length, 1)
    assert.equal((await get<{ status: string | null }>(`/api/pages/${pages[2]!.id}/assets`)).status, null, "an old page says its assets were never kept")
    type SiteList = { items: (PageAsset & { pages: number })[]; total: number; statuses: Record<string, number>; roles: Record<string, number> }
    const site = await get<SiteList>(`/api/references/${ref.id}/assets`)
    assert.deepEqual(site.items.map((a) => [a.role, a.pages]), [["logo", 1], ["image", 2], ["video", 1]])
    assert.deepEqual(site.statuses, { collected: 2, none: 1 })
    assert.deepEqual(site.roles, { image: 1, logo: 1, video: 1 }, "the image used on two pages counts once")
    // The app's Motion filter asks for two roles at once; an unknown name among them is dropped (alone, it filters nothing, as before).
    const motion = await get<SiteList>(`/api/references/${ref.id}/assets?role=animation,video,nope`)
    assert.deepEqual([motion.items.map((a) => a.role), motion.total], [["video"], 1])
    assert.deepEqual((await get<SiteList>(`/api/references/${ref.id}/assets?role=logo`)).items.map((a) => a.role), ["logo"])

    // Storage counts each stored file once, thumbnails included, against the limit; a lower limit leaves less budget at the next claim.
    const used = SVG.length + PNG.length + WEBP.length
    assert.deepEqual(await get<AssetStorage>("/api/assets/storage"), { usedBytes: used, limitBytes: DEFAULT_ASSET_LIMIT_BYTES, full: false })
    const body = (limitBytes: unknown) => ({ method: "PUT", body: JSON.stringify({ limitBytes }), headers: { "content-type": "application/json" } })
    for (const bad of [-1, 1.5, "5", null, 2 * 1024 ** 4])
      assert.equal((await app.request("http://localhost/api/assets/storage", body(bad), env, ctx)).status, 400, String(bad))
    assert.deepEqual(await get<AssetStorage>("/api/assets/storage", body(used)), { usedBytes: used, limitBytes: used, full: true })
    await db.completeJob(database, ref.id, job.lease, { title: null, description: null, favicon: null, coverKey: null, tokens: null })

    // Moves and pulls check every library table's rows.
    const counts = await db.tableCounts(database)
    assert.equal(counts.tables.page_assets, 4)
    assert.equal(counts.tables.library_settings, 1)

    // Bad assets are refused and save no page.
    const ref2 = await db.createReference(database, { url: "https://other.example", mode: "single" })
    const job2 = await claim()
    assert.equal(job2.id, ref2.id)
    assert.equal(job2.assetBudget, 0, "a full library has nothing left to spend")
    const p2 = `refs/${ref2.id}/${job2.attempt}/`
    for (const bad of [
      [asset(prefix, PNG, "png")], // another capture's file
      [{ ...asset(p2, PNG, "png"), role: "photo" }],
      [{ ...asset(p2, PNG, "png"), url: "javascript:alert(1)" }],
      [{ ...asset(p2, PNG, "png"), sha256: sha(SVG) }],
      [{ ...asset(p2, PNG, "png"), bytes: 5 * 1024 * 1024 }],
      [{ ...asset(p2, PNG, "png"), key: null }],
      Array.from({ length: 3 }, (_, i) => asset(p2, Buffer.from(`x${i}`), "png", { bytes: 3 * 1024 * 1024 })), // over the page cap
      "nope",
    ]) assert.equal((await addPage(job2, page(0, { assets: bad as PageAssetUpload[], assetsStatus: "collected" }))).status, 400, JSON.stringify(bad).slice(0, 80))
    assert.equal((await addPage(job2, page(0, { assets: [], assetsStatus: "full" as never }))).status, 400)
    assert.equal((await addPage(job2, page(0, { assets: [], assetsStatus: "limit" }))).status, 200)
    assert.equal((await database.prepare("SELECT count(*) AS n FROM pages WHERE reference_id = ?").bind(ref2.id).first<{ n: number }>())!.n, 1)

    // Deleting the website takes its asset rows now and its files with the capture's prefix.
    await db.deleteReference(database, ref.id)
    assert.equal((await database.prepare("SELECT count(*) AS n FROM page_assets WHERE reference_id = ?").bind(ref.id).first<{ n: number }>())!.n, 0)
    await db.cleanupRetiredFiles(database, files)
    assert.equal((await files.list({ prefix: `refs/${ref.id}/` })).objects.length, 0)
  } finally {
    await mf.dispose()
  }
})

test("cancelling a capture keeps the assets of the pages it already saved and retires the rest", async () => {
  const { mf, database, files, claim, put, addPage } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 5 })
    const job = await claim()
    const prefix = `refs/${ref.id}/${job.attempt}/`
    const thumb = `${prefix}assets/${sha(WEBP)}-thumb.webp`
    await put(job, `${prefix}assets/${sha(PNG)}.png`, PNG)
    await put(job, thumb, WEBP)
    assert.equal((await addPage(job, page(0, { assets: [asset(prefix, PNG, "png", { thumbKey: thumb, thumbBytes: WEBP.length })], assetsStatus: "collected" }))).status, 200)
    // The next page's asset was uploaded but the page never committed.
    await put(job, `${prefix}assets/${sha(SVG)}.svg`, SVG)
    const { capture_run } = (await database.prepare("SELECT capture_run FROM refs WHERE id = ?").bind(ref.id).first<{ capture_run: number }>())!
    assert.ok(await db.cancelReference(database, ref.id, capture_run))
    await db.cleanupRetiredFiles(database, files)
    const left = (await files.list({ prefix: `${prefix}assets/` })).objects.map((o) => o.key).sort()
    assert.deepEqual(left, [`${prefix}assets/${sha(PNG)}.png`, thumb].sort())
    assert.equal((await database.prepare("SELECT count(*) AS n FROM page_assets WHERE reference_id = ?").bind(ref.id).first<{ n: number }>())!.n, 1)
  } finally {
    await mf.dispose()
  }
})

test("a capture made with a saved sign-in keeps no assets, whatever the agent sends", async () => {
  const { mf, database, claim, put, addPage, get } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single", options: { signedIn: true } })
    const job = await claim()
    const prefix = `refs/${ref.id}/${job.attempt}/`
    assert.equal((await put(job, `${prefix}assets/${sha(PNG)}.png`, PNG)).status, 200)
    assert.equal((await addPage(job, page(0, { assets: [asset(prefix, PNG, "png")], assetsStatus: "collected" }))).status, 200)
    const { pages } = await get<{ pages: Page[] }>(`/api/references/${ref.id}`)
    assert.deepEqual([pages[0]!.assetsStatus, pages[0]!.assetCount], ["signed-in", 0])
    assert.deepEqual((await get<{ status: string; items: unknown[] }>(`/api/pages/${pages[0]!.id}/assets`)), { status: "signed-in", items: [] })
  } finally {
    await mf.dispose()
  }
})

test("an image saved from a page's assets keeps its link to the page and section", async () => {
  const { mf, database, claim, put, addPage, get, env, ctx } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single" })
    const job = await claim()
    const prefix = `refs/${ref.id}/${job.attempt}/`
    await put(job, `${prefix}assets/${sha(PNG)}.png`, PNG)
    await addPage(job, page(0, { assets: [asset(prefix, PNG, "png", { section: 2 })], assetsStatus: "collected" }))
    const { pages } = await get<{ pages: Page[] }>(`/api/references/${ref.id}`)
    const [a] = (await get<{ items: PageAsset[] }>(`/api/pages/${pages[0]!.id}/assets`)).items
    const form = (assetId: string) => {
      const f = new FormData()
      f.set("file", new Blob([PNG], { type: "image/png" }), "a.png")
      f.set("thumb", new Blob([WEBP], { type: "image/webp" }), "thumb.webp")
      f.set("width", "1")
      f.set("height", "1")
      f.set("assetId", assetId)
      return f
    }
    const res = await app.request("http://localhost/api/images", { method: "POST", body: form(a!.id), headers: { origin: "http://localhost" } }, env, ctx)
    assert.equal(res.status, 201, await res.clone().text())
    const saved = (await res.json()) as SavedImage
    assert.deepEqual(saved.source, { assetId: a!.id, pageId: pages[0]!.id, referenceId: ref.id, section: 2, url: "https://cdn.example.com/a.png" })
    assert.equal((await app.request("http://localhost/api/images", { method: "POST", body: form("missing"), headers: { origin: "http://localhost" } }, env, ctx)).status, 400)
    // Deleting the website leaves the saved image, and its own files, in place.
    await db.deleteReference(database, ref.id)
    const after = await get<{ items: SavedImage[] }>("/api/images")
    assert.deepEqual(after.items.map((i) => i.id), [saved.id])
  } finally {
    await mf.dispose()
  }
})

test("the unsafe-SVG check catches script, handlers and external entities, and passes plain drawings", () => {
  for (const bad of ["<script>x</script>", '<svg onload="x">', "<a href=\"javascript:x\">", "<foreignObject>", '<!ENTITY x SYSTEM "file:///etc/passwd">', "<iframe src=x>", '<svg ONCLICK = "x">'])
    assert.ok(UNSAFE_SVG.test(bad), bad)
  for (const good of [SVG.toString(), '<svg><use href="#a"/><style>.on{fill:red}</style><g data-online="1"/></svg>'])
    assert.ok(!UNSAFE_SVG.test(good), good)
})
