import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { mcpApiHandler } from "../worker/mcp"
import { exportPlan } from "../src/lib/export-reference"
import { applyMigrations } from "./helpers/d1"
import type { Animation, AnimationMeta, Job, Page, PageUpload, Reference } from "../shared/types"

const require = createRequire(import.meta.url)
const provision = require("../../desktop/provision/transfer.cjs") as {
  validKey: (key: string) => boolean
  createTransfer: (opts: { url: string; token: string; fetchImpl?: typeof fetch }) => {
    manifest: () => Promise<{ keys: { key: string; size: number; contentType: string }[] }>
    head: (key: string) => Promise<number | null>
    get: (key: string) => Promise<Response | null>
    put: (key: string, body: Uint8Array, opts?: { size?: number; overwrite?: boolean; contentType?: string }) => Promise<{ ok: boolean }>
  }
}

const WEBP_1X1 = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64")
const JPEG_MIN = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")

/** R2 in Node needs a known length for a stream; production workerd accepts request.body directly. */
const buffered = (bucket: R2Bucket): R2Bucket => new Proxy(bucket, {
  get(target, name) {
    if (name === "put") {
      return async (key: string, body: unknown, options?: R2PutOptions) =>
        target.put(key, body instanceof ReadableStream ? await new Response(body).arrayBuffer() : (body as string | ArrayBuffer | Uint8Array), options)
    }
    const value = Reflect.get(target, name, target)
    return typeof value === "function" ? value.bind(target) : value
  },
})

