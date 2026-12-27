import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { createSheetRenderer } from "../src/sheet"
import { recordScroll } from "../src/capture"
import { encodeRecording, recordingWriter } from "../src/video"
import { demuxWebm } from "../src/webm"
import { launchTestBrowser } from "./browser-launcher"

const COLORS = [[230, 30, 30], [30, 160, 60], [40, 70, 220]] as const
const frame = ([r, g, b]: readonly number[], width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: r!, g: g!, b: b! } } }).png().toBuffer()

/** Play a recording in an owner's helper page: its duration, and the top-left colour at each time. */
async function playWithOwner(owner: ReturnType<typeof createSheetRenderer>, bytes: Buffer, times: number[]) {
  const page = await owner.open()
  return await page.evaluate(async ({ data, times }) => {
    const video = document.createElement("video")
    video.muted = true
    video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "video/webm" }))
    await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error(video.error?.message ?? "video error")) })
    const canvas = document.createElement("canvas")
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext("2d")!
    const colors: number[][] = []
    for (const t of times) {
      // "seeked" can fire before the new frame reaches the element, so drawImage would read the old one. Also
      // wait for the frame to be presented (a seek that lands on the frame already shown presents nothing).
      const presented = new Promise((resolve) => { video.requestVideoFrameCallback(resolve); setTimeout(resolve, 500) })
      await new Promise((resolve) => { video.onseeked = resolve; video.currentTime = t })
      await presented
      ctx.drawImage(video, 0, 0)
      colors.push([...ctx.getImageData(4, 4, 1, 1).data.slice(0, 3)])
    }
    return { duration: video.duration, width: video.videoWidth, height: video.videoHeight, colors }
  }, { data: bytes.toString("base64"), times })
}

async function play(bytes: Buffer, times: number[]) {
  const { browser: b } = await launchTestBrowser()
  const owner = createSheetRenderer(b)
  try {
    return await playWithOwner(owner, bytes, times)
  } finally {
    await owner.dispose()
    await b.close()
  }
}

const near = (a: number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 24)

test("encodeRecording writes a WebM that plays each frame for its delay and holds the last one", async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  let rec
  try {
    const frames = await Promise.all(COLORS.map(async (c) => ({ image: await frame(c, 161, 91), delay: 300 })))
    frames[2]!.delay = 900
    rec = await encodeRecording(owner, frames, { scale: 1, format: "webm" })
  } finally {
    await owner.dispose()
    await browser.close()
  }
  assert.equal(rec.ext, "webm")
  assert.equal(rec.contentType, "video/webm")
  assert.deepEqual([rec.width, rec.height], [160, 90], "odd sizes round down to even")
  assert.equal(rec.bytes.subarray(0, 4).toString("hex"), "1a45dfa3")
  const played = await play(rec.bytes, [0.1, 0.4, 0.7, 1.4])
  assert.ok(Math.abs(played.duration - 1.5) < 0.05, `duration ${played.duration}`)
  assert.deepEqual([played.width, played.height], [160, 90])
  const expected = [COLORS[0], COLORS[1], COLORS[2], COLORS[2]]
  played.colors.forEach((c, i) => assert.ok(near(c, expected[i]!), `at sample ${i} saw ${c}, expected ${expected[i]}`))
})

