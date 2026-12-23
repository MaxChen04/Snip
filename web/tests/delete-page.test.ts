import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"

const makeEnv = (database: D1Database, files: R2Bucket, extra: Partial<Env> = {}) =>
  ({ DB: database, FILES: files, SESSION_SECRET: "test-secret-0123456789abcdef0123456789abcdef", DEV_LOGIN: "owner", ...extra }) as unknown as Env

const makeCtx = (pending: Promise<unknown>[]) =>
  ({ waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {} }) as unknown as ExecutionContext

async function withMiniflare(fn: (database: D1Database, files: R2Bucket) => Promise<void>) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: 'export default {fetch(){return new Response("ok")}}',
    d1Databases: ["DB"],
    r2Buckets: ["FILES"],
  }))
  try {
    const database = (await mf.getD1Database("DB")) as unknown as D1Database
    const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
    await applyMigrations(database)
    await fn(database, files)
  } finally {
    await mf.dispose()
  }
}

async function seedPage(database: D1Database, files: R2Bucket, opts: {
  refId: string
  attempt: string
  lease: string
  path: string
  ord: number
  sharedAssetKey?: string
  exclusiveAssetKey?: string
  animGifKey?: string
  withSection?: boolean
}) {
  const folder = `refs/${opts.refId}/${opts.attempt}/p${opts.ord}`
  const desktopKey = `${folder}/desktop.webp`
  const desktopThumbKey = `${folder}/desktop-thumb.webp`
  const mobileKey = `${folder}/mobile.webp`
  const mobileThumbKey = `${folder}/mobile-thumb.webp`
  const snapshotKey = `${folder}/snapshot.html`
  const stylesKey = `${folder}/styles.json`
  const sectionKey = `${folder}/s0.webp`
  const liveKey = `${folder}/s0.webm`
  const animGifKey = opts.animGifKey ?? `${folder}/anim.gif`
  const animSheetKey = `${folder}/anim-sheet.webp`

  const owned = [desktopKey, desktopThumbKey, mobileKey, mobileThumbKey, snapshotKey, stylesKey, animGifKey, animSheetKey]
  if (opts.withSection !== false) owned.push(sectionKey, liveKey)
  for (const key of owned) await files.put(key, `bytes:${key}`)

  const assetList = []
  if (opts.sharedAssetKey) {
    await files.put(opts.sharedAssetKey, `bytes:${opts.sharedAssetKey}`)
    assetList.push({
      ord: 0,
      sha256: "sharedhash000000000000000000000000000000000000000000000000000000",
      key: opts.sharedAssetKey,
      thumbKey: null,
      mime: "image/png",
      bytes: 12,
      thumbBytes: 0,
      width: 100,
      height: 100,
      role: "image" as const,
      source: "img" as const,
      sourceUrl: "https://example.com/shared.png",
      alt: "Shared",
      section: 0,
      rect: [0, 0, 100, 100] as [number, number, number, number],
      visible: true,
      uses: 1,
    })
  }
  if (opts.exclusiveAssetKey) {
    await files.put(opts.exclusiveAssetKey, `bytes:${opts.exclusiveAssetKey}`)
    assetList.push({
      ord: 1,
      sha256: `excl${opts.ord}hash0000000000000000000000000000000000000000000000000000000`,
      key: opts.exclusiveAssetKey,
      thumbKey: null,
      mime: "image/png",
      bytes: 15,
      thumbBytes: 0,
      width: 80,
      height: 80,
      role: "image" as const,
      source: "img" as const,
      sourceUrl: `https://example.com/excl-${opts.ord}.png`,
      alt: "Exclusive",
      section: 0,
      rect: [0, 0, 80, 80] as [number, number, number, number],
      visible: true,
      uses: 1,
    })
  }

  const pageId = await db.addPage(database, opts.refId, opts.lease, {
    url: `https://example.com${opts.path}`,
    path: opts.path,
    title: `Page ${opts.path}`,
    ord: opts.ord,
    desktopKey,
    desktopThumbKey,
    desktopWidth: 1440,
    desktopHeight: 900,
    mobileKey,
    mobileThumbKey,
    mobileWidth: 390,
    mobileHeight: 844,
    snapshotKey,
    stylesKey,
    tokens: null,
    sections: opts.withSection === false ? [] : [{
      kind: "hero",
      label: `Hero ${opts.path}`,
      y: 0,
      height: 600,
      key: sectionKey,
      live: { key: liveKey, height: 600, durationMs: 2000 },
    }],
    text: { body: `body copy for ${opts.path}`, headings: [`Heading ${opts.path}`] },
    animations: [{
      kind: "scroll",
      label: `Scroll ${opts.path}`,
      selector: null,
      viewport: "desktop",
      gifKey: animGifKey,
      width: 400,
      height: 300,
      sheetKey: animSheetKey,
      meta: null,
    }],
  }, assetList.length ? { list: assetList, status: "collected" } : undefined)

  assert.ok(pageId && typeof pageId === "string")
  return {
    pageId,
    keys: owned,
    desktopThumbKey,
    folder,
  }
}

