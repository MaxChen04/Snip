import type { CaptureEvent, CaptureObserver, CapturePhase, SpanCounterValue, SpanHandle, SpanInput, SpanOutcome, UploadFamily } from "../src/observer"

export interface RecordedSpan {
  id: number
  parentId: number | null
  phase: CapturePhase
  dispatchId: number | null
  ord: number | null
  viewport: SpanInput["viewport"]
  startMs: number
  endMs: number | null
  outcome: SpanOutcome | null
  counters?: Record<string, SpanCounterValue>
}

export interface PhaseSummary {
  count: number
  inclusiveSumMs: number
  mergedWallMs: number
  selfExclusiveMs: number
  outcomes: Partial<Record<SpanOutcome, number>>
}

export interface ByteAttribution {
  uniqueStoredBytes: number
  uniqueStoredFiles: number
  uniqueStoredByFamily: Partial<Record<UploadFamily, { files: number; bytes: number }>>
  attemptedWireBytes: number
  attemptedCalls: number
  attemptedWireByFamily: Partial<Record<UploadFamily, { calls: number; bytes: number }>>
  retriedWireBytes: number
  retriedCalls: number
  failedWireBytes: number
  failedCalls: number
  duplicateKeyAttempts: number
  keyRewrites: number
  storedKeys: Record<string, { bytes: number; family: UploadFamily }>
}

export interface UploadReconciliation {
  ok: boolean
  missingInStore: string[]
  extraInStore: string[]
  byteMismatches: { key: string; observerBytes: number; storeBytes: number }[]
  totalObserverBytes: number
  totalStoreBytes: number
}

export interface ObserverSummary {
  totalObservedWallMs: number
  mergedSpanWallMs: number
  unclosedSpans: number
  spanCount: number
  phases: Partial<Record<CapturePhase, PhaseSummary>>
  bytes: ByteAttribution
  scrollStats: Extract<CaptureEvent, { type: "scroll_stats" }>[]
  liveEvents: Extract<CaptureEvent, { type: "live_event" }>[]
  optionalLosses: Extract<CaptureEvent, { type: "optional_loss" }>[]
  pageErrors: Extract<CaptureEvent, { type: "page_error" }>[]
  coverage: Extract<CaptureEvent, { type: "page_coverage" }>[]
}

