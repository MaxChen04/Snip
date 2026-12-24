import { randomBytes } from "node:crypto"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import type { CaptureMode, CaptureOptions, CrawlState, Job, JobComplete, PageUpload } from "../../web/shared/types"
import { applyMigrations } from "../../web/tests/helpers/d1"
import { SnipApi } from "../src/api"

export interface WorkerdTimings {
  startupMs: number
  claimMs: number
  uploadHttpMs: number
  uploadCalls: number
  addPageMs: number
  addPageCalls: number
  completeMs: number
  heartbeatMs: number
  heartbeatCalls: number
  controlMs: number
  controlCalls: number
  progressMs: number
  progressCalls: number
  persistenceMs: number
  totalHttpMs: number
  drainMs: number
}

export interface WorkerdDbSnapshot {
  refStatus: string | null
  pageCount: number
  animationCount: number
  assetCount: number
  r2ObjectCount: number
  r2TotalBytes: number
  r2Keys: Map<string, number>
  observabilityDirExists: boolean
  localObservabilityEnv: string | null
}

export interface WorkerdHarness {
  origin: string
  job: Job
  api: SnipApi
  timings: WorkerdTimings
  stopHeartbeats(): Promise<void>
  snapshot(): Promise<WorkerdDbSnapshot>
  close(): Promise<number>
}

/**
 * Isolated real-socket workerd/D1/R2 benchmark backend matching web/tests/gzip-files.test.ts:409-422.
 * Uses an ephemeral port, isolated temp state, and an ephemeral per-run capture token (never logged/saved).
 */