test("deletePage removes one page, cleans its R2 files and metadata, preserves sibling assets/files, and updates parent refs", async () => {
  await withMiniflare(async (database, files) => {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl" })
    const job = (await db.claimJob(database))!
    const faviconKey = `refs/${ref.id}/${job.attempt}/favicon.ico`
    const sharedAssetKey = `refs/${ref.id}/${job.attempt}/assets/shared.png`
    const p0AssetKey = `refs/${ref.id}/${job.attempt}/assets/only-p0.png`
    const p1AssetKey = `refs/${ref.id}/${job.attempt}/assets/only-p1.png`
    await files.put(faviconKey, "favicon-bytes")

    const p0 = await seedPage(database, files, {
      refId: ref.id, attempt: job.attempt, lease: job.lease, path: "/", ord: 0,
      sharedAssetKey, exclusiveAssetKey: p0AssetKey,
    })
    const p1 = await seedPage(database, files, {
      refId: ref.id, attempt: job.attempt, lease: job.lease, path: "/pricing", ord: 1,
      sharedAssetKey, exclusiveAssetKey: p1AssetKey,
    })
    await db.completeJob(database, ref.id, job.lease, {
      title: "Example", description: null, favicon: faviconKey, coverKey: p0.desktopThumbKey, tokens: null,
    })

    // Add board membership, board tile, search vector, and canvas positions for both pages.
    const boardId = await db.createCollection(database, "Inspiration")
    await db.setPageCollection(database, boardId, [p0.pageId, p1.pageId], true)
    const p0Anim = (await database.prepare(`SELECT id FROM animations WHERE page_id = ?`).bind(p0.pageId).first<{ id: string }>())!
    const p1Anim = (await database.prepare(`SELECT id FROM animations WHERE page_id = ?`).bind(p1.pageId).first<{ id: string }>())!
    await database.batch([
      database.prepare(`INSERT INTO board_items (collection_id, kind, item_id, page_path, x, y, z, updated_at) VALUES (?, 'page', ?, '/', 0, 0, 0, '2026-01-01T00:00:00.000Z')`).bind(boardId, ref.id),
      database.prepare(`INSERT INTO board_items (collection_id, kind, item_id, page_path, x, y, z, updated_at) VALUES (?, 'page', ?, '/pricing', 100, 0, 1, '2026-01-01T00:00:00.000Z')`).bind(boardId, ref.id),
      database.prepare(`INSERT INTO search_vectors (page_id, kind, model, dims, scale, vec) VALUES (?, 'summary', 'm', 2, 1, X'0102')`).bind(p0.pageId),
      database.prepare(`INSERT INTO search_vectors (page_id, kind, model, dims, scale, vec) VALUES (?, 'summary', 'm', 2, 1, X'0304')`).bind(p1.pageId),
      database.prepare(`INSERT INTO library_positions (kind, id, x, y, placed) VALUES ('page', ?, 10, 20, 1)`).bind(p0.pageId),
      database.prepare(`INSERT INTO library_positions (kind, id, x, y, placed) VALUES ('section', ?, 30, 40, 1)`).bind(`${p0.pageId}:0`),
      database.prepare(`INSERT INTO library_positions (kind, id, x, y, placed) VALUES ('animation', ?, 50, 60, 1)`).bind(p0Anim.id),
      database.prepare(`INSERT INTO library_positions (kind, id, x, y, placed) VALUES ('page', ?, 70, 80, 1)`).bind(p1.pageId),
      database.prepare(`INSERT INTO library_positions (kind, id, x, y, placed) VALUES ('animation', ?, 90, 100, 1)`).bind(p1Anim.id),
    ])

    const pending: Promise<unknown>[] = []
    const env = makeEnv(database, files)
    const ctx = makeCtx(pending)
    const res = await app.request(`http://localhost/api/pages/${p0.pageId}`, { method: "DELETE" }, env, ctx)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true, referenceId: ref.id, deletedReference: false, remainingPages: 1 })
    await Promise.all(pending)

    // Deleted page rows and non-FK entries are gone.
    assert.equal(await database.prepare(`SELECT id FROM pages WHERE id = ?`).bind(p0.pageId).first(), null)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM animations WHERE page_id = ?`).bind(p0.pageId).first<{ n: number }>())!.n, 0)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM page_text WHERE page_id = ?`).bind(p0.pageId).first<{ n: number }>())!.n, 0)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM page_assets WHERE page_id = ?`).bind(p0.pageId).first<{ n: number }>())!.n, 0)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM search_vectors WHERE page_id = ?`).bind(p0.pageId).first<{ n: number }>())!.n, 0)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM page_collections WHERE reference_id = ? AND page_path = '/'`).bind(ref.id).first<{ n: number }>())!.n, 0)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM board_items WHERE item_id = ? AND kind = 'page' AND page_path = '/'`).bind(ref.id).first<{ n: number }>())!.n, 0)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM library_positions WHERE id IN (?, ?, ?)`).bind(p0.pageId, `${p0.pageId}:0`, p0Anim.id).first<{ n: number }>())!.n, 0)

    // Sibling page rows and non-FK entries remain intact.
    assert.ok(await database.prepare(`SELECT id FROM pages WHERE id = ?`).bind(p1.pageId).first())
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM animations WHERE page_id = ?`).bind(p1.pageId).first<{ n: number }>())!.n, 1)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM page_text WHERE page_id = ?`).bind(p1.pageId).first<{ n: number }>())!.n, 1)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM page_assets WHERE page_id = ?`).bind(p1.pageId).first<{ n: number }>())!.n, 2)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM search_vectors WHERE page_id = ?`).bind(p1.pageId).first<{ n: number }>())!.n, 1)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM page_collections WHERE reference_id = ? AND page_path = '/pricing'`).bind(ref.id).first<{ n: number }>())!.n, 1)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM board_items WHERE item_id = ? AND kind = 'page' AND page_path = '/pricing'`).bind(ref.id).first<{ n: number }>())!.n, 1)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM library_positions WHERE id IN (?, ?)`).bind(p1.pageId, p1Anim.id).first<{ n: number }>())!.n, 2)

    // Parent refs summary recalculated; cover_key moved off deleted page.
    const updated = (await db.getReference(database, ref.id))!
    assert.equal(updated.reference.pageCount, 1)
    assert.equal(updated.reference.animationCount, 1)
    assert.equal(updated.reference.coverKey, p1.desktopThumbKey)
    assert.deepEqual(updated.reference.previewKeys, [p1.desktopThumbKey])

    // R2 files: p0 folder and exclusive asset deleted; p1 folder, shared asset, and favicon preserved.
    for (const key of p0.keys) assert.equal(await files.get(key), null, `expected deleted ${key}`)
    assert.equal(await files.get(p0AssetKey), null, "expected deleted exclusive p0 asset")
    for (const key of p1.keys) assert.ok(await files.get(key), `expected kept ${key}`)
    assert.ok(await files.get(sharedAssetKey), "expected shared asset kept")
    assert.ok(await files.get(p1AssetKey), "expected p1 exclusive asset kept")
    assert.ok(await files.get(faviconKey), "expected site favicon kept")
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM capture_cleanup`).first<{ n: number }>())!.n, 0)

    // Deleting the last remaining page deletes the parent website and all remaining R2 blobs.
    const lastPending: Promise<unknown>[] = []
    const lastRes = await app.request(`http://localhost/api/pages/${p1.pageId}`, { method: "DELETE" }, env, makeCtx(lastPending))
    assert.equal(lastRes.status, 200)
    assert.deepEqual(await lastRes.json(), { ok: true, referenceId: ref.id, deletedReference: true })
    await Promise.all(lastPending)

    assert.equal(await db.getReference(database, ref.id), null)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM refs WHERE id = ?`).bind(ref.id).first<{ n: number }>())!.n, 0)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM board_items WHERE item_id = ?`).bind(ref.id).first<{ n: number }>())!.n, 0)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM library_positions`).first<{ n: number }>())!.n, 0)
    assert.equal((await files.list()).objects.length, 0, "expected all R2 blobs cleaned up")
  })
})

test("deletePage preserves path-keyed board memberships when another merged page shares the path", async () => {
  await withMiniflare(async (database, files) => {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single" })
    const job1 = (await db.claimJob(database))!
    const p1 = await seedPage(database, files, { refId: ref.id, attempt: job1.attempt, lease: job1.lease, path: "/", ord: 0 })
    await db.completeJob(database, ref.id, job1.lease, { title: "Example", description: null, favicon: null, coverKey: p1.desktopThumbKey, tokens: null })

    // Insert a second row directly at the same path (simulating a merged site retaining two captures of "/").
    const p2Id = "merged_p2"
    const p2Key = `refs/old_ref/a2/p0/desktop-thumb.webp`
    await files.put(p2Key, "p2-thumb")
    await database.prepare(
      `INSERT INTO pages (id, reference_id, url, path, title, ord, desktop_key, desktop_thumb_key, desktop_width, desktop_height, created_at)
       VALUES (?, ?, 'https://example.com/', '/', 'Merged Home', 1, ?, ?, 1440, 900, '2026-01-02T00:00:00.000Z')`,
    ).bind(p2Id, ref.id, p2Key, p2Key).run()

    const boardId = await db.createCollection(database, "Merged board")
    await db.setPageCollection(database, boardId, [p2Id], true)
    await database.prepare(`INSERT INTO board_items (collection_id, kind, item_id, page_path, x, y, z, updated_at) VALUES (?, 'page', ?, '/', 0, 0, 0, '2026-01-02T00:00:00.000Z')`).bind(boardId, ref.id).run()

    const result = await db.deletePage(database, p1.pageId)
    assert.deepEqual(result, { status: "deleted", referenceId: ref.id, deletedReference: false, remainingPages: 1 })
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM page_collections WHERE reference_id = ? AND page_path = '/'`).bind(ref.id).first<{ n: number }>())!.n, 1)
    assert.equal((await database.prepare(`SELECT count(*) AS n FROM board_items WHERE item_id = ? AND kind = 'page' AND page_path = '/'`).bind(ref.id).first<{ n: number }>())!.n, 1)
  })
})