test("recordingWriter scales frames and skips frames of another size", async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const writer = await recordingWriter(owner, { scale: 2, format: "webm" })
    await writer.add(await frame(COLORS[0], 200, 100), 100)
    await writer.add(await frame(COLORS[1], 120, 100), 100) // another size: skipped
    await writer.add(await frame(COLORS[2], 200, 100), 100)
    const rec = await writer.finish()
    assert.deepEqual([rec.ext, rec.width, rec.height], ["webm", 100, 50])
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

function readVint(buf: Buffer, at: number, keepMarker = false) {
  const first = buf[at]!
  let w = 1
  while (w <= 8 && !(first & (0x80 >> (w - 1)))) w++
  let v = keepMarker ? first : first & (0xff >> w)
  for (let i = 1; i < w; i++) v = v * 256 + buf[at + i]!
  return { value: v, length: w }
}

function readWebmCuesAndColour(buf: Buffer) {
  const ID = { Segment: 0x18538067, Tracks: 0x1654ae6b, TrackEntry: 0xae, Video: 0xe0, Colour: 0x55b0, Cluster: 0x1f43b675, Timestamp: 0xe7, Cues: 0x1c53bb6b, CuePoint: 0xbb, CueTime: 0xb3, CueTrackPositions: 0xb7, CueClusterPosition: 0xf1 }
  let segmentDataOffset = 0
  let hasColour = false
  const cueTimes: number[] = []
  const cuePositions: number[] = []
  const clusterPositions = new Map<number, number>()
  const uintAt = (at: number, size: number) => { let v = 0; for (let i = 0; i < size; i++) v = v * 256 + buf[at + i]!; return v }
  const walk = (start: number, end: number) => {
    let at = start
    while (at < end) {
      const id = readVint(buf, at, true)
      const size = readVint(buf, at + id.length)
      const body = at + id.length + size.length
      const stop = Math.min(end, body + size.value)
      if (id.value === ID.Segment) { segmentDataOffset = body; walk(body, stop) }
      else if (id.value === ID.Cluster) {
        let p = body
        while (p < stop) {
          const cid = readVint(buf, p, true)
          const cs = readVint(buf, p + cid.length)
          if (cid.value === ID.Timestamp) { clusterPositions.set(uintAt(p + cid.length + cs.length, cs.value), at - segmentDataOffset); break }
          p += cid.length + cs.length + cs.value
        }
      } else if (id.value === ID.Colour) hasColour = true
      else if (id.value === ID.Tracks || id.value === ID.TrackEntry || id.value === ID.Video || id.value === ID.Cues || id.value === ID.CuePoint || id.value === ID.CueTrackPositions) walk(body, stop)
      else if (id.value === ID.CueTime) cueTimes.push(uintAt(body, size.value))
      else if (id.value === ID.CueClusterPosition) cuePositions.push(uintAt(body, size.value))
      at = stop
    }
  }
  walk(0, buf.length)
  return { hasColour, cueTimes, cuesValid: cueTimes.length > 0 && cueTimes.length === cuePositions.length && cueTimes.every((t, i) => clusterPositions.get(t) === cuePositions[i]) }
}

/** High-frequency synthetic pattern so quantizer differences clearly show in encoded bytes. */
async function noisyFrame(shift: number, width: number, height: number) {
  const raw = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3
      const sy = y + shift
      raw[i] = (x * 13 + sy * 17 + ((x ^ sy) & 31) * 5) & 255
      raw[i + 1] = (x * 7 + sy * 29 + ((x * sy) & 15) * 9) & 255
      raw[i + 2] = (x * 19 + sy * 11 + (((x + sy) & 15) * 11)) & 255
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer()
}

test("SNIP_SCROLL_QUANTIZER overrides scroll encoding including explicit 0 without affecting default or explicit writers", { timeout: 60_000 }, async () => {
  const prevScroll = process.env.SNIP_SCROLL_QUANTIZER
  const prevVideo = process.env.SNIP_VIDEO_QUANTIZER
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } })
    await page.setContent(`<style>body{margin:0;height:600px;background:repeating-linear-gradient(45deg,#111 0 4px,#eee 4px 8px)}</style>`)

    // Explicit "0" must be preserved (never treated as falsy/unset) even when SNIP_VIDEO_QUANTIZER is coarser.
    process.env.SNIP_VIDEO_QUANTIZER = "255"
    process.env.SNIP_SCROLL_QUANTIZER = "0"
    const scrollQ0 = (await recordScroll(page, { kind: "record", format: "webm", renderer: owner }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })).recording!
    assert.equal(scrollQ0.ext, "webm")

    process.env.SNIP_SCROLL_QUANTIZER = "64"
    const scrollQ64 = (await recordScroll(page, { kind: "record", format: "webm", renderer: owner }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })).recording!
    process.env.SNIP_SCROLL_QUANTIZER = "255"
    const scrollQ255 = (await recordScroll(page, { kind: "record", format: "webm", renderer: owner }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })).recording!
    assert.ok(scrollQ0.bytes.length > scrollQ64.bytes.length, `expected Q=0 (${scrollQ0.bytes.length} B) > Q=64 (${scrollQ64.bytes.length} B)`)
    assert.ok(scrollQ64.bytes.length > scrollQ255.bytes.length, `expected Q=64 (${scrollQ64.bytes.length} B) > Q=255 (${scrollQ255.bytes.length} B)`)

    // Out-of-range env values must be ignored instead of wrapping modulo 256 (256 -> 0, -1 -> 255).
    process.env.SNIP_VIDEO_QUANTIZER = "255"
    process.env.SNIP_SCROLL_QUANTIZER = "256"
    const scrollInvalid256 = (await recordScroll(page, { kind: "record", format: "webm", renderer: owner }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })).recording!
    assert.equal(scrollInvalid256.bytes.length, scrollQ255.bytes.length, `expected invalid 256 to fall back to SNIP_VIDEO_QUANTIZER=255, not wrap to 0`)

    process.env.SNIP_VIDEO_QUANTIZER = "0"
    process.env.SNIP_SCROLL_QUANTIZER = "-1"
    const scrollInvalidNeg = (await recordScroll(page, { kind: "record", format: "webm", renderer: owner }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })).recording!
    assert.equal(scrollInvalidNeg.bytes.length, scrollQ0.bytes.length, `expected invalid -1 to fall back to SNIP_VIDEO_QUANTIZER=0, not wrap to 255`)

    // Default writer (used by hovers) ignores SNIP_SCROLL_QUANTIZER and still honours SNIP_VIDEO_QUANTIZER.
    const frames = [{ image: await noisyFrame(0, 160, 120), delay: 100 }, { image: await noisyFrame(12, 160, 120), delay: 100 }]
    process.env.SNIP_SCROLL_QUANTIZER = "255"
    process.env.SNIP_VIDEO_QUANTIZER = "0"
    const hoverUsesVideo = await encodeRecording(owner, frames, { format: "webm" })
    process.env.SNIP_SCROLL_QUANTIZER = "0"
    process.env.SNIP_VIDEO_QUANTIZER = "255"
    const hoverUsesVideoCoarse = await encodeRecording(owner, frames, { format: "webm" })
    assert.ok(hoverUsesVideo.bytes.length > hoverUsesVideoCoarse.bytes.length, `default writer should follow SNIP_VIDEO_QUANTIZER (${hoverUsesVideo.bytes.length} vs ${hoverUsesVideoCoarse.bytes.length})`)

    // Explicit quantizer (used by live clips: 40/52) ignores both env vars, including explicit 0, and supports >63.
    process.env.SNIP_SCROLL_QUANTIZER = "255"
    process.env.SNIP_VIDEO_QUANTIZER = "255"
    const explicitQ0 = await encodeRecording(owner, frames, { format: "webm", quantizer: 0 })
    const explicitQ63 = await encodeRecording(owner, frames, { format: "webm", quantizer: 63 })
    const explicitQ64 = await encodeRecording(owner, frames, { format: "webm", quantizer: 64 })
    const explicitQ255 = await encodeRecording(owner, frames, { format: "webm", quantizer: 255 })
    assert.ok(explicitQ0.bytes.length > explicitQ63.bytes.length, `explicit Q=0 (${explicitQ0.bytes.length}) > Q=63 (${explicitQ63.bytes.length})`)
    assert.equal(explicitQ63.bytes.length, explicitQ64.bytes.length, `Chromium rounds Q=63 and Q=64 to the same base_q_idx=64`)
    assert.ok(explicitQ64.bytes.length > explicitQ255.bytes.length, `explicit Q=64 (${explicitQ64.bytes.length}) > Q=255 (${explicitQ255.bytes.length})`)
  } finally {
    if (prevScroll === undefined) delete process.env.SNIP_SCROLL_QUANTIZER
    else process.env.SNIP_SCROLL_QUANTIZER = prevScroll
    if (prevVideo === undefined) delete process.env.SNIP_VIDEO_QUANTIZER
    else process.env.SNIP_VIDEO_QUANTIZER = prevVideo
    await owner.dispose()
    await browser.close()
  }
})

