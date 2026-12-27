import { EventEmitter } from "node:events"
import { test } from "node:test"
import assert from "node:assert/strict"
import type { CDPSession } from "playwright"
import sharp from "sharp"
import type { SnipApi } from "../src/api"
import { recordScroll, screencast } from "../src/capture"
import { createGeometryDiagnostics } from "../src/frame-geometry"
import type { ImageFrame, ScrollFrame } from "../src/gif"
import { buildStills, createSheetRenderer, pickStills, sampleIndexes } from "../src/sheet"
import { launchTestBrowser } from "./browser-launcher"

const solidPng = (width: number, height: number, r: number, g = 0, b = 0) =>
  sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).png().toBuffer()

const BAND = 400
const COLORS = [[230, 30, 30], [30, 160, 60], [40, 70, 220], [240, 200, 20], [150, 40, 200], [20, 190, 200], [250, 120, 20], [90, 90, 90], [200, 60, 140], [60, 120, 40]] as const
const frame = (still: boolean): ScrollFrame => ({ delay: 33, ...(still ? { still: { image: Buffer.alloc(0), width: 1440, height: 900 } } : {}) })

test("pickStills samples evenly, and uses the nearest full-size still when stills are sparse", () => {
  assert.deepEqual(pickStills(Array.from({ length: 30 }, () => frame(false))), sampleIndexes(30))
  const planned = new Set(sampleIndexes(30))
  assert.deepEqual(pickStills(Array.from({ length: 30 }, (_, i) => frame(planned.has(i)))), sampleIndexes(30))
  // The page grew while recording: stills were planned for 20 frames, then the last frame got one too.
  const early = new Set([...sampleIndexes(20), 39])
  const picks = pickStills(Array.from({ length: 40 }, (_, i) => frame(early.has(i))))
  assert.equal(picks[0], 0)
  assert.equal(picks.at(-1), 39)
  assert.ok(picks.every((i) => early.has(i)), "only frames that have a still are picked")
  assert.equal(new Set(picks).size, picks.length, "no duplicates")
})

test("screencast keeps the newest frame at a scroll offset, and stops between steps once a page animates", async () => {
  const sent: string[] = []
  const session = Object.assign(new EventEmitter(), { send: async (method: string) => { sent.push(method); return {} } })
  const calls = () => sent.filter((m) => m !== "Page.screencastFrameAck")
  const cast = await screencast(session as unknown as CDPSession, 720, 450, 50)
  const samples = await Promise.all(Array.from({ length: 24 }, (_, i) => solidPng(720, 450, (i * 10) % 256, 40, 80)))
  const paint = (y: number, n: number) => session.emit("Page.screencastFrame", { data: samples[n % samples.length]!.toString("base64"), metadata: { scrollOffsetY: y }, sessionId: n })
  await cast.scrolled()
  paint(0, 1)
  paint(0, 2)
  assert.deepEqual(await cast.frameAt(0), samples[2])
  await cast.scrolled()
  const next = cast.frameAt(40)
  paint(0, 3) // painted before the scroll landed
  paint(40, 4)
  assert.deepEqual(await next, samples[4])
  assert.equal(await cast.frameAt(80), null, "no frame at that offset in time")
  assert.deepEqual(calls(), ["Page.startScreencast"], "a still page keeps one screencast running")
  // An animation paints 12 frames per step: after 5 kept frames the screencast stops between steps.
  for (let step = 0; step < 2; step++) {
    for (let n = 0; n < 12; n++) paint(120, 10 + n)
    await cast.frameAt(120)
  }
  await cast.scrolled()
  await cast.stop()
  assert.deepEqual(calls(), ["Page.startScreencast", "Page.stopScreencast", "Page.startScreencast", "Page.stopScreencast"])
  assert.equal(sent.filter((m) => m === "Page.screencastFrameAck").length, 28, "every frame is acked")
})

