import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { classifyUploadKey } from "../src/observer"
import { createBenchObserver, mergeIntervals, reconcileUploads } from "../bench/observer"
import { parseFootprintJson, parsePsOutput, safeProcLabel, Sampler, type ProcEntry } from "../bench/sampler"
import { comparePaired, compareStaticOracle, computeSsim, metricStats, summarizeRuns } from "../bench/compare"
import { startFixture } from "../bench/fixtures"
import { captureJob } from "../src/capture"
import { JobGoneError, type SnipApi } from "../src/api"
import { defaultClaimCapabilities, type Job } from "../../web/shared/types"
import type { Browser } from "playwright"

test("observer closes nested spans, computes merged critical-path wall and self-exclusive time without double counting", () => {
  let clock = 0
  const { observer, spans, summarize } = createBenchObserver(() => clock)
  const page = observer.startSpan({ phase: "page", dispatchId: 0, ord: 0, viewport: "job" })
  const desktop = observer.startSpan({ phase: "desktop", dispatchId: 0, ord: 0, viewport: "desktop" })
  clock = 100
  const mobile = observer.startSpan({ phase: "mobile", dispatchId: 0, ord: 0, viewport: "mobile" })
  clock = 250
  desktop.end("ok")
  clock = 400
  mobile.end("ok")
  page.end("ok")

  // Skip/cancel/partial/error closures in finally.
  const skipped = observer.startSpan({ phase: "page", dispatchId: 1, ord: 1, viewport: "job" })
  try {
    clock = 450
  } finally {
    skipped.end("skipped")
  }
  const cancelled = observer.startSpan({ phase: "page", dispatchId: 2, ord: 2, viewport: "job" })
  try {
    clock = 480
    throw new Error("cancelled")
  } catch {
    cancelled.end("cancelled")
  }

  // Verify idempotent end().
  cancelled.end("error")

  // Explicit parentId keeps interleaved async branches isolated from the global open stack.
  clock = 500
  const p2 = observer.startSpan({ phase: "page", dispatchId: 3, ord: 3, viewport: "job", parentId: null })
  const d2 = observer.startSpan({ phase: "desktop", dispatchId: 3, ord: 3, viewport: "desktop", parentId: p2.id })
  const m2 = observer.startSpan({ phase: "mobile", dispatchId: 3, ord: 3, viewport: "mobile", parentId: p2.id })
  const mLoad = observer.startSpan({ phase: "mobile_load", dispatchId: 3, ord: 3, viewport: "mobile", parentId: m2.id })
  clock = 520
  const dScroll = observer.startSpan({ phase: "desktop_scroll", dispatchId: 3, ord: 3, viewport: "desktop", parentId: d2.id })
  const rootIcon = observer.startSpan({ phase: "upload_icon", dispatchId: null, ord: null, viewport: "job", parentId: null })
  clock = 620
  dScroll.end("ok")
  clock = 650
  mLoad.end("ok")
  m2.end("ok")
  d2.end("ok")
  rootIcon.end("ok")
  p2.end("ok")

  const summary = summarize()
  assert.equal(summary.unclosedSpans, 0)
  assert.equal(summary.mergedSpanWallMs, 630)
  assert.equal(summary.phases.page?.mergedWallMs, 630)
  assert.equal(summary.phases.page?.outcomes.ok, 2)
  assert.equal(summary.phases.page?.outcomes.skipped, 1)
  assert.equal(summary.phases.page?.outcomes.cancelled, 1)
  // Desktop [0,250] and mobile [100,400] overlap via stack fallback; p2's desktop [500,650] has child dScroll [520,620] => 50ms self; mobile_load [500,650] keeps 150ms self (dScroll is NOT subtracted from mobile_load).
  assert.equal(mergeIntervals([[0, 250], [100, 400]]), 400)
  assert.equal(summary.phases.desktop?.inclusiveSumMs, 400)
  assert.equal(summary.phases.mobile?.inclusiveSumMs, 450)
  assert.equal(summary.phases.desktop?.selfExclusiveMs, 150)
  assert.equal(summary.phases.mobile_load?.selfExclusiveMs, 150)
  assert.equal(summary.phases.upload_icon?.selfExclusiveMs, 130)
  const rootIconSpan = spans.find((s) => s.phase === "upload_icon")
  assert.equal(rootIconSpan?.parentId, null)
})

