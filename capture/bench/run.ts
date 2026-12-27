// Capture benchmark: runs the real capture pipeline (captureJob) against a local fixture site, or a
// live site with --url, using either an in-memory stub API or an isolated real-socket workerd/D1/R2
// backend. Samples CPU, summed RSS, and (on macOS) deduplicated physical footprint of the process tree.
//
//   npm run bench -w capture                                # full-feature production-parity fixture crawl
//   npm run bench -w capture -- --profile legacy --assert cpu=65,rss=900  # unmodified legacy workload & budget
//   npm run bench -w capture -- --profile legacy-gif        # legacy no-features GIF-only mode
//   npm run bench -w capture -- --backend workerd           # isolated real-socket workerd/D1/R2 backend
//   npm run bench -w capture -- --fixture static            # static pixel oracle fixture
//   npm run bench -w capture -- --fixture delayed-fonts     # delayed cross-origin CSS/font fixture
//   npm run bench -w capture -- --mode single --width 1920 --scheme dark
//   npm run bench -w capture -- --asset-budget zero         # or near-limit, or explicit byte count
//   npm run bench -w capture -- --url https://example.com --pages 3
//   npm run bench -w capture -- --no-observe                # omit phase observer (measure overhead)
//   npm run bench -w capture -- --no-footprint              # disable Darwin footprint sampler (measure perturbation)
//   npm run bench -w capture -- --warm                      # run one unmeasured warmup pass first
//   npm run bench -w capture -- --out /tmp/run.json         # save metrics + output summary
//   npm run bench -w capture -- --save /tmp/files           # separate artifact collection run (not for timings)
//   npm run bench -w capture -- --args "--some-chromium-flag"
//
// CPU is "% of one core" (like ps/top). Memory is summed RSS (MiB) of the process tree (shared pages
// counted once per process), plus Darwin simultaneous deduplicated footprint (MiB) when available.
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { chromium, type Browser } from "playwright"
import {
  DEFAULT_ASSET_LIMIT_BYTES,
  defaultClaimCapabilities,
  type CaptureMode,
  type CaptureOptions,
  type Job,
  type PageUpload,
} from "../../web/shared/types"
import type { SnipApi } from "../src/api"
import { resolveCaptureBrowser } from "../src/browser"
import { createGeometryDiagnostics } from "../src/frame-geometry"
import { startFixture, type FixtureKind } from "./fixtures"
import { createBenchObserver, reconcileUploads } from "./observer"
import { KINDS, Sampler } from "./sampler"
import { startWorkerdHarness, type WorkerdHarness } from "./workerd"

type Profile = "full" | "legacy" | "legacy-gif"
type Backend = "stub" | "workerd"