test("screencast is given up after 3 misses in a row, and invalid or wrong-sized frames count as misses", async () => {
  const sent: string[] = []
  const session = Object.assign(new EventEmitter(), { send: async (method: string) => { sent.push(method); return {} } })
  const calls = () => sent.filter((m) => m !== "Page.screencastFrameAck")
  const valid = (await solidPng(720, 450, 20, 100, 200)).toString("base64")
  const short = (await solidPng(720, 406, 20, 100, 200)).toString("base64")
  const diag = createGeometryDiagnostics()
  const cast = await screencast(session as unknown as CDPSession, 720, 450, 100, "png", undefined, diag)
  const step = async (y: number, data: string | null = null) => {
    await cast.scrolled()
    if (data !== null) session.emit("Page.screencastFrame", { data, metadata: { scrollOffsetY: y }, sessionId: 1 })
    return (await cast.frameAt(y)) != null
  }
  assert.deepEqual([await step(0), await step(40, "AA=="), await step(80, valid), await step(120, short), await step(160)], [false, false, true, false, false])
  assert.equal(diag.scrollInvalidMisses, 2)
  assert.equal(diag.invalidFrames, 2)
  assert.deepEqual(calls(), ["Page.startScreencast"], "a valid frame resets the count")
  assert.equal(await step(200, short), false)
  assert.equal(diag.scrollInvalidMisses, 3)
  assert.deepEqual(calls(), ["Page.startScreencast", "Page.stopScreencast"], "the third miss in a row stops it")
  const start = performance.now()
  assert.equal(await step(240, valid), false, "after that, frames go straight to the fallback")
  assert.ok(performance.now() - start < 50, "without waiting")
  await cast.stop()
  assert.deepEqual(calls(), ["Page.startScreencast", "Page.stopScreencast"], "and it never restarts")
  assert.equal(sent.filter((m) => m === "Page.screencastFrameAck").length, 5, "even invalid and late frames are acked")
})