test("DELETE /api/pages/:id returns 404 for unknown page, 409 while capture is active, and requires auth", async () => {
  await withMiniflare(async (database, files) => {
    const env = makeEnv(database, files)
    const missing = await app.request("http://localhost/api/pages/does-not-exist", { method: "DELETE" }, env, makeCtx([]))
    assert.equal(missing.status, 404)

    // Without DEV_LOGIN, owner auth blocks unauthenticated deletes.
    const authedEnv = makeEnv(database, files, { DEV_LOGIN: undefined })
    const unauth = await app.request("http://localhost/api/pages/does-not-exist", { method: "DELETE" }, authedEnv, makeCtx([]))
    assert.equal(unauth.status, 401)

    // Active capturing state refuses page deletion with 409.
    const ref = await db.createReference(database, { url: "https://example.com", mode: "crawl" })
    const job = (await db.claimJob(database))!
    const p = await seedPage(database, files, { refId: ref.id, attempt: job.attempt, lease: job.lease, path: "/", ord: 0 })
    const busyCapturing = await app.request(`http://localhost/api/pages/${p.pageId}`, { method: "DELETE" }, env, makeCtx([]))
    assert.equal(busyCapturing.status, 409)
    assert.ok(await database.prepare(`SELECT id FROM pages WHERE id = ?`).bind(p.pageId).first(), "page should remain after 409")

    // Queued, paused, and pending_json states also refuse deletion with 409.
    for (const [status, control, pendingJson] of [
      ["queued", null, null],
      ["queued", "paused", null],
      ["ready", null, '[{"url":"https://example.com/next","mode":"single","maxPages":1,"options":null,"run":2}]'],
    ] as const) {
      await database.prepare(`UPDATE refs SET status = ?, capture_control = ?, pending_json = ? WHERE id = ?`).bind(status, control, pendingJson, ref.id).run()
      const res = await app.request(`http://localhost/api/pages/${p.pageId}`, { method: "DELETE" }, env, makeCtx([]))
      assert.equal(res.status, 409, `expected 409 for status=${status}, control=${control}, pending=${pendingJson !== null}`)
    }
  })
})
