import { test } from "node:test"
import assert from "node:assert/strict"
import type { AnimationFrame, MotionEntry } from "../../web/shared/types"
import { analyzeHover, analyzeScroll, entryTags, entryText, pageOffsets, type GrayFrames } from "../src/keyframes"
import { demuxWebm, muxWebm } from "../src/webm"
import { decodeGifForTest, keyFramesWorker } from "../src/keyframes-agent"
import sharp from "sharp"
import type { Browser } from "playwright"
import { SnipApi, type PendingKeyFrames } from "../src/api"

const entry = (o: Partial<MotionEntry>): MotionEntry => ({
  type: "transition", target: "div.card", property: "opacity", durationMs: 400, delayMs: 0, easing: "ease-out", iterations: 1,
  keyframes: [{ offset: 0, opacity: "0" }, { offset: 1, opacity: "1" }], startMs: 0, scrollY: 0, ...o,
})
const still = (phase: AnimationFrame["phase"], playbackMs: number, width = 360): AnimationFrame =>
  ({ key: "k", width, height: 240, sourceIndex: 0, playbackMs, captureOffsetMs: null, scrollY: null, phase })

/** A page of seeded noise, so scrolling is easy to follow, like text and pictures are. */
function noisePage(width: number, height: number, seed = 7) {
  const page = new Uint8Array(width * height)
  let s = seed
  for (let p = 0; p < page.length; p++) { s = (s * 1103515245 + 12345) & 0x7fffffff; page[p] = 40 + ((s >> 16) % 180) }
  return page
}
const fill = (frame: Uint8Array, width: number, x: number, y: number, w: number, h: number, value: number) => {
  for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) frame[r * width + c] = value
}

/**
 * A scroll recording at analysis size: 90×60 px frames (4 CSS px each, a 360×240 viewport) stepping 10 px down a
 * noise page. A top bar stays fixed; a block at page y 150–180 fades from black to white as it scrolls into view.
 */
function scrollRecording({ pinned = false } = {}): GrayFrames {
  const W = 90, H = 60, steps = 30
  const page = noisePage(W, H + steps * 10)
  const frames: Uint8Array[] = []
  const ms: number[] = []
  for (let i = 0; i <= steps; i++) {
    const y = i * 10
    const f = page.slice(y * W, (y + H) * W)
    fill(f, W, 0, 0, W, 6, 230) // the fixed bar
    for (let c = 0; c < W; c += 9) fill(f, W, c, 1, 3, 3, 20)
    const reveal = Math.min(1, Math.max(0, (i - 10) / 4))
    if (!pinned && 150 - y + 30 > 6 && 150 - y < H) {
      const top = Math.max(6, 150 - y)
      fill(f, W, 20, top, 40, Math.min(H, 180 - y) - top, Math.round(10 + reveal * 235))
    }
    if (pinned && i >= 8 && i <= 22) fill(f, W, 10, 20, 70, 30, 30 + ((i * 37) % 200)) // held on screen, contents changing
    frames.push(f)
    ms.push(i * 33)
  }
  return { width: W, height: H, frames, ms }
}

test("a scroll recording's key frames separate a fixed bar from a block that fades in, and match the block to its logged fade", () => {
  const motion = [
    entry({ box: [80, 600, 160, 120], scrollY: 400 }),
    entry({ target: "footer a", property: "color", keyframes: [{ offset: 0, color: "red" }, { offset: 1, color: "blue" }], box: [0, 1300, 50, 20], scrollY: 1100 }),
  ]
  const { keyFrames } = analyzeScroll(scrollRecording(), { cssPerPx: 4, recPerPx: 2, stills: [still("scroll", 0, 1440)], motion })
  assert.ok(keyFrames.fixed!.some((b) => b[1] <= 4 && b[1] + b[3] >= 16 && b[2] >= 300), `the top bar is fixed: ${JSON.stringify(keyFrames.fixed)}`)
  assert.ok(keyFrames.tags.includes("sticky"))
  const fade = keyFrames.events!.find((e) => e.box[1] < 720 && e.box[1] + e.box[3] > 600)
  assert.ok(fade, `an event covers the block: ${JSON.stringify(keyFrames.events)}`)
  assert.equal(fade.kind, "animates")
  assert.deepEqual(fade.motion, [0], "matched to the fade logged on that element, not the footer's colour")
  assert.equal(fade.matchedBy, "box")
  assert.ok(fade.tags.includes("fade"))
  assert.ok(fade.scrollY[0] >= 200 && fade.scrollY[1] <= 800, `while it scrolls into view: ${fade.scrollY}`)
  assert.equal(keyFrames.frames[0]!.index, 0)
  assert.ok(keyFrames.frames.some((f) => f.index === fade.peakFrame && f.boxes.length), "its peak frame is a key frame, outlined")
  assert.match(keyFrames.summary, /fixed on screen/)
  assert.match(keyFrames.summary, /opacity 0→1 400ms ease-out/)
})