async function withEnv(fn: (ctx: {
  database: D1Database
  files: R2Bucket
  env: Env
  execCtx: ExecutionContext
  call: (path: string, init?: RequestInit) => Promise<Response>
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ content: { type: string; text?: string; data?: string; mimeType?: string }[]; structuredContent: Record<string, any> }>
}) => Promise<void>) {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const pending: Promise<unknown>[] = []
  try {
    const database = (await mf.getD1Database("DB")) as unknown as D1Database
    const rawFiles = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
    const files = buffered(rawFiles)
    await applyMigrations(database)
    const execCtx = { waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {}, props: { ownerId: "max" } } as unknown as ExecutionContext
    const env = {
      DB: database,
      FILES: files,
      SESSION_SECRET: "test-secret",
      DEV_LOGIN: "max",
      CAPTURE_TOKEN: "test-token",
      TRANSFER_TOKEN: "transfer-token",
      OWNER_LINK_SECRET: "owner-secret",
    } as unknown as Env
    const call = (path: string, init: RequestInit = {}) => app.request(`http://localhost${path}`, init, env, execCtx)
    const rpc = async (name: string, args: Record<string, unknown>) => {
      const request = new Request("http://localhost/mcp", {
        method: "POST",
        headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
      const body = await (await mcpApiHandler.fetch(request, env, execCtx)).text()
      return JSON.parse(body.split("\n").find((line) => line.startsWith("data: "))!.slice(6)).result
    }
    await fn({ database, files, env, execCtx, call, rpc })
  } finally {
    await Promise.allSettled(pending)
    await mf.dispose()
  }
}

test("mixed legacy JPEG and new WebP pages round-trip through upload, /files, MCP, and transfer", () =>
  withEnv(async ({ database, files, call, rpc }) => {
    const agent = (path: string, init: RequestInit = {}) =>
      call(`/agent${path}`, { ...init, headers: { authorization: "Bearer test-token", "x-snip-capture-protocol": "4", ...init.headers } })
    const putFile = async (lease: string, key: string, bytes: Uint8Array, contentType: string) => {
      const res = await agent(`/files/${key}`, {
        method: "PUT",
        headers: { "x-snip-capture-lease": lease, "content-type": contentType },
        body: bytes,
      })
      assert.equal(res.status, 200, `${key} upload status`)
      return key
    }

    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 4 })
    const job = (await (await agent("/jobs/claim", { method: "POST" })).json()) as Job
    const base = `refs/${ref.id}/${job.attempt}`
    const p0 = `${base}/p0`
    const p1 = `${base}/p1`
    const p2 = `${base}/p2`

    // Page 0: new WebP Family 1 + JPEG Family 2/3.
    await putFile(job.lease, `${p0}/desktop.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p0}/desktop-thumb.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p0}/mobile.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p0}/mobile-thumb.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p0}/section-0.jpg`, JPEG_MIN, "image/jpeg")
    await putFile(job.lease, `${p0}/desktop-dark.jpg`, JPEG_MIN, "image/jpeg")
    await putFile(job.lease, `${p0}/desktop-dark-thumb.jpg`, JPEG_MIN, "image/jpeg")
    await putFile(job.lease, `${p0}/section-0-dark.jpg`, JPEG_MIN, "image/jpeg")
    await putFile(job.lease, `${p0}/scroll-f0.jpg`, JPEG_MIN, "image/jpeg")
    await putFile(job.lease, `${p0}/scroll-sheet.jpg`, JPEG_MIN, "image/jpeg")

    // Page 1: legacy JPEG-only row.
    await putFile(job.lease, `${p1}/desktop.jpg`, JPEG_MIN, "image/jpeg")
    await putFile(job.lease, `${p1}/desktop-thumb.jpg`, JPEG_MIN, "image/jpeg")
    await putFile(job.lease, `${p1}/mobile.jpg`, JPEG_MIN, "image/jpeg")
    await putFile(job.lease, `${p1}/mobile-thumb.jpg`, JPEG_MIN, "image/jpeg")

    // Page 2: WebP thumbnail stored without httpMetadata.contentType + oversized WebP above MCP inline cap + WebP Family 2.
    const oversizedWebp = Buffer.alloc(900_001)
    WEBP_1X1.copy(oversizedWebp)
    await files.put(`${p2}/desktop-thumb.webp`, WEBP_1X1)
    await files.put(`${p2}/mobile-thumb.webp`, oversizedWebp, { httpMetadata: { contentType: "image/webp" } })
    await files.put(`${p2}/desktop.webp`, WEBP_1X1, { httpMetadata: { contentType: "image/webp" } })
    await putFile(job.lease, `${p2}/section-0.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p2}/section-0-thumb.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p2}/desktop-dark.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p2}/desktop-dark-thumb.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p2}/section-0-dark.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p2}/scroll-f0.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p2}/scroll-sheet.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p2}/scroll-f0.webp`, WEBP_1X1, "image/webp")
    await putFile(job.lease, `${p2}/scroll-sheet.webp`, WEBP_1X1, "image/webp")

    const meta: AnimationMeta = {
      version: 1,
      frameCount: 1,
      playbackMs: 500,
      timing: "synthetic",
      frames: [{ key: `${p0}/scroll-f0.jpg`, width: 1440, height: 900, delayMs: 500, offsetMs: 0, phase: "scroll" }],
      sheet: { key: `${p0}/scroll-sheet.jpg`, width: 1440, height: 900, columns: 1 },
      observedStyles: null,
      motion: [],
    }

    const addPage = (payload: PageUpload) =>
      agent(`/jobs/${ref.id}/pages`, {
        method: "POST",
        headers: { "x-snip-capture-lease": job.lease, "content-type": "application/json" },
        body: JSON.stringify(payload),
      })

    assert.equal(
      (await addPage({
        url: "https://example.com/",
        path: "/",
        title: "Home WebP",
        ord: 0,
        desktopKey: `${p0}/desktop.webp`,
        desktopThumbKey: `${p0}/desktop-thumb.webp`,
        desktopWidth: 1440,
        desktopHeight: 900,
        mobileKey: `${p0}/mobile.webp`,
        mobileThumbKey: `${p0}/mobile-thumb.webp`,
        mobileWidth: 585,
        mobileHeight: 1266,
        snapshotKey: null,
        stylesKey: null,
        tokens: null,
        sections: [{ kind: "hero", label: "Hero", y: 0, height: 900, key: `${p0}/section-0.jpg` }],
        altScheme: {
          scheme: "dark",
          desktopKey: `${p0}/desktop-dark.jpg`,
          desktopThumbKey: `${p0}/desktop-dark-thumb.jpg`,
          desktopWidth: 1440,
          desktopHeight: 900,
          sectionKeys: [`${p0}/section-0-dark.jpg`],
        },
        animations: [{
          kind: "scroll",
          label: "Home",
          selector: null,
          viewport: "desktop",
          gifKey: `${p0}/scroll.webm`,
          width: 720,
          height: 450,
          sheetKey: `${p0}/scroll-sheet.jpg`,
          meta,
        }],
      })).status,
      200,
    )
    assert.equal(
      (await addPage({
        url: "https://example.com/legacy",
        path: "/legacy",
        title: "Legacy JPEG",
        ord: 1,
        desktopKey: `${p1}/desktop.jpg`,
        desktopThumbKey: `${p1}/desktop-thumb.jpg`,
        desktopWidth: 1440,
        desktopHeight: 900,
        mobileKey: `${p1}/mobile.jpg`,
        mobileThumbKey: `${p1}/mobile-thumb.jpg`,
        mobileWidth: 585,
        mobileHeight: 1266,
        snapshotKey: null,
        stylesKey: null,
        tokens: null,
        animations: [],
      })).status,
      200,
    )
    assert.equal(
      (await addPage({
        url: "https://example.com/edge",
        path: "/edge",
        title: "Edge WebP",
        ord: 2,
        desktopKey: `${p2}/desktop.webp`,
        desktopThumbKey: `${p2}/desktop-thumb.webp`,
        desktopWidth: 1440,
        desktopHeight: 900,
        mobileKey: null,
        mobileThumbKey: `${p2}/mobile-thumb.webp`,
        mobileWidth: null,
        mobileHeight: null,
        snapshotKey: null,
        stylesKey: null,
        tokens: null,
        sections: [
          { kind: "hero", label: "Hero", y: 0, height: 900, key: `${p2}/section-0.webp`, thumbKey: `${p2}/section-0-thumb.webp` },
        ],
        altScheme: {
          scheme: "dark",
          desktopKey: `${p2}/desktop-dark.webp`,
          desktopThumbKey: `${p2}/desktop-dark-thumb.webp`,
          desktopWidth: 1440,
          desktopHeight: 900,
          sectionKeys: [`${p2}/section-0-dark.webp`],
        },
        animations: [{
          kind: "scroll",
          label: "Home WebP",
          selector: null,
          viewport: "desktop",
          gifKey: `${p2}/scroll.webm`,
          width: 720,
          height: 450,
          sheetKey: `${p2}/scroll-sheet.webp`,
          meta: {
            version: 1,
            frameCount: 1,
            playbackMs: 500,
            timing: "synthetic",
            frames: [{ key: `${p2}/scroll-f0.webp`, width: 1440, height: 900, delayMs: 500, offsetMs: 0, phase: "scroll" }],
            sheet: { key: `${p2}/scroll-sheet.webp`, width: 1440, height: 900, columns: 1 },
            observedStyles: null,
            motion: [],
          },
        }],
      })).status,
      200,
    )
    assert.equal(
      (await agent(`/jobs/${ref.id}/complete`, {
        method: "POST",
        headers: { "x-snip-capture-lease": job.lease, "content-type": "application/json" },
        body: JSON.stringify({ title: "Example", description: null, favicon: null, coverKey: `${p0}/desktop-thumb.webp`, tokens: null }),
      })).status,
      200,
    )

    // /files/* serves exact bytes, Content-Type, nosniff, and byte ranges for both WebP and legacy JPEG.
    const webpRes = await call(`/files/${p0}/desktop.webp`)
    assert.equal(webpRes.status, 200)
    assert.equal(webpRes.headers.get("content-type"), "image/webp")
    assert.equal(webpRes.headers.get("x-content-type-options"), "nosniff")
    assert.equal(webpRes.headers.get("accept-ranges"), "bytes")
    assert.deepEqual(Buffer.from(await webpRes.arrayBuffer()), WEBP_1X1)

    const rangeRes = await call(`/files/${p0}/desktop.webp`, { headers: { range: "bytes=0-11" } })
    assert.equal(rangeRes.status, 206)
    assert.equal(rangeRes.headers.get("content-type"), "image/webp")
    assert.equal(rangeRes.headers.get("content-range"), `bytes 0-11/${WEBP_1X1.length}`)
    assert.deepEqual(Buffer.from(await rangeRes.arrayBuffer()), WEBP_1X1.subarray(0, 12))

    const jpgRes = await call(`/files/${p1}/desktop.jpg`)
    assert.equal(jpgRes.status, 200)
    assert.equal(jpgRes.headers.get("content-type"), "image/jpeg")
    assert.deepEqual(Buffer.from(await jpgRes.arrayBuffer()), JPEG_MIN)

    // MCP get_page verifies mixed WebP thumbs, signed full URLs, alt JPEG crop, section JPEG, frames/sheets, and inline limits.
    const detail = (await db.getReference(database, ref.id))!
    assert.equal(detail.reference.coverKey, `${p0}/desktop-thumb.webp`)
    const [webpPage, legacyPage, edgePage] = detail.pages
    const animId = detail.animations[0]!.id

    const p0Desktop = await rpc("get_page", { page_id: webpPage!.id, image: "desktop" })
    assert.equal(p0Desktop.content[1]?.mimeType, "image/webp")
    assert.deepEqual(Buffer.from(p0Desktop.content[1]!.data!, "base64"), WEBP_1X1)
    assert.match(p0Desktop.structuredContent.desktop.fullPageUrl, /desktop\.webp\?/)
    assert.match(p0Desktop.structuredContent.desktop.thumbUrl, /desktop-thumb\.webp\?/)
    assert.match(p0Desktop.structuredContent.mobile.fullPageUrl, /mobile\.webp\?/)
    assert.match(p0Desktop.structuredContent.mobile.thumbUrl, /mobile-thumb\.webp\?/)
    const signedDesktopRes = await call(new URL(p0Desktop.structuredContent.desktop.fullPageUrl).pathname + new URL(p0Desktop.structuredContent.desktop.fullPageUrl).search)
    assert.equal(signedDesktopRes.status, 200)
    assert.equal(signedDesktopRes.headers.get("content-type"), "image/webp")

    const p0Mobile = await rpc("get_page", { page_id: webpPage!.id, image: "mobile" })
    assert.equal(p0Mobile.content[1]?.mimeType, "image/webp")

    const p0Dark = await rpc("get_page", { page_id: webpPage!.id, scheme: "dark" })
    assert.equal(p0Dark.content[1]?.mimeType, "image/jpeg")
    assert.match(p0Dark.structuredContent.otherScheme.fullPageUrl, /desktop-dark\.jpg\?/)

    const p0DarkSection = await rpc("get_page", { page_id: webpPage!.id, section: 0, scheme: "dark" })
    assert.equal(p0DarkSection.content[1]?.mimeType, "image/jpeg")
    assert.match(p0DarkSection.structuredContent.section.url, /section-0-dark\.jpg\?/)

    const p1Legacy = await rpc("get_page", { page_id: legacyPage!.id, image: "desktop" })
    assert.equal(p1Legacy.content[1]?.mimeType, "image/jpeg")
    assert.match(p1Legacy.structuredContent.desktop.fullPageUrl, /desktop\.jpg\?/)

    const p2Fallback = await rpc("get_page", { page_id: edgePage!.id, image: "desktop" })
    assert.equal(p2Fallback.content[1]?.mimeType, "image/webp", "missing R2 contentType infers image/webp from .webp key")

    const p2TooLarge = await rpc("get_page", { page_id: edgePage!.id, image: "mobile" })
    assert.equal(p2TooLarge.content.length, 1)
    assert.equal(p2TooLarge.structuredContent.image.included, false)
    assert.match(p2TooLarge.structuredContent.image.reason, /900001 bytes.*900000-byte inline limit/)

    const p2Section = await rpc("get_page", { page_id: edgePage!.id, section: 0 })
    assert.equal(p2Section.content[1]?.mimeType, "image/webp")
    assert.match(p2Section.structuredContent.section.url, /section-0\.webp\?/)
    const p2Dark = await rpc("get_page", { page_id: edgePage!.id, scheme: "dark" })
    assert.equal(p2Dark.content[1]?.mimeType, "image/webp")
    assert.match(p2Dark.structuredContent.otherScheme.fullPageUrl, /desktop-dark\.webp\?/)
    assert.match(p2Dark.structuredContent.otherScheme.thumbUrl, /desktop-dark-thumb\.webp\?/)
    const p2DarkSection = await rpc("get_page", { page_id: edgePage!.id, section: 0, scheme: "dark" })
    assert.equal(p2DarkSection.content[1]?.mimeType, "image/webp")
    assert.match(p2DarkSection.structuredContent.section.url, /section-0-dark\.webp\?/)
    const signedAltRes = await call(new URL(p2Dark.structuredContent.otherScheme.fullPageUrl).pathname + new URL(p2Dark.structuredContent.otherScheme.fullPageUrl).search)
    assert.equal(signedAltRes.status, 200)
    assert.equal(signedAltRes.headers.get("content-type"), "image/webp")

    const animFrame = await rpc("get_animation", { animation_id: animId, representation: "frame", frame: 0 })
    assert.equal(animFrame.content[1]?.mimeType, "image/jpeg")
    const animSheet = await rpc("get_animation", { animation_id: animId, representation: "contact_sheet" })
    assert.equal(animSheet.content[1]?.mimeType, "image/jpeg")

    const webpAnimId = detail.animations.find((a) => a.pageId === edgePage!.id)!.id
    const webpAnimFrame = await rpc("get_animation", { animation_id: webpAnimId, representation: "frame", frame: 0 })
    assert.equal(webpAnimFrame.content[1]?.mimeType, "image/webp")
    assert.match(webpAnimFrame.structuredContent.frameUrl, /scroll-f0\.webp\?/)
    const webpAnimSheet = await rpc("get_animation", { animation_id: webpAnimId, representation: "contact_sheet" })
    assert.equal(webpAnimSheet.content[1]?.mimeType, "image/webp")
    assert.match(webpAnimSheet.structuredContent.contactSheetUrl, /scroll-sheet\.webp\?/)
    const signedSheetRes = await call(new URL(webpAnimSheet.structuredContent.contactSheetUrl).pathname + new URL(webpAnimSheet.structuredContent.contactSheetUrl).search)
    assert.equal(signedSheetRes.status, 200)
    assert.equal(signedSheetRes.headers.get("content-type"), "image/webp")

    // Raw transfer preserves exact .webp key, bytes, and image/webp MIME alongside legacy JPEG.
    const transferClient = provision.createTransfer({
      url: "http://localhost",
      token: "transfer-token",
      fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) => call(new URL(String(input)).pathname + new URL(String(input)).search, init)) as typeof fetch,
    })
    assert.equal(provision.validKey(`${p0}/desktop.webp`), true)
    const manifest = await transferClient.manifest()
    const byKey = new Map(manifest.keys.map((entry) => [entry.key, entry]))
    assert.deepEqual(byKey.get(`${p0}/desktop.webp`), { key: `${p0}/desktop.webp`, size: WEBP_1X1.length, contentType: "image/webp" })
    assert.deepEqual(byKey.get(`${p1}/desktop.jpg`), { key: `${p1}/desktop.jpg`, size: JPEG_MIN.length, contentType: "image/jpeg" })
    assert.equal(await transferClient.head(`${p0}/desktop.webp`), WEBP_1X1.length)
    const dl = await transferClient.get(`${p0}/desktop.webp`)
    assert.equal(dl?.headers.get("content-type"), "image/webp")
    assert.deepEqual(Buffer.from(await dl!.arrayBuffer()), WEBP_1X1)
    const copiedKey = `${base}/p0/desktop-copy.webp`
    assert.equal((await transferClient.put(copiedKey, WEBP_1X1, { size: WEBP_1X1.length, contentType: "image/webp" })).ok, true)
    const copiedHead = await files.head(copiedKey)
    assert.equal(copiedHead?.httpMetadata?.contentType, "image/webp")
    assert.equal(copiedHead?.size, WEBP_1X1.length)

    // Summary capture result mixes WebP and JPEG thumbnails cleanly.
    const waited = await rpc("wait_for_capture", { reference_id: ref.id, max_wait_seconds: 1 })
    assert.deepEqual(waited.content.slice(1).map((c) => c.mimeType), ["image/webp", "image/jpeg", "image/webp"])

    // Keep PNG fallback test coverage for inlineImage key-extension inference.
    await files.put(`${p2}/anim-frame.png`, PNG_1X1)
    const pngAnimId = "anim_png_fallback"
    const pngMeta: AnimationMeta = {
      version: 1,
      frameCount: 1,
      playbackMs: 200,
      timing: "measured",
      frames: [{ key: `${p2}/anim-frame.png`, width: 1, height: 1, delayMs: 200, offsetMs: 0, phase: "rest" }],
      sheet: null,
      observedStyles: null,
      motion: [],
    }
    await database
      .prepare("INSERT INTO animations (id, reference_id, page_id, kind, label, viewport, gif_key, width, height, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(pngAnimId, ref.id, edgePage!.id, "hover", "PNG fallback", "desktop", `${p2}/hover.webm`, 1, 1, JSON.stringify(pngMeta), new Date().toISOString())
      .run()
    const pngFrame = await rpc("get_animation", { animation_id: pngAnimId, representation: "frame", frame: 0 })
    assert.equal(pngFrame.content[1]?.mimeType, "image/png", "missing R2 contentType infers image/png from .png key")

    // Explicit non-raster R2 metadata is preserved (not overwritten by extension fallback).
    await files.put(`${p2}/assets/${"a".repeat(64)}.webp`, WEBP_1X1, { httpMetadata: { contentType: "application/octet-stream" } })
    await database
      .prepare("INSERT INTO page_assets (id, page_id, reference_id, sha256, file_key, thumb_key, mime, bytes, thumb_bytes, role, source, visible, uses, ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind("asset_octet", edgePage!.id, ref.id, "a".repeat(64), `${p2}/assets/${"a".repeat(64)}.webp`, null, "image/webp", WEBP_1X1.length, 0, "image", "img", 1, 1, 0)
      .run()
    const octetAsset = await rpc("get_page", { page_id: edgePage!.id, image: "none", asset: "asset_octet" })
    assert.equal(octetAsset.content.length, 1)
    assert.equal(octetAsset.structuredContent.asset.included, false)
    assert.match(octetAsset.structuredContent.asset.reason, /not a plain raster image/)
  }))