test("byte attribution tracks unique stored bytes by actual returned key separately from attempted and retried wire bytes", () => {
  const { observer, summarize } = createBenchObserver()
  observer.onEvent?.({
    type: "upload_attempt",
    dispatchId: 0,
    ord: 0,
    family: "snapshot",
    requestedKey: "refs/j/a/p0/snapshot.html",
    returnedKey: null,
    attemptedBytes: 1000,
    status: "error",
    attempt: 1,
    error: "502",
  })
  observer.onEvent?.({
    type: "upload_attempt",
    dispatchId: 0,
    ord: 0,
    family: "snapshot",
    requestedKey: "refs/j/a/p0/snapshot.html",
    returnedKey: "refs/j/a/p0/snapshot.gz.html",
    attemptedBytes: 250,
    status: "ok",
    attempt: 2,
  })
  observer.onEvent?.({
    type: "upload_attempt",
    dispatchId: 0,
    ord: 0,
    family: "desktop",
    requestedKey: "refs/j/a/p0/desktop.jpg",
    returnedKey: "refs/j/a/p0/desktop.jpg",
    attemptedBytes: 500,
    status: "ok",
    attempt: 1,
  })
  observer.onEvent?.({
    type: "upload_attempt",
    dispatchId: 0,
    ord: 0,
    family: "desktop",
    requestedKey: "refs/j/a/p0/desktop.jpg",
    returnedKey: "refs/j/a/p0/desktop.jpg",
    attemptedBytes: 520,
    status: "ok",
    attempt: 2,
  })

  const { bytes } = summarize()
  assert.equal(bytes.attemptedCalls, 4)
  assert.equal(bytes.attemptedWireBytes, 2270)
  assert.equal(bytes.retriedCalls, 2)
  assert.equal(bytes.retriedWireBytes, 770)
  assert.equal(bytes.failedCalls, 1)
  assert.equal(bytes.failedWireBytes, 1000)
  assert.equal(bytes.keyRewrites, 1)
  assert.equal(bytes.duplicateKeyAttempts, 1)
  assert.equal(bytes.uniqueStoredFiles, 2)
  assert.equal(bytes.uniqueStoredBytes, 770) // 250 (gzip snapshot) + 520 (latest desktop)
  assert.deepEqual(bytes.uniqueStoredByFamily.snapshot, { files: 1, bytes: 250 })
  assert.deepEqual(bytes.uniqueStoredByFamily.desktop, { files: 1, bytes: 520 })

  const exact = reconcileUploads(
    bytes,
    new Map([
      ["refs/j/a/p0/snapshot.gz.html", 250],
      ["refs/j/a/p0/desktop.jpg", 520],
    ]),
  )
  assert.equal(exact.ok, true)

  const bad = reconcileUploads(
    bytes,
    new Map([
      ["refs/j/a/p0/snapshot.gz.html", 251],
      ["refs/j/a/p0/extra.jpg", 10],
    ]),
  )
  assert.equal(bad.ok, false)
  assert.deepEqual(bad.missingInStore, ["refs/j/a/p0/desktop.jpg"])
  assert.deepEqual(bad.extraInStore, ["refs/j/a/p0/extra.jpg"])
  assert.deepEqual(bad.byteMismatches, [{ key: "refs/j/a/p0/snapshot.gz.html", observerBytes: 250, storeBytes: 251 }])
})

