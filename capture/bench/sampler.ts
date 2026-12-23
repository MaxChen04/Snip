import { execFile } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

export type ProcKind = "node" | "browser" | "gpu" | "renderer" | "utility" | "workerd" | "other"
export const KINDS: readonly ProcKind[] = ["node", "browser", "gpu", "renderer", "utility", "workerd", "other"]

export interface ProcEntry {
  pid: number
  ppid: number
  identity: string
  startTag: string
  rssMiB: number
  cpuS: number
  kind: ProcKind
  label: string
}

export interface FootprintProcessSample {
  pid: number
  name: string
  footprintBytes: number
  physFootprintPeakBytes: number | null
}

export interface FootprintSample {
  t: number
  available: boolean
  reason?: string
  startTimeMs: number | null
  endTimeMs: number | null
  requestedPids: number[]
  reportedPids: number[]
  missingPids: number[]
  totalBytes: number | null
  processes: FootprintProcessSample[]
  warnings: string[]
  errors: string[]
  validatedAgainstSummary: boolean
}

export interface FootprintSummary {
  enabled: boolean
  platform: string
  available: boolean
  reason: string | null
  intervalMs: number
  validSamples: number
  unavailableSamples: number
  unavailableReasons: Record<string, number>
  /** Maximum simultaneous deduplicated total footprint across valid checkpoints (never sum of process peaks). */
  sampledMaxBytes: number | null
  sampledMaxMiB: number | null
  sampledMaxAtT: number | null
  samples: FootprintSample[]
}

export interface SamplerSummary {
  wallS: number
  cpuTotalS: number
  byKindCpuS: Record<string, number>
  avgCpuPctOneCore: number
  rssAvgMiB: number
  rssP95MiB: number
  rssPeakMiB: number
  sampleCount: number
  intervalMs: number
  maxGapMs: number
  gapCount: number
  lateBirths: number
  exitedProcesses: number
  pidReuses: number
  missingShortLivedSuspects: number
  excludedSamplerPids: number
  externalRoots: number[]
  footprint: FootprintSummary
}

const kindOf = (pid: number, command: string, selfPid: number): ProcKind =>
  pid === selfPid
    ? "node"
    : /--type=gpu-process/.test(command)
      ? "gpu"
      : /--type=renderer/.test(command)
        ? "renderer"
        : /--type=/.test(command)
          ? "utility"
          : /\bworkerd\b/i.test(command)
            ? "workerd"
            : /chrom|headless/i.test(command)
              ? "browser"
              : "other"

/** Produces a short diagnostic label without ever retaining full command lines or flags containing paths/secrets. */
export function safeProcLabel(pid: number, command: string, selfPid: number): string {
  if (pid === selfPid) return "node"
  const types = command.match(/--(?:utility-sub-)?type=[a-z0-9_-]+/gi)
  if (types?.length) return types.join(" ")
  const firstToken = command.trim().split(/\s+/)[0] ?? ""
  const base = basename(firstToken).replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 40)
  return base || kindOf(pid, command, selfPid)
}

function parseCpuTime(raw: string): number {
  const daySplit = raw.split("-")
  const days = daySplit.length === 2 ? Number(daySplit[0]) : 0
  const timePart = daySplit.length === 2 ? daySplit[1]! : raw
  const secs = timePart.split(":").reduce((s, part) => s * 60 + Number(part), 0)
  return days * 86400 + secs
}

/**
 * Parses `ps -A -ww -o pid=,ppid=,lstart=,rss=,time=,command=` output into a tree rooted at `roots`.
 * Excludes `excludedPids` and all of their descendants so sampler subprocesses are never charged.
 */
