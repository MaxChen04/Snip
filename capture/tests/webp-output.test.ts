import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { encodeTerminalImage, uploadTerminalImage, WEBP_MAX_DIMENSION } from "../src/image-output"
import { classifyUploadKey } from "../src/observer"

async function makePng(width: number, height: number, channels: 3 | 4 = 3, alpha = 1) {
  return sharp({
    create: { width, height, channels, background: channels === 4 ? { r: 220, g: 40, b: 40, alpha } : { r: 24, g: 88, b: 180 } },
  }).png().toBuffer()
}

test("encodeTerminalImage outputs WebP when negotiated and JPEG when disabled", async () => {
  const png = await makePng(640, 360)

  const webp = await encodeTerminalImage(png, { webp: true, kind: "full" })
  assert.equal(webp.ext, "webp")
  assert.equal(webp.contentType, "image/webp")
  assert.equal(webp.width, 640)
  assert.equal(webp.height, 360)
  assert.equal(webp.bytes.toString("latin1", 0, 4), "RIFF")
  assert.equal(webp.bytes.toString("latin1", 8, 12), "WEBP")
  const webpMeta = await sharp(webp.bytes).metadata()
  assert.equal(webpMeta.format, "webp")
  assert.equal(webpMeta.width, 640)
  assert.equal(webpMeta.height, 360)

  const jpg = await encodeTerminalImage(png, { webp: false, kind: "full" })
  assert.equal(jpg.ext, "jpg")
  assert.equal(jpg.contentType, "image/jpeg")
  assert.equal(jpg.width, 640)
  assert.equal(jpg.height, 360)
  assert.equal(jpg.bytes[0], 0xff)
  assert.equal(jpg.bytes[1], 0xd8)

  const calls: { key: string; contentType: string; bytes: Buffer }[] = []
  const key = await uploadTerminalImage(
    { upload: async (k, body, contentType) => { calls.push({ key: k, contentType, bytes: body as Buffer }); return k } },
    "refs/r1/a1/p0/desktop",
    webp,
  )
  assert.equal(key, "refs/r1/a1/p0/desktop.webp")
  assert.deepEqual(calls, [{ key: "refs/r1/a1/p0/desktop.webp", contentType: "image/webp", bytes: webp.bytes }])
})

test("unnegotiated full JPEG preserves exact legacy Buffer reference without re-encoding", async () => {
  const jpgInput = await sharp(await makePng(320, 200)).jpeg({ quality: 80 }).toBuffer()
  const out = await encodeTerminalImage(jpgInput, { webp: false, kind: "full" })
  assert.equal(out.ext, "jpg")
  assert.equal(out.contentType, "image/jpeg")
  assert.equal(out.bytes, jpgInput)
  assert.equal(out.width, 320)
  assert.equal(out.height, 200)

  const thumb = await encodeTerminalImage(jpgInput, { webp: false, kind: "thumb", resize: { width: 160, fit: "outside", withoutEnlargement: true } })
  assert.equal(thumb.ext, "jpg")
  assert.equal(thumb.contentType, "image/jpeg")
  assert.notEqual(thumb.bytes, jpgInput)
  assert.equal(thumb.width, 160)
})

test("encodeTerminalImage enforces <= 16,383 on both axes with JPEG fallback and never resizes", async () => {
  const tooWide = await makePng(WEBP_MAX_DIMENSION + 1, 16)
  const wideOut = await encodeTerminalImage(tooWide, { webp: true, kind: "full" })
  assert.equal(wideOut.ext, "jpg")
  assert.equal(wideOut.contentType, "image/jpeg")
  assert.equal(wideOut.width, WEBP_MAX_DIMENSION + 1)
  assert.equal(wideOut.height, 16)
  const wideMeta = await sharp(wideOut.bytes, { limitInputPixels: false }).metadata()
  assert.equal(wideMeta.format, "jpeg")
  assert.equal(wideMeta.width, WEBP_MAX_DIMENSION + 1)
  assert.equal(wideMeta.height, 16)

  const tooTall = await makePng(16, WEBP_MAX_DIMENSION + 1)
  const tallOut = await encodeTerminalImage(tooTall, { webp: true, kind: "full" })
  assert.equal(tallOut.ext, "jpg")
  assert.equal(tallOut.contentType, "image/jpeg")
  assert.equal(tallOut.width, 16)
  assert.equal(tallOut.height, WEBP_MAX_DIMENSION + 1)
  const tallMeta = await sharp(tallOut.bytes, { limitInputPixels: false }).metadata()
  assert.equal(tallMeta.format, "jpeg")
  assert.equal(tallMeta.width, 16)
  assert.equal(tallMeta.height, WEBP_MAX_DIMENSION + 1)

  const atLimit = await makePng(WEBP_MAX_DIMENSION, 16)
  const okOut = await encodeTerminalImage(atLimit, { webp: true, kind: "full" })
  assert.equal(okOut.ext, "webp")
  assert.equal(okOut.contentType, "image/webp")
  assert.equal(okOut.width, WEBP_MAX_DIMENSION)
  assert.equal(okOut.height, 16)
})

test("encodeTerminalImage thumbnails resize cleanly, flatten RGBA on JPEG fallback, and reject empty input", async () => {
  const png = await makePng(1440, 900)
  const thumb = await encodeTerminalImage(png, { webp: true, kind: "thumb", resize: { width: 960, fit: "outside", withoutEnlargement: true } })
  assert.equal(thumb.ext, "webp")
  assert.equal(thumb.width, 960)
  assert.equal(thumb.height, 600)

  const small = await makePng(200, 120)
  const noGrow = await encodeTerminalImage(small, { webp: true, kind: "thumb", resize: { width: 960, fit: "outside", withoutEnlargement: true } })
  assert.equal(noGrow.width, 200)
  assert.equal(noGrow.height, 120)

  const transparent = await makePng(16, 16, 4, 0)
  const jpgFlat = await encodeTerminalImage(transparent, { webp: false, kind: "full" })
  const rgb = await sharp(jpgFlat.bytes).raw().toBuffer()
  assert.ok(rgb[0]! >= 250 && rgb[1]! >= 250 && rgb[2]! >= 250, `expected white flatten background, got ${[...rgb.subarray(0, 3)]}`)

  await assert.rejects(() => encodeTerminalImage(Buffer.alloc(0), { webp: true, kind: "full" }), /Invalid terminal image buffer/)
})

test("classifyUploadKey attributes Family 1 .webp and legacy .jpg keys accurately", () => {
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop.webp"), "desktop")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop.jpg"), "desktop")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop-thumb.webp"), "desktop_thumb")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop-thumb.jpg"), "desktop_thumb")
  assert.equal(classifyUploadKey("refs/j/a/p0/mobile.webp"), "mobile")
  assert.equal(classifyUploadKey("refs/j/a/p0/mobile.jpg"), "mobile")
  assert.equal(classifyUploadKey("refs/j/a/p0/mobile-thumb.webp"), "mobile_thumb")
  assert.equal(classifyUploadKey("refs/j/a/p0/mobile-thumb.jpg"), "mobile_thumb")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-0.jpg"), "sections")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop-dark.jpg"), "other_scheme")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-f0.jpg"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-sheet.jpg"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/icon.webp"), "icon")
})