test("classifyUploadKey maps every capture upload family cleanly", () => {
  assert.equal(classifyUploadKey("refs/j/a/icon.svg"), "icon")
  assert.equal(classifyUploadKey("refs/j/a/assets/abc.png"), "assets")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll.webm"), "scroll_recording")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-f0.jpg"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-f0.webp"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-sheet.jpg"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-sheet.webp"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/hover-1.gif"), "hover_recording")
  assert.equal(classifyUploadKey("refs/j/a/p0/hover-1-f2.jpg"), "hover_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/hover-1-f2.webp"), "hover_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/hover-1-sheet.webp"), "hover_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-keys.jpg"), "other")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop.jpg"), "desktop")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop-thumb.jpg"), "desktop_thumb")
  assert.equal(classifyUploadKey("refs/j/a/p0/mobile.jpg"), "mobile")
  assert.equal(classifyUploadKey("refs/j/a/p0/mobile-thumb.jpg"), "mobile_thumb")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop-dark.jpg"), "other_scheme")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-0-dark.jpg"), "other_scheme")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-0-live.webm"), "live_clips")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-0-thumb.jpg"), "section_thumbs")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-0.jpg"), "sections")
  assert.equal(classifyUploadKey("refs/j/a/p0/snapshot.gz.html"), "snapshot")
  assert.equal(classifyUploadKey("refs/j/a/p0/styles.gz.json"), "styles")
  assert.equal(classifyUploadKey("refs/j/a/p0/styles-parts.gzm"), "style_parts")
})

test("parsePsOutput parses macOS lstart, excludes sampler subtrees, handles external roots, and hides full command lines", () => {
  const ps = [
    "  100   1 Tue Dec 22 15:00:00 2026  51200   0:01.20 /opt/node/bin/node --token=supersecret bench/run.ts",
    "  200 100 Tue Dec 22 15:00:01 2026 102400   0:02.50 /Applications/Chromium --type=renderer --proxy-server=http://user:pw@host",
    "  300 100 Tue Dec 22 15:00:01 2026  10240   0:00.10 footprint -j /tmp/secret.json -p 100",
    "  301 300 Tue Dec 22 15:00:01 2026   4096   0:00.05 helper-child-of-footprint",
    "  400   1 Tue Dec 22 15:00:02 2026  32768   0:00.80 /usr/local/bin/workerd serve --secret=abc",
    "  500 400 Tue Dec 22 15:00:02 2026   8192   0:00.20 /usr/local/bin/workerd --type=utility",
  ].join("\n")
  const tree = parsePsOutput(ps, [100, 400], 100, new Set([300]))
  assert.deepEqual([...tree.keys()].sort((a, b) => a - b), [200, 400, 500])
  assert.equal(tree.get(200)?.kind, "renderer")
  assert.equal(tree.get(200)?.label, "--type=renderer")
  assert.ok(!tree.get(200)?.label.includes("pw"))
  assert.equal(tree.get(400)?.kind, "workerd")
  assert.ok(!tree.get(400)?.label.includes("secret"))
  assert.equal(safeProcLabel(999, "/usr/bin/chrome --token=xyz", 100), "chrome")
})

test("Sampler tracks late births, exits, PID reuse, short-lived suspects, and cleans up footprint temp files on timeout", async () => {
  const mk = (pid: number, startTag: string, cpuS: number, rssMiB = 50): ProcEntry => ({
    pid,
    ppid: process.pid,
    startTag,
    identity: `${pid}:${startTag}`,
    rssMiB,
    cpuS,
    kind: "renderer",
    label: "--type=renderer",
  })
  const frames: Map<number, ProcEntry>[] = [
    new Map([[200, mk(200, "Tue Dec 22 15:00:00 2026", 1.0)]]),
    new Map([
      [200, mk(200, "Tue Dec 22 15:00:00 2026", 1.5)],
      [201, mk(201, "Tue Dec 22 15:00:01 2026", 0.4)], // late birth, exits next sample (short-lived suspect)
    ]),
    new Map([
      [200, mk(200, "Tue Dec 22 15:00:05 2026", 0.2)], // PID reuse! different startTag
    ]),
    new Map(),
  ]
  let idx = 0
  let leakedJsonPath = ""
  const sampler = new Sampler({
    platform: "darwin",
    footprint: true,
    footprintIntervalMs: 10_000,
    treeReader: async () => frames[Math.min(idx++, frames.length - 1)]!,
    footprintRunner: async (_pids, jsonPath) => {
      leakedJsonPath = jsonPath
      return { code: null, stdout: "", stderr: "", json: null, error: "footprint timed out after 5000ms" }
    },
  })
  await sampler.start(1000)
  await sampler.sample()
  await sampler.sample()
  const fp = await sampler.sampleFootprint()
  assert.equal(fp?.available, false)
  assert.match(fp?.reason ?? "", /timed out/)
  assert.equal(existsSync(leakedJsonPath), false)
  const stopped = await sampler.stop()
  // CPU: pid 200 id1 delta (1.5-1.0=0.5) + pid 201 late birth (0.4) + pid 200 id2 reused (0.2) = 1.1s
  assert.equal(+(stopped.byKind.renderer ?? 0).toFixed(2), 1.1)
  assert.equal(stopped.summary.lateBirths, 2)
  assert.equal(stopped.summary.pidReuses, 1)
  assert.equal(stopped.summary.exitedProcesses, 3)
  assert.equal(stopped.summary.missingShortLivedSuspects, 2)
  assert.equal(stopped.summary.footprint.available, false)
  assert.equal(stopped.summary.footprint.sampledMaxBytes, null)
  assert.ok(stopped.summary.footprint.reason)
})

