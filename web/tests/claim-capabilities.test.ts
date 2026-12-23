import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import { CAPTURE_PROTOCOL, CAPTURE_PROTOCOL_HEADER } from "../shared/capture-protocol"
import { CLAIM_FEATURES, CLAIM_RECORDING_FORMATS, DEFAULT_ASSET_LIMIT_BYTES, defaultClaimCapabilities, type Job } from "../shared/types"
import { startWorkerdHarness } from "../../capture/bench/workerd"
import { createBenchObserver, reconcileUploads } from "../../capture/bench/observer"

async function setupEnv() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = (await mf.getD1Database("DB")) as unknown as D1Database
  const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
  await applyMigrations(database)
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {} } as unknown as ExecutionContext
  const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max", CAPTURE_TOKEN: "test-token" } as unknown as Env
  const dispose = async () => {
    await Promise.allSettled(pending)
    await mf.dispose()
  }
  return { database, files, ctx, env, dispose }
}

test("defaultClaimCapabilities exactly matches a real /agent/jobs/claim response on an empty library", async () => {
  const { database, ctx, env, dispose } = await setupEnv()
  try {
    await db.createReference(database, { url: "https://example.com", mode: "crawl", maxPages: 4 })
    const res = await app.request(
      "/agent/jobs/claim",
      {
        method: "POST",
        headers: {
          authorization: "Bearer test-token",
          [CAPTURE_PROTOCOL_HEADER]: String(CAPTURE_PROTOCOL),
        },
      },
      env,
      ctx,
    )
    assert.equal(res.status, 200)
    const job = (await res.json()) as Job
    const expected = defaultClaimCapabilities()
    assert.equal(expected.features.length, 12)
    assert.deepEqual(expected.recordingFormats, [...CLAIM_RECORDING_FORMATS])
    assert.deepEqual(expected.features, [...CLAIM_FEATURES])
    assert.equal(expected.assetBudget, DEFAULT_ASSET_LIMIT_BYTES)
    assert.equal(expected.assetBudget, 5 * 1024 ** 3)
    assert.deepEqual(
      { recordingFormats: job.recordingFormats, features: job.features, assetBudget: job.assetBudget },
      expected,
    )
  } finally {
    await dispose()
  }
})

test("/agent/jobs/claim subtracts stored asset usage and honors custom library limits", async () => {
  const { database, ctx, env, dispose } = await setupEnv()
  try {
    const ref = await db.createReference(database, { url: "https://example.com", mode: "single", maxPages: 1 })
    const claim = async () => {
      const res = await app.request(
        "/agent/jobs/claim",
        {
          method: "POST",
          headers: { authorization: "Bearer test-token", [CAPTURE_PROTOCOL_HEADER]: String(CAPTURE_PROTOCOL) },
        },
        env,
        ctx,
      )
      assert.equal(res.status, 200)
      return (await res.json()) as Job
    }
    const seededBytes = 123_456
    await database
      .prepare("INSERT INTO pages (id, reference_id, url, path, ord, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind("p1", ref.id, "https://example.com/", "/", 0, new Date().toISOString())
      .run()
    await database
      .prepare(
        "INSERT INTO page_assets (id, page_id, reference_id, file_key, thumb_key, mime, bytes, thumb_bytes, role, source, visible, uses, ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("a1", "p1", ref.id, "refs/x/a/assets/hash.png", null, "image/png", seededBytes, 0, "image", "img", 1, 1, 0)
      .run()
    await database
      .prepare("INSERT INTO library_settings (key, value) VALUES (?, ?)")
      .bind("asset_limit_bytes", String(1_000_000))
      .run()

    const job = await claim()
    assert.deepEqual(
      { recordingFormats: job.recordingFormats, features: job.features, assetBudget: job.assetBudget },
      defaultClaimCapabilities({ assetBudget: 1_000_000 - seededBytes }),
    )
  } finally {
    await dispose()
  }
})

test("workerd real-socket bench harness claims, uploads, persists D1/R2 rows, and reconciles bytes", { timeout: 120_000 }, async () => {
  const bench = await startWorkerdHarness({
    url: "https://example.com/",
    mode: "single",
    maxPages: 1,
    options: null,
    assetLimitBytes: 0,
    heartbeatIntervalMs: 0,
  })
  const { observer, summarize } = createBenchObserver()
  try {
    assert.deepEqual(
      { recordingFormats: bench.job.recordingFormats, features: bench.job.features, assetBudget: bench.job.assetBudget },
      defaultClaimCapabilities({ assetBudget: 0 }),
    )
    const p = `refs/${bench.job.id}/${bench.job.attempt}/p0`
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
    const putSpan = observer.startSpan({ phase: "upload_desktop", dispatchId: 0, ord: 0, viewport: "desktop" })
    const key = await bench.api.upload(`${p}/desktop.jpg`, jpeg, "image/jpeg")
    putSpan.end("ok")
    observer.onEvent?.({
      type: "upload_attempt",
      dispatchId: 0,
      ord: 0,
      family: "desktop",
      requestedKey: `${p}/desktop.jpg`,
      returnedKey: key,
      attemptedBytes: jpeg.length,
      status: "ok",
      attempt: 1,
    })
    const addSpan = observer.startSpan({ phase: "add_page", dispatchId: 0, ord: 0, viewport: "desktop" })
    await bench.api.addPage(bench.job.id, {
      url: "https://example.com/",
      path: "/",
      title: "Example",
      ord: 0,
      desktopKey: key,
      desktopThumbKey: key,
      desktopWidth: 1440,
      desktopHeight: 900,
      mobileKey: null,
      mobileThumbKey: null,
      mobileWidth: null,
      mobileHeight: null,
      snapshotKey: null,
      stylesKey: null,
      tokens: null,
      animations: [],
    })
    addSpan.end("ok")
    await bench.api.complete(bench.job.id, {
      title: "Example",
      description: null,
      favicon: null,
      coverKey: key,
      tokens: null,
    })
    await bench.api.heartbeat(null)

    const snap = await bench.snapshot()
    assert.equal(snap.refStatus, "ready")
    assert.equal(snap.pageCount, 1)
    assert.equal(snap.r2ObjectCount, 1)
    assert.equal(snap.r2TotalBytes, jpeg.length)
    assert.equal(bench.timings.uploadCalls, 1)
    assert.equal(bench.timings.addPageCalls, 1)
    assert.equal(bench.timings.heartbeatCalls, 1)
    assert.ok(bench.timings.totalHttpMs >= bench.timings.persistenceMs)

    const rec = reconcileUploads(summarize().bytes, snap.r2Keys)
    assert.equal(rec.ok, true)
    assert.equal(rec.totalObserverBytes, jpeg.length)
    assert.equal(rec.totalStoreBytes, jpeg.length)
  } finally {
    const drainMs = await bench.close()
    assert.ok(drainMs >= 0)
  }
})
