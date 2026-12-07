import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import type { Job, PageAssetUpload, PageUpload } from "../shared/types"
import { app } from "../worker/app"
import { mcpApiHandler } from "../worker/mcp"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"

// Page assets over MCP: a capture with assets stored through the agent API, read back by get_page, search_pages and
// get_reference. Every argument is optional, so a client that never asks for assets sees exactly what it saw before.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")
const PNG2 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64")
const WEBP = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64")
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>')
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex")

const ITEM_KEYS = ["id", "role", "source", "section", "sectionLabel", "mime", "width", "height", "bytes", "alt", "sourceUrl", "visible", "uses", "fileUrl", "previewUrl"]

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = (await mf.getD1Database("DB")) as unknown as D1Database
  const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
  await applyMigrations(database)
  // Background work (the search index's upkeep) is kept, so a test can wait for it instead of racing it.
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {} } as unknown as ExecutionContext
  const settle = async () => { while (pending.length) await Promise.allSettled(pending.splice(0)) }
  const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", CAPTURE_TOKEN: "test-token" } as unknown as Env
  const agentHeaders = (lease: string) => ({ authorization: "Bearer test-token", "x-snip-capture-protocol": "4", "x-snip-capture-lease": lease })
  const agent = async (path: string, lease: string, body: BodyInit, type: string) => {
    const res = await app.request(`https://snip.test/agent/${path}`, { method: path.startsWith("files/") ? "PUT" : "POST", body, headers: { ...agentHeaders(lease), "content-type": type } }, env, ctx)
    assert.equal(res.status, 200, `${path}: ${await res.clone().text()}`)
    return res
  }
  async function rpc(method: string, params: Record<string, unknown>) {
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    const response = await mcpApiHandler.fetch(request, env, { waitUntil(p: Promise<unknown>) { pending.push(p) }, props: { ownerId: "max" } } as unknown as ExecutionContext)
    const body = await response.text()
    const line = body.split("\n").find((l) => l.startsWith("data: "))
    const parsed = JSON.parse(line ? line.slice(6) : body)
    return (parsed.result ?? { isError: true, error: parsed.error }) as Record<string, any>
  }
  const result = (name: string, args: Record<string, unknown>) => rpc("tools/call", { name, arguments: args })
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await result(name, args)
    assert.ok(!res.isError, `${name} ${JSON.stringify(args)}: ${JSON.stringify(res)}`)
    return res.structuredContent as Record<string, any>
  }

  // One website of four pages: the first uses every kind of asset, the second shares its hero image, the third was
  // captured when the library was full, and the fourth by an agent from before assets were kept.
  const ref = await db.createReference(database, { url: "https://orbitly.test", mode: "crawl", maxPages: 5 })
  const claim = await app.request("https://snip.test/agent/jobs/claim", { method: "POST", headers: agentHeaders("") }, env, ctx)
  const job = (await claim.json()) as Job
  const prefix = `refs/${ref.id}/${job.attempt}/`
  for (const [name, body] of [[`${sha(SVG)}.svg`, SVG], [`${sha(PNG)}.png`, PNG], [`${sha(PNG2)}.png`, PNG2], [`${sha(WEBP)}-thumb.webp`, WEBP]] as const)
    await agent(`files/${prefix}assets/${name}`, job.lease, body, "application/octet-stream")
  const asset = (bytes: Uint8Array, ext: string, extra: Partial<PageAssetUpload>): PageAssetUpload => ({
    sha256: sha(bytes), key: `${prefix}assets/${sha(bytes)}.${ext}`, thumbKey: null, mime: ext === "svg" ? "image/svg+xml" : `image/${ext}`, bytes: bytes.length, thumbBytes: 0,
    width: 24, height: 24, role: "image", source: "img", url: `https://cdn.orbitly.test/a.${ext}`, alt: null, section: 0, rect: [0, 0, 24, 24], visible: true, uses: 1, ...extra,
  })
  const logo = asset(SVG, "svg", { role: "logo", source: "svg", url: null, alt: "Orbitly" })
  const icon = asset(PNG2, "png", { role: "icon", section: 0 })
  const hero = asset(PNG, "png", { thumbKey: `${prefix}assets/${sha(WEBP)}-thumb.webp`, thumbBytes: WEBP.length, section: 1, width: 1200, height: 600 })
  const video: PageAssetUpload = { ...asset(PNG, "png", {}), sha256: null, key: null, bytes: 0, mime: "video/mp4", role: "video", source: "video", url: "https://cdn.orbitly.test/v.mp4", section: 1 }
  const page = (ord: number, extra: Partial<PageUpload> = {}): PageUpload => ({
    url: `https://orbitly.test/${ord}`, path: `/${ord}`, title: `Orbitly page ${ord}`, ord,
    desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null, mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
    snapshotKey: null, stylesKey: null, tokens: null, animations: [], ...extra,
  })
  const sections = [
    { kind: "header" as const, label: "Top navigation", y: 0, height: 80, key: `${prefix}p0/s0.jpg` },
    { kind: "hero" as const, label: "Launch hero", y: 80, height: 600, key: `${prefix}p0/s1.jpg` },
  ]
  const ids: string[] = []
  for (const p of [
    page(0, { sections, text: { body: "Pricing plans for teams" }, assets: [logo, icon, hero, video], assetsStatus: "collected" }),
    page(1, { text: { body: "Pricing for enterprise" }, assets: [{ ...hero, section: null, visible: false, rect: null }], assetsStatus: "collected" }),
    page(2, { assets: [], assetsStatus: "limit" }),
    page(3),
  ]) ids.push(((await (await agent(`jobs/${job.id}/pages`, job.lease, JSON.stringify(p), "application/json")).json()) as { id: string }).id)
  await db.completeJob(database, ref.id, job.lease, { title: "Orbitly", description: null, favicon: null, coverKey: null, tokens: null })
  // Background work still running against the database would hit a disposed Miniflare, so it finishes first.
  const close = async () => { await settle(); await mf.dispose() }
  return { close, database, rpc, result, call, settle, agent, agentHeaders, env, ctx, refId: ref.id, ids, page, asset }
}