test("Sampler keeps exited concurrent ps and footprint PIDs excluded until in-flight snapshots finish", async () => {
  const seenExcluded: number[][] = []
  let releaseFirst!: () => void
  let calls = 0
  const sampler = new Sampler({
    platform: "darwin",
    footprint: true,
    footprintIntervalMs: 10_000,
    treeReader: async (_roots, excluded, onSpawn, onExit) => {
      calls++
      if (calls === 1) return new Map()
      if (calls === 2) {
        onSpawn?.(701)
        await new Promise<void>((r) => { releaseFirst = r })
        seenExcluded.push([...excluded])
        onExit?.(701)
        return new Map()
      }
      onSpawn?.(702)
      seenExcluded.push([...excluded])
      onExit?.(702)
      return new Map()
    },
    footprintRunner: async (pids, _jsonPath, _timeoutMs, onSpawn) => {
      onSpawn?.(801)
      return { code: 0, stdout: "", stderr: "", json: JSON.stringify({ unit: "byte", "bytes per unit": 1, processes: pids.map((pid) => ({ pid, name: "p", footprint: 100 })), "total footprint": pids.length * 100, summary: { total: { dirty: pids.length * 100 } }, errors: [], warnings: [] }) }
    },
  })
  await sampler.start(1000)
  const s1 = sampler.sample()
  const s2 = sampler.sample()
  releaseFirst()
  await Promise.all([s1, s2])
  // Concurrent second snapshot saw first snapshot's ps PID (701) in excluded set.
  assert.ok(seenExcluded.some((list) => list.includes(701)))
  const fp = await sampler.sampleFootprint()
  assert.equal(fp?.available, true)
  // After all in-flight tree reads complete, deferred sampler PIDs are released.
  assert.ok(!fp?.requestedPids.includes(701))
  assert.ok(!fp?.requestedPids.includes(702))
  assert.ok(!fp?.requestedPids.includes(801))
  await sampler.stop()
})

test("Sampler.stop freezes workload wall and CPU metrics before draining slow footprint collection", async () => {
  const sampler = new Sampler({
    platform: "darwin",
    intervalMs: 10_000,
    footprint: true,
    footprintIntervalMs: 10_000,
    treeReader: async () => new Map([[1000, { pid: 1000, ppid: 1, startTag: "t1", cpuS: 0.05, rssMiB: 50, kind: "node", label: "node", identity: "1000:t1" }]]),
    footprintRunner: async (pids) => {
      await new Promise((r) => setTimeout(r, 300))
      const total = pids.length * 100
      return {
        code: 0,
        stdout: "",
        stderr: "",
        json: JSON.stringify({
          unit: "byte",
          "bytes per unit": 1,
          processes: pids.map((pid) => ({ pid, name: "p", footprint: 100 })),
          "total footprint": total,
          summary: { total: { dirty: total } },
          errors: [],
          warnings: [],
        }),
      }
    },
  })
  await sampler.start(1000)
  await new Promise((r) => setTimeout(r, 50))
  const stopped = await sampler.stop()
  assert.ok(stopped.wall < 0.2, `expected frozen workload wall < 0.2s, got ${stopped.wall}s`)
  assert.ok(stopped.summary.footprint.validSamples >= 1)
  assert.equal(stopped.summary.footprint.available, true)
})