export function parsePsOutput(
  out: string,
  roots: readonly number[],
  selfPid: number = process.pid,
  excludedPids: ReadonlySet<number> = new Set(),
): Map<number, ProcEntry> {
  const all = new Map<number, ProcEntry>()
  const children = new Map<number, ProcEntry[]>()
  for (const line of out.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\d+)\s+([\d:.-]+)\s+(.*)$/)
    if (!m) continue
    const pid = Number(m[1])
    const ppid = Number(m[2])
    const startTag = m[3]!.replace(/\s+/g, " ")
    const rssMiB = Number(m[4]) / 1024
    const cpuS = parseCpuTime(m[5]!)
    const command = m[6]!
    const entry: ProcEntry = {
      pid,
      ppid,
      startTag,
      identity: `${pid}:${startTag}`,
      rssMiB,
      cpuS,
      kind: kindOf(pid, command, selfPid),
      label: safeProcLabel(pid, command, selfPid),
    }
    all.set(pid, entry)
    const list = children.get(ppid)
    if (list) list.push(entry)
    else children.set(ppid, [entry])
  }

  // Expand excluded PIDs to cover their entire descendant subtree.
  const excluded = new Set<number>(excludedPids)
  const queue = [...excludedPids]
  while (queue.length) {
    const cur = queue.shift()!
    for (const child of children.get(cur) ?? []) {
      if (!excluded.has(child.pid)) {
        excluded.add(child.pid)
        queue.push(child.pid)
      }
    }
  }

  const tree = new Map<number, ProcEntry>()
  const walk = (pid: number) => {
    for (const child of children.get(pid) ?? []) {
      if (excluded.has(child.pid) || tree.has(child.pid)) continue
      tree.set(child.pid, child)
      walk(child.pid)
    }
  }
  for (const root of roots) {
    if (excluded.has(root)) continue
    if (root !== selfPid) {
      const entry = all.get(root)
      if (entry && !tree.has(root)) tree.set(root, entry)
    }
    walk(root)
  }
  return tree
}

export function processTree(
  roots: readonly number[] = [process.pid],
  excludedPids: ReadonlySet<number> = new Set(),
  onSpawn?: (pid: number) => void,
  onExit?: (pid: number) => void,
): Promise<Map<number, ProcEntry>> {
  return new Promise((resolve, reject) => {
    let self = 0
    const child = execFile(
      "ps",
      ["-A", "-ww", "-o", "pid=,ppid=,lstart=,rss=,time=,command="],
      { maxBuffer: 64 << 20 },
      (error, out) => {
        try {
          if (error) return reject(error)
          const excluded = new Set(excludedPids)
          if (self) excluded.add(self)
          resolve(parsePsOutput(out, roots, process.pid, excluded))
        } finally {
          if (self) onExit?.(self)
        }
      },
    )
    self = child.pid ?? 0
    if (self) onSpawn?.(self)
  })
}

export function parseFootprintTextSummary(stdout: string): number | null {
  const summaryMatch = stdout.match(/Summary Footprint:\s*(\d+)\s*B/i)
  if (summaryMatch) return Number(summaryMatch[1])
  const singleMatches = [...stdout.matchAll(/Footprint:\s*(\d+)\s*B/gi)]
  if (singleMatches.length === 1) return Number(singleMatches[0]![1])
  return null
}

/**
 * Validates Darwin `footprint -j <file> -f bytes -p ...` JSON against its own summary object
 * and optional stdout text summary. Marks partial/denied/unparseable results unavailable with reason.
 */