test("an expensive scroll takes fewer frames but still visits the bottom and returns to the top", async (t) => {
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.setContent("<style>body{margin:0;height:4600px;background:linear-gradient(red,blue)}</style>")
    let elapsed = 0
    t.mock.method(performance, "now", () => elapsed)
    const { frames, recording } = await recordScroll(page, { kind: "record", format: "webm", renderer: owner }, () => { elapsed += 2000 }, undefined, undefined, { resizeRepair: policy.guardRequired })
    assert.ok(recording)
    assert.ok(frames.length > 5 && frames.length < 30, `got ${frames.length} frames instead of 101`)
    assert.equal(frames.at(-1)?.scrollY, 4000)
    assert.ok(frames.at(-1)?.still)
    const stills = frames.flatMap((f, i) => (f.still ? [i] : []))
    assert.ok(stills.some((i) => i > frames.length / 2 && i < frames.length - 1), `stills keep being sampled after the steps grow, got ${stills} of ${frames.length}`)
    assert.equal(await page.evaluate(() => scrollY), 0)
    // recordScroll releases (resets) the owner rather than terminally disposing it, so later stages can reopen it.
    assert.equal(owner.disposed, false)
    assert.equal(browser.contexts().length, 1, "scroll helper context was released (only the test page context remains)")
    const reopened = await owner.open()
    assert.equal(reopened.isClosed(), false)
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("stills converted together keep each frame's own image, in order", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const solid = ([r, g, b]: readonly number[]) => sharp({ create: { width: 120, height: 80, channels: 3, background: { r: r!, g: g!, b: b! } } }).png().toBuffer()
    const frames: ImageFrame[] = await Promise.all(Array.from({ length: 20 }, async (_, i) => ({ image: await solid(COLORS[i % COLORS.length]!), delay: 33, offsetMs: i * 33, phase: "enter" as const })))
    const uploads = new Map<string, Buffer>()
    const api = { upload: async (key: string, body: Buffer) => { uploads.set(key, body); return key } } as unknown as SnipApi
    const { meta, sheetKey } = await buildStills(owner, api, "t", frames, "measured", null)
    assert.equal(meta.frames.length, sampleIndexes(20).length)
    assert.ok(sheetKey && uploads.get(sheetKey)?.[0] === 0xff, "contact sheet is a JPEG")
    const page = await browser.newPage()
    for (const f of meta.frames) {
      const center = await page.evaluate(async (src) => {
        const img = new Image()
        img.src = src
        await img.decode()
        const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height })
        const g = canvas.getContext("2d")!
        g.drawImage(img, 0, 0)
        return [...g.getImageData(img.width >> 1, img.height >> 1, 1, 1).data].slice(0, 3)
      }, `data:image/jpeg;base64,${uploads.get(f.key)!.toString("base64")}`)
      const expected = COLORS[f.sourceIndex % COLORS.length]!
      assert.ok(center.every((v, c) => Math.abs(v - expected[c]!) < 12), `still for frame ${f.sourceIndex} shows ${center}, expected ${expected}`)
    }
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("scroll recording streams frames into a half-size video and keeps full-size stills where sampled", { timeout: 60_000 }, async () => {
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`<style>body{margin:0}div{height:${BAND}px}</style>${COLORS.map(([r, g, b]) => `<div style="background:rgb(${r},${g},${b})"></div>`).join("")}`)
    const { frames, recording } = await recordScroll(page, { kind: "record", format: "webm", renderer: owner }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })
    const travel = COLORS.length * BAND - 900
    assert.equal(frames.length, Math.ceil(travel / 40) + 1)
    assert.deepEqual(frames.flatMap((f, i) => (f.still ? [i] : [])), sampleIndexes(frames.length))
    assert.ok(frames.every((f) => !("image" in f)), "streamed scroll records never retain live frame bytes")
    assert.deepEqual([frames[0]!.delay, frames.at(-1)!.delay], [700, 1200])
    assert.deepEqual([recording?.ext, recording?.width, recording?.height], ["webm", 720, 450])
    // Each video frame was painted at its own scroll position: the band at scrollY + 20 CSS px (10 video px).
    const starts: number[] = []
    let t = 0
    for (const f of frames) {
      starts.push(t)
      t += f.delay
    }
    const player = await owner.open()
    const pixels = await player.evaluate(`(async ({ data, times }) => {
      const video = document.createElement("video")
      video.muted = true
      video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "video/webm" }))
      await new Promise((resolve) => { video.onloadeddata = resolve })
      const canvas = Object.assign(document.createElement("canvas"), { width: video.videoWidth, height: video.videoHeight })
      const g = canvas.getContext("2d")
      const out = []
      for (const time of times) {
        // "seeked" can fire before the new frame reaches the element, so drawImage would read the old one. Also
        // wait for the frame to be presented (a seek that lands on the frame already shown presents nothing).
        const presented = new Promise((resolve) => { video.requestVideoFrameCallback(resolve); setTimeout(resolve, 500) })
        await new Promise((resolve) => { video.onseeked = resolve; video.currentTime = time })
        await presented
        g.drawImage(video, 0, 0)
        out.push([...g.getImageData(10, 10, 1, 1).data.slice(0, 3)])
      }
      return { duration: video.duration, out }
    })(${JSON.stringify({ data: recording!.bytes.toString("base64"), times: starts.map((s) => (s + 5) / 1000) })})`) as { duration: number; out: number[][] }
    assert.ok(Math.abs(pixels.duration * 1000 - t) < 50, `duration ${pixels.duration}s, expected ${t}ms`)
    for (const [i, f] of frames.entries()) {
      const px = pixels.out[i]!
      const expected = COLORS[Math.floor((f.scrollY! + 20) / BAND)]!
      assert.ok(px.every((v, c) => Math.abs(v - expected[c]!) < 16), `video frame ${i} at y=${f.scrollY} shows ${px}, expected ${expected}`)
    }
    // Each still shows the page at its frame's scroll position: the band at scrollY + 20 CSS px.
    for (const f of frames.filter((f) => f.still)) {
      assert.deepEqual([f.still!.width, f.still!.height], [1440, 900])
      assert.equal(f.still!.image[0], 0xff, "default legacy scroll still is JPEG")
      const px = await page.evaluate(async (src) => {
        const img = new Image()
        img.src = src
        await img.decode()
        const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height })
        const g = canvas.getContext("2d")!
        g.drawImage(img, 0, 0)
        return [...g.getImageData(20, 20, 1, 1).data].slice(0, 3)
      }, `data:image/jpeg;base64,${f.still!.image.toString("base64")}`)
      const expected = COLORS[Math.floor((f.scrollY! + 20) / BAND)]!
      assert.ok(px.every((v, c) => Math.abs(v - expected[c]!) < 12), `still at y=${f.scrollY} shows ${px}, expected ${expected}`)
    }
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("negotiated WebP scroll recording captures lossless PNG stills and emits WebP -fN stills and -sheet", { timeout: 60_000 }, async () => {
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`<style>body{margin:0}div{height:${BAND}px}</style>${COLORS.map(([r, g, b]) => `<div style="background:rgb(${r},${g},${b})"></div>`).join("")}`)
    const { frames, recording } = await recordScroll(page, { kind: "record", format: "webm", renderer: owner, stillFormat: "png" }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })
    assert.ok(recording)
    assert.ok(frames.every((f) => !("image" in f)), "streamed scroll records never retain live frame bytes")
    const sampled = frames.filter((f) => f.still)
    assert.ok(sampled.length >= 2)
    for (const f of sampled) {
      assert.equal(f.still!.image.subarray(0, 4).toString("hex"), "89504e47", "sampled scroll still is lossless PNG working input")
      assert.deepEqual([f.still!.width, f.still!.height], [1440, 900])
    }
    const uploads = new Map<string, { bytes: Buffer; contentType: string }>()
    const api = {
      upload: async (key: string, body: Buffer, contentType: string) => {
        uploads.set(key, { bytes: body, contentType })
        return key
      },
    } as unknown as SnipApi
    const { meta, sheetKey } = await buildStills(owner, api, "s", frames, "synthetic", null, { webp: true })
    assert.ok(sheetKey && sheetKey.endsWith("-sheet.webp"))
    assert.equal(uploads.get(sheetKey)!.contentType, "image/webp")
    const sheetMeta = await sharp(uploads.get(sheetKey)!.bytes).metadata()
    assert.equal(sheetMeta.format, "webp")
    assert.deepEqual([sheetMeta.width, sheetMeta.height], [meta.sheet!.width, meta.sheet!.height])
    assert.equal(meta.frames.length, sampled.length)
    for (const f of meta.frames) {
      assert.match(f.key, /-f\d+\.webp$/)
      const u = uploads.get(f.key)!
      assert.equal(u.contentType, "image/webp")
      const fMeta = await sharp(u.bytes).metadata()
      assert.equal(fMeta.format, "webp")
      assert.deepEqual([fMeta.width, fMeta.height], [1440, 900])
    }

    // Hover ImageFrame[] also encodes directly from PNG to WebP stills and contact sheet.
    const hoverFrames: ImageFrame[] = await Promise.all(
      COLORS.slice(0, 6).map(async (c, i) => ({
        image: await solidPng(120, 80, c[0], c[1], c[2]),
        delay: 33,
        offsetMs: i * 33,
        phase: "enter" as const,
      })),
    )
    const hoverUploads = new Map<string, { bytes: Buffer; contentType: string }>()
    const hoverApi = {
      upload: async (key: string, body: Buffer, contentType: string) => {
        hoverUploads.set(key, { bytes: body, contentType })
        return key
      },
    } as unknown as SnipApi
    const hoverRes = await buildStills(owner, hoverApi, "h", hoverFrames, "measured", null, { webp: true })
    assert.ok(hoverRes.sheetKey?.endsWith("-sheet.webp"))
    assert.equal(hoverUploads.get(hoverRes.sheetKey!)!.contentType, "image/webp")
    assert.equal((await sharp(hoverUploads.get(hoverRes.sheetKey!)!.bytes).metadata()).format, "webp")
    for (const f of hoverRes.meta.frames) {
      assert.match(f.key, /^h-f\d+\.webp$/)
      assert.equal(hoverUploads.get(f.key)!.contentType, "image/webp")
      assert.equal((await sharp(hoverUploads.get(f.key)!.bytes).metadata()).format, "webp")
    }
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("oversize configurable contact sheets (> 16,383 px on either axis) fall back to JPEG without resizing", { timeout: 60_000 }, async () => {
  const { browser } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  const prevWidth = process.env.SHEET_WIDTH
  try {
    // Wide contact sheet: 2 frames x 8,200 px wide = 16,400 px > 16,383 px.
    process.env.SHEET_WIDTH = "17000"
    const widePng = await solidPng(8200, 120, 40, 120, 200)
    const wideUploads = new Map<string, { bytes: Buffer; contentType: string }>()
    const wideApi = {
      upload: async (key: string, body: Buffer, contentType: string) => {
        wideUploads.set(key, { bytes: body, contentType })
        return key
      },
    } as unknown as SnipApi
    const wideFrames: ScrollFrame[] = [
      { delay: 33, scrollY: 0, phase: "scroll", still: { image: widePng, width: 8200, height: 120 } },
      { delay: 33, scrollY: 100, phase: "scroll", still: { image: widePng, width: 8200, height: 120 } },
    ]
    const wideRes = await buildStills(owner, wideApi, "wide", wideFrames, "synthetic", null, { webp: true })
    assert.ok(wideRes.sheetKey?.endsWith("-sheet.jpg"), `expected JPEG fallback for >16,383px wide sheet, got ${wideRes.sheetKey}`)
    assert.equal(wideUploads.get(wideRes.sheetKey!)!.contentType, "image/jpeg")
    const wideMeta = await sharp(wideUploads.get(wideRes.sheetKey!)!.bytes).metadata()
    assert.equal(wideMeta.format, "jpeg")
    assert.equal(wideMeta.width, 16_400)
    assert.equal(wideMeta.height, 142)
    assert.deepEqual([wideRes.meta.sheet!.width, wideRes.meta.sheet!.height], [16_400, 142])
    // Individual 8,200x120 frames stay WebP since each axis is <= 16,383.
    assert.match(wideRes.meta.frames[0]!.key, /\.webp$/)

    // Tall contact sheet: 2 frames x 16,400 px tall -> 1 row of 16,422 px > 16,383 px.
    process.env.SHEET_WIDTH = "1536"
    const tallPng = await solidPng(200, 16_400, 200, 80, 40)
    const tallUploads = new Map<string, { bytes: Buffer; contentType: string }>()
    const tallApi = {
      upload: async (key: string, body: Buffer, contentType: string) => {
        tallUploads.set(key, { bytes: body, contentType })
        return key
      },
    } as unknown as SnipApi
    const tallFrames: ScrollFrame[] = [
      { delay: 33, scrollY: 0, phase: "scroll", still: { image: tallPng, width: 200, height: 16_400 } },
      { delay: 33, scrollY: 100, phase: "scroll", still: { image: tallPng, width: 200, height: 16_400 } },
    ]
    const tallRes = await buildStills(owner, tallApi, "tall", tallFrames, "synthetic", null, { webp: true })
    assert.ok(tallRes.sheetKey?.endsWith("-sheet.jpg"), `expected JPEG fallback for >16,383px tall sheet, got ${tallRes.sheetKey}`)
    assert.equal(tallUploads.get(tallRes.sheetKey!)!.contentType, "image/jpeg")
    const tallMeta = await sharp(tallUploads.get(tallRes.sheetKey!)!.bytes).metadata()
    assert.equal(tallMeta.format, "jpeg")
    assert.equal(tallMeta.width, 400)
    assert.equal(tallMeta.height, 16_422)
    assert.deepEqual([tallRes.meta.sheet!.width, tallRes.meta.sheet!.height], [400, 16_422])
    // Individual 200x16,400 frames also fall back to JPEG without resizing.
    assert.match(tallRes.meta.frames[0]!.key, /\.jpg$/)
    assert.deepEqual([tallRes.meta.frames[0]!.width, tallRes.meta.frames[0]!.height], [200, 16_400])
  } finally {
    if (prevWidth === undefined) delete process.env.SHEET_WIDTH
    else process.env.SHEET_WIDTH = prevWidth
    await owner.dispose()
    await browser.close()
  }
})

