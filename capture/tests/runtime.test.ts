import { test } from "node:test"
import assert from "node:assert/strict"
import type { Job } from "../../web/shared/types"
import { CaptureAuthenticationError, SnipApi } from "../src/api"
import { keyFramesWorker } from "../src/keyframes-agent"
import { muxWebm } from "../src/webm"
import { CaptureRuntime, idlePollDelay, type CaptureStatus } from "../src/runtime"

const job = { id: "job-1", url: "https://www.example.com/pricing" } as Job
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await delay(5)
  assert.ok(check(), "condition was not met")
}
const browser = () => ({ isConnected: () => true, close: async () => {} })

test("stop during claim finishes the claimed job and closes the browser", async () => {
  let resolveClaim!: (value: Job | null) => void
  const claim = new Promise<Job | null>((resolve) => { resolveClaim = resolve })
  const statuses: CaptureStatus[] = []
  let captured = 0, closed = 0, claims = 0
  const runtime = new CaptureRuntime({
    api: { claim: () => { claims++; return claim }, heartbeat: async () => {}, fail: async () => {} },
    launch: async () => ({ ...browser(), close: async () => { closed++ } }),
    capture: async () => { captured++ }, status: (s) => statuses.push(s), pollMs: 5, idleMs: 20, once: false,
  })
  const done = runtime.run()
  runtime.stop()
  resolveClaim(job)
  await done
  assert.equal(captured, 1)
  assert.equal(closed, 1)
  assert.equal(claims, 1)
  assert.equal(statuses.at(-1)?.state, "stopping")
})

test("offline retries back off, retry wakes immediately, and a successful poll resets the delay", async () => {
  let calls = 0
  const statuses: CaptureStatus[] = []
  const runtime = new CaptureRuntime({
    api: { claim: async () => { calls++; if (calls === 3) return null; throw Error("secret") }, heartbeat: async () => {}, fail: async () => {} },
    launch: async () => browser(), capture: async () => {}, status: (s) => statuses.push(s),
    pollMs: 10, idleMs: 50, once: false, random: () => 0.5,
  })
  const done = runtime.run()
  await until(() => statuses.filter((s) => s.state === "disconnected").length === 1)
  runtime.retry()
  await until(() => statuses.filter((s) => s.state === "disconnected").length === 2)
  runtime.retry()
  await until(() => statuses.filter((s) => s.state === "disconnected").length === 3)
  runtime.stop()
  await done
  const disconnected = statuses.filter((s) => s.state === "disconnected")
  assert.deepEqual(disconnected.map((s) => s.retryInMs), [1000, 2000, 1000])
  assert.ok(statuses.some((s) => s.state === "idle"))
  assert.ok(!JSON.stringify(statuses).includes("secret"))
})

test("browser closes after idle, never during a capture", async () => {
  let calls = 0, captured = false, closed = 0, release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const statuses: CaptureStatus[] = []
  const runtime = new CaptureRuntime({
    api: { claim: async () => ++calls === 1 ? job : null, heartbeat: async () => {}, fail: async () => {} },
    launch: async () => ({ ...browser(), close: async () => { closed++ } }),
    capture: async () => { captured = true; await pending }, status: (s) => statuses.push(s), pollMs: 5, idleMs: 15, once: false,
  })
  const done = runtime.run()
  await until(() => captured)
  await delay(30)
  assert.equal(closed, 0)
  release()
  await until(() => closed === 1)
  runtime.stop()
  await done
  assert.ok(statuses.some((s) => s.state === "busy" && s.jobId === job.id && s.site === "example.com"))
})

test("claim request times out when a server never responds", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
  })) as typeof fetch
  // AbortSignal.timeout uses an unref'd timer. With fetch mocked, nothing else keeps the
  // event loop alive, so Node 22 would exit the test runner before the timeout fires.
  const keepAlive = setInterval(() => {}, 1000)
  try {
    const api = new SnipApi("http://example.test", "test", 100, 30)
    await assert.rejects(api.claim())
  } finally {
    clearInterval(keepAlive)
    globalThis.fetch = originalFetch
  }
})

test("healthy idle polling grows to a 10-second cap and resets to its baseline", () => {
  assert.deepEqual([1, 2, 3, 4, 1].map((n) => idlePollDelay(5000, n)), [5000, 10000, 10000, 10000, 5000])
  assert.deepEqual([1, 2, 3].map((n) => idlePollDelay(1000, n)), [1000, 2000, 4000])
  assert.deepEqual([1, 2].map((n) => idlePollDelay(60_000, n)), [60_000, 60_000], "a poll interval above the cap is the user's own choice")
})