export function parseFootprintJson(
  rawJson: string,
  requestedPids: readonly number[],
  stdoutText = "",
  t = 0,
): FootprintSample {
  const uniqueRequested = [...new Set(requestedPids)].sort((a, b) => a - b)
  const fail = (reason: string, extra?: Partial<FootprintSample>): FootprintSample => ({
    t,
    available: false,
    reason,
    startTimeMs: null,
    endTimeMs: null,
    requestedPids: uniqueRequested,
    reportedPids: [],
    missingPids: [...uniqueRequested],
    totalBytes: null,
    processes: [],
    warnings: [],
    errors: [],
    validatedAgainstSummary: false,
    ...extra,
  })

  let data: Record<string, unknown>
  try {
    data = JSON.parse(rawJson) as Record<string, unknown>
  } catch {
    return fail("unparseable footprint JSON")
  }
  if (!data || typeof data !== "object") return fail("invalid footprint JSON root")

  const errors = Array.isArray(data.errors) ? data.errors.map(String) : []
  const warnings = Array.isArray(data.warnings) ? data.warnings.map(String) : []
  const unit = data.unit
  const bpu = data["bytes per unit"]
  if (unit !== "byte" || bpu !== 1) return fail(`unexpected footprint units (${String(unit)}, bpu=${String(bpu)})`, { errors, warnings })

  const rawProcesses = Array.isArray(data.processes) ? data.processes : null
  if (!rawProcesses) return fail("footprint JSON missing processes array", { errors, warnings })

  const processes: FootprintProcessSample[] = []
  const seenPids = new Set<number>()
  for (const item of rawProcesses) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const pid = Number(rec.pid)
    const fp = Number(rec.footprint)
    if (!Number.isInteger(pid) || !Number.isFinite(fp) || fp < 0) continue
    if (seenPids.has(pid)) continue
    seenPids.add(pid)
    const aux = rec.auxiliary && typeof rec.auxiliary === "object" ? (rec.auxiliary as Record<string, unknown>) : null
    const peakRaw = aux ? Number(aux.phys_footprint_peak) : NaN
    processes.push({
      pid,
      name: String(rec.name ?? "").replace(/[^a-zA-Z0-9._ -]/g, "").slice(0, 40),
      footprintBytes: fp,
      physFootprintPeakBytes: Number.isFinite(peakRaw) && peakRaw >= 0 ? peakRaw : null,
    })
  }
  const reportedPids = processes.map((p) => p.pid).sort((a, b) => a - b)
  const missingPids = uniqueRequested.filter((pid) => !seenPids.has(pid))
  const totalFootprint = Number(data["total footprint"])
  if (!Number.isFinite(totalFootprint) || totalFootprint < 0) {
    return fail("footprint JSON missing valid total footprint", { reportedPids, missingPids, processes, errors, warnings })
  }

  const summaryObj = data.summary && typeof data.summary === "object" ? (data.summary as Record<string, unknown>) : null
  const summaryTotal = summaryObj?.total && typeof summaryObj.total === "object" ? Number((summaryObj.total as Record<string, unknown>).dirty) : NaN
  const textTotal = stdoutText ? parseFootprintTextSummary(stdoutText) : null
  if (Number.isFinite(summaryTotal) && summaryTotal !== totalFootprint) {
    return fail(`footprint total (${totalFootprint}) disagrees with summary.total.dirty (${summaryTotal})`, { reportedPids, missingPids, processes, errors, warnings })
  }
  if (textTotal !== null && textTotal !== totalFootprint) {
    return fail(`footprint total (${totalFootprint}) disagrees with text summary (${textTotal})`, { reportedPids, missingPids, processes, errors, warnings })
  }
  if (errors.length > 0) {
    return fail(`footprint errors: ${errors.join("; ").slice(0, 200)}`, { reportedPids, missingPids, processes, errors, warnings })
  }
  if (missingPids.length > 0) {
    return fail(`partial footprint coverage: missing ${missingPids.length} of ${uniqueRequested.length} PIDs`, { reportedPids, missingPids, processes, errors, warnings })
  }
  const startWall = (data.start_time as { wall_time_s?: unknown } | undefined)?.wall_time_s
  const endWall = (data.end_time as { wall_time_s?: unknown } | undefined)?.wall_time_s
  return {
    t,
    available: true,
    startTimeMs: typeof startWall === "number" ? Math.round(startWall * 1000) : null,
    endTimeMs: typeof endWall === "number" ? Math.round(endWall * 1000) : null,
    requestedPids: uniqueRequested,
    reportedPids,
    missingPids: [],
    totalBytes: totalFootprint,
    processes,
    warnings,
    errors,
    validatedAgainstSummary: Number.isFinite(summaryTotal) || textTotal !== null,
  }
}

export interface FootprintRunnerResult {
  code: number | null
  stdout: string
  stderr: string
  json: string | null
  error?: string
}

export type FootprintRunner = (
  pids: number[],
  jsonPath: string,
  timeoutMs: number,
  onSpawn?: (pid: number) => void,
) => Promise<FootprintRunnerResult>