test("screencast stop settles pending reads, rejects overlapping reads, and excludes misses from kept count", async () => {
  const session = Object.assign(new EventEmitter(), { send: async () => ({}) })
  const stats = { attempts: 0, received: 0, kept: 0, maxMissStreak: 0, gaveUp: false, perStep: false }
  const valid = (await solidPng(720, 450, 20, 100, 200)).toString("base64")
  const cast = await screencast(session as unknown as CDPSession, 720, 450, 500, "png", stats)

  // Misses increment attempts, never kept.
  await cast.scrolled()
  const timedOut = await cast.frameAt(0)
  assert.equal(timedOut, null)
  assert.deepEqual([stats.attempts, stats.kept, stats.maxMissStreak, stats.gaveUp], [1, 0, 1, false])

  // Overlapping frameAt() rejects explicitly without displacing the active waiter.
  const waiting = cast.frameAt(40)
  await assert.rejects(cast.frameAt(80), /Overlapping/)
  session.emit("Page.screencastFrame", { data: valid, metadata: { scrollOffsetY: 40 }, sessionId: 1 })
  assert.ok(await waiting)
  assert.deepEqual([stats.attempts, stats.kept, stats.maxMissStreak], [2, 1, 1])

  // stop() settles an in-flight frameAt() read to null instead of hanging or counting a miss.
  const pending = cast.frameAt(120)
  await cast.stop()
  assert.equal(await pending, null)
  assert.deepEqual([stats.attempts, stats.kept, stats.maxMissStreak, stats.gaveUp], [3, 1, 1, false])
  assert.equal(await cast.frameAt(160), null, "reads after stop return null immediately")
})

test("visit mode scrolls without opening a renderer context", async () => {
  const { browser } = await launchTestBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.setContent("<div style='height:1200px'></div>")
    const res = await recordScroll(page, { kind: "visit" })
    assert.equal(res.recording, null)
    assert.deepEqual(res.frames, [])
    assert.equal(browser.contexts().length, 1, "visit mode opens no helper context")
  } finally {
    await browser.close()
  }
})