test("without logged element boxes, events are matched by scroll position, and unmatched change is called pixel-only", () => {
  const motion = [entry({ scrollY: 500 })]
  const { keyFrames } = analyzeScroll(scrollRecording(), { cssPerPx: 4, recPerPx: 2, stills: [], motion })
  const fade = keyFrames.events!.find((e) => e.box[1] < 720 && e.box[1] + e.box[3] > 600)!
  assert.equal(fade.matchedBy, "scroll")
  const none = analyzeScroll(scrollRecording(), { cssPerPx: 4, recPerPx: 2, stills: [], motion: [] })
  assert.ok(none.keyFrames.events!.every((e) => e.tags.includes("pixel-only") && e.matchedBy === null))
})

test("a part of the screen held in place while its contents change is reported as pinned", () => {
  const { keyFrames } = analyzeScroll(scrollRecording({ pinned: true }), { cssPerPx: 4, recPerPx: 2, stills: [], motion: [] })
  const pinned = keyFrames.events!.find((e) => e.kind === "pinned")
  assert.ok(pinned, JSON.stringify(keyFrames.events))
  assert.ok(pinned.box[1] <= 80 && pinned.box[1] + pinned.box[3] >= 200 && pinned.box[3] <= 240, `in viewport px, around y 80–200: ${pinned.box}`)
  assert.ok(keyFrames.tags.includes("pinned"))
  assert.match(keyFrames.summary, /pinned/)
})

test("a hover's key frames follow rest, enter, hold and leave, and find what changed", () => {
  const W = 48, H = 32
  const rest = new Uint8Array(W * H).fill(200)
  fill(rest, W, 8, 12, 32, 8, 40) // a label
  const frame = (dark: number) => { const f = rest.slice(); fill(f, W, 0, 0, W, 4, 200 - dark); return f }
  const levels = [0, 60, 120, 150, 150, 150, 80, 20, 0]
  const ms = [0, 120, 150, 180, 210, 240, 600, 640, 680] // the recording pauses while the pointer holds
  const g: GrayFrames = { width: W, height: H, frames: levels.map(frame), ms }
  const stills = [still("rest", 0, W), still("enter", 120, W), still("hold", 240, W), still("leave", 640, W)]
  const { keyFrames } = analyzeHover(g, { cssPerPx: 1, recPerPx: 1, stills, motion: [entry({ property: "background-color", keyframes: [{ offset: 0, backgroundColor: "white" }, { offset: 1, backgroundColor: "gray" }] })] })
  const h = keyFrames.hover!
  assert.deepEqual(h.regions.map((r) => r.change), ["darker"])
  assert.deepEqual(h.regions[0]!.box, [0, 0, 48, 4])
  assert.equal(h.returnsToRest, true)
  assert.equal(h.settledMs, 180)
  assert.deepEqual(keyFrames.frames.map((f) => f.role), ["rest", "entering", "hover state reached", "hover state", "leaving", "end"])
  assert.ok(keyFrames.frames.find((f) => f.role === "hover state")!.boxes.length)
  assert.deepEqual(keyFrames.tags, ["color"])
})

test("motion words come from the properties and transform functions an animation used", () => {
  assert.deepEqual(entryTags(entry({})), ["fade"])
  assert.deepEqual(entryTags(entry({ property: "transform", keyframes: [{ transform: "translateY(20px) scale(0.9)" }, { transform: "none" }] })).sort(), ["scale", "slide"])
  assert.deepEqual(entryTags(entry({ type: "web-animation", property: "clipPath, rotate", keyframes: [] })).sort(), ["reveal", "rotate"])
  assert.deepEqual(entryTags(entry({ property: "border-bottom-color", keyframes: [] })), ["color"])
  assert.deepEqual(entryTags(entry({ property: "filter", keyframes: [] })), ["blur"])
})