test("without the new arguments get_page, search_pages and get_reference answer as before", async () => {
  const { close, rpc, call, ids, refId } = await setup()
  try {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } })
    assert.match(init.instructions, /get_reference part "assets"/)
    assert.match(init.instructions, /copyrighted by their sites/)
    const { tools } = await rpc("tools/list", {})
    assert.equal(tools.length, 18, "no new tools")
    const schema = (name: string) => (tools as { name: string; inputSchema: { properties: Record<string, any>; required?: string[] } }[]).find((t) => t.name === name)!.inputSchema
    for (const [name, args] of [["get_page", ["include_assets", "asset_role", "assets_limit", "assets_offset", "asset"]], ["search_pages", ["asset_role"]], ["get_reference", ["asset_role"]]] as const) {
      for (const arg of args) assert.ok(schema(name).properties[arg], `${name} has ${arg}`)
      for (const arg of args) assert.ok(!(schema(name).required ?? []).includes(arg), `${name} ${arg} is optional`)
    }
    assert.deepEqual(schema("get_page").required, ["page_id"])
    assert.ok(schema("get_reference").properties.part.enum.includes("assets"))

    const plain = await call("get_page", { page_id: ids[0] })
    assert.ok(!("assets" in plain) && !("asset" in plain), "no assets unless asked for")
    assert.equal(plain.image.viewport, "desktop", "the desktop screenshot is still inlined by default")
    const listed = await call("search_pages", { reference_id: refId })
    assert.equal(listed.items.length, 4)
    assert.ok(listed.items.every((p: Record<string, unknown>) => !("assetCount" in p)), "search results are unchanged without asset_role")
    const ranked = await call("search_pages", { query: "pricing" })
    assert.ok(ranked.items.length >= 1)
    assert.ok(ranked.items.every((p: Record<string, unknown>) => !("assetCount" in p)))
    const overview = await call("get_reference", { id: refId, part: "overview" })
    assert.ok(!("assets" in overview))
  } finally {
    await close()
  }
})