const defaultFootprintRunner: FootprintRunner = (pids, jsonPath, timeoutMs, onSpawn) =>
  new Promise((resolve) => {
    const args = ["-j", jsonPath, "-f", "bytes", ...pids.flatMap((pid) => ["-p", String(pid)])]
    const child = execFile("footprint", args, { timeout: timeoutMs, maxBuffer: 16 << 20 }, (error, stdout, stderr) => {
      let json: string | null = null
      try {
        json = readFileSync(jsonPath, "utf8")
      } catch {
        json = null
      }
      if (error) {
        const errCode = (error as NodeJS.ErrnoException).code
        const killed = (error as { killed?: boolean }).killed
        resolve({
          code: typeof errCode === "number" ? errCode : null,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          json,
          error: killed ? `footprint timed out after ${timeoutMs}ms` : String(error.message ?? error),
        })
        return
      }
      resolve({ code: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), json })
    })
    if (child.pid) onSpawn?.(child.pid)
  })

function classifyFootprintFailure(res: FootprintRunnerResult): string {
  const combined = `${res.error ?? ""} ${res.stderr}`.toLowerCase()
  if (/timed out/.test(combined)) return res.error ?? "footprint timed out"
  if (/permission|not permitted|eperm|eacces|root|sudo|entitlement/.test(combined)) return "permission denied"
  if (/enoent|not found/.test(combined)) return "footprint binary unavailable"
  if (res.error) return res.error.slice(0, 200)
  if (res.stderr.trim()) return res.stderr.trim().split("\n")[0]!.slice(0, 200)
  return `footprint exited with code ${res.code}`
}

export interface SamplerOptions {
  intervalMs?: number
  footprint?: boolean
  footprintIntervalMs?: number
  footprintTimeoutMs?: number
  externalRoots?: number[]
  platform?: NodeJS.Platform
  footprintRunner?: FootprintRunner
  treeReader?: (
    roots: readonly number[],
    excludedPids: ReadonlySet<number>,
    onSpawn?: (pid: number) => void,
    onExit?: (pid: number) => void,
  ) => Promise<Map<number, ProcEntry>>
}

export class Sampler {
  /** Keyed by PID + startTag identity so PID reuse never merges unrelated processes. */
  private seen = new Map<string, { pid: number; base: number; last: number; kind: ProcKind; label: string; alive: boolean; birthSample: number; lastSample: number }>()
  private activeByPid = new Map<number, string>()
  private nodeStart = process.cpuUsage()
  private t0 = performance.now()
  private lastSamplePerf = 0
  private sampleSeq = 0
  private intervalMs = 200
  private timer: ReturnType<typeof setInterval> | undefined
  private fpTimer: ReturnType<typeof setInterval> | undefined
  private busy: Promise<void> | undefined
  private fpBusy: Promise<void> | undefined
  private activeSamplerPids = new Set<number>()
  private deferredSamplerPids = new Set<number>()
  private inFlightTreeReads = 0
  private excludedSamplerPids = 0
  private externalRoots: number[]
  private footprintEnabled: boolean
  private footprintIntervalMs: number
  private footprintTimeoutMs: number
  private platform: NodeJS.Platform
  private footprintRunner: FootprintRunner
  private treeReader: (roots: readonly number[], excludedPids: ReadonlySet<number>, onSpawn?: (pid: number) => void, onExit?: (pid: number) => void) => Promise<Map<number, ProcEntry>>
  private fpDir: string | null = null
  private fpSeq = 0

  rss: number[] = []
  peakByKind: Record<string, number> = {}
  atPeak: { pid: number; label: string; rss: number }[] = []
  private peakTotal = 0
  nodeAtPeak: Record<string, number> = {}
  timeline: { t: number; cpu: number; rss: number; cum: Record<string, number> }[] = []
  footprintSamples: FootprintSample[] = []
  private lastCpu = 0
  private lastT = 0
  private maxGapMs = 0
  private gapCount = 0
  private lateBirths = 0
  private exitedProcesses = 0
  private pidReuses = 0
  private missingShortLivedSuspects = 0

  constructor(opts: SamplerOptions = {}) {
    this.externalRoots = [...new Set(opts.externalRoots ?? [])]
    this.platform = opts.platform ?? process.platform
    this.footprintEnabled = opts.footprint ?? this.platform === "darwin"
    this.footprintIntervalMs = opts.footprintIntervalMs ?? 1000
    this.footprintTimeoutMs = opts.footprintTimeoutMs ?? 5000
    this.footprintRunner = opts.footprintRunner ?? defaultFootprintRunner
    this.treeReader = opts.treeReader ?? processTree
  }