test("multi-keyframe long WebM preserves increasing timestamps, 5 s keyframe intervals, cues, colour, duration and seek", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    // 25 frames x 500 ms = 12.5 s (keyframes requested at 0, 5000, 10000 ms).
    const frameCount = 25
    const delayMs = 500
    const expectedDurationMs = frameCount * delayMs
    const frames = await Promise.all(Array.from({ length: frameCount }, async (_, i) => ({
      image: await frame(COLORS[i % COLORS.length]!, 160, 120),
      delay: delayMs,
    })))
    const rec = await encodeRecording(owner, frames, { format: "webm", quantizer: 72 })
    const dm = demuxWebm(rec.bytes)
    assert.equal(dm.codec, "V_VP9")
    assert.deepEqual([dm.width, dm.height], [160, 120])
    assert.equal(dm.frames.length, frameCount)
    assert.equal(dm.durationMs, expectedDurationMs)
    assert.ok(dm.frames.every((f, i) => i === 0 || f.ms > dm.frames[i - 1]!.ms), "timestamps must strictly increase")
    const keyTimes = dm.frames.filter((f) => f.key).map((f) => f.ms)
    assert.deepEqual(keyTimes, [0, 5000, 10000])
    const structure = readWebmCuesAndColour(rec.bytes)
    assert.equal(structure.hasColour, true, "Colour metadata must be present")
    assert.equal(structure.cuesValid, true, "Cues must point to exact keyframe cluster offsets")
    assert.deepEqual(structure.cueTimes, keyTimes)

    const played = await play(rec.bytes, [0.1, 4.9, 5.1, 9.9, 10.1, 12.3])
    assert.ok(Math.abs(played.duration * 1000 - expectedDurationMs) < 50, `duration ${played.duration}s vs ${expectedDurationMs}ms`)
    const expectedIndices = [0, 9, 10, 19, 20, 24]
    played.colors.forEach((c, i) => {
      const want = COLORS[expectedIndices[i]! % COLORS.length]!
      assert.ok(near(c, want), `seek sample ${i} saw ${c}, expected ${want}`)
    })
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("distinct concurrent clips in one browser keep independent pixels and timestamps, even when owner A closes mid-encode", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const ownerA = createSheetRenderer(browser)
  const ownerB = createSheetRenderer(browser)
  const ownerC = createSheetRenderer(browser)
  try {
    const framesA = [
      { image: await frame([220, 40, 40], 160, 96), delay: 300 },
      { image: await frame([240, 200, 20], 160, 96), delay: 300 },
      { image: await frame([200, 60, 180], 160, 96), delay: 400 },
    ]
    const framesB = [
      { image: await frame([30, 180, 70], 160, 96), delay: 300 },
      { image: await frame([40, 80, 230], 160, 96), delay: 400 },
      { image: await frame([20, 190, 210], 160, 96), delay: 500 },
    ]
    const [recA, recB] = await Promise.all([
      encodeRecording(ownerA, framesA, { format: "webm" }),
      encodeRecording(ownerB, framesB, { format: "webm" }),
    ])
    assert.deepEqual(demuxWebm(recA.bytes).frames.map((f) => f.ms), [0, 300, 600])
    assert.deepEqual(demuxWebm(recB.bytes).frames.map((f) => f.ms), [0, 300, 700])
    const playedA = await playWithOwner(ownerA, recA.bytes, [0.1, 0.45, 0.8])
    const playedB = await playWithOwner(ownerB, recB.bytes, [0.1, 0.5, 0.95])
    assert.ok(Math.abs(playedA.duration - 1.0) < 0.05, `duration A ${playedA.duration}`)
    assert.ok(Math.abs(playedB.duration - 1.2) < 0.05, `duration B ${playedB.duration}`)
    assert.ok(near(playedA.colors[0]!, [220, 40, 40]))
    assert.ok(near(playedA.colors[1]!, [240, 200, 20]))
    assert.ok(near(playedA.colors[2]!, [200, 60, 180]))
    assert.ok(near(playedB.colors[0]!, [30, 180, 70]))
    assert.ok(near(playedB.colors[1]!, [40, 80, 230]))
    assert.ok(near(playedB.colors[2]!, [20, 190, 210]))

    // Start encoding on ownerC and opening on ownerD, dispose both during setup/encode while ownerB decodes its own clip.
    const writerC = await recordingWriter(ownerC, { format: "webm" })
    await writerC.add(framesA[0]!.image, 200)
    const setupEntered = Promise.withResolvers<void>()
    const setupRelease = Promise.withResolvers<void>()
    const delayedBrowser = Object.create(browser, {
      newContext: { value: async (options: Parameters<typeof browser.newContext>[0]) => {
        setupEntered.resolve()
        await setupRelease.promise
        return browser.newContext(options)
      } },
    }) as typeof browser
    const ownerD = createSheetRenderer(delayedBrowser)
    const setupD = ownerD.open().then(() => "opened", (error: unknown) => error)
    await setupEntered.promise
    const decodeB = playWithOwner(ownerB, recB.bytes, [0.1, 0.5, 0.95])
    await Promise.all([ownerC.dispose(), ownerD.dispose()])
    setupRelease.resolve()
    assert.ok((await setupD) instanceof Error, "ownerD disposed during setup must fail")
    await assert.rejects(writerC.add(framesA[1]!.image, 200))
    const decodedB = await decodeB
    assert.ok(near(decodedB.colors[0]!, [30, 180, 70]))
    assert.ok(near(decodedB.colors[1]!, [40, 80, 230]))
    assert.ok(near(decodedB.colors[2]!, [20, 190, 210]))
    await writerC.abort() // idempotent
  } finally {
    await Promise.allSettled([ownerA.dispose(), ownerB.dispose(), ownerC.dispose()])
    assert.equal(browser.contexts().length, 0)
    await browser.close()
  }
})