/** Sweep-line union length of [start, end] intervals so overlapping spans are never double-counted. */
export function mergeIntervals(intervals: readonly (readonly [number, number])[]): number {
  if (!intervals.length) return 0
  const sorted = intervals
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .map(([s, e]) => [s, e] as const)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (!sorted.length) return 0
  let total = 0
  let [curStart, curEnd] = sorted[0]!
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i]!
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e
    } else {
      total += curEnd - curStart
      curStart = s
      curEnd = e
    }
  }
  total += curEnd - curStart
  return total
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** In-memory phase and event observer. Owns the monotonic clock so capture code never reads it directly. */
export function createBenchObserver(now: () => number = () => performance.now()): {
  observer: CaptureObserver
  spans: RecordedSpan[]
  events: CaptureEvent[]
  summarize(): ObserverSummary
} {
  const t0 = now()
  let nextId = 1
  const openStack: number[] = []
  const spans: RecordedSpan[] = []
  const events: CaptureEvent[] = []

  const observer: CaptureObserver = {
    startSpan(input: SpanInput): SpanHandle {
      const id = nextId++
      const parentId = input.parentId !== undefined ? input.parentId : openStack.length ? openStack[openStack.length - 1]! : null
      const span: RecordedSpan = {
        id,
        parentId,
        phase: input.phase,
        dispatchId: input.dispatchId,
        ord: input.ord,
        viewport: input.viewport,
        startMs: now() - t0,
        endMs: null,
        outcome: null,
        ...(input.counters ? { counters: { ...input.counters } } : {}),
      }
      spans.push(span)
      openStack.push(id)
      let closed = false
      return {
        id,
        end(outcome: SpanOutcome = "ok", counters?: Record<string, SpanCounterValue>) {
          if (closed) return
          closed = true
          span.endMs = now() - t0
          span.outcome = outcome
          if (counters) span.counters = { ...(span.counters ?? {}), ...counters }
          const idx = openStack.lastIndexOf(id)
          if (idx >= 0) openStack.splice(idx, 1)
        },
      }
    },
    onEvent(event: CaptureEvent) {
      events.push(event)
    },
  }

  function summarize(): ObserverSummary {
    const endNow = now() - t0
    const childIntervals = new Map<number, [number, number][]>()
    const byPhase = new Map<CapturePhase, RecordedSpan[]>()
    const allIntervals: [number, number][] = []
    let unclosedSpans = 0

    for (const s of spans) {
      if (s.endMs === null) {
        unclosedSpans++
        continue
      }
      const interval: [number, number] = [s.startMs, s.endMs]
      allIntervals.push(interval)
      if (s.parentId !== null) {
        const list = childIntervals.get(s.parentId)
        if (list) list.push(interval)
        else childIntervals.set(s.parentId, [interval])
      }
      const phaseList = byPhase.get(s.phase)
      if (phaseList) phaseList.push(s)
      else byPhase.set(s.phase, [s])
    }

    const phases: Partial<Record<CapturePhase, PhaseSummary>> = {}
    for (const [phase, list] of byPhase.entries()) {
      const intervals: [number, number][] = []
      const outcomes: Partial<Record<SpanOutcome, number>> = {}
      let inclusiveSumMs = 0
      let selfExclusiveMs = 0
      for (const s of list) {
        const dur = Math.max(0, s.endMs! - s.startMs)
        inclusiveSumMs += dur
        intervals.push([s.startMs, s.endMs!])
        const clippedChildren = (childIntervals.get(s.id) ?? []).map(([cs, ce]) => [Math.max(s.startMs, cs), Math.min(s.endMs!, ce)] as const)
        selfExclusiveMs += Math.max(0, dur - mergeIntervals(clippedChildren))
        if (s.outcome) outcomes[s.outcome] = (outcomes[s.outcome] ?? 0) + 1
      }
      phases[phase] = {
        count: list.length,
        inclusiveSumMs: round2(inclusiveSumMs),
        mergedWallMs: round2(mergeIntervals(intervals)),
        selfExclusiveMs: round2(selfExclusiveMs),
        outcomes,
      }
    }

    const stored = new Map<string, { bytes: number; family: UploadFamily }>()
    const attemptedByFamily = new Map<UploadFamily, { calls: number; bytes: number }>()
    let attemptedWireBytes = 0
    let attemptedCalls = 0
    let retriedWireBytes = 0
    let retriedCalls = 0
    let failedWireBytes = 0
    let failedCalls = 0
    let duplicateKeyAttempts = 0
    let keyRewrites = 0

    for (const ev of events) {
      if (ev.type !== "upload_attempt") continue
      attemptedCalls++
      attemptedWireBytes += ev.attemptedBytes
      const af = attemptedByFamily.get(ev.family) ?? { calls: 0, bytes: 0 }
      af.calls++
      af.bytes += ev.attemptedBytes
      attemptedByFamily.set(ev.family, af)
      if (ev.attempt > 1) {
        retriedCalls++
        retriedWireBytes += ev.attemptedBytes
      }
      if (ev.status !== "ok" || !ev.returnedKey) {
        failedCalls++
        failedWireBytes += ev.attemptedBytes
        continue
      }
      if (ev.returnedKey !== ev.requestedKey) keyRewrites++
      if (stored.has(ev.returnedKey)) {
        duplicateKeyAttempts++
        // Last successful write to the same returned key represents what remains stored.
      }
      stored.set(ev.returnedKey, { bytes: ev.attemptedBytes, family: ev.family })
    }

    const uniqueByFamily = new Map<UploadFamily, { files: number; bytes: number }>()
    let uniqueStoredBytes = 0
    const storedKeys: Record<string, { bytes: number; family: UploadFamily }> = {}
    for (const [k, v] of stored.entries()) {
      uniqueStoredBytes += v.bytes
      storedKeys[k] = v
      const uf = uniqueByFamily.get(v.family) ?? { files: 0, bytes: 0 }
      uf.files++
      uf.bytes += v.bytes
      uniqueByFamily.set(v.family, uf)
    }

    return {
      totalObservedWallMs: round2(endNow),
      mergedSpanWallMs: round2(mergeIntervals(allIntervals)),
      unclosedSpans,
      spanCount: spans.length,
      phases,
      bytes: {
        uniqueStoredBytes,
        uniqueStoredFiles: stored.size,
        uniqueStoredByFamily: Object.fromEntries(uniqueByFamily.entries()),
        attemptedWireBytes,
        attemptedCalls,
        attemptedWireByFamily: Object.fromEntries(attemptedByFamily.entries()),
        retriedWireBytes,
        retriedCalls,
        failedWireBytes,
        failedCalls,
        duplicateKeyAttempts,
        keyRewrites,
        storedKeys,
      },
      scrollStats: events.filter((e): e is Extract<CaptureEvent, { type: "scroll_stats" }> => e.type === "scroll_stats"),
      liveEvents: events.filter((e): e is Extract<CaptureEvent, { type: "live_event" }> => e.type === "live_event"),
      optionalLosses: events.filter((e): e is Extract<CaptureEvent, { type: "optional_loss" }> => e.type === "optional_loss"),
      pageErrors: events.filter((e): e is Extract<CaptureEvent, { type: "page_error" }> => e.type === "page_error"),
      coverage: events.filter((e): e is Extract<CaptureEvent, { type: "page_coverage" }> => e.type === "page_coverage"),
    }
  }

  return { observer, spans, events, summarize }
}

/** Verify observer's unique stored key attribution against an authoritative store (stub map or R2 listing). */
export function reconcileUploads(bytes: ByteAttribution, store: ReadonlyMap<string, number>): UploadReconciliation {
  const missingInStore: string[] = []
  const extraInStore: string[] = []
  const byteMismatches: { key: string; observerBytes: number; storeBytes: number }[] = []
  for (const [key, info] of Object.entries(bytes.storedKeys)) {
    const storeBytes = store.get(key)
    if (storeBytes === undefined) missingInStore.push(key)
    else if (storeBytes !== info.bytes) byteMismatches.push({ key, observerBytes: info.bytes, storeBytes })
  }
  for (const key of store.keys()) {
    if (!(key in bytes.storedKeys)) extraInStore.push(key)
  }
  const totalStoreBytes = [...store.values()].reduce((a, b) => a + b, 0)
  return {
    ok: missingInStore.length === 0 && extraInStore.length === 0 && byteMismatches.length === 0,
    missingInStore,
    extraInStore,
    byteMismatches,
    totalObserverBytes: bytes.uniqueStoredBytes,
    totalStoreBytes,
  }
}