  addExternalRoot(pid: number) {
    if (Number.isInteger(pid) && pid > 0 && !this.externalRoots.includes(pid)) this.externalRoots.push(pid)
  }

  private roots() {
    return [process.pid, ...this.externalRoots]
  }

  private trackSamplerPid = (pid: number) => {
    this.activeSamplerPids.add(pid)
    this.excludedSamplerPids++
  }

  private releaseSamplerPid = (pid: number) => {
    // Keep exited sampler PIDs excluded while any concurrent ps snapshot could still include them.
    if (this.inFlightTreeReads > 0) this.deferredSamplerPids.add(pid)
    else this.activeSamplerPids.delete(pid)
  }

  private async readTree(): Promise<Map<number, ProcEntry>> {
    this.inFlightTreeReads++
    try {
      return await this.treeReader(this.roots(), this.activeSamplerPids, this.trackSamplerPid, this.releaseSamplerPid)
    } finally {
      this.inFlightTreeReads--
      if (this.inFlightTreeReads === 0 && this.deferredSamplerPids.size > 0) {
        for (const pid of this.deferredSamplerPids) this.activeSamplerPids.delete(pid)
        this.deferredSamplerPids.clear()
      }
    }
  }

  async start(intervalMs = 200) {
    this.intervalMs = intervalMs
    if (this.footprintEnabled && this.platform === "darwin") {
      this.fpDir = mkdtempSync(join(tmpdir(), "snip-fp-"))
    }
    const initial = await this.readTree()
    for (const p of initial.values()) {
      this.seen.set(p.identity, { pid: p.pid, base: p.cpuS, last: p.cpuS, kind: p.kind, label: p.label, alive: true, birthSample: 0, lastSample: 0 })
      this.activeByPid.set(p.pid, p.identity)
    }
    this.nodeStart = process.cpuUsage()
    this.t0 = performance.now()
    this.lastSamplePerf = this.t0
    this.timer = setInterval(() => {
      this.busy ??= this.sample().finally(() => {
        this.busy = undefined
      })
    }, intervalMs)
    if (this.footprintEnabled && this.platform === "darwin") {
      this.fpTimer = setInterval(() => {
        this.fpBusy ??= this.sampleFootprint().then(() => {}, () => {}).finally(() => {
          this.fpBusy = undefined
        })
      }, this.footprintIntervalMs)
    }
  }

  /** CPU-seconds used since start, by process kind. A process that exits loses at most its last interval. */
  cpuByKind() {
    const node = process.cpuUsage(this.nodeStart)
    const cpu: Record<string, number> = { node: (node.user + node.system) / 1e6 }
    for (const s of this.seen.values()) if (s.kind !== "node") cpu[s.kind] = (cpu[s.kind] ?? 0) + Math.max(0, s.last - s.base)
    return cpu
  }