test("get_page include_assets lists a page's assets with signed URLs, bounded and filtered by section and role", async () => {
  const { close, result, call, ids } = await setup()
  try {
    const all = await call("get_page", { page_id: ids[0], image: "none", include_assets: true })
    assert.equal(all.assets.status, "collected")
    assert.equal(all.assets.total, 4)
    assert.equal(all.assets.nextOffset, null)
    assert.match(all.assets.usage, /copyrighted/)
    assert.deepEqual(all.assets.items.map((a: Record<string, unknown>) => Object.keys(a).sort()), all.assets.items.map(() => [...ITEM_KEYS].sort()))
    const [logo, icon, hero, video] = all.assets.items
    assert.deepEqual([logo.role, logo.mime, logo.section, logo.sectionLabel, logo.alt], ["logo", "image/svg+xml", 0, "Top navigation", "Orbitly"])
    assert.deepEqual([hero.role, hero.section, hero.sectionLabel, hero.width, hero.height], ["image", 1, "Launch hero", 1200, 600])
    assert.match(hero.fileUrl, /^http:\/\/localhost\/files\/refs\/.+\.png\?exp=\d+&sig=/)
    assert.match(hero.previewUrl, /-thumb\.webp\?exp=\d+&sig=/)
    assert.equal(icon.previewUrl, null, "a small raster is its own preview")
    assert.deepEqual([video.role, video.fileUrl, video.previewUrl, video.sourceUrl], ["video", null, null, "https://cdn.orbitly.test/v.mp4"])

    // Paged with a limit and offset.
    const first = await call("get_page", { page_id: ids[0], image: "none", include_assets: true, assets_limit: 3 })
    assert.deepEqual([first.assets.items.length, first.assets.total, first.assets.nextOffset], [3, 4, 3])
    const rest = await call("get_page", { page_id: ids[0], image: "none", include_assets: true, assets_limit: 3, assets_offset: 3 })
    assert.deepEqual(rest.assets.items.map((a: { id: string }) => a.id), [video.id])
    assert.equal(rest.assets.nextOffset, null)
    for (const bad of [0, 51]) assert.ok((await result("get_page", { page_id: ids[0], include_assets: true, assets_limit: bad })).isError, `assets_limit ${bad} is refused`)

    // One section's assets, and one role's.
    const section = await call("get_page", { page_id: ids[0], section: 1, include_assets: true })
    assert.deepEqual(section.assets.items.map((a: { role: string }) => a.role), ["image", "video"])
    assert.equal(section.assets.total, 2)
    const logos = await call("get_page", { page_id: ids[0], image: "none", include_assets: true, asset_role: "logo" })
    assert.deepEqual(logos.assets.items.map((a: { id: string }) => a.id), [logo.id])

    // Pages without assets say why.
    const full = await call("get_page", { page_id: ids[2], image: "none", include_assets: true })
    assert.deepEqual([full.assets.status, full.assets.total], ["limit", 0])
    assert.match(full.assets.note, /limit/)
    const old = await call("get_page", { page_id: ids[3], image: "none", include_assets: true })
    assert.deepEqual([old.assets.status, old.assets.items], [null, []])
    assert.match(old.assets.note, /captured again/)
  } finally {
    await close()
  }
})

test("get_page asset shows one asset inline as a raster, never as SVG markup, and nothing for a video without a preview", async () => {
  const { close, result, call, ids } = await setup()
  try {
    const items = (await call("get_page", { page_id: ids[0], image: "none", include_assets: true })).assets.items as { id: string; role: string }[]
    const byRole = (role: string) => items.find((a) => a.role === role)!.id
    const images = (res: Record<string, any>) => (res.content as { type: string }[]).filter((c) => c.type === "image") as { data: string; mimeType: string }[]

    // A preview is shown in place of the file.
    const hero = await result("get_page", { page_id: ids[0], asset: byRole("image") })
    assert.deepEqual(images(hero).map((i) => [i.mimeType, i.data]), [["image/webp", WEBP.toString("base64")]], "the preview, and no screenshot beside it")
    assert.equal(hero.structuredContent.asset.included, true)
    assert.equal(hero.structuredContent.asset.id, byRole("image"))
    assert.ok(!("image" in hero.structuredContent), "no viewport screenshot unless asked for")

    // A small PNG with no preview is shown as itself.
    const icon = await result("get_page", { page_id: ids[0], asset: byRole("icon") })
    assert.deepEqual(images(icon).map((i) => [i.mimeType, i.data]), [["image/png", PNG2.toString("base64")]])

    // An SVG with no preview is never inlined, as an image or as text.
    const logo = await result("get_page", { page_id: ids[0], asset: byRole("logo") })
    assert.equal(images(logo).length, 0)
    assert.equal(logo.structuredContent.asset.included, false)
    assert.match(logo.structuredContent.asset.reason, /svg/)
    assert.ok(!JSON.stringify(logo.content).includes("<svg"), "no SVG markup in the result")
    assert.match(logo.structuredContent.asset.fileUrl, /\.svg\?exp=/)

    // A video kept as its URL has nothing to show.
    const video = await result("get_page", { page_id: ids[0], asset: byRole("video") })
    assert.equal(images(video).length, 0)
    assert.deepEqual([video.structuredContent.asset.included, video.structuredContent.asset.fileUrl], [false, null])

    // An asset is looked up on its own page only.
    assert.ok((await result("get_page", { page_id: ids[1], asset: byRole("logo") })).isError)
    assert.ok((await result("get_page", { page_id: ids[0], asset: "nope" })).isError)
  } finally {
    await close()
  }
})