test("a cancelled or failed probe never poisons WebCodecs support for later owners, and abort() cleans up one-frame writers", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const abort = new AbortController()
  const cancelledOwner = createSheetRenderer(browser, { signal: abort.signal })
  const healthyOwner = createSheetRenderer(browser)
  try {
    abort.abort(new Error("cancelled before probe"))
    await assert.rejects(recordingWriter(cancelledOwner, { format: "webm" }))

    // A transient goto failure on a separate owner must not poison healthyOwner either.
    let failOnce = true
    const flaky = Object.create(browser, {
      newContext: { value: async (options: Parameters<typeof browser.newContext>[0]) => {
        const ctx = await browser.newContext(options)
        if (failOnce) {
          failOnce = false
          const newPage = ctx.newPage.bind(ctx)
          ctx.newPage = async () => {
            const p = await newPage()
            const route = p.route.bind(p)
            p.route = (async (url: string) => route(url, (r) => r.abort("failed"))) as typeof p.route
            return p
          }
        }
        return ctx
      } },
    }) as typeof browser
    const flakyOwner = createSheetRenderer(flaky)
    await assert.rejects(recordingWriter(flakyOwner, { format: "webm" }))
    await flakyOwner.dispose()

    const writer = await recordingWriter(healthyOwner, { format: "webm" })
    assert.equal(writer.format, "webm", "prior cancelled/failed openings must not poison VP9 capability")
    // One-frame path followed by abort() releases the lease so the next recording succeeds on the same owner.
    await writer.add(await frame(COLORS[0], 160, 96), 200)
    await writer.abort()
    await writer.abort() // idempotent
    const next = await encodeRecording(healthyOwner, [
      { image: await frame(COLORS[1], 160, 96), delay: 200 },
      { image: await frame(COLORS[2], 160, 96), delay: 200 },
    ], { format: "webm" })
    assert.equal(next.ext, "webm")
  } finally {
    await Promise.allSettled([cancelledOwner.dispose(), healthyOwner.dispose()])
    assert.equal(browser.contexts().length, 0)
    await browser.close()
  }
})