  async sample() {
    const nowPerf = performance.now()
    const gapMs = nowPerf - this.lastSamplePerf
    if (this.sampleSeq > 0) {
      if (gapMs > this.maxGapMs) this.maxGapMs = gapMs
      if (gapMs > this.intervalMs * 2) this.gapCount++
    }
    this.lastSamplePerf = nowPerf
    this.sampleSeq++

    const tree = await this.readTree()
    const aliveIdentities = new Set<string>()
    const rss: Record<string, number> = {}
    for (const p of tree.values()) {
      if (p.pid === process.pid) continue // self is measured via process.memoryUsage() / process.cpuUsage()
      aliveIdentities.add(p.identity)
      const prevId = this.activeByPid.get(p.pid)
      if (prevId && prevId !== p.identity) {
        this.pidReuses++
        const prevRec = this.seen.get(prevId)
        if (prevRec && prevRec.alive) {
          prevRec.alive = false
          this.exitedProcesses++
        }
      }
      const existing = this.seen.get(p.identity)
      if (existing) {
        existing.last = Math.max(existing.last, p.cpuS)
        existing.alive = true
        existing.lastSample = this.sampleSeq
      } else {
        this.lateBirths++
        this.seen.set(p.identity, { pid: p.pid, base: 0, last: p.cpuS, kind: p.kind, label: p.label, alive: true, birthSample: this.sampleSeq, lastSample: this.sampleSeq })
      }
      this.activeByPid.set(p.pid, p.identity)
      rss[p.kind] = (rss[p.kind] ?? 0) + p.rssMiB
    }
    for (const [identity, rec] of this.seen.entries()) {
      if (rec.alive && !aliveIdentities.has(identity)) {
        rec.alive = false
        this.exitedProcesses++
        if (this.activeByPid.get(rec.pid) === identity) this.activeByPid.delete(rec.pid)
        if (rec.birthSample > 0 && rec.lastSample === rec.birthSample) this.missingShortLivedSuspects++
      }
    }

    const mem = process.memoryUsage()
    rss.node = mem.rss / 1048576
    if (rss.node >= (this.peakByKind.node ?? 0)) {
      this.nodeAtPeak = Object.fromEntries(Object.entries(mem).map(([k, v]) => [k, Math.round(v / 1048576)]))
    }
    const total = Object.values(rss).reduce((a, b) => a + b, 0)
    if (total > this.peakTotal) {
      this.atPeak = [{ pid: process.pid, label: "node", rss: rss.node }, ...[...tree.values()].filter((p) => p.pid !== process.pid).map((p) => ({ pid: p.pid, label: p.label, rss: p.rssMiB }))].sort((a, b) => b.rss - a.rss)
    }
    this.peakTotal = Math.max(this.peakTotal, total)
    this.rss.push(total)
    for (const [k, v] of Object.entries(rss)) this.peakByKind[k] = Math.max(this.peakByKind[k] ?? 0, v)
    const t = (performance.now() - this.t0) / 1000
    const cum = this.cpuByKind()
    const cpuTotal = Object.values(cum).reduce((a, b) => a + b, 0)
    this.timeline.push({ t: +t.toFixed(2), cpu: Math.round(((cpuTotal - this.lastCpu) / Math.max(0.05, t - this.lastT)) * 100), rss: Math.round(total), cum })
    this.lastCpu = cpuTotal
    this.lastT = t
  }

  async sampleFootprint(): Promise<FootprintSample | null> {
    if (!this.footprintEnabled || this.platform !== "darwin") return null
    const t = +((performance.now() - this.t0) / 1000).toFixed(2)
    const tree = await this.readTree()
    const pids = [...new Set([process.pid, ...this.externalRoots, ...tree.keys()])].filter((pid) => Number.isInteger(pid) && pid > 0).sort((a, b) => a - b)
    const jsonPath = join(this.fpDir ?? tmpdir(), `fp-${this.fpSeq++}.json`)
    let spawnedPid = 0
    try {
      const res = await this.footprintRunner(pids, jsonPath, this.footprintTimeoutMs, (pid) => {
        spawnedPid = pid
        this.trackSamplerPid(pid)
      })
      if (res.code !== 0 || !res.json) {
        const sample: FootprintSample = {
          t,
          available: false,
          reason: res.code !== 0 ? classifyFootprintFailure(res) : "footprint produced no JSON file",
          startTimeMs: null,
          endTimeMs: null,
          requestedPids: pids,
          reportedPids: [],
          missingPids: pids,
          totalBytes: null,
          processes: [],
          warnings: [],
          errors: [],
          validatedAgainstSummary: false,
        }
        this.footprintSamples.push(sample)
        return sample
      }
      const parsed = parseFootprintJson(res.json, pids, res.stdout, t)
      this.footprintSamples.push(parsed)
      return parsed
    } finally {
      if (spawnedPid) this.releaseSamplerPid(spawnedPid)
      try {
        unlinkSync(jsonPath)
      } catch {
        // Temp file may not exist on spawn failure or timeout.
      }
    }
  }