test("an entry reads as one short line, a sampled spring named by its stop count", () => {
  const spring = `linear(${Array.from({ length: 30 }, (_, i) => `${(i / 29).toFixed(4)} ${((i / 29) * 100).toFixed(2)}%`).join(", ")})`
  assert.equal(entryText(entry({ easing: spring })), "opacity 0→1 400ms linear(30 stops)")
  assert.equal(entryText(entry({ property: "transform", keyframes: [{ transform: "none" }] })), "transform 400ms ease-out")
})

test("demuxWebm reads back what muxWebm wrote: size, codec, frame times and keyframes", () => {
  const frames = [0, 33_000, 66_000, 99_000].map((timestamp, i) => ({ data: Buffer.from([i, i, i]), timestamp, key: i === 0 || i === 2 }))
  const file = muxWebm({ width: 64, height: 48, frames, durationMs: 1200 })
  const back = demuxWebm(file)
  assert.equal(back.width, 64)
  assert.equal(back.height, 48)
  assert.equal(back.codec, "V_VP9")
  assert.equal(back.durationMs, 1200)
  assert.deepEqual(back.frames.map((f) => [f.ms, f.key, [...f.data]]), [[0, true, [0, 0, 0]], [33, false, [1, 1, 1]], [66, true, [2, 2, 2]], [99, false, [3, 3, 3]]])
})

test("scroll offsets follow the recorder's step when the stills agree with it, even where a pinned section shows no movement", () => {
  const anchor = (sourceIndex: number, scrollY: number) => ({ ...still("scroll", 0, 1440), sourceIndex, scrollY })
  const seen = [0, 40, 40, 40, 160, 200] // frames 2–3 held still on screen
  assert.deepEqual(pageOffsets(seen, [anchor(0, 0), anchor(3, 120), anchor(5, 180)], 6), [0, 40, 80, 120, 160, 180])
  // Stills that don't fit a fixed step (the page jumped): the pixels are stretched between them instead.
  assert.deepEqual(pageOffsets([0, 40, 80, 120, 160], [anchor(0, 0), anchor(2, 80), anchor(4, 800)], 5), [0, 40, 80, 440, 800])
  assert.deepEqual(pageOffsets(seen, [], 6), seen, "without stills, what the pixels did")
})

test("the idle worker stores key frames as unavailable only when the recording itself can't be read, and retries what a broken browser stopped", async () => {
  const webm = muxWebm({ width: 64, height: 48, frames: [0, 33_000, 66_000].map((timestamp, i) => ({ data: Buffer.from([i, i, i]), timestamp, key: i === 0 })), durationMs: 100 })
  const oneFrameGif = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 0, g: 0, b: 0 } } }).gif().toBuffer()
  const files: Record<string, Buffer | null> = { crash: webm, garbage: Buffer.from("not a video"), single: oneFrameGif, missing: null }
  const item = (id: string): PendingKeyFrames => ({ id, kind: "hover", recordingKey: `refs/r/1/p0/${id}.webm`, width: 64, height: 48, frames: [], motion: [] })
  const saved = new Map<string, string | undefined>()
  const logged: string[] = []
  const worker = keyFramesWorker({
    keyFramesPending: async () => ({ items: Object.keys(files).filter((id) => !saved.has(id)).map(item), nextCursor: null }),
    recording: async (id) => files[id] ?? null,
    saveKeyFrames: async (id, body) => { saved.set(id, body.keyFrames.unavailable); return true },
  }, (m) => logged.push(m))
  const signal = new AbortController().signal
  const crashed = { newContext: async () => { throw new Error("Target page, context or browser has been closed") }, isConnected: () => true } as unknown as Browser

  assert.equal(await worker.run(async () => { throw new Error("browserType.launch: Executable doesn't exist") }, signal), false, "no browser: try again later")
  assert.equal(saved.size, 0, "a browser that won't start says nothing about the recordings")
  worker.nudge()
  for (let i = 0; i < 8; i++) { worker.nudge(); await worker.run(async () => crashed, signal) }
  assert.equal(saved.has("crash"), false, "a browser that crashes mid-analysis leaves the recording to be tried again")
  assert.match(saved.get("garbage") ?? "", /couldn't be worked out/)
  assert.match(saved.get("single") ?? "", /fewer than two frames/)
  assert.match(saved.get("missing") ?? "", /missing from storage/)
  assert.ok(logged.some((m) => /not saved for crash/.test(m)), logged.join("\n"))
})

