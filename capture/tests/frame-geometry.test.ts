import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import {
  clipCssRectToShot,
  clipPatchSourceBox,
  cssBandToPixelRows,
  cssRectToPixelBox,
  isWithinWarmup,
  liveClipCssHeight,
  parseImageSize,
  screenshotSize,
  scrollCastSize,
  validateFrameBuffer,
} from "../src/frame-geometry"

const makeJpeg = (width: number, height: number, r = 40, g = 120, b = 200) =>
  sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).jpeg({ quality: 80 }).toBuffer()

const makePng = (width: number, height: number, r = 200, g = 60, b = 80) =>
  sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).png().toBuffer()

test("parseImageSize validates real PNG/JPEG headers and rejects malformed or zero-byte buffers", async () => {
  const jpeg = await makeJpeg(1440, 1113)
  const png = await makePng(720, 450)
  assert.deepEqual(parseImageSize(jpeg), { ok: true, size: { width: 1440, height: 1113 } })
  assert.deepEqual(parseImageSize(png), { ok: true, size: { width: 720, height: 450 } })
  assert.deepEqual(parseImageSize(Buffer.alloc(0)), { ok: false, reason: "invalid-image" })
  assert.deepEqual(parseImageSize(Buffer.from([1])), { ok: false, reason: "invalid-image" })
  assert.deepEqual(parseImageSize(Buffer.from("not-an-image-at-all-1234567890")), { ok: false, reason: "invalid-image" })
  assert.deepEqual(parseImageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])), { ok: false, reason: "invalid-image" })
})

test("validateFrameBuffer rejects 1440x1113 when 1440x1200 is expected and 1440x813 when 1440x900 is expected", async () => {
  const shortTall = await makeJpeg(1440, 1113)
  const fullTall = await makeJpeg(1440, 1200)
  const shortRestore = await makeJpeg(1440, 813)
  const fullRestore = await makeJpeg(1440, 900)
  const narrow = await makeJpeg(1439, 1200)
  const wide = await makeJpeg(1441, 1200)

  assert.deepEqual(validateFrameBuffer(fullTall, { width: 1440, height: 1200 }), { ok: true, size: { width: 1440, height: 1200 } })
  assert.deepEqual(validateFrameBuffer(shortTall, { width: 1440, height: 1200 }), {
    ok: false,
    reason: "size-mismatch",
    actual: { width: 1440, height: 1113 },
  })
  assert.deepEqual(validateFrameBuffer(fullRestore, { width: 1440, height: 900 }), { ok: true, size: { width: 1440, height: 900 } })
  assert.deepEqual(validateFrameBuffer(shortRestore, { width: 1440, height: 900 }), {
    ok: false,
    reason: "size-mismatch",
    actual: { width: 1440, height: 813 },
  })
  assert.equal(validateFrameBuffer(narrow, { width: 1440, height: 1200 }).ok, false)
  assert.equal(validateFrameBuffer(wide, { width: 1440, height: 1200 }).ok, false)

  // Metadata consistency checks: scroll, zoom, offsetTop.
  assert.equal(validateFrameBuffer(fullRestore, { width: 1440, height: 900 }, { expectedScrollY: 100, scrollOffsetY: 100.4, pageScaleFactor: 1, offsetTop: 0 }).ok, true)
  assert.deepEqual(validateFrameBuffer(fullRestore, { width: 1440, height: 900 }, { expectedScrollY: 100, scrollOffsetY: 102 }), {
    ok: false,
    reason: "scroll-mismatch",
    actual: { width: 1440, height: 900 },
  })
  assert.deepEqual(validateFrameBuffer(fullRestore, { width: 1440, height: 900 }, { pageScaleFactor: 1.25 }), {
    ok: false,
    reason: "zoom-mismatch",
    actual: { width: 1440, height: 900 },
  })
  assert.deepEqual(validateFrameBuffer(fullRestore, { width: 1440, height: 900 }, { offsetTop: 12 }), {
    ok: false,
    reason: "offset-mismatch",
    actual: { width: 1440, height: 900 },
  })
})