  private summarizeFootprint(): FootprintSummary {
    if (!this.footprintEnabled) {
      return {
        enabled: false,
        platform: this.platform,
        available: false,
        reason: "disabled via --no-footprint",
        intervalMs: this.footprintIntervalMs,
        validSamples: 0,
        unavailableSamples: 0,
        unavailableReasons: {},
        sampledMaxBytes: null,
        sampledMaxMiB: null,
        sampledMaxAtT: null,
        samples: [],
      }
    }
    if (this.platform !== "darwin") {
      return {
        enabled: true,
        platform: this.platform,
        available: false,
        reason: `unsupported platform: ${this.platform}`,
        intervalMs: this.footprintIntervalMs,
        validSamples: 0,
        unavailableSamples: 0,
        unavailableReasons: {},
        sampledMaxBytes: null,
        sampledMaxMiB: null,
        sampledMaxAtT: null,
        samples: [],
      }
    }
    const valid = this.footprintSamples.filter((s) => s.available && s.totalBytes !== null)
    const unavailable = this.footprintSamples.filter((s) => !s.available)
    const reasons: Record<string, number> = {}
    for (const u of unavailable) {
      const r = u.reason ?? "unavailable"
      reasons[r] = (reasons[r] ?? 0) + 1
    }
    let maxSample: FootprintSample | null = null
    for (const s of valid) {
      if (!maxSample || s.totalBytes! > maxSample.totalBytes!) maxSample = s
    }
    return {
      enabled: true,
      platform: this.platform,
      available: valid.length > 0,
      reason: valid.length > 0 ? null : Object.keys(reasons)[0] ?? "no footprint samples collected",
      intervalMs: this.footprintIntervalMs,
      validSamples: valid.length,
      unavailableSamples: unavailable.length,
      unavailableReasons: reasons,
      sampledMaxBytes: maxSample ? maxSample.totalBytes! : null,
      sampledMaxMiB: maxSample ? +(maxSample.totalBytes! / 1048576).toFixed(1) : null,
      sampledMaxAtT: maxSample ? maxSample.t : null,
      samples: this.footprintSamples,
    }
  }

  /** Freeze workload timing and CPU/RSS counters, then drain footprint sampling and remove temp dirs. */
  async stop() {
    clearInterval(this.timer)
    clearInterval(this.fpTimer)
    const wall = Math.max(0.001, (performance.now() - this.t0) / 1000)
    await Promise.allSettled([this.busy])
    await this.sample()
    const byKind = this.cpuByKind()
    const cpuTotal = Object.values(byKind).reduce((a, b) => a + b, 0)
    const sorted = [...this.rss].sort((a, b) => a - b)
    const rssAvg = this.rss.reduce((a, b) => a + b, 0) / Math.max(1, this.rss.length)
    const rssP95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0
    const rssPeak = sorted.at(-1) ?? 0
    const sampleCount = this.rss.length
    const maxGapMs = Math.round(this.maxGapMs)
    const gapCount = this.gapCount
    const lateBirths = this.lateBirths
    const exitedProcesses = this.exitedProcesses
    const pidReuses = this.pidReuses
    const missingShortLivedSuspects = this.missingShortLivedSuspects
    const excludedSamplerPids = this.excludedSamplerPids
    try {
      await Promise.allSettled([this.fpBusy])
      if (this.footprintEnabled && this.platform === "darwin") {
        await this.sampleFootprint()
      }
    } finally {
      if (this.fpDir) {
        rmSync(this.fpDir, { recursive: true, force: true })
        this.fpDir = null
      }
    }
    const footprint = this.summarizeFootprint()
    return {
      wall,
      cpuTotal,
      byKind,
      avgCpu: (cpuTotal / wall) * 100,
      rssAvg,
      rssP95,
      rssPeak,
      summary: {
        wallS: +wall.toFixed(2),
        cpuTotalS: +cpuTotal.toFixed(2),
        byKindCpuS: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, +v.toFixed(2)])),
        avgCpuPctOneCore: Math.round((cpuTotal / wall) * 100),
        rssAvgMiB: Math.round(rssAvg),
        rssP95MiB: Math.round(rssP95),
        rssPeakMiB: Math.round(rssPeak),
        sampleCount,
        intervalMs: this.intervalMs,
        maxGapMs,
        gapCount,
        lateBirths,
        exitedProcesses,
        pidReuses,
        missingShortLivedSuspects,
        excludedSamplerPids,
        externalRoots: this.externalRoots,
        footprint,
      } satisfies SamplerSummary,
    }
  }
}