test("parseFootprintJson validates deduplicated Darwin totals and marks malformed/partial/denied samples unavailable", () => {
  const validJson = JSON.stringify({
    unit: "byte",
    "bytes per unit": 1,
    start_time: { wall_time_s: 100.5 },
    end_time: { wall_time_s: 100.7 },
    processes: [
      { pid: 10, name: "node", footprint: 1_212_728, auxiliary: { phys_footprint_peak: 2_000_000 } },
      { pid: 20, name: "chrome", footprint: 852_160, auxiliary: { phys_footprint_peak: 1_500_000 } },
    ],
    "total footprint": 2_032_120,
    summary: { total: { dirty: 2_032_120 } },
    shared: [{ size: 32_768 }],
    errors: [],
    warnings: [],
  })
  const ok = parseFootprintJson(validJson, [10, 20], "Summary Footprint: 2032120 B", 1.2)
  assert.equal(ok.available, true)
  assert.equal(ok.totalBytes, 2_032_120) // deduplicated total, strictly < sum(per-process) and sum(peaks)
  assert.equal(ok.validatedAgainstSummary, true)
  assert.deepEqual(ok.missingPids, [])

  const badJson = parseFootprintJson("{not json", [10], "", 0)
  assert.equal(badJson.available, false)
  assert.match(badJson.reason ?? "", /unparseable/)

  const partial = parseFootprintJson(validJson, [10, 20, 30], "Summary Footprint: 2032120 B", 0)
  assert.equal(partial.available, false)
  assert.match(partial.reason ?? "", /partial/)
  assert.deepEqual(partial.missingPids, [30])

  const mismatch = parseFootprintJson(validJson, [10, 20], "Summary Footprint: 999999 B", 0)
  assert.equal(mismatch.available, false)
  assert.match(mismatch.reason ?? "", /disagrees/)

  const withErr = parseFootprintJson(
    JSON.stringify({ ...JSON.parse(validJson), errors: ["permission denied"] }),
    [10, 20],
    "",
    0,
  )
  assert.equal(withErr.available, false)
  assert.match(withErr.reason ?? "", /permission denied/)
})

test("comparePaired, metricStats, and static pixel oracle enforce repeatability and SSIM floor rules", () => {
  assert.deepEqual(metricStats([10, 30, 20, null]), { count: 3, median: 20, min: 10, max: 30, worst: 30, missing: 1 })
  assert.equal(metricStats([10, 20, 30, 40]).median, 25)

  const run = (wallS: number, cpuS: number, warnings: string[] = [], liveClips = 1) => ({
    url: "http://127.0.0.1/",
    pages: 4,
    failed: null,
    wallS,
    cpuS,
    avgCpuPct: 50,
    rssP95MB: 800,
    rssPeakMB: 850,
    sampler: { footprint: { available: true, sampledMaxBytes: 500_000_000 } },
    phases: {
      unclosedSpans: 0,
      bytes: { uniqueStoredBytes: 1000, uniqueStoredFiles: 5 },
      coverage: [{ url: "http://127.0.0.1/", path: "/", status: "saved", warnings, sections: 4, liveClips, stills: 9, hoverCount: 1, hasAltScheme: true, fontInlined: 2, fontFailed: 0 }],
    },
  })
  const baseSummary = summarizeRuns([run(10, 5), run(10.2, 5.1), run(9.8, 4.9)])
  assert.equal(baseSummary.wallS.median, 10)
  const clean = comparePaired([run(10, 5), run(10.1, 5)], [run(10.05, 5.02), run(10.08, 5.03)], { checkOverhead: true })
  assert.equal(clean.observerOverheadFlag, false)
  assert.deepEqual(clean.regressions, [])

  const regressed = comparePaired([run(10, 5)], [run(10.5, 5.2, ["incomplete"], 0)], { checkOverhead: true })
  assert.equal(regressed.observerOverheadFlag, true)
  assert.ok(regressed.regressions.some((r) => r.includes("incomplete")))
  assert.ok(regressed.regressions.some((r) => r.includes("live clips dropped")))

  // A regression appearing only in a repeated run (healthy run 1, regressed run 2) must still be caught.
  const repeatRegressed = comparePaired(
    [run(10, 5), run(10, 5)],
    [run(10, 5), run(10, 5, ["partial"], 0)],
  )
  assert.ok(repeatRegressed.regressions.some((r) => r.includes("partial")))
  assert.ok(repeatRegressed.regressions.some((r) => r.includes("live clips dropped")))

  const w = 16
  const h = 16
  const imgA = new Uint8Array(w * h * 4).fill(120)
  const imgB = new Uint8Array(w * h * 4).fill(120)
  const imgC = new Uint8Array(w * h * 4).fill(240)
  assert.equal(computeSsim(imgA, imgB, w, h, 4), 1)
  assert.ok(computeSsim(imgA, imgC, w, h, 4) < 0.95)
  assert.equal(
    compareStaticOracle(
      [{ key: "p0.jpg", width: w, height: h, channels: 4, pixels: imgA }],
      [{ key: "p0.jpg", width: w, height: h, channels: 4, pixels: imgB }],
      0.995,
    ).ok,
    true,
  )
  assert.equal(
    compareStaticOracle(
      [{ key: "p0.jpg", width: w, height: h, channels: 4, pixels: imgA }],
      [{ key: "p0.jpg", width: w, height: h, channels: 4, pixels: imgC }],
      0.995,
    ).ok,
    false,
  )
  assert.equal(
    compareStaticOracle(
      [{ key: "p0.jpg", width: w, height: h, channels: 4, pixels: imgA }],
      [{ key: "p0.jpg", width: 8, height: h, channels: 4, pixels: imgB.subarray(0, 8 * h * 4) }],
      0.995,
    ).ok,
    false,
  )
})