test("search_pages asset_role keeps pages with an asset of that role and adds assetCount", async () => {
  const { close, call, settle, refId, ids } = await setup()
  try {
    const roles = async (role: string, extra: Record<string, unknown> = {}) =>
      ((await call("search_pages", { asset_role: role, ...extra })).items as { id: string; assetCount: number }[]).map((p) => [p.id, p.assetCount])
    assert.deepEqual(await roles("logo"), [[ids[0], 4]])
    assert.deepEqual((await roles("image")).sort(), [[ids[0], 4], [ids[1], 1]].sort())
    assert.deepEqual(await roles("animation"), [])
    assert.deepEqual(await roles("video", { reference_id: refId }), [[ids[0], 4]])
    // The ranked path filters the same way: both pages mention pricing, only the first has a logo. Ranked search reads the
    // index its upkeep builds in the background, so that work is finished first; which of the two pages it ranks in is its
    // own business, so every hit is checked to qualify rather than the exact list.
    await settle()
    assert.deepEqual(await roles("logo", { query: "pricing" }), [[ids[0], 4]])
    const images = await roles("image", { query: "pricing" })
    assert.ok(images.length > 0 && images.every(([id]) => id === ids[0] || id === ids[1]), JSON.stringify(images))
    assert.deepEqual(await roles("video", { query: "pricing" }), [[ids[0], 4]])
    assert.deepEqual(await roles("animation", { query: "pricing" }), [])
  } finally {
    await close()
  }
})

test("get_reference part assets lists a website's assets once per file, paged, with statuses", async () => {
  const { close, result, call, refId, ids } = await setup()
  try {
    const site = await call("get_reference", { id: refId, part: "assets" })
    assert.deepEqual(site.items.map((a: { role: string; pages: number; pageId: string }) => [a.role, a.pages, a.pageId]), [
      ["logo", 1, ids[0]], ["icon", 1, ids[0]], ["image", 2, ids[0]], ["video", 1, ids[0]],
    ])
    assert.equal(site.total, 4)
    assert.deepEqual(site.statuses, { collected: 2, limit: 1, none: 1 })
    assert.equal(site.notes.length, 2)
    assert.match(site.usage, /copyrighted/)
    for (const a of site.items) for (const key of ITEM_KEYS) assert.ok(key in a, key)
    assert.equal(site.items[2].sectionLabel, "Launch hero")
    assert.match(site.items[2].previewUrl, /sig=/)

    const first = await call("get_reference", { id: refId, part: "assets", limit: 3 })
    assert.deepEqual([first.items.length, first.nextOffset], [3, 3])
    const next = await call("get_reference", { id: refId, part: "assets", limit: 3, cursor: first.nextCursor })
    assert.deepEqual(next.items.map((a: { role: string }) => a.role), ["video"])
    assert.deepEqual([next.offset, next.nextOffset, next.nextCursor], [3, null, null])

    const images = await call("get_reference", { id: refId, part: "assets", asset_role: "image" })
    assert.deepEqual(images.items.map((a: { role: string; pages: number }) => [a.role, a.pages]), [["image", 2]])
    const logoPage = await call("get_reference", { id: refId, part: "assets", asset_role: "logo", limit: 1 })
    assert.equal(logoPage.nextCursor, null)
    assert.ok((await result("get_reference", { id: refId, part: "assets", asset_role: "icon", cursor: first.nextCursor })).isError, "a cursor keeps its role")
  } finally {
    await close()
  }
})

