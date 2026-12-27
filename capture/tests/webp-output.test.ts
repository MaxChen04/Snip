import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { encodeSectionImage, encodeTerminalImage, uploadTerminalImage, WEBP_MAX_DIMENSION } from "../src/image-output"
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
  assert.equal(classifyUploadKey("refs/j/a/p0/section-0.webp"), "sections")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-0-thumb.jpg"), "section_thumbs")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-0-thumb.webp"), "section_thumbs")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop-dark.jpg"), "other_scheme")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop-dark.webp"), "other_scheme")
  assert.equal(classifyUploadKey("refs/j/a/p0/desktop-light-thumb.webp"), "other_scheme")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-2-dark.jpg"), "other_scheme")
  assert.equal(classifyUploadKey("refs/j/a/p0/section-2-dark.webp"), "other_scheme")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-f0.jpg"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-f0.webp"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-sheet.jpg"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-sheet.webp"), "scroll_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/hover-0-f0.jpg"), "hover_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/hover-0-f0.webp"), "hover_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/hover-0-sheet.jpg"), "hover_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/hover-0-sheet.webp"), "hover_stills")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-keys.jpg"), "other")
  assert.equal(classifyUploadKey("refs/j/a/p0/scroll-keys.webp"), "other")
  assert.equal(classifyUploadKey("refs/j/a/icon.webp"), "icon")
})

test("encodeSectionImage encodes raw RGB8 directly, enforces narrow-strip omission, and falls back to JPEG past 16,383 px", async () => {
  const thumbRule = { width: 640, height: 160 }
  const mkRaw = (width: number, height: number, seed = 40) => {
    const data = Buffer.allocUnsafe(width * height * 3)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3
        data[i] = (x * 7 + y * 3 + seed) & 255
        data[i + 1] = (x * 5 + y * 11 + seed) & 255
        data[i + 2] = (x * 13 + y * 2 + seed) & 255
      }
    }
    return { data, width, height, channels: 3 as const }
  }

  // Tall 1440x700 section: full is WebP 1440x700, thumb is smaller WebP 640x311.
  const tall = await encodeSectionImage(mkRaw(1440, 700), { webp: true, thumb: thumbRule })
  assert.equal(tall.full.ext, "webp")
  assert.equal(tall.full.contentType, "image/webp")
  assert.deepEqual([tall.full.width, tall.full.height], [1440, 700])
  assert.ok(tall.thumb)
  assert.equal(tall.thumb.ext, "webp")
  assert.equal(tall.thumb.contentType, "image/webp")
  assert.deepEqual([tall.thumb.width, tall.thumb.height], [640, Math.round((640 * 700) / 1440)])
  assert.ok(tall.thumb.bytes.length < tall.full.bytes.length)

  // Unnegotiated legacy JPEG mode emits JPEG full + JPEG thumb.
  const legacy = await encodeSectionImage(mkRaw(1440, 700), { webp: false, thumb: thumbRule })
  assert.equal(legacy.full.ext, "jpg")
  assert.equal(legacy.full.contentType, "image/jpeg")
  assert.ok(legacy.thumb)
  assert.equal(legacy.thumb.ext, "jpg")
  assert.equal(legacy.thumb.contentType, "image/jpeg")
  assert.deepEqual([legacy.thumb.width, legacy.thumb.height], [640, Math.round((640 * 700) / 1440)])

  // Narrow strips (height <= 160) and narrow sections (width <= 640) omit thumbs cleanly.
  for (const [w, h] of [[1440, 80], [1440, 160], [640, 700], [390, 700]] as const) {
    const res = await encodeSectionImage(mkRaw(w, h), { webp: true, thumb: thumbRule })
    assert.equal(res.full.ext, "webp")
    assert.deepEqual([res.full.width, res.full.height], [w, h])
    assert.equal(res.thumb, null, `${w}x${h} should omit thumb`)
  }

  // Height just above 160 uses fit:"outside" without shrinking height below 160.
  const justOver = await encodeSectionImage(mkRaw(1440, 161), { webp: true, thumb: thumbRule })
  if (justOver.thumb) {
    assert.ok(justOver.thumb.width < 1440)
    assert.ok(justOver.thumb.height >= 160)
    assert.ok(justOver.thumb.bytes.length < justOver.full.bytes.length)
  }

  // Oversize raw input (> 16,383 on either axis) falls back to JPEG without resizing while valid thumb stays WebP.
  const oversize = { data: Buffer.alloc(16 * (WEBP_MAX_DIMENSION + 1) * 3, 180), width: 16, height: WEBP_MAX_DIMENSION + 1, channels: 3 as const }
  const overFull = await encodeSectionImage(oversize, { webp: true })
  assert.equal(overFull.full.ext, "jpg")
  assert.equal(overFull.full.contentType, "image/jpeg")
  assert.deepEqual([overFull.full.width, overFull.full.height], [16, WEBP_MAX_DIMENSION + 1])
  assert.equal(overFull.thumb, null)

  // Oversize width with height > 160: full falls back to JPEG at exact width, thumb fits inside 16,383 as WebP.
  const overWide = { data: Buffer.alloc((WEBP_MAX_DIMENSION + 1) * 200 * 3, 160), width: WEBP_MAX_DIMENSION + 1, height: 200, channels: 3 as const }
  const overWideRes = await encodeSectionImage(overWide, { webp: true, thumb: thumbRule })
  assert.equal(overWideRes.full.ext, "jpg")
  assert.equal(overWideRes.full.width, WEBP_MAX_DIMENSION + 1)
  assert.equal(overWideRes.full.height, 200)
  assert.ok(overWideRes.thumb)
  assert.equal(overWideRes.thumb.ext, "webp")
  assert.ok(overWideRes.thumb.width < overWideRes.full.width && overWideRes.thumb.height >= 160)

  await assert.rejects(
    () => encodeTerminalImage({ data: Buffer.alloc(10), width: 10, height: 10, channels: 3 }, { webp: true, kind: "full" }),
    /Invalid terminal image dimensions/,
  )
})