test("two recordings sharing one owner serialize from start through finish without clobbering encoder state", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const w1 = await recordingWriter(owner, { format: "webm" })
    const w2 = await recordingWriter(owner, { format: "webm" })
    await w1.add(await frame(COLORS[0], 160, 96), 300)
    const w2Add = w2.add(await frame(COLORS[1], 160, 96), 300)
    await w1.add(await frame(COLORS[0], 160, 96), 400)
    const rec1 = await w1.finish()
    await w2Add
    await w2.add(await frame(COLORS[2], 160, 96), 300)
    await w2.add(await frame(COLORS[0], 160, 96), 400)
    const rec2 = await w2.finish()
    assert.deepEqual(demuxWebm(rec1.bytes).frames.map((f) => f.ms), [0, 300])
    assert.deepEqual(demuxWebm(rec2.bytes).frames.map((f) => f.ms), [0, 300, 600])
    const p1 = await playWithOwner(owner, rec1.bytes, [0.1, 0.5])
    const p2 = await playWithOwner(owner, rec2.bytes, [0.1, 0.45, 0.8])
    assert.ok(Math.abs(p1.duration - 0.7) < 0.05 && near(p1.colors[0]!, COLORS[0]) && near(p1.colors[1]!, COLORS[0]))
    assert.ok(Math.abs(p2.duration - 1.0) < 0.05 && near(p2.colors[0]!, COLORS[1]) && near(p2.colors[1]!, COLORS[2]) && near(p2.colors[2]!, COLORS[0]))
  } finally {
    await owner.dispose()
    assert.equal(browser.contexts().length, 0)
    await browser.close()
  }
})

