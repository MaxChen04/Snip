import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright"
import sharp from "sharp"
import type { PendingKeyFrames } from "../src/api"
import { recordScroll } from "../src/capture"
import { keyFramesFor, keyFramesWorker, UnreadableRecordingError } from "../src/keyframes-agent"
import { createSheetRenderer } from "../src/sheet"
import { encodeRecording } from "../src/video"
import { muxWebm } from "../src/webm"

/** A 160×96 button-like hover: a dark bar slides across the top while hovered, and goes again on leave. */
async function hoverFrames() {
  const bar = [0, 0, 60, 160, 160, 160, 80, 0]
  const delays = [120, 30, 30, 30, 30, 360, 30, 300]
  return Promise.all(bar.map(async (w, i) => {
    const base = sharp({ create: { width: 160, height: 96, channels: 3, background: { r: 245, g: 245, b: 245 } } })
    const label = await sharp({ create: { width: 100, height: 20, channels: 3, background: { r: 30, g: 30, b: 30 } } }).png().toBuffer()
    const layers = [{ input: label, left: 30, top: 50 }]
    if (w) layers.push({ input: await sharp({ create: { width: w, height: 16, channels: 3, background: { r: 20, g: 20, b: 120 } } }).png().toBuffer(), left: 0, top: 0 })
    return { png: await base.composite(layers).png().toBuffer(), delay: delays[i]! }
  }))
}

const item = (over: Partial<PendingKeyFrames> = {}): PendingKeyFrames => ({
  id: "a1", kind: "hover", recordingKey: "refs/r/1/p0/hover-0.webm", width: 160, height: 96, motion: [],
  frames: [
    { key: "k", width: 160, height: 96, sourceIndex: 0, playbackMs: 0, captureOffsetMs: 0, scrollY: null, phase: "rest" },
    { key: "k", width: 160, height: 96, sourceIndex: 2, playbackMs: 150, captureOffsetMs: 150, scrollY: null, phase: "enter" },
    { key: "k", width: 160, height: 96, sourceIndex: 5, playbackMs: 240, captureOffsetMs: 240, scrollY: null, phase: "hold" },
    { key: "k", width: 160, height: 96, sourceIndex: 7, playbackMs: 630, captureOffsetMs: 630, scrollY: null, phase: "leave" },
  ],
  ...over,
})

for (const format of ["webm", "gif"] as const) {
  test(`key frames are read from a ${format} recording: frames, the region that changed and an outlined sheet`, async () => {
    const browser = await chromium.launch()
    const owner = createSheetRenderer(browser)
    try {
      const recording = await encodeRecording(owner, await hoverFrames(), { format })
      assert.equal(recording.ext, format)
      const { keyFrames, sheet } = await keyFramesFor(owner, item(), recording.bytes)
      assert.equal(keyFrames.unavailable, undefined)
      assert.equal(keyFrames.probe.frames, 8)
      assert.equal(keyFrames.probe.width, 160)
      const region = keyFrames.hover!.regions[0]!
      assert.equal(region.change, "darker")
      assert.ok(region.box[1] <= 2 && region.box[3] <= 24 && region.box[2] >= 140, `the bar at the top: ${region.box}`)
      assert.equal(keyFrames.hover!.returnsToRest, true)
      assert.deepEqual(keyFrames.frames.map((f) => f.role).slice(0, 1), ["rest"])
      assert.ok(sheet && sheet[0] === 0xff && sheet[1] === 0xd8, "a JPEG sheet")
      const size = await sharp(sheet).metadata()
      assert.equal(size.width, keyFrames.sheet!.width)
      assert.equal(keyFrames.sheet!.width, 160 * keyFrames.sheet!.columns, "hovers are tiled at their own size, never enlarged")
    } finally {
      await owner.dispose()
      await browser.close()
    }
  })
}