for (const result of ["empty", "error"] as const) {
  test(`retry during an in-flight ${result} claim triggers an immediate poll`, async () => {
    let resolveClaim!: (value: Job | null) => void
    let rejectClaim!: (reason: Error) => void
    const pending = new Promise<Job | null>((resolve, reject) => { resolveClaim = resolve; rejectClaim = reject })
    let calls = 0
    const runtime = new CaptureRuntime({
      api: { claim: () => { calls++; return calls === 1 ? pending : Promise.resolve(null) }, heartbeat: async () => {}, fail: async () => {} },
      launch: async () => browser(), capture: async () => {}, status: () => {}, pollMs: 10_000, idleMs: 100, once: false,
    })
    const done = runtime.run()
    runtime.retry()
    if (result === "empty") resolveClaim(null)
    else rejectClaim(new Error("offline"))
    await until(() => calls === 2)
    runtime.stop()
    await done
  })
}

test("authentication errors produce an actionable status and log line without disclosing details", async () => {
  const statuses: CaptureStatus[] = []
  const logged: string[] = []
  const runtime = new CaptureRuntime({
    api: { claim: async () => { throw new CaptureAuthenticationError() }, heartbeat: async () => {}, fail: async () => {} },
    launch: async () => browser(), capture: async () => {}, status: (s) => statuses.push(s), pollMs: 5, idleMs: 50, once: true, logError: (m) => logged.push(m),
  })
  await runtime.run()
  assert.match(statuses.find((s) => s.state === "disconnected")?.error ?? "", /token.*401/i)
  // npm run capture and capture.log readers see the same reason, not a generic poll failure.
  assert.deepEqual(logged, ["Capture token rejected (401). Check your capture token. Retrying."])
})

test("idle work runs only when there is no capture, a stop aborts it, and the browser it opened closes after idle", async () => {
  let claims = 0, idleRuns = 0, closed = 0, launches = 0
  let aborted = false
  const order: string[] = []
  const runtime = new CaptureRuntime({
    api: { claim: async () => { claims++; order.push("claim"); return claims === 1 ? job : null }, heartbeat: async () => {}, fail: async () => {} },
    launch: async () => { launches++; return { ...browser(), close: async () => { closed++ } } },
    capture: async () => { order.push("capture") },
    idle: async (open, signal) => {
      idleRuns++
      order.push("idle")
      await open()
      if (idleRuns === 1) return true // did work: claim again at once, then look for more
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve() }, { once: true }))
      return false
    },
    status: () => {}, pollMs: 5, idleMs: 10, once: false,
  })
  const done = runtime.run()
  await until(() => idleRuns === 2)
  assert.deepEqual(order.slice(0, 5), ["claim", "capture", "claim", "idle", "claim"])
  runtime.stop()
  await done
  assert.equal(aborted, true)
  assert.equal(launches, 1, "idle work reuses the capture's browser")
  assert.equal(closed, 1)
})

const pendingRecording = (id: string) => ({ id, kind: "scroll" as const, recordingKey: `refs/r/1/p0/${id}.webm`, width: 720, height: 450, frames: [], motion: [] })

test("a capture queued during idle key-frame work starts once the recording in hand is done, not after the whole backlog", async () => {
  const ITEM_MS = 150
  const fetched: string[] = []
  let queued = 0, capturedAt = 0, fetchedBeforeCapture = 0
  const saved: string[] = []
  const worker = keyFramesWorker({
    keyFramesPending: async () => ({ items: ["k1", "k2", "k3", "k4"].filter((id) => !saved.includes(id)).map(pendingRecording), nextCursor: null }),
    recording: async (id) => { fetched.push(id); if (!queued) queued = Date.now(); await delay(ITEM_MS); return null },
    saveKeyFrames: async (id) => { saved.push(id); return true },
  }, () => {})
  const runtime = new CaptureRuntime({
    api: { claim: async () => (queued && !capturedAt ? job : null), heartbeat: async () => {}, fail: async () => {} },
    launch: async () => browser(),
    capture: async () => { capturedAt = Date.now(); fetchedBeforeCapture = fetched.length },
    idle: (open, signal) => worker.run(open as never, signal),
    status: () => {}, pollMs: 5, idleMs: 50, once: false,
  })
  const done = runtime.run()
  await until(() => capturedAt > 0)
  runtime.stop()
  await done
  assert.equal(fetchedBeforeCapture, 1, `recordings worked on before the capture: ${fetched.join(", ")}`)
  assert.ok(capturedAt - queued < ITEM_MS + 100, `the capture waited ${capturedAt - queued} ms`)
  assert.deepEqual(saved.slice(0, 1), ["k1"])
})