export async function startWorkerdHarness(opts: {
  url: string
  mode: CaptureMode
  maxPages: number
  options: CaptureOptions | null
  assetLimitBytes?: number
  heartbeatIntervalMs?: number
}): Promise<WorkerdHarness> {
  const tStart = performance.now()
  const persistRoot = mkdtempSync(join(tmpdir(), "snip-bench-mf-"))
  const token = randomBytes(16).toString("hex")
  const sessionSecret = randomBytes(16).toString("hex")
  const esbuild = createRequire(import.meta.resolve("wrangler"))("esbuild") as {
    build: (cfg: Record<string, unknown>) => Promise<{ outputFiles: { text: string }[] }>
  }
  const bundle = await esbuild.build({
    entryPoints: [fileURLToPath(new URL("../../web/worker/index.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:*", "node:*"],
  })

  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0]!.text,
      compatibilityDate: "2026-10-01",
      compatibilityFlags: ["nodejs_compat"],
      kvNamespaces: ["OAUTH_KV"],
      d1Databases: ["DB"],
      r2Buckets: ["FILES"],
      kvPersist: join(persistRoot, "kv"),
      d1Persist: join(persistRoot, "d1"),
      r2Persist: join(persistRoot, "r2"),
      bindings: {
        PUBLIC_URL: "http://localhost",
        SESSION_SECRET: sessionSecret,
        DEV_LOGIN: "bench",
        CAPTURE_TOKEN: token,
      },
    }),
  )

  let hbTimer: ReturnType<typeof setInterval> | undefined
  let hbBusy: Promise<void> | undefined

  try {
    const readyUrl = await mf.ready
    const origin = readyUrl.origin.replace(/\/$/, "")
    const hostHeader = `localhost:${readyUrl.port}`
    const db = (await mf.getD1Database("DB")) as unknown as D1Database
    const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
    await applyMigrations(db)
    if (opts.assetLimitBytes !== undefined) {
      await db
        .prepare("INSERT INTO library_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind("asset_limit_bytes", String(Math.max(0, Math.floor(opts.assetLimitBytes))))
        .run()
    }

    // Seed the reference via the real HTTP API so routing and validation match production.
    const createRes = await fetch(`${origin}/api/references`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: hostHeader,
      },
      body: JSON.stringify({
        url: opts.url,
        mode: opts.mode,
        maxPages: opts.maxPages,
        options: opts.options,
        allowDuplicate: true,
      }),
    })
    if (!createRes.ok) {
      throw new Error(`Failed to seed reference in workerd: ${createRes.status} ${await createRes.text()}`)
    }
    const created = (await createRes.json()) as { id: string }

    const timings: WorkerdTimings = {
      startupMs: Math.round((performance.now() - tStart) * 100) / 100,
      claimMs: 0,
      uploadHttpMs: 0,
      uploadCalls: 0,
      addPageMs: 0,
      addPageCalls: 0,
      completeMs: 0,
      heartbeatMs: 0,
      heartbeatCalls: 0,
      controlMs: 0,
      controlCalls: 0,
      progressMs: 0,
      progressCalls: 0,
      persistenceMs: 0,
      totalHttpMs: 0,
      drainMs: 0,
    }

    const rawApi = new SnipApi(origin, token)
    const claimStart = performance.now()
    const job = await rawApi.claim()
    timings.claimMs = Math.round((performance.now() - claimStart) * 100) / 100
    timings.persistenceMs += timings.claimMs
    timings.totalHttpMs += timings.claimMs
    if (!job || job.id !== created.id) {
      throw new Error(`Expected claimed job ${created.id}, got ${job?.id ?? "null"}`)
    }

    const time = async <T>(fn: () => Promise<T>, record: (ms: number) => void): Promise<T> => {
      const s = performance.now()
      try {
        return await fn()
      } finally {
        const ms = performance.now() - s
        record(ms)
        timings.totalHttpMs += ms
      }
    }

    const api = Object.create(rawApi, {
      upload: {
        value: (key: string, body: Buffer | string, contentType: string, signal?: AbortSignal) =>
          time(
            () => rawApi.upload(key, body, contentType, signal),
            (ms) => {
              timings.uploadHttpMs += ms
              timings.uploadCalls++
            },
          ),
      },
      addPage: {
        value: (jobId: string, page: PageUpload, signal?: AbortSignal) =>
          time(
            () => rawApi.addPage(jobId, page, signal),
            (ms) => {
              timings.addPageMs += ms
              timings.addPageCalls++
              timings.persistenceMs += ms
            },
          ),
      },
      complete: {
        value: (jobId: string, body: JobComplete, signal?: AbortSignal) =>
          time(
            () => rawApi.complete(jobId, body, signal),
            (ms) => {
              timings.completeMs += ms
              timings.persistenceMs += ms
            },
          ),
      },
      control: {
        value: (jobId: string, signal?: AbortSignal) =>
          time(
            () => rawApi.control(jobId, signal),
            (ms) => {
              timings.controlMs += ms
              timings.controlCalls++
            },
          ),
      },
      progress: {
        value: (jobId: string, message: string, signal?: AbortSignal) =>
          time(
            () => rawApi.progress(jobId, message, signal),
            (ms) => {
              timings.progressMs += ms
              timings.progressCalls++
            },
          ),
      },
      pause: {
        value: (jobId: string, state: CrawlState, release?: boolean, signal?: AbortSignal) =>
          time(
            () => rawApi.pause(jobId, state, release, signal),
            (ms) => {
              timings.persistenceMs += ms
            },
          ),
      },
      heartbeat: {
        value: (jobId: string | null) =>
          time(
            () => rawApi.heartbeat(jobId),
            (ms) => {
              timings.heartbeatMs += ms
              timings.heartbeatCalls++
            },
          ),
      },
    }) as SnipApi

    const hbInterval = opts.heartbeatIntervalMs ?? 15_000
    if (hbInterval > 0) {
      hbTimer = setInterval(() => {
        hbBusy ??= api
          .heartbeat(job.id)
          .catch(() => {})
          .finally(() => {
            hbBusy = undefined
          })
      }, hbInterval)
    }

    const stopHeartbeats = async () => {
      if (hbTimer) {
        clearInterval(hbTimer)
        hbTimer = undefined
      }
      await hbBusy
    }

    const snapshot = async (): Promise<WorkerdDbSnapshot> => {
      const refRow = await db.prepare("SELECT status FROM refs WHERE id = ?").bind(job.id).first<{ status: string }>()
      const pageCount = (await db.prepare("SELECT count(*) AS n FROM pages WHERE reference_id = ?").bind(job.id).first<{ n: number }>())?.n ?? 0
      const animationCount = (await db.prepare("SELECT count(*) AS n FROM animations").first<{ n: number }>())?.n ?? 0
      const assetCount = (await db.prepare("SELECT count(*) AS n FROM page_assets").first<{ n: number }>())?.n ?? 0
      const r2Keys = new Map<string, number>()
      let cursor: string | undefined
      let r2TotalBytes = 0
      do {
        const listed = await files.list(cursor ? { cursor } : undefined)
        for (const obj of listed.objects) {
          r2Keys.set(obj.key, obj.size)
          r2TotalBytes += obj.size
        }
        cursor = listed.truncated ? listed.cursor : undefined
      } while (cursor)
      return {
        refStatus: refRow?.status ?? null,
        pageCount,
        animationCount,
        assetCount,
        r2ObjectCount: r2Keys.size,
        r2TotalBytes,
        r2Keys,
        observabilityDirExists: existsSync(join(persistRoot, "observability")),
        localObservabilityEnv: process.env.X_LOCAL_OBSERVABILITY ?? null,
      }
    }

    const close = async () => {
      const drainStart = performance.now()
      await stopHeartbeats()
      await mf.dispose()
      rmSync(persistRoot, { recursive: true, force: true })
      const drainMs = Math.round((performance.now() - drainStart) * 100) / 100
      timings.drainMs = drainMs
      return drainMs
    }

    return { origin, job, api, timings, stopHeartbeats, snapshot, close }
  } catch (error) {
    if (hbTimer) clearInterval(hbTimer)
    await hbBusy
    await mf.dispose().catch(() => {})
    rmSync(persistRoot, { recursive: true, force: true })
    throw error
  }
}