test("the idle worker saves key frames for what is pending, an unreadable recording as unavailable, and skips what is gone", async () => {
  const browser = await chromium.launch()
  const owner = createSheetRenderer(browser)
  const saved: { id: string; keyFrames: { unavailable?: string; frames: unknown[] }; sheet: Buffer | null }[] = []
  try {
    const recording = await encodeRecording(owner, await hoverFrames(), { format: "webm" })
    await owner.dispose()
    const pending = [item({ id: "good" }), item({ id: "broken" }), item({ id: "gone" })]
    const api = {
      keyFramesPending: async () => ({ items: pending.filter((p) => !saved.some((s) => s.id === p.id)), nextCursor: null }),
      recording: async (id: string) => (id === "good" ? recording.bytes : id === "broken" ? Buffer.from("not a video") : null),
      saveKeyFrames: async (id: string, body: { keyFrames: { unavailable?: string; frames: unknown[] }; sheet: Buffer | null }) => {
        if (id === "gone") return false // deleted while it was being worked on
        saved.push({ id, ...body })
        return true
      },
    }
    const worker = keyFramesWorker(api as never, () => {})
    for (let round = 0; round < 3; round++) assert.equal(await worker.run(async () => browser, new AbortController().signal), true, "one recording a round")
    assert.deepEqual(saved.map((s) => s.id), ["good", "broken"])
    assert.ok(saved[0]!.keyFrames.frames.length && saved[0]!.sheet)
    assert.match(saved[1]!.keyFrames.unavailable!, /couldn't be worked out/)
    assert.equal(browser.contexts().length, 0, "each idle analysis disposes its own renderer owner")
    assert.equal(await worker.run(async () => browser, new AbortController().signal), false, "nothing new: it waits before asking again")
    const stopped = new AbortController()
    stopped.abort()
    worker.nudge()
    saved.length = 0
    assert.equal(await worker.run(async () => browser, stopped.signal), false, "a stop ends the batch before the next recording")
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("a recording whose frames the browser can't decode is unreadable, so it is stored as unavailable rather than retried", async () => {
  const browser = await chromium.launch()
  const owner = createSheetRenderer(browser)
  try {
    const junk = muxWebm({ width: 64, height: 48, frames: [0, 33_000, 66_000].map((timestamp, i) => ({ data: Buffer.from([i, 1, 2, 3]), timestamp, key: i === 0 })), durationMs: 100 })
    await assert.rejects(keyFramesFor(owner, item(), junk), UnreadableRecordingError)
    const saved: { id: string; unavailable?: string }[] = []
    const worker = keyFramesWorker({
      keyFramesPending: async () => ({ items: saved.length ? [] : [item({ id: "junk" })], nextCursor: null }),
      recording: async () => junk,
      saveKeyFrames: async (id, body) => { saved.push({ id, unavailable: body.keyFrames.unavailable }); return true },
    }, () => {})
    assert.equal(await worker.run(async () => browser, new AbortController().signal), true)
    assert.equal(saved[0]?.id, "junk")
    assert.match(saved[0]?.unavailable ?? "", /couldn't be worked out/)
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("scroll owner can reopen after release while idle keyframe analysis runs on its own independent owner", { timeout: 60_000 }, async () => {
  const browser = await chromium.launch()
  const scrollOwner = createSheetRenderer(browser)
  try {
    const hover = await encodeRecording(scrollOwner, await hoverFrames(), { format: "webm" })
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.setContent("<style>body{margin:0;height:1800px;background:linear-gradient(red,blue)}</style>")
    const scrolled = await recordScroll(page, true, "webm", undefined, undefined, undefined, { renderer: scrollOwner })
    assert.ok(scrolled.recording)
    assert.equal(scrollOwner.disposed, false, "scroll released without disposing")
    const saved: string[] = []
    const worker = keyFramesWorker({
      keyFramesPending: async () => ({ items: saved.length ? [] : [item({ id: "idle" })], nextCursor: null }),
      recording: async () => hover.bytes,
      saveKeyFrames: async (id) => { saved.push(id); return true },
    }, () => {})
    const [reopened, ran] = await Promise.all([
      scrollOwner.open(),
      worker.run(async () => browser, new AbortController().signal),
    ])
    assert.equal(reopened.isClosed(), false, "idle analysis must not close or disrupt the reopened scroll owner")
    assert.equal(ran, true)
    assert.deepEqual(saved, ["idle"])
    await page.close()
  } finally {
    await scrollOwner.dispose()
    assert.equal(browser.contexts().length, 0)
    await browser.close()
  }
})