test("motion, static oracle, and delayed cross-origin CSS/font fixtures serve on ephemeral ports and shut down cleanly", async () => {
  const motion = await startFixture("motion")
  try {
    const res = await fetch(`${motion.base}/`)
    assert.equal(res.status, 200)
    assert.match(await res.text(), /marquee/)
  } finally {
    await motion.close()
  }

  const staticFx = await startFixture("static")
  try {
    const css = await (await fetch(`${staticFx.base}/static.css`)).text()
    assert.ok(!/animation|transition|marquee/.test(css))
    const html = await (await fetch(`${staticFx.base}/`)).text()
    assert.match(html, /Static Pixel Oracle/)
  } finally {
    await staticFx.close()
  }

  const delayed = await startFixture("delayed-fonts", { cssDelayMs: 60, fontDelayMs: 60 })
  try {
    assert.ok(delayed.assetOrigin)
    assert.notEqual(new URL(delayed.base).origin, new URL(delayed.assetOrigin!).origin)
    const t0 = performance.now()
    const cssRes = await fetch(`${delayed.assetOrigin}/remote.css`)
    assert.equal(cssRes.status, 200)
    assert.equal(cssRes.headers.get("access-control-allow-origin"), "*")
    const css = await cssRes.text()
    assert.ok(performance.now() - t0 >= 50)
    assert.match(css, /font-regular\.woff2/)
    const fontRes = await fetch(`${delayed.assetOrigin}/font-regular.woff2`)
    assert.equal(fontRes.status, 200)
    assert.equal(fontRes.headers.get("content-type"), "font/woff2")
    assert.ok((await fontRes.arrayBuffer()).byteLength > 0)
  } finally {
    await delayed.close()
  }
})

