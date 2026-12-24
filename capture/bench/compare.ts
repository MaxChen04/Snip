export interface MetricStats {
  count: number
  median: number
  min: number
  max: number
  worst: number
  missing: number
}

export interface BenchRunLike {
  url: string
  pages: number
  failed: string | null
  wallS: number
  cpuS: number
  avgCpuPct: number
  rssP95MB: number
  rssPeakMB: number
  sampler?: {
    footprint?: {
      available: boolean
      sampledMaxBytes: number | null
    }
  }
  phases?: {
    unclosedSpans: number
    bytes: {
      uniqueStoredBytes: number
      uniqueStoredFiles: number
    }
    coverage: {
      url: string
      path: string
      status: string
      warnings: string[]
      sections: number
      liveClips: number
      stills: number
      hoverCount: number
      hasAltScheme: boolean
      fontInlined: number
      fontFailed: number
    }[]
  }
}

export function metricStats(values: readonly (number | null | undefined)[], worstIs: "max" | "min" = "max"): MetricStats {
  const valid = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b)
  const missing = values.length - valid.length
  if (!valid.length) return { count: 0, median: NaN, min: NaN, max: NaN, worst: NaN, missing }
  const mid = valid.length >> 1
  const median = valid.length % 2 === 1 ? valid[mid]! : (valid[mid - 1]! + valid[mid]!) / 2
  const min = valid[0]!
  const max = valid[valid.length - 1]!
  return { count: valid.length, median, min, max, worst: worstIs === "max" ? max : min, missing }
}

export interface SiteDiff {
  path: string
  statusChanged: boolean
  baselineStatus: string | null
  candidateStatus: string | null
  newWarnings: string[]
  sectionDelta: number
  liveClipDelta: number
  stillDelta: number
  hoverDelta: number
  altSchemeLost: boolean
  fontInlinedDelta: number
  fontFailedDelta: number
}

export interface ComparisonReport {
  baselineRuns: number
  candidateRuns: number
  metrics: {
    wallS: { baseline: MetricStats; candidate: MetricStats; medianDeltaPct: number | null }
    cpuS: { baseline: MetricStats; candidate: MetricStats; medianDeltaPct: number | null }
    rssP95MB: { baseline: MetricStats; candidate: MetricStats; medianDeltaPct: number | null }
    footprintMaxBytes: { baseline: MetricStats; candidate: MetricStats; medianDeltaPct: number | null }
    uniqueStoredBytes: { baseline: MetricStats; candidate: MetricStats; medianDeltaPct: number | null }
  }
  regressions: string[]
  siteDiffs: SiteDiff[]
  observerOverheadFlag: boolean
}

const pctDelta = (base: number, cand: number) => (Number.isFinite(base) && Number.isFinite(cand) && base !== 0 ? +(((cand - base) / base) * 100).toFixed(2) : null)

export function summarizeRuns(runs: readonly BenchRunLike[]) {
  return {
    count: runs.length,
    wallS: metricStats(runs.map((r) => r.wallS)),
    cpuS: metricStats(runs.map((r) => r.cpuS)),
    avgCpuPct: metricStats(runs.map((r) => r.avgCpuPct)),
    rssP95MB: metricStats(runs.map((r) => r.rssP95MB)),
    rssPeakMB: metricStats(runs.map((r) => r.rssPeakMB)),
    footprintMaxBytes: metricStats(runs.map((r) => (r.sampler?.footprint?.available ? r.sampler.footprint.sampledMaxBytes : null))),
    uniqueStoredBytes: metricStats(runs.map((r) => r.phases?.bytes.uniqueStoredBytes)),
    failedRuns: runs.filter((r) => r.failed !== null).length,
    unclosedSpans: runs.reduce((s, r) => s + (r.phases?.unclosedSpans ?? 0), 0),
  }
}