test("the idle worker's time limit leaves out a slow browser launch, and a helper page that opens after it is closed again", async () => {
  const webm = muxWebm({ width: 64, height: 48, frames: [0, 33_000].map((timestamp, i) => ({ data: Buffer.from([i]), timestamp, key: i === 0 })), durationMs: 66 })
  const item = (id: string): PendingKeyFrames => ({ id, kind: "hover", recordingKey: `refs/r/1/p0/${id}.webm`, width: 64, height: 48, frames: [], motion: [] })
  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const saved: string[] = []
  const logged: string[] = []
  const files: Record<string, Buffer> = { garbage: Buffer.from("not a video") }
  const worker = keyFramesWorker({
    keyFramesPending: async () => ({ items: Object.keys(files).filter((id) => !saved.includes(id)).map(item), nextCursor: null }),
    recording: async (id) => files[id] ?? null,
    saveKeyFrames: async (id) => { saved.push(id); return true },
  }, (m) => logged.push(m))
  const signal = new AbortController().signal
  let launches = 0
  assert.equal(await worker.run(async () => { launches++; await delay(80); return {} as Browser }, signal, 20), true)
  assert.equal(launches, 1)
  assert.deepEqual(saved, ["garbage"], "a launch slower than the limit still gets its recording worked out")

  let contexts = 0, closed = 0, pages = 0
  const lateBrowser = {
    isConnected: () => true,
    newContext: async () => {
      contexts++
      await delay(50)
      return { newPage: async () => { pages++; return {} }, close: async () => { closed++ } }
    },
  } as unknown as Browser
  files.late = webm
  worker.nudge()
  assert.equal(await worker.run(async () => lateBrowser, signal, 20), true)
  await delay(100)
  assert.equal(contexts, 1)
  assert.equal(pages, 0, "no helper page opens for work that was given up on")
  assert.equal(closed, 1, "the context that opened late is closed")
  assert.ok(!saved.includes("late"))
  assert.ok(logged.some((m) => /not saved for late: it took longer than/.test(m)), logged.join("\n"))
})