test("a writer aborted or finished while queued in acquire() never encodes or leaks a lease, and simultaneous add() rejects", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const wA = await recordingWriter(owner, { format: "webm" })
    const wB = await recordingWriter(owner, { format: "webm" })
    const wC = await recordingWriter(owner, { format: "webm" })
    const wD = await recordingWriter(owner, { format: "webm" })

    const f0 = await frame(COLORS[0], 160, 96)
    const f1 = await frame(COLORS[1], 160, 96)
    const f2 = await frame(COLORS[2], 160, 96)

    await wA.add(f0, 300)
    // wB queues behind wA while waiting in owner.acquire().
    const bAdd = wB.add(f1, 300)
    await assert.rejects(wB.add(f2, 300), /busy/)
    // wC queues behind wB and calls finish() while still waiting in owner.acquire().
    const cAdd = wC.add(f2, 300)
    await assert.rejects(wC.finish(), /No frames/)
    await assert.rejects(cAdd)
    // Abort wB while still queued behind wA.
    await wB.abort()
    await wB.abort() // idempotent
    await assert.rejects(bAdd, /closed/)
    await assert.rejects(wB.finish(), /closed/)

    // wD queues cleanly and receives ownership as soon as wA finishes.
    const dAdd = wD.add(f2, 300)
    await wA.add(f0, 400)
    const recA = await wA.finish()
    await dAdd
    await wD.add(f1, 400)
    const recD = await wD.finish()

    assert.deepEqual(demuxWebm(recA.bytes).frames.map((f) => f.ms), [0, 300])
    assert.deepEqual(demuxWebm(recD.bytes).frames.map((f) => f.ms), [0, 300])
    const pD = await playWithOwner(owner, recD.bytes, [0.1, 0.5])
    assert.ok(near(pD.colors[0]!, COLORS[2]) && near(pD.colors[1]!, COLORS[1]))
  } finally {
    await owner.dispose()
    assert.equal(browser.contexts().length, 0)
    await browser.close()
  }
})