export function comparePaired(baseline: readonly BenchRunLike[], candidate: readonly BenchRunLike[], { checkOverhead = false } = {}): ComparisonReport {
  const b = summarizeRuns(baseline)
  const c = summarizeRuns(candidate)
  const regressions: string[] = []

  const bPages = metricStats(baseline.map((r) => r.pages), "min").min
  const cPages = metricStats(candidate.map((r) => r.pages), "min").min
  if (cPages < bPages) regressions.push(`saved pages decreased (${cPages} < ${bPages})`)
  if (c.failedRuns > b.failedRuns) regressions.push(`failed runs increased (${c.failedRuns} > ${b.failedRuns})`)
  if (c.unclosedSpans > 0) regressions.push(`unclosed spans detected (${c.unclosedSpans})`)

  type PageCov = NonNullable<BenchRunLike["phases"]>["coverage"][number]
  const baseCov = new Map<string, PageCov[]>()
  const candCov = new Map<string, PageCov[]>()
  for (const r of baseline) {
    for (const p of r.phases?.coverage ?? []) {
      const list = baseCov.get(p.path)
      if (list) list.push(p)
      else baseCov.set(p.path, [p])
    }
  }
  for (const r of candidate) {
    for (const p of r.phases?.coverage ?? []) {
      const list = candCov.get(p.path)
      if (list) list.push(p)
      else candCov.set(p.path, [p])
    }
  }

  const minOf = (list: PageCov[], pick: (p: PageCov) => number) => (list.length ? Math.min(...list.map(pick)) : 0)
  const maxOf = (list: PageCov[], pick: (p: PageCov) => number) => (list.length ? Math.max(...list.map(pick)) : 0)
  const worstStatus = (list: PageCov[]) => {
    if (!list.length) return null
    return list.find((p) => p.status !== "saved")?.status ?? "saved"
  }

  const siteDiffs: SiteDiff[] = []
  const allPaths = new Set([...baseCov.keys(), ...candCov.keys()])
  for (const path of [...allPaths].sort()) {
    const bList = baseCov.get(path) ?? []
    const cList = candCov.get(path) ?? []
    const bWarn = new Set(bList.flatMap((p) => p.warnings))
    const newWarnings = [...new Set(cList.flatMap((p) => p.warnings).filter((w) => !bWarn.has(w)))].sort()
    const baseStatus = worstStatus(bList)
    const candidateStatus = worstStatus(cList)
    const baseAllSaved = bList.length > 0 && bList.every((p) => p.status === "saved")
    const baseAnySaved = bList.some((p) => p.status === "saved")
    const candAllSaved = cList.length > 0 && cList.every((p) => p.status === "saved")
    const candAnySaved = cList.some((p) => p.status === "saved")
    const baseAllAlt = bList.length > 0 && bList.every((p) => p.hasAltScheme)
    const baseAnyAlt = bList.some((p) => p.hasAltScheme)
    const candAllAlt = cList.length > 0 && cList.every((p) => p.hasAltScheme)
    const candAnyAlt = cList.some((p) => p.hasAltScheme)
    const altSchemeLost = (baseAllAlt && !candAllAlt) || (baseAnyAlt && !candAnyAlt)
    const droppedOnRepeat = bList.length === baseline.length && baseline.length > 0 && cList.length < candidate.length
    const diff: SiteDiff = {
      path,
      statusChanged: baseStatus !== candidateStatus || droppedOnRepeat,
      baselineStatus: baseStatus,
      candidateStatus: droppedOnRepeat ? "missing" : candidateStatus,
      newWarnings,
      sectionDelta: minOf(cList, (p) => p.sections) - minOf(bList, (p) => p.sections),
      liveClipDelta: minOf(cList, (p) => p.liveClips) - minOf(bList, (p) => p.liveClips),
      stillDelta: minOf(cList, (p) => p.stills) - minOf(bList, (p) => p.stills),
      hoverDelta: minOf(cList, (p) => p.hoverCount) - minOf(bList, (p) => p.hoverCount),
      altSchemeLost,
      fontInlinedDelta: minOf(cList, (p) => p.fontInlined) - minOf(bList, (p) => p.fontInlined),
      fontFailedDelta: maxOf(cList, (p) => p.fontFailed) - maxOf(bList, (p) => p.fontFailed),
    }
    siteDiffs.push(diff)
    if ((baseAllSaved && !candAllSaved) || (baseAnySaved && !candAnySaved) || (baseAllSaved && droppedOnRepeat)) {
      regressions.push(`${path}: lost saved status (${diff.candidateStatus ?? "missing"})`)
    }
    if (newWarnings.length) regressions.push(`${path}: new warnings ${newWarnings.join(",")}`)
    if (diff.liveClipDelta < 0) regressions.push(`${path}: live clips dropped (${diff.liveClipDelta})`)
    if (diff.hoverDelta < 0) regressions.push(`${path}: hover recordings dropped (${diff.hoverDelta})`)
    if (diff.altSchemeLost) regressions.push(`${path}: alternate color scheme lost`)
  }

  const wallDelta = pctDelta(b.wallS.median, c.wallS.median)
  const cpuDelta = pctDelta(b.cpuS.median, c.cpuS.median)
  const observerOverheadFlag = checkOverhead && ((wallDelta !== null && wallDelta > 1) || (cpuDelta !== null && cpuDelta > 1))
  if (observerOverheadFlag) regressions.push(`observer overhead > 1% (wall ${wallDelta}%, cpu ${cpuDelta}%)`)

  return {
    baselineRuns: baseline.length,
    candidateRuns: candidate.length,
    metrics: {
      wallS: { baseline: b.wallS, candidate: c.wallS, medianDeltaPct: wallDelta },
      cpuS: { baseline: b.cpuS, candidate: c.cpuS, medianDeltaPct: cpuDelta },
      rssP95MB: { baseline: b.rssP95MB, candidate: c.rssP95MB, medianDeltaPct: pctDelta(b.rssP95MB.median, c.rssP95MB.median) },
      footprintMaxBytes: { baseline: b.footprintMaxBytes, candidate: c.footprintMaxBytes, medianDeltaPct: pctDelta(b.footprintMaxBytes.median, c.footprintMaxBytes.median) },
      uniqueStoredBytes: { baseline: b.uniqueStoredBytes, candidate: c.uniqueStoredBytes, medianDeltaPct: pctDelta(b.uniqueStoredBytes.median, c.uniqueStoredBytes.median) },
    },
    regressions,
    siteDiffs,
    observerOverheadFlag,
  }
}