test("a page with many assets lists only what fits in get_page's byte budget and says where to continue", async () => {
  const { close, database, call, page, asset } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://busy.test", mode: "single" })
    const job = (await db.claimJob(database))!
    const icon = asset(PNG2, "png", { role: "icon", alt: "a".repeat(400) })
    const pageId = (await db.addPage(database, ref.id, job.lease, page(0), { list: Array.from({ length: 50 }, () => icon), status: "collected" }))!
    const res = await call("get_page", { page_id: pageId, image: "none", include_assets: true, assets_limit: 50 })
    const n = res.assets.items.length
    assert.ok(n > 0 && n < 50, `cut to the budget, got ${n}`)
    assert.equal(res.assets.total, 50)
    assert.equal(res.assets.nextOffset, n)
    assert.ok(Buffer.byteLength(JSON.stringify(res.assets.items)) <= 16_000)
    const next = await call("get_page", { page_id: pageId, image: "none", include_assets: true, assets_limit: 50, assets_offset: n })
    assert.ok(next.assets.items.length > 0)
  } finally {
    await close()
  }
})

test("a capture made with the saved sign-in keeps its assets out of every tool until the owner shares that website", async () => {
  const { close, database, result, call, agent, agentHeaders, env, ctx, page, ids } = await setup()
  try {
    const ref = await db.createReference(database, { url: "https://private.test", mode: "single", options: { signedIn: true } })
    const job = (await (await app.request("https://snip.test/agent/jobs/claim", { method: "POST", headers: agentHeaders("") }, env, ctx)).json()) as Job
    assert.equal(job.id, ref.id)
    const prefix = `refs/${ref.id}/${job.attempt}/`
    await agent(`files/${prefix}assets/${sha(SVG)}.svg`, job.lease, SVG, "application/octet-stream")
    const logo: PageAssetUpload = { sha256: sha(SVG), key: `${prefix}assets/${sha(SVG)}.svg`, thumbKey: null, mime: "image/svg+xml", bytes: SVG.length, thumbBytes: 0,
      width: 24, height: 24, role: "logo", source: "svg", url: null, alt: "Private", section: null, rect: null, visible: true, uses: 1 }
    const pageId = ((await (await agent(`jobs/${job.id}/pages`, job.lease, JSON.stringify(page(0, { assets: [logo], assetsStatus: "collected" })), "application/json")).json()) as { id: string }).id
    await db.completeJob(database, ref.id, job.lease, { title: "Private", description: null, favicon: null, coverKey: null, tokens: null })
    const assetId = (await database.prepare("SELECT id FROM page_assets WHERE page_id = ?").bind(pageId).first<{ id: string }>())!.id

    // Refused as withheld, not for a bad argument: the same calls succeed once shared.
    const withheld = (r: Record<string, any>) => r.isError && /sign/i.test(JSON.stringify(r.content))
    assert.ok(withheld(await result("get_page", { page_id: pageId, include_assets: true })))
    assert.ok(withheld(await result("get_page", { page_id: pageId, asset: assetId })))
    assert.ok(withheld(await result("get_reference", { id: ref.id, part: "assets" })))
    const logos = ((await call("search_pages", { asset_role: "logo" })).items as { id: string }[]).map((p) => p.id)
    assert.deepEqual(logos, [ids[0]], "the signed-in page is not found by its assets")

    await db.setShareSignedIn(database, ref.id, true)
    assert.equal((await call("get_page", { page_id: pageId, include_assets: true, image: "none" })).assets.items[0].id, assetId)
    assert.equal((await call("get_reference", { id: ref.id, part: "assets" })).items.length, 1)
    assert.deepEqual(((await call("search_pages", { asset_role: "logo" })).items as { id: string }[]).map((p) => p.id).sort(), [ids[0], pageId].sort())
  } finally {
    await close()
  }
})