test("an idle key-frame analysis that hangs is given up at its time limit, unsaved, and a queued capture starts", async () => {
  let queued = 0, capturedAt = 0
  const saved: string[] = []
  const logged: string[] = []
  const webm = muxWebm({ width: 64, height: 48, frames: [0, 33_000].map((timestamp, i) => ({ data: Buffer.from([i]), timestamp, key: i === 0 })), durationMs: 66 })
  const worker = keyFramesWorker({
    keyFramesPending: async () => ({ items: ["stuck", "next"].filter((id) => !saved.includes(id)).map(pendingRecording), nextCursor: null }),
    recording: async (id) => (id === "stuck" ? webm : null),
    saveKeyFrames: async (id) => { saved.push(id); return true },
  }, (m) => logged.push(m))
  const runtime = new CaptureRuntime({
    api: { claim: async () => (queued && !capturedAt ? job : null), heartbeat: async () => {}, fail: async () => {} },
    launch: async () => ({ ...browser(), newContext: () => { queued ||= Date.now(); return new Promise<never>(() => {}) } }),
    capture: async () => { capturedAt = Date.now() },
    idle: (open, signal) => worker.run(open as never, signal, 100),
    status: () => {}, pollMs: 5, idleMs: 50, once: false,
  })
  const done = runtime.run()
  await until(() => capturedAt > 0)
  await until(() => saved.includes("next"))
  runtime.stop()
  await done
  assert.ok(capturedAt - queued < 400, `the capture waited ${capturedAt - queued} ms`)
  assert.ok(!saved.includes("stuck"), "a timeout is not a verdict on the recording")
  assert.ok(logged.some((m) => /not saved for stuck: it took longer than/.test(m)), logged.join("\n"))
})

test("stall watchdog disposal is terminal so late progress calls never re-arm timers, while slow launch stays excluded", async () => {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const armed = new Set<ReturnType<typeof setTimeout>>()
  const stallArmedCounts: number[] = []
  let tracking = false
  let stallTimeoutCount = 0
  const STALL_MS = 40
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const id = realSetTimeout(() => { armed.delete(id); fn(...args) }, ms)
    if (tracking && ms === STALL_MS) {
      stallTimeoutCount++
      armed.add(id)
    }
    return id
  }) as typeof setTimeout
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) armed.delete(id)
    return realClearTimeout(id)
  }) as typeof clearTimeout

  try {
    let lateProgress: (() => void) | undefined
    let failedWith = ""
    let claims = 0
    let failEntered!: () => void
    const enteredFail = new Promise<void>((resolve) => { failEntered = resolve })
    let releaseFail!: () => void
    const allowFailFinish = new Promise<void>((resolve) => { releaseFail = resolve })
    tracking = true
    const runtime = new CaptureRuntime({
      api: {
        claim: async () => (claims++ === 0 ? job : null),
        heartbeat: async () => {},
        fail: async (_id, error) => {
          failedWith = error
          failEntered()
          await allowFailFinish
        },
      },
      launch: async () => {
        // Longer than stallMs: launch must remain excluded from the stall watchdog.
        await delay(STALL_MS * 2)
        return browser()
      },
      capture: async (_b, _j, _signal, progress) => {
        lateProgress = progress
        // Wait past stallMs without reporting progress.
        await new Promise<void>(() => {})
      },
      status: () => {},
      pollMs: 5,
      idleMs: 10,
      stallMs: STALL_MS,
      once: true,
    })

    const done = runtime.run()
    await enteredFail
    assert.equal(failedWith, "Capture stopped making progress")
    assert.equal(stallTimeoutCount, 1, "watchdog armed once after launch finished")
    assert.equal(armed.size, 0, "watchdog timer cleared upon firing")
    // Calling progress() during api.fail must be a no-op.
    lateProgress!()
    stallArmedCounts.push(stallTimeoutCount)
    assert.equal(armed.size, 0, "late progress during api.fail must not re-arm timer")
    releaseFail()
    await done
    // Calling progress() after finally must also be a no-op.
    lateProgress!()
    stallArmedCounts.push(stallTimeoutCount)
    assert.deepEqual(stallArmedCounts, [1, 1])
    assert.equal(armed.size, 0, "late progress after settlement must not re-arm timer")
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
  }
})