test("SM-10: idle worker pages past 20+ transiently failing newest recordings, retries after expiry, and respects identity and bounds", async () => {
  const webm = muxWebm({ width: 64, height: 48, frames: [0, 33_000].map((timestamp, i) => ({ data: Buffer.from([i]), timestamp, key: i === 0 })), durationMs: 66 })
  const makeItem = (i: number, run = 1): PendingKeyFrames => ({
    id: `rec-${String(i).padStart(2, "0")}`,
    kind: "hover",
    recordingKey: `refs/r/${run}/p0/rec-${String(i).padStart(2, "0")}.webm`,
    width: 64,
    height: 48,
    frames: [],
    motion: [],
  })
  const rows = Array.from({ length: 26 }, (_, i) => makeItem(i))
  const saved: { id: string; unavailable?: string }[] = []
  const downloaded: string[] = []
  const logged: string[] = []
  const retryMs = 10_000
  let clock = 1_000
  let failHealthy = false
  const crashed = { newContext: async () => { throw new Error("browser crashed") }, isConnected: () => true } as unknown as Browser

  const worker = keyFramesWorker({
    // Enforce the Worker's 20-row cap and cursor paging.
    keyFramesPending: async (_version, limit, cursor) => {
      const capped = Math.min(20, limit)
      const remaining = rows.filter((r) => !saved.some((s) => s.id === r.id))
      const start = cursor ? Number(cursor) : 0
      const items = remaining.slice(start, start + capped)
      const nextCursor = start + capped < remaining.length ? String(start + capped) : null
      return { items, nextCursor }
    },
    recording: async (id) => {
      downloaded.push(id)
      // Item 25 is readable garbage so saveKeyFrames stores unavailable without needing WebCodecs; items 0..24 hit transient browser crash.
      return id === "rec-25" && !failHealthy ? Buffer.from("not a video") : webm
    },
    saveKeyFrames: async (id, body) => {
      saved.push({ id, unavailable: body.keyFrames.unavailable })
      return true
    },
  }, (m) => logged.push(m), { retryMs, quietMs: retryMs, now: () => clock })

  const signal = new AbortController().signal
  // Turns 1..25 each try exactly one failing newest recording.
  for (let turn = 0; turn < 25; turn++) {
    const before = downloaded.length
    assert.equal(await worker.run(async () => crashed, signal), true)
    assert.equal(downloaded.length - before, 1, "one recording per idle turn")
  }
  assert.equal(saved.length, 0, "transient browser crashes never mark recordings unavailable")

  // Turn 26 pages past the 20-row Worker cap and reaches the healthy older recording.
  assert.equal(await worker.run(async () => crashed, signal), true)
  assert.deepEqual(saved.map((s) => s.id), ["rec-25"])

  // All remaining 25 items are suppressed until retryMs expires.
  assert.equal(await worker.run(async () => crashed, signal), false)
  assert.equal(downloaded.length, 26)

  // Recapturing rec-00 gives it a new recordingKey, so it is eligible immediately even before expiry.
  rows[0] = makeItem(0, 2)
  worker.nudge()
  assert.equal(await worker.run(async () => crashed, signal), true)
  assert.equal(downloaded.at(-1), "rec-00")

  // Advancing past retryMs makes previously suppressed recordings retryable again.
  clock += retryMs
  assert.equal(await worker.run(async () => crashed, signal), true)
  assert.equal(downloaded.at(-1), "rec-01")

  // Bounded suppression evicts earliest-expiring entries when full.
  let boundClock = 0
  const boundRows = [0, 1, 2, 3].map((i) => makeItem(i))
  const boundDownloads: string[] = []
  const bounded = keyFramesWorker({
    keyFramesPending: async () => ({ items: boundRows, nextCursor: null }),
    recording: async (id) => { boundDownloads.push(id); return webm },
    saveKeyFrames: async () => true,
  }, () => {}, { maxSuppressed: 2, retryMs: 60_000, now: () => boundClock })
  for (let i = 0; i < 3; i++) {
    boundClock += 10
    assert.equal(await bounded.run(async () => crashed, signal), true)
  }
  // rec-00 was evicted when rec-02 was added (maxSuppressed = 2), so rec-00 is retried before rec-01.
  await bounded.run(async () => crashed, signal)
  assert.deepEqual(boundDownloads, ["rec-00", "rec-01", "rec-02", "rec-00"])
  failHealthy = true
  assert.ok(logged.length >= 26)
})

test("SM-10: slow failures whose suppression expires mid-sweep do not starve older pending recordings", async () => {
  const makeItem = (i: number): PendingKeyFrames => ({
    id: `slow-${i}`,
    kind: "hover",
    recordingKey: `refs/r/1/p0/slow-${i}.webm`,
    width: 64,
    height: 48,
    frames: [],
    motion: [],
  })
  const rows = Array.from({ length: 7 }, (_, i) => makeItem(i + 1))
  const saved: string[] = []
  const attempted: string[] = []
  let clock = 0
  const worker = keyFramesWorker({
    keyFramesPending: async (_version, limit, cursor) => {
      const capped = Math.min(20, limit)
      const remaining = rows.filter((r) => !saved.includes(r.id))
      const start = cursor ? Number(cursor) : 0
      const items = remaining.slice(start, start + capped)
      return { items, nextCursor: start + capped < remaining.length ? String(start + capped) : null }
    },
    recording: async (id) => {
      attempted.push(id)
      // Simulate the 60-second download timeout on the six newest recordings.
      if (id !== "slow-7") {
        clock += 60_000
        throw new Error("it took longer than 60 s")
      }
      return Buffer.from("not a video")
    },
    saveKeyFrames: async (id) => { saved.push(id); return true },
  }, () => {}, { retryMs: 5 * 60_000, quietMs: 5 * 60_000, now: () => clock })

  const signal = new AbortController().signal
  // Turns 1..6 hit 60s timeouts; by t=360s slow-1's 5-minute suppression has already expired.
  for (let i = 0; i < 6; i++) assert.equal(await worker.run(async () => ({} as Browser), signal), true)
  assert.equal(clock, 360_000)

  // Turn 7 must finish the sweep and process slow-7 instead of restarting at slow-1.
  assert.equal(await worker.run(async () => ({} as Browser), signal), true)
  assert.deepEqual(saved, ["slow-7"])
  assert.deepEqual(attempted, ["slow-1", "slow-2", "slow-3", "slow-4", "slow-5", "slow-6", "slow-7"])

  // Once the sweep completes, the expired slow-1 becomes retryable again immediately.
  assert.equal(await worker.run(async () => ({} as Browser), signal), true)
  assert.equal(attempted.at(-1), "slow-1")
})