export interface DecodedImage {
  key: string
  width: number
  height: number
  channels: number
  pixels: Uint8Array
}

/** Luminance SSIM (8x8 non-overlapping windows) over two same-dimension RGB/RGBA buffers. */
export function computeSsim(a: Uint8Array, b: Uint8Array, width: number, height: number, channels: number): number {
  if (a.length !== b.length || width <= 0 || height <= 0 || channels < 3) {
    throw new Error("computeSsim requires identical positive-size RGB/RGBA buffers")
  }
  const luma = (buf: Uint8Array, idx: number) => 0.299 * buf[idx]! + 0.587 * buf[idx + 1]! + 0.114 * buf[idx + 2]!
  const win = 8
  const c1 = (0.01 * 255) ** 2
  const c2 = (0.03 * 255) ** 2
  let sum = 0
  let count = 0
  for (let y0 = 0; y0 < height; y0 += win) {
    const h = Math.min(win, height - y0)
    for (let x0 = 0; x0 < width; x0 += win) {
      const w = Math.min(win, width - x0)
      const n = w * h
      let meanX = 0
      let meanY = 0
      for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
          const i = ((y0 + dy) * width + (x0 + dx)) * channels
          meanX += luma(a, i)
          meanY += luma(b, i)
        }
      }
      meanX /= n
      meanY /= n
      let varX = 0
      let varY = 0
      let cov = 0
      for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
          const i = ((y0 + dy) * width + (x0 + dx)) * channels
          const dxv = luma(a, i) - meanX
          const dyv = luma(b, i) - meanY
          varX += dxv * dxv
          varY += dyv * dyv
          cov += dxv * dyv
        }
      }
      const denom = (meanX * meanX + meanY * meanY + c1) * (varX / n + varY / n + c2)
      sum += denom === 0 ? 1 : ((2 * meanX * meanY + c1) * ((2 * cov) / n + c2)) / denom
      count++
    }
  }
  return count ? sum / count : 1
}

export interface StaticOracleResult {
  ok: boolean
  threshold: number
  sameBuildFloor: number
  minSsim: number
  failures: string[]
  perImage: { key: string; ssim: number; ok: boolean }[]
}

/**
 * Compares static pixel oracle outputs against the same-build minimum SSIM minus 0.005,
 * requiring exact count, key order, and dimensions (Plan §3).
 */
export function compareStaticOracle(
  baseline: readonly DecodedImage[],
  candidate: readonly DecodedImage[],
  sameBuildFloor: number,
): StaticOracleResult {
  const threshold = +(sameBuildFloor - 0.005).toFixed(6)
  const failures: string[] = []
  const perImage: { key: string; ssim: number; ok: boolean }[] = []
  if (baseline.length !== candidate.length) {
    failures.push(`image count mismatch (${candidate.length} !== ${baseline.length})`)
  }
  const n = Math.min(baseline.length, candidate.length)
  let minSsim = 1
  for (let i = 0; i < n; i++) {
    const b = baseline[i]!
    const c = candidate[i]!
    if (b.key !== c.key) {
      failures.push(`image order/key mismatch at index ${i} (${c.key} !== ${b.key})`)
      continue
    }
    if (b.width !== c.width || b.height !== c.height || b.channels !== c.channels) {
      failures.push(`${b.key}: dimension mismatch (${c.width}x${c.height}x${c.channels} !== ${b.width}x${b.height}x${b.channels})`)
      continue
    }
    const ssim = computeSsim(b.pixels, c.pixels, b.width, b.height, b.channels)
    if (ssim < minSsim) minSsim = ssim
    const ok = ssim >= threshold
    perImage.push({ key: b.key, ssim: +ssim.toFixed(6), ok })
    if (!ok) failures.push(`${b.key}: SSIM ${ssim.toFixed(6)} < floor ${threshold.toFixed(6)}`)
  }
  return { ok: failures.length === 0, threshold, sameBuildFloor, minSsim: +minSsim.toFixed(6), failures, perImage }
}