test("captureJob closes spans in finally on setup error, cancel, and skip, and does zero observer work when omitted", async () => {
  const prevAllow = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  try {
    const baseJob: Job = {
      id: "t1",
      url: "http://127.0.0.1:9/",
      mode: "single",
      maxPages: 1,
      attempt: "a1",
      lease: "l1",
      resume: null,
      options: null,
      ...defaultClaimCapabilities(),
    }
    const stubApi = {
      progress: async () => {},
      heartbeat: async () => {},
      upload: async (k: string) => k,
      addPage: async () => ({}),
      complete: async () => {},
      control: async () => null,
      pause: async () => true,
      fail: async () => {},
    } as unknown as SnipApi

    // 1. Setup error closes setup and teardown spans cleanly.
    const failingBrowser = {
      isConnected: () => true,
      newContext: async () => {
        throw new Error("boom in newContext")
      },
    } as unknown as Browser
    const obsSetup = createBenchObserver()
    await assert.rejects(() => captureJob(failingBrowser, stubApi, baseJob, new AbortController().signal, () => {}, { observer: obsSetup.observer }), /boom in newContext/)
    const s1 = obsSetup.summarize()
    assert.equal(s1.unclosedSpans, 0)
    assert.equal(s1.phases.setup?.outcomes.error, 1)
    assert.equal(s1.phases.teardown?.outcomes.ok, 1)

    // 2. Omitted observer calls zero performance.now() and performs no extra progress() ticks.
    const origNow = performance.now
    let nowCalls = 0
    performance.now = () => {
      nowCalls++
      return origNow.call(performance)
    }
    let progressCalls = 0
    try {
      await assert.rejects(() => captureJob(failingBrowser, stubApi, baseJob, new AbortController().signal, () => { progressCalls++ }), /boom in newContext/)
    } finally {
      performance.now = origNow
    }
    assert.equal(nowCalls, 0)
    assert.equal(progressCalls, 0)

    // 3. Cancellation (JobGoneError on goto) closes page, desktop, desktop_load, desktop_load_goto, teardown.
    const mockPage = {
      on: () => {},
      off: () => {},
      goto: async () => {
        throw new JobGoneError()
      },
      close: async () => {},
      url: () => "http://127.0.0.1:9/",
      isClosed: () => false,
    }
    const mockContext = {
      addInitScript: async () => {},
      newPage: async () => mockPage,
      close: async () => {},
    }
    const cancelBrowser = {
      isConnected: () => true,
      newContext: async () => mockContext,
    } as unknown as Browser
    const obsCancel = createBenchObserver()
    await assert.rejects(() => captureJob(cancelBrowser, stubApi, baseJob, new AbortController().signal, () => {}, { observer: obsCancel.observer }), JobGoneError)
    const s2 = obsCancel.summarize()
    assert.equal(s2.unclosedSpans, 0)
    assert.equal(s2.phases.page?.outcomes.cancelled, 1)
    assert.equal(s2.phases.desktop?.outcomes.cancelled, 1)
    assert.equal(s2.phases.desktop_load?.outcomes.cancelled, 1)
    assert.equal(s2.phases.desktop_load_goto?.outcomes.cancelled, 1)
    assert.equal(s2.coverage[0]?.status, "interrupted")

    // 4. Crawl child skip (HTTP 404) closes desktop/desktop_load/page with outcome "skipped" and emits coverage.
    const skipPage = {
      on: () => {},
      off: () => {},
      goto: async () => ({ status: () => 404 }),
      waitForLoadState: async () => {},
      evaluate: async () => ({ clicked: 0, hidden: 0 }),
      frames: () => [],
      mainFrame: () => ({}),
      close: async () => {},
      url: () => "http://127.0.0.1:9/missing",
      isClosed: () => false,
    }
    const skipCtx = {
      addInitScript: async () => {},
      newPage: async () => skipPage,
      close: async () => {},
      request: { get: async () => ({ ok: () => false }) },
    }
    const skipBrowser = {
      isConnected: () => true,
      newContext: async () => skipCtx,
    } as unknown as Browser
    const skipJob: Job = {
      ...baseJob,
      mode: "crawl",
      resume: {
        version: 1,
        queue: ["http://127.0.0.1:9/missing"],
        visited: ["http://127.0.0.1:9/"],
        captured: 0,
        failures: 0,
        navLinksQueued: true,
        hoverSeen: [],
        meta: null,
        tokens: null,
      },
    }
    const obsSkip = createBenchObserver()
    await assert.rejects(() => captureJob(skipBrowser, stubApi, skipJob, new AbortController().signal, () => {}, { observer: obsSkip.observer }), /No pages could be captured/)
    const s3 = obsSkip.summarize()
    assert.equal(s3.unclosedSpans, 0)
    assert.equal(s3.phases.page?.outcomes.skipped, 1)
    assert.equal(s3.phases.desktop?.outcomes.skipped, 1)
    assert.equal(s3.coverage[0]?.status, "skipped")
    assert.equal(s3.coverage[0]?.skipReason, "returned 404")
  } finally {
    if (prevAllow === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = prevAllow
  }
})