test("AB-7: timing out a recording download aborts the underlying fetch signal", async () => {
  const realFetch = globalThis.fetch
  let capturedSignal: AbortSignal | undefined
  let fetchAborted = false
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    capturedSignal = init?.signal ?? undefined
    return new Promise<Response>((_resolve, reject) => {
      if (capturedSignal?.aborted) {
        fetchAborted = true
        reject(capturedSignal.reason)
        return
      }
      capturedSignal?.addEventListener("abort", () => {
        fetchAborted = true
        reject(capturedSignal?.reason)
      }, { once: true })
    })
  }) as typeof fetch

  try {
    const api = new SnipApi("http://localhost", "tok")
    const saved: string[] = []
    const logged: string[] = []
    const item: PendingKeyFrames = { id: "slow-dl", kind: "hover", recordingKey: "refs/r/1/p0/slow.webm", width: 64, height: 48, frames: [], motion: [] }
    const worker = keyFramesWorker({
      keyFramesPending: async () => ({ items: [item], nextCursor: null }),
      recording: (id, signal) => api.recording(id, signal),
      saveKeyFrames: async (id) => { saved.push(id); return true },
    }, (m) => logged.push(m))
    assert.equal(await worker.run(async () => ({} as Browser), new AbortController().signal, 30), true)
    assert.ok(capturedSignal, "fetch received an AbortSignal")
    assert.equal(fetchAborted, true, "download timeout aborted the underlying fetch")
    assert.equal(saved.length, 0, "timed-out download is not marked unavailable")
    assert.ok(logged.some((m) => /not saved for slow-dl: it took longer than/.test(m)), logged.join("\n"))
  } finally {
    globalThis.fetch = realFetch
  }
})

test("AB-11: decodeGif skips grayscale conversion on image-only pass and produces identical extracted JPEGs", async () => {
  const W = 16, H = 16, FRAMES = 4
  const colors: [number, number, number][] = [
    [220, 40, 40],
    [40, 200, 40],
    [40, 40, 220],
    [240, 220, 40],
  ]
  const stacked = Buffer.alloc(W * H * FRAMES * 3)
  for (let i = 0; i < FRAMES; i++) {
    const [r, g, b] = colors[i]!
    for (let p = 0; p < W * H; p++) {
      const off = (i * W * H + p) * 3
      stacked[off] = r
      stacked[off + 1] = g
      stacked[off + 2] = b
    }
  }
  const gif = await sharp(stacked, { raw: { width: W, height: H * FRAMES, channels: 3, pageHeight: H } }).gif({ delay: [40, 80, 120, 60] }).toBuffer()

  const analysis = await decodeGifForTest(gif, "hover", { kind: "analysis" })
  assert.equal(analysis.frames, FRAMES)
  assert.equal(analysis.gray.frames.length, FRAMES)
  assert.equal(analysis.gray.width, W)
  assert.equal(analysis.gray.height, H)
  assert.equal(analysis.images.size, 0)
  assert.equal(analysis.durationMs, 300)

  const indexes = [0, 2]
  const imagesOnly = await decodeGifForTest(gif, "hover", { kind: "images", indexes })
  assert.equal(imagesOnly.gray.frames.length, 0, "image-only pass skips grayscale conversion")
  assert.equal(imagesOnly.gray.width, 0)
  assert.equal(imagesOnly.gray.height, 0)
  assert.deepEqual([...imagesOnly.images.keys()], indexes)

  // Compare against independent direct sharp extraction of the same GIF frames.
  const raw = await sharp(gif, { animated: true }).removeAlpha().raw().toBuffer()
  for (const i of indexes) {
    const expected = await sharp(raw.subarray(i * W * H * 3, (i + 1) * W * H * 3), { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 85 }).toBuffer()
    assert.deepEqual(imagesOnly.images.get(i), expected, `frame ${i} JPEG matches direct extraction`)
  }

  // Out-of-bounds or negative indexes return no images without throwing.
  const empty = await decodeGifForTest(gif, "hover", { kind: "images", indexes: [-1, 99] })
  assert.equal(empty.gray.frames.length, 0)
  assert.equal(empty.images.size, 0)
})