const flag = (name: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`)

const liveUrl = flag("url")
const mode = (flag("mode") ?? "crawl") as CaptureMode
if (mode !== "single" && mode !== "crawl") {
  console.error(`Invalid --mode "${mode}": expected "single" or "crawl"`)
  process.exit(2)
}
const profileRaw = hasFlag("legacy") ? "legacy" : (flag("profile") ?? "full")
if (profileRaw !== "full" && profileRaw !== "legacy" && profileRaw !== "legacy-gif") {
  console.error(`Invalid --profile "${profileRaw}": expected "full", "legacy", or "legacy-gif"`)
  process.exit(2)
}
const profile: Profile = profileRaw

const fixtureKind = (flag("fixture") ?? "motion") as FixtureKind
if (fixtureKind !== "motion" && fixtureKind !== "static" && fixtureKind !== "delayed-fonts") {
  console.error(`Invalid --fixture "${fixtureKind}": expected "motion", "static", or "delayed-fonts"`)
  process.exit(2)
}

const backend = (flag("backend") ?? "stub") as Backend
if (backend !== "stub" && backend !== "workerd") {
  console.error(`Invalid --backend "${backend}": expected "stub" or "workerd"`)
  process.exit(2)
}
if (backend === "workerd" && profile !== "full") {
  console.error(`--backend workerd always advertises full claim capabilities; use --profile full (got "${profile}")`)
  process.exit(2)
}

const defaultPages = mode === "single" ? 1 : fixtureKind === "delayed-fonts" ? 1 : 4
const pageCount = Number(flag("pages") ?? defaultPages)
const saveDir = flag("save")
const extraArgs = flag("args")?.split(" ").filter(Boolean) ?? []
const budget = Object.fromEntries(
  (flag("assert") ?? "")
    .split(",")
    .filter(Boolean)
    .map((kv) => kv.split("="))
    .map(([k, v]) => [k, Number(v)]),
)
if (saveDir && Object.keys(budget).length > 0) {
  console.error("Refusing to combine --save with --assert: collect artifacts in a separate run from timed budget runs.")
  process.exit(2)
}

const observerEnabled = !hasFlag("no-observe")
const footprintEnabled = !hasFlag("no-footprint")
const warm = hasFlag("warm")
const widthFlag = flag("width")
const schemeFlag = flag("scheme")
const cssDelayFlag = flag("css-delay-ms")
const fontDelayFlag = flag("font-delay-ms")
const externalRoots = (flag("pids") ?? "")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isInteger(n) && n > 0)

function parseAssetBudget(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  if (raw === "zero") return 0
  if (raw === "near-limit") return 64 * 1024
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) {
    console.error(`Invalid --asset-budget "${raw}": expected non-negative bytes, "zero", or "near-limit"`)
    process.exit(2)
  }
  return Math.floor(n)
}
const assetBudgetOverride = parseAssetBudget(flag("asset-budget"))

const jobOptions: CaptureOptions | null =
  widthFlag !== undefined || schemeFlag !== undefined
    ? {
        ...(widthFlag !== undefined ? { desktopWidth: Number(widthFlag) } : {}),
        ...(schemeFlag === "light" || schemeFlag === "dark" ? { colorScheme: schemeFlag } : {}),
      }
    : null

function buildStubJob(url: string): Job {
  if (profile === "legacy") {
    // Exact unmodified legacy workload for reproducing CONTRIBUTING.md's --assert cpu=65,rss=900.
    return {
      id: "bench",
      url,
      mode,
      maxPages: pageCount,
      attempt: "a1",
      lease: "l1",
      resume: null,
      options: jobOptions,
      recordingFormats: ["gif", "webm"],
    }
  }
  if (profile === "legacy-gif") {
    return {
      id: "bench",
      url,
      mode,
      maxPages: pageCount,
      attempt: "a1",
      lease: "l1",
      resume: null,
      options: jobOptions,
      recordingFormats: ["gif"],
    }
  }
  return {
    id: "bench",
    url,
    mode,
    maxPages: pageCount,
    attempt: "a1",
    lease: "l1",
    resume: null,
    options: jobOptions,
    ...defaultClaimCapabilities({
      assetBudget: assetBudgetOverride ?? DEFAULT_ASSET_LIMIT_BYTES,
    }),
  }
}

function gitSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  } catch {
    return "unknown"
  }
}

/** Strips potentially sensitive argument values (proxy URLs with credentials, tokens) before reporting. */
function safeArgs(args: readonly string[]): string[] {
  return args.map((arg) => {
    if (/^--proxy-server=/.test(arg)) return "--proxy-server=<redacted>"
    if (/token|secret|key|auth|cookie/i.test(arg)) return `${arg.split("=")[0]}=<redacted>`
    return arg
  })
}

// Never bypass private-URL guards on live runs.
if (!liveUrl) process.env.ALLOW_PRIVATE_URLS = "true"
if (saveDir) console.warn("WARNING: --save writes artifacts synchronously; do not use this run for timing comparisons.")

const fixture = liveUrl
  ? null
  : await startFixture(fixtureKind, {
      ...(cssDelayFlag !== undefined ? { cssDelayMs: Number(cssDelayFlag) } : {}),
      ...(fontDelayFlag !== undefined ? { fontDelayMs: Number(fontDelayFlag) } : {}),
    })
const url = liveUrl ?? `${fixture!.base}/`
const browserPolicy = resolveCaptureBrowser({ env: process.env, purpose: "bench", extraArgs })
const launchArgs = browserPolicy.launchOptions.args ?? []

let browser: Browser | null = null
let workerd: WorkerdHarness | null = null
let coldStartupMs = 0
let chromiumVersion = "unknown"
const pages: PageUpload[] = []
const uploads = new Map<string, { bytes: number; type: string }>()
const uploadSizes = new Map<string, number>()

const makeStubApi = (persist: boolean): SnipApi =>
  ({
    progress: async () => {},
    heartbeat: async () => {},
    upload: async (key: string, body: Buffer | string, type: string) => {
      const size = Buffer.byteLength(body)
      if (persist) {
        uploads.set(key, { bytes: size, type })
        uploadSizes.set(key, size)
        if (saveDir) {
          mkdirSync(dirname(join(saveDir, key)), { recursive: true })
          writeFileSync(join(saveDir, key), body)
        }
      }
      return key
    },
    addPage: async (_id: string, page: PageUpload) => {
      if (persist) pages.push(page)
      return {}
    },
    complete: async () => {},
    control: async () => null,
    pause: async () => true,
    fail: async () => {},
  }) as unknown as SnipApi

let job!: Job
let api!: SnipApi
let workerdDrainMs = 0
const benchObserver = observerEnabled ? createBenchObserver() : null
const geometryDiagnostics = createGeometryDiagnostics()
let workerdSnap: Awaited<ReturnType<WorkerdHarness["snapshot"]>> | null = null
let failure: unknown
let m!: Awaited<ReturnType<Sampler["stop"]>>
const sampler = new Sampler({ footprint: footprintEnabled, externalRoots })

try {
  const { captureJob } = await import("../src/capture")
  const launchStart = performance.now()
  browser = await chromium.launch({ ...browserPolicy.launchOptions, headless: true })
  coldStartupMs = Math.round((performance.now() - launchStart) * 100) / 100
  chromiumVersion = browser.version()

  if (warm) {
    const warmJob = buildStubJob(url)
    await captureJob(browser, makeStubApi(false), warmJob, undefined, undefined, {
      browserPolicy,
      geometryDiagnostics: createGeometryDiagnostics(),
    }).catch(() => {})
  }

  if (backend === "workerd") {
    workerd = await startWorkerdHarness({
      url,
      mode,
      maxPages: pageCount,
      options: jobOptions,
      assetLimitBytes: assetBudgetOverride,
    })
    job = workerd.job
    const realApi = workerd.api
    api = Object.create(realApi, {
      upload: {
        value: async (key: string, body: Buffer | string, type: string, signal?: AbortSignal) => {
          const returned = await realApi.upload(key, body, type, signal)
          const size = Buffer.byteLength(body)
          uploads.set(returned, { bytes: size, type })
          uploadSizes.set(returned, size)
          if (saveDir) {
            mkdirSync(dirname(join(saveDir, returned)), { recursive: true })
            writeFileSync(join(saveDir, returned), body)
          }
          return returned
        },
      },
      addPage: {
        value: async (id: string, page: PageUpload, signal?: AbortSignal) => {
          const res = await realApi.addPage(id, page, signal)
          pages.push(page)
          return res
        },
      },
    }) as SnipApi
  } else {
    job = buildStubJob(url)
    api = makeStubApi(true)
  }

  await sampler.start(200)
  try {
    await captureJob(browser, api, job, new AbortController().signal, () => {}, {
      browserPolicy,
      geometryDiagnostics,
      ...(benchObserver ? { observer: benchObserver.observer } : {}),
    })
  } catch (error) {
    failure = error
  } finally {
    if (workerd) workerdSnap = await workerd.snapshot().catch(() => null)
    m = await sampler.stop()
  }
} finally {
  await browser?.close().catch(() => {})
  if (workerd) workerdDrainMs = await workerd.close().catch(() => 0)
  await fixture?.close().catch(() => {})
}

const obsSummary = benchObserver ? benchObserver.summarize() : null
const reconciliation = obsSummary ? reconcileUploads(obsSummary.bytes, workerdSnap?.r2Keys ?? uploadSizes) : null

// ---------------------------------------------------------------- report
const mb = (n: number) => `${Math.round(n)}MB`
const bytesOf = (re: RegExp) => [...uploads].filter(([k]) => re.test(k)).reduce((s, [, v]) => s + v.bytes, 0)
const animations = pages.flatMap((p) => p.animations)
const output = pages.map((p) => ({
  path: p.path,
  desktop: `${p.desktopWidth}x${p.desktopHeight}`,
  mobile: `${p.mobileWidth}x${p.mobileHeight}`,
  animations: p.animations.map((a) => `${a.kind}:${a.meta?.frameCount ?? "?"}f:${a.width}x${a.height}:${Math.round((uploads.get(a.gifKey)?.bytes ?? 0) / 1024)}KB:${a.meta?.frames.length ?? 0}stills`),
}))

const uniqueLiveKeys = [...new Set(pages.flatMap((p) => (p.sections ?? []).flatMap((s) => (s.live ? [s.live.key] : []))))]
const result = {
  // Legacy top-level fields preserved verbatim for existing tooling/scripts.
  url,
  browser: { kind: browserPolicy.kind, reason: browserPolicy.reason, guardRequired: browserPolicy.guardRequired, version: chromiumVersion },
  startedAt: Date.now() - Math.round(m.wall * 1000),
  pages: pages.length,
  failed: failure ? String((failure as Error).message ?? failure) : null,
  wallS: +m.wall.toFixed(1),
  cpuS: +m.cpuTotal.toFixed(1),
  avgCpuPct: Math.round(m.avgCpu),
  cpuSPerPage: +(m.cpuTotal / Math.max(1, pages.length)).toFixed(2),
  rssAvgMB: Math.round(m.rssAvg),
  rssP95MB: Math.round(m.rssP95),
  rssPeakMB: Math.round(m.rssPeak),
  cpuSByKind: Object.fromEntries(KINDS.filter((k) => m.byKind[k] != null).map((k) => [k, +m.byKind[k]!.toFixed(1)])),
  rssPeakByKindMB: Object.fromEntries(KINDS.filter((k) => sampler.peakByKind[k] != null).map((k) => [k, Math.round(sampler.peakByKind[k]!)])),
  uploads: {
    files: uploads.size,
    totalKB: Math.round([...uploads.values()].reduce((s, v) => s + v.bytes, 0) / 1024),
    recordingKB: Math.round(bytesOf(/\.(gif|webm)$/) / 1024),
    gifKB: Math.round(bytesOf(/\.gif$/) / 1024),
    webmKB: Math.round(bytesOf(/\.webm$/) / 1024),
    stillsKB: Math.round(bytesOf(/-(f\d+|sheet)\.(jpg|webp)$/) / 1024),
  },
  scrollFrames: animations.filter((a) => a.kind === "scroll").reduce((s, a) => s + (a.meta?.frameCount ?? 0), 0),
  hoverRecordings: animations.filter((a) => a.kind === "hover").length,
  sectionsTotal: pages.reduce((s, p) => s + (p.sections?.length ?? 0), 0),
  uniqueLiveClips: uniqueLiveKeys.length,
  geometryDiagnostics,
  output,
  timeline: sampler.timeline,
  // New PR 2 production-parity fields.
  coldStartupMs,
  metadata: {
    gitSha: gitSha(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    browserKind: browserPolicy.kind,
    browserReason: browserPolicy.reason,
    guardRequired: browserPolicy.guardRequired,
    chromiumBinary: process.env.CHROMIUM_PATH ? basename(process.env.CHROMIUM_PATH) : "playwright-default",
    chromiumVersion,
    args: safeArgs(launchArgs),
    profile,
    backend,
    fixture: liveUrl ? "live" : fixtureKind,
    mode,
    maxPages: pageCount,
    state: warm ? "warm" : "cold",
    observerEnabled,
    footprintEnabled,
    artifactSave: !!saveDir,
    localObservabilityEnv: process.env.X_LOCAL_OBSERVABILITY ?? null,
    jobOptions,
    recordingFormats: job.recordingFormats ?? null,
    features: job.features ?? null,
    assetBudget: job.assetBudget ?? null,
  },
  sampler: m.summary,
  phases: obsSummary,
  reconciliation,
  ...(workerd
    ? {
        workerd: {
          timings: { ...workerd.timings, drainMs: workerdDrainMs },
          db: workerdSnap
            ? {
                refStatus: workerdSnap.refStatus,
                pageCount: workerdSnap.pageCount,
                animationCount: workerdSnap.animationCount,
                assetCount: workerdSnap.assetCount,
                r2ObjectCount: workerdSnap.r2ObjectCount,
                r2TotalBytes: workerdSnap.r2TotalBytes,
                observabilityDirExists: workerdSnap.observabilityDirExists,
                localObservabilityEnv: workerdSnap.localObservabilityEnv,
              }
            : null,
        },
      }
    : {}),
}

console.log(`\n${url} · profile=${profile} backend=${backend} fixture=${result.metadata.fixture} state=${result.metadata.state} browser=${browserPolicy.kind}(${browserPolicy.reason}) guard=${browserPolicy.guardRequired ? "sandbox" : "shell"} · ${pages.length} page(s)${failure ? ` · FAILED: ${result.failed}` : ""}`)
console.log(`startup ${coldStartupMs}ms · wall ${result.wallS}s · cpu ${result.cpuS}s (${result.avgCpuPct}% of 1 core, ${result.cpuSPerPage}s/page) · summed RSS avg ${mb(m.rssAvg)} p95 ${mb(m.rssP95)} peak ${mb(m.rssPeak)}`)
console.log(`geometry: invalidFrames=${geometryDiagnostics.invalidFrames} scrollInvalidMisses=${geometryDiagnostics.scrollInvalidMisses} warmupDropped=${geometryDiagnostics.warmupDropped} contentSizeFallbacks=${geometryDiagnostics.contentSizeFallbacks} visibleSizeFallbacks=${geometryDiagnostics.visibleSizeFallbacks} restoreFailures=${geometryDiagnostics.restoreFailures} fallbackFrames=${geometryDiagnostics.fallbackFrames} events=${geometryDiagnostics.events.length}`)
if (m.summary.footprint.enabled) {
  const fp = m.summary.footprint
  console.log(fp.available ? `footprint sampled max ${fp.sampledMaxMiB}MiB at t=${fp.sampledMaxAtT}s (${fp.validSamples} valid, ${fp.unavailableSamples} unavailable)` : `footprint unavailable: ${fp.reason}`)
}
console.log(`cpu s by process: ${Object.entries(result.cpuSByKind).map(([k, v]) => `${k} ${v}`).join(" · ")}`)
console.log(`peak rss by process (MiB): ${Object.entries(result.rssPeakByKindMB).map(([k, v]) => `${k} ${v}MiB`).join(" · ")}`)
console.log(`at the total peak (MiB): ${sampler.atPeak.filter((p) => p.rss > 5).map((p) => `${p.label} ${Math.round(p.rss)}`).join(" · ")}`)
console.log(`node at its peak (MiB): ${Object.entries(sampler.nodeAtPeak).map(([k, v]) => `${k} ${v}`).join(" · ")}`)
console.log(`output: ${result.scrollFrames} scroll frames, ${result.hoverRecordings} hover recordings, ${result.uploads.files} files, ${result.uploads.totalKB}KB (recordings ${result.uploads.recordingKB}KB: webm ${result.uploads.webmKB}KB gif ${result.uploads.gifKB}KB, stills ${result.uploads.stillsKB}KB)`)
if (obsSummary) {
  console.log(`spans: ${obsSummary.spanCount} (${obsSummary.unclosedSpans} unclosed) · unique stored ${Math.round(obsSummary.bytes.uniqueStoredBytes / 1024)}KB across ${obsSummary.bytes.uniqueStoredFiles} keys · attempted wire ${Math.round(obsSummary.bytes.attemptedWireBytes / 1024)}KB (${obsSummary.bytes.retriedCalls} retries, ${obsSummary.bytes.failedCalls} failed)`)
  if (reconciliation && !reconciliation.ok) console.warn(`RECONCILIATION MISMATCH: missing=${reconciliation.missingInStore.length} extra=${reconciliation.extraInStore.length} sizeDiffs=${reconciliation.byteMismatches.length}`)
}
if (workerd) {
  const t = result.workerd!.timings
  console.log(`workerd: startup ${t.startupMs}ms · http ${Math.round(t.totalHttpMs)}ms (uploads ${Math.round(t.uploadHttpMs)}ms/${t.uploadCalls}, persistence ${Math.round(t.persistenceMs)}ms) · drain ${t.drainMs}ms · R2 ${result.workerd!.db?.r2ObjectCount ?? "?"} objs (${Math.round((result.workerd!.db?.r2TotalBytes ?? 0) / 1024)}KB)`)
}
for (const o of output) console.log(`  ${o.path} desktop ${o.desktop} mobile ${o.mobile} ${o.animations.join(" ")}`)
const out = flag("out")
if (out) writeFileSync(out, JSON.stringify(result, null, 2))

const over = [
  budget.cpu != null && m.avgCpu > budget.cpu ? `avg CPU ${Math.round(m.avgCpu)}% > ${budget.cpu}%` : null,
  budget.rss != null && m.rssP95 > budget.rss ? `p95 RSS ${mb(m.rssP95)} > ${budget.rss}MB` : null,
].filter(Boolean)
if (over.length) {
  if (profile !== "legacy") console.log(`OVER BUDGET (profile=${profile}; legacy --assert cpu=65,rss=900 applies to --profile legacy): ${over.join(", ")}`)
  else console.log(`OVER BUDGET: ${over.join(", ")}`)
}
process.exit(failure || over.length ? 1 : 0)