test("a transient VideoEncoder.isConfigSupported() rejection falls back without poisoning supportByOwner, while settled answers cache", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  let transientProbes = 0
  const transientBrowser = Object.create(browser, {
    newContext: { value: async (options: Parameters<typeof browser.newContext>[0]) => {
      const ctx = await browser.newContext(options)
      const newPage = ctx.newPage.bind(ctx)
      ctx.newPage = async () => {
        const page = await newPage()
        await page.exposeFunction("recordProbeCall", () => ++transientProbes)
        await page.addInitScript(() => {
          const orig = VideoEncoder.isConfigSupported.bind(VideoEncoder)
          VideoEncoder.isConfigSupported = async (cfg) => {
            const call = await (window as unknown as { recordProbeCall(): Promise<number> }).recordProbeCall()
            if (call === 1) throw new Error("transient codec probe failure")
            return orig(cfg)
          }
        })
        return page
      }
      return ctx
    } },
  }) as typeof browser
  const healthyOwner = createSheetRenderer(transientBrowser)

  let unsupportedProbes = 0
  const unsupportedBrowser = Object.create(browser, {
    newContext: { value: async (options: Parameters<typeof browser.newContext>[0]) => {
      const ctx = await browser.newContext(options)
      const newPage = ctx.newPage.bind(ctx)
      ctx.newPage = async () => {
        const page = await newPage()
        await page.exposeFunction("recordUnsupportedProbe", () => ++unsupportedProbes)
        await page.addInitScript(() => {
          VideoEncoder.isConfigSupported = async () => {
            await (window as unknown as { recordUnsupportedProbe(): Promise<number> }).recordUnsupportedProbe()
            return { supported: false }
          }
        })
        return page
      }
      return ctx
    } },
  }) as typeof browser
  const unsupportedOwner = createSheetRenderer(unsupportedBrowser)

  try {
    const first = await recordingWriter(healthyOwner, { format: "webm" })
    assert.equal(first.format, "gif", "transient browser API rejection falls back to GIF")
    assert.equal(transientProbes, 1)
    assert.equal(healthyOwner.disposed, false)

    const second = await recordingWriter(healthyOwner, { format: "webm" })
    assert.equal(second.format, "webm", "transient rejection must not poison supportByOwner")
    assert.equal(transientProbes, 2)
    await second.add(await frame(COLORS[0], 160, 96), 200)
    const rec = await second.finish()
    assert.equal(rec.ext, "webm")

    const third = await recordingWriter(healthyOwner, { format: "webm" })
    assert.equal(third.format, "webm")
    assert.equal(transientProbes, 2, "settled true result is cached on the owner")
    await third.abort()

    const u1 = await recordingWriter(unsupportedOwner, { format: "webm" })
    const u2 = await recordingWriter(unsupportedOwner, { format: "webm" })
    assert.equal(u1.format, "gif")
    assert.equal(u2.format, "gif")
    assert.equal(unsupportedProbes, 1, "settled false result is cached on the owner")
  } finally {
    await Promise.allSettled([healthyOwner.dispose(), unsupportedOwner.dispose()])
    assert.equal(browser.contexts().length, 0)
    await browser.close()
  }
})