test("exportPlan derives .webp and legacy .jpg extensions accurately and enforces signed-in exclusions", () => {
  const ref = { id: "r1", title: "Mixed", domain: "example.com", shareSignedIn: false } as Reference
  const pages: Page[] = [
    {
      id: "p0",
      ord: 0,
      path: "/",
      url: "https://example.com/",
      desktopKey: "refs/r1/a/p0/desktop.webp",
      mobileKey: "refs/r1/a/p0/mobile.webp",
      snapshotKey: "refs/r1/a/p0/snapshot.gz.html",
      stylesKey: "refs/r1/a/p0/styles.gz.json",
    } as Page,
    {
      id: "p1",
      ord: 1,
      path: "/legacy",
      url: "https://example.com/legacy",
      desktopKey: "refs/r1/a/p1/desktop.jpg",
      mobileKey: "refs/r1/a/p1/mobile.jpg",
      snapshotKey: "refs/r1/a/p1/snapshot.html",
      stylesKey: null,
    } as Page,
    {
      id: "p2",
      ord: 2,
      path: "/account",
      url: "https://example.com/account",
      desktopKey: "refs/r1/a/p2/desktop.webp",
      mobileKey: "refs/r1/a/p2/mobile.webp",
      snapshotKey: null,
      stylesKey: null,
      signedIn: true,
    } as Page,
  ]
  const animations: Animation[] = [
    { id: "a0", pageId: "p0", kind: "scroll", label: "Home", gifKey: "refs/r1/a/p0/scroll.webm", sheetKey: "refs/r1/a/p0/scroll-sheet.jpg" } as Animation,
    { id: "a1", pageId: "p2", kind: "hover", label: "Menu", gifKey: "refs/r1/a/p2/hover-0.webm", sheetKey: "refs/r1/a/p2/hover-0-sheet.jpg", signedIn: true } as Animation,
  ]

  const excluded = exportPlan(ref, pages, animations)
  assert.deepEqual(excluded.withheld, { pages: 1, animations: 1 })
  assert.deepEqual(excluded.files.map((f) => f.path), [
    "pages/01-home/desktop.webp",
    "pages/01-home/mobile.webp",
    "pages/01-home/snapshot.html",
    "pages/01-home/styles.json",
    "pages/02-legacy/desktop.jpg",
    "pages/02-legacy/mobile.jpg",
    "pages/02-legacy/snapshot.html",
    "pages/01-home/animations/scroll-1-home.webm",
    "pages/01-home/animations/scroll-1-home-sheet.jpg",
  ])

  const included = exportPlan({ ...ref, shareSignedIn: true }, pages, animations)
  assert.deepEqual(included.withheld, { pages: 0, animations: 0 })
  assert.ok(included.files.some((f) => f.path === "pages/03-account/desktop.webp" && f.key === "refs/r1/a/p2/desktop.webp"))
  assert.ok(included.files.some((f) => f.path === "pages/03-account/mobile.webp" && f.key === "refs/r1/a/p2/mobile.webp"))
})