test("cssRectToPixelBox and cssBandToPixelRows use half-open bounds and reject out-of-range crops", () => {
  assert.deepEqual(cssRectToPixelBox({ x: 0, y: 0, width: 1440, height: 1200 }, 1, { width: 1440, height: 1200 }), {
    left: 0, top: 0, width: 1440, height: 1200,
  })
  assert.equal(cssRectToPixelBox({ x: 0, y: 0, width: 1440, height: 1200 }, 1, { width: 1440, height: 1113 }), null)
  // Bottom section with nonzero top fails on shorter image even with small crop.
  assert.equal(cssRectToPixelBox({ x: 0, y: 800, width: 1440, height: 100 }, 1, { width: 1440, height: 813 }), null)
  assert.deepEqual(cssBandToPixelRows(0, 844, 1.5, { width: 585, height: 1266 }), { top: 0, height: 1266 })
  assert.equal(cssBandToPixelRows(843, 2, 1.5, { width: 585, height: 1266 }), null)
  assert.equal(cssRectToPixelBox({ x: 0, y: 0, width: 100, height: Number.NaN }, 1, { width: 1440, height: 900 }), null)
  assert.equal(cssRectToPixelBox({ x: -1, y: 0, width: 100, height: 100 }, 1, { width: 1440, height: 900 }), null)
  assert.equal(cssRectToPixelBox({ x: 0, y: 0, width: 0, height: 100 }, 1, { width: 1440, height: 900 }), null)
})

test("liveClipCssHeight computes even heights once and enforces the 40px minimum", () => {
  assert.equal(liveClipCssHeight(1199, 1200, 0), 1198)
  assert.equal(liveClipCssHeight(1200, 1200, 0), 1200)
  assert.equal(liveClipCssHeight(1200, 1200, 50), 1150)
  assert.equal(liveClipCssHeight(41, 900, 0), 40)
  assert.equal(liveClipCssHeight(39, 900, 0), null)
  assert.equal(liveClipCssHeight(900, 900, 862), null)
  assert.equal(liveClipCssHeight(900, 900, -1), null)
})

test("clipCssRectToShot and clipPatchSourceBox crop overhangs instead of squashing", () => {
  const clipped = clipCssRectToShot({ x: 0, y: 800, width: 1440, height: 300 }, 1440, 1000)
  assert.deepEqual(clipped, { srcOffsetX: 0, srcOffsetY: 0, dest: { x: 0, y: 800, width: 1440, height: 200 } })
  assert.deepEqual(clipPatchSourceBox({ width: 1440, height: 300 }, { width: 1440, height: 300 }, 0, 0, { width: 1440, height: 200 }), {
    left: 0, top: 0, width: 1440, height: 200,
  })
  // Mobile DPR 1.5 overhang.
  const mob = clipCssRectToShot({ x: 0, y: 900, width: 390, height: 200 }, 390, 1000)
  assert.deepEqual(mob, { srcOffsetX: 0, srcOffsetY: 0, dest: { x: 0, y: 900, width: 390, height: 100 } })
  assert.deepEqual(clipPatchSourceBox({ width: 585, height: 300 }, { width: 390, height: 200 }, 0, 0, { width: 390, height: 100 }), {
    left: 0, top: 0, width: 585, height: 150,
  })
  // Completely outside shot.
  assert.equal(clipCssRectToShot({ x: 0, y: 1000, width: 1440, height: 200 }, 1440, 1000), null)
  // Negative top overhang shifts source origin too.
  assert.deepEqual(clipCssRectToShot({ x: 0, y: -50, width: 1440, height: 200 }, 1440, 1000), {
    srcOffsetX: 0, srcOffsetY: 50, dest: { x: 0, y: 0, width: 1440, height: 150 },
  })
})

test("size helpers and warm-up window match capture contracts", () => {
  assert.deepEqual(scrollCastSize({ width: 1440, height: 900 }), { width: 720, height: 450 })
  assert.deepEqual(screenshotSize({ width: 390, height: 844 }, 1.5), { width: 585, height: 1266 })
  assert.equal(isWithinWarmup(1250, 1000), true)
  assert.equal(isWithinWarmup(1251, 1000), false)
})
