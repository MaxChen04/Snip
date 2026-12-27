import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import {
  bandPixelRows,
  createShotDecodeDiagnostics,
  createShotPixelSource,
  RawDecodeLimitError,
  rectPixelBox,
} from "../src/pixel-source"
import { buildPageAssets, type DomAssets } from "../src/assets"

const pixelAt = async (img: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true })
  const i = (y * info.width + x) * info.channels
  return [...data.subarray(i, i + 3)]
}

test("bandPixelRows and rectPixelBox round and clip endpoints without gaps or overlaps", () => {
  assert.deepEqual(bandPixelRows({ y: 0, height: 80 }, 1000), { top: 0, height: 80 })
  assert.deepEqual(bandPixelRows({ y: 999, height: 1 }, 1000), { top: 999, height: 1 })
  assert.deepEqual(bandPixelRows({ y: 999, height: 50 }, 1000), { top: 999, height: 1 })
  assert.deepEqual(bandPixelRows({ y: 1200, height: 50 }, 1000), { top: 999, height: 1 })
  assert.deepEqual(bandPixelRows({ y: -5, height: 20 }, 1000), { top: 0, height: 15 })
  // Adjacent fractional bands share the rounded seam endpoint.
  const b0 = bandPixelRows({ y: 0, height: 100.4 }, 1000)
  const b1 = bandPixelRows({ y: 100.4, height: 100.4 }, 1000)
  assert.equal(b0.top + b0.height, b1.top)
  assert.equal(b1.top + b1.height, Math.round(200.8))

  assert.deepEqual(rectPixelBox([10, 20, 30, 40], 100, 100), { left: 10, top: 20, width: 30, height: 40 })
  assert.deepEqual(rectPixelBox([-5, 10, 20, 20], 100, 100), { left: 0, top: 10, width: 15, height: 20 })
  assert.deepEqual(rectPixelBox([97, 10, 10, 10], 100, 100), null)
  assert.deepEqual(rectPixelBox([0, 0, 3, 20], 100, 100), null)
  assert.deepEqual(rectPixelBox([0.4, 0.4, 10.4, 10.4], 100, 100), { left: 0, top: 0, width: 11, height: 11 })
  assert.deepEqual(rectPixelBox([0, NaN, 20, 20], 100, 100), null)
})

test("pixel source decodes lazily once, shares across asset boxes and bands, and releases cleanly", async () => {
  const w = 1440
  const h = 400
  const raw = Buffer.alloc(w * h * 3)
  // Paint top half red, bottom half blue, and a green box at (100, 200, 120, 80).
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3
      const greenBox = x >= 100 && x < 220 && y >= 200 && y < 280
      raw[i] = greenBox ? 20 : y < 200 ? 220 : 20
      raw[i + 1] = greenBox ? 210 : 30
      raw[i + 2] = greenBox ? 30 : y < 200 ? 30 : 220
    }
  }
  const shot = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer()
  const diag = createShotDecodeDiagnostics()
  const source = createShotPixelSource(shot, { scheme: "base", diagnostics: diag })

  // Unused paths never trigger a decode.
  assert.deepEqual(await source.cropBands([]), [])
  assert.equal(await source.extractBox([0, 0, 2, 20], "png"), null)
  assert.equal(await source.extractBox([0, 500, 40, 40], "png"), null)
  assert.equal(source.stats().decodeCount, 0)
  assert.equal(diag.decodes, 0)

  // Concurrent box + band operations share exactly one decode.
  const [boxPng, fullWidthBox, bands] = await Promise.all([
    source.extractBox([100, 200, 120, 80], "png"),
    source.extractBox([0, 0, w, 100], "webp"),
    source.cropBands([{ y: 0, height: 200 }, { y: 200, height: 200 }]),
  ])
  assert.equal(source.stats().decodeCount, 1)
  assert.equal(diag.decodes, 1)
  assert.equal(diag.maxActiveRawOwners, 1)
  assert.equal(diag.events[0]!.bytes, shot)
  assert.equal(diag.events[0]!.byteLength, w * h * 3)
  assert.equal(diag.events[0]!.channels, 3)

  assert.deepEqual(await sharp(boxPng!).metadata().then((m) => [m.width, m.height]), [120, 80])
  assert.ok((await pixelAt(boxPng!, 60, 40))[1]! > 180, "strided sub-width box reads green region")
  assert.deepEqual(await sharp(fullWidthBox!).metadata().then((m) => [m.width, m.height]), [320, 22])
  assert.equal(bands.length, 2)
  assert.ok((await pixelAt(bands[0]!, 10, 10))[0]! > 180, "band 0 is red")
  assert.ok((await pixelAt(bands[1]!, 10, 10))[2]! > 180, "band 1 is blue")

  // Release is idempotent and prevents further use.
  source.release()
  source.release()
  assert.equal(source.released, true)
  assert.equal(source.stats().releaseCount, 1)
  assert.equal(diag.activeRawOwners, 0)
  await assert.rejects(() => source.cropBands([{ y: 0, height: 10 }]), /released/)
  await assert.rejects(() => source.extractBox([0, 0, 20, 20], "png"), /released/)
})

test("pixel source normalizes opaque RGBA, real transparency, grayscale, and grayscale+alpha to sRGB RGB8", async () => {
  // Opaque RGBA preserves exact RGB bytes.
  const opaque = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 17, g: 123, b: 234, alpha: 1 } } }).png().toBuffer()
  const opaqueSrc = createShotPixelSource(opaque)
  try {
    const box = await opaqueSrc.extractBox([0, 0, 32, 32], "png")
    assert.deepEqual(await pixelAt(box!, 16, 16), [17, 123, 234])
    assert.equal(opaqueSrc.stats().channels, 3)
    assert.equal(opaqueSrc.stats().rawBytes, 32 * 32 * 3)
  } finally {
    opaqueSrc.release()
  }

  // Real transparency flattens onto the requested background instead of blindly dropping alpha.
  const semi = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer()
  const whiteSrc = createShotPixelSource(semi, { background: { r: 255, g: 255, b: 255 } })
  const blackSrc = createShotPixelSource(semi, { background: { r: 0, g: 0, b: 0 } })
  try {
    const whiteBox = await whiteSrc.extractBox([0, 0, 32, 32], "png")
    const blackBox = await blackSrc.extractBox([0, 0, 32, 32], "png")
    assert.deepEqual(await pixelAt(whiteBox!, 16, 16), [255, 127, 127])
    assert.deepEqual(await pixelAt(blackBox!, 16, 16), [128, 0, 0])
  } finally {
    whiteSrc.release()
    blackSrc.release()
  }

  // Grayscale (1ch) and grayscale+alpha (2ch) normalize to 3-channel sRGB RGB8.
  const gray = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 90, g: 90, b: 90 } } }).toColourspace("b-w").png().toBuffer()
  const grayA = await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 100, g: 100, b: 100, alpha: 0.5 } } }).toColourspace("b-w").png().toBuffer()
  const graySrc = createShotPixelSource(gray)
  const grayASrc = createShotPixelSource(grayA, { background: { r: 255, g: 255, b: 255 } })
  try {
    assert.deepEqual(await pixelAt((await graySrc.extractBox([0, 0, 16, 16], "png"))!, 8, 8), [90, 90, 90])
    assert.equal(graySrc.stats().channels, 3)
    assert.deepEqual(await pixelAt((await grayASrc.extractBox([0, 0, 16, 16], "png"))!, 8, 8), [177, 177, 177])
    assert.equal(grayASrc.stats().channels, 3)
  } finally {
    graySrc.release()
    grayASrc.release()
  }
})

test("pixel source validates inputs and uses fallbackCropBands once for raw-limit refusals", async () => {
  const emptySrc = createShotPixelSource(Buffer.alloc(0))
  await assert.rejects(() => emptySrc.cropBands([{ y: 0, height: 10 }]), /Invalid screenshot/)
  emptySrc.release()

  const valid = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#369" } }).jpeg().toBuffer()
  let fallbackCalls = 0
  const diag = createShotDecodeDiagnostics()
  const capped = createShotPixelSource(valid, {
    scheme: "base",
    maxRawBytes: 1024,
    diagnostics: diag,
    fallbackCropBands: async (_bytes, bands) => {
      fallbackCalls++
      return bands.map(() => valid)
    },
  })
  const out = await capped.cropBands([{ y: 0, height: 32 }, { y: 32, height: 32 }])
  assert.equal(out.length, 2)
  assert.equal(fallbackCalls, 1, "low-memory fallback runs once for all bands, never per crop")
  assert.equal(capped.stats().decodeCount, 0)
  assert.equal(capped.stats().fallbackCount, 1)
  assert.equal(diag.fallbacks, 1)
  capped.release()

  const noFallback = createShotPixelSource(valid, { forceFallback: true })
  await assert.rejects(() => noFallback.cropBands([{ y: 0, height: 32 }]), RawDecodeLimitError)
  noFallback.release()

  let pixelLimitFallbacks = 0
  const pixelCapped = createShotPixelSource(valid, {
    maxPixels: 1024,
    fallbackCropBands: async (_bytes, bands) => {
      pixelLimitFallbacks++
      return bands.map(() => valid)
    },
  })
  const pixelCappedOut = await pixelCapped.cropBands([{ y: 0, height: 32 }, { y: 32, height: 32 }])
  assert.equal(pixelCappedOut.length, 2)
  assert.equal(pixelLimitFallbacks, 1, "maxPixels refusal routes through fallbackCropBands once")
  pixelCapped.release()

  // Corrupt bytes must not trigger low-memory fallback.
  let corruptFallback = 0
  const corrupt = createShotPixelSource(Buffer.from("not an image"), {
    fallbackCropBands: async () => {
      corruptFallback++
      return []
    },
  })
  await assert.rejects(() => corrupt.cropBands([{ y: 0, height: 10 }]))
  assert.equal(corruptFallback, 0)
  corrupt.release()
})

test("asset-preview boxes share one decode at both 1440 and 1920 widths", async () => {
  for (const width of [1440, 1920] as const) {
    const height = 800
    const raw = Buffer.alloc(width * height * 3, 240)
    // Paint a bright magenta block near the right edge so strided extraction must hit exact offsets.
    for (let y = 300; y < 500; y++) {
      for (let x = width - 220; x < width - 20; x++) {
        const i = (y * width + x) * 3
        raw[i] = 220
        raw[i + 1] = 20
        raw[i + 2] = 180
      }
    }
    const shotBuf = await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 92 }).toBuffer()
    const jxl = Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.alloc(2048, 7)])
    const log = new Map([["https://cdn.test/right.jxl", { url: "https://cdn.test/right.jxl", status: 200, type: "image/jxl", video: false, body: jxl }]])
    const dom: DomAssets = {
      items: [
        { kind: "img", url: "https://cdn.test/right.jxl", natural: [200, 200], rect: [width - 220, 300, 200, 200], visible: true, section: 0, alt: null, chrome: 0, home: 0, words: "" },
        { kind: "drawn", url: null, rect: [width - 180, 340, 80, 80], visible: true, section: 0, alt: null, chrome: 0, home: 0, words: "" },
      ],
      links: [],
      viewport: [width, 900],
      scanned: 2,
      shadowRoots: 0,
    }
    const diag = createShotDecodeDiagnostics()
    const source = createShotPixelSource(shotBuf, { scheme: "base", diagnostics: diag })
    const assets = await buildPageAssets({ log }, { dom, blobs: new Map() }, source)
    const crops = await source.cropBands([{ y: 0, height: 300 }, { y: 300, height: 500 }])
    assert.equal(source.released, false, "buildPageAssets does not release caller-owned pixel source")
    assert.equal(diag.decodes, 1, `width ${width}: shared one decode across assets and section bands`)
    assert.equal(crops.length, 2)
    assert.equal(assets.length, 2)
    const jxlAsset = assets.find((a) => a.mime === "image/jxl")!
    const px = await pixelAt(jxlAsset.thumb!.bytes, 100, 100)
    assert.ok(px[0]! > 180 && px[1]! < 70 && px[2]! > 140, `width ${width}: got ${px}`)
    source.release()
    assert.equal(diag.activeRawOwners, 0)
  }
})

test("SM-17: release() during in-flight encode keeps activeRawOwners accurate until operation exits", async () => {
  const w = 800
  const h = 400
  const shot = await sharp({ create: { width: w, height: h, channels: 3, background: { r: 20, g: 120, b: 220 } } }).png().toBuffer()
  const diag = createShotDecodeDiagnostics()
  const source = createShotPixelSource(shot, { scheme: "base", diagnostics: diag })

  let releaseInEncode!: () => void
  const enteredEncode = new Promise<void>((resolve) => { releaseInEncode = resolve })
  let continueEncode!: () => void
  const gate = new Promise<void>((resolve) => { continueEncode = resolve })

  const op = source.encodeBands(
    [{ y: 0, height: 200 }, { y: 200, height: 200 }],
    async (slice, index) => {
      if (index === 0) {
        releaseInEncode()
        await gate
      }
      return sharp(slice.data, { raw: { width: slice.width, height: slice.height, channels: 3 } }).webp({ quality: 75 }).toBuffer()
    },
  )

  await enteredEncode
  assert.equal(diag.activeRawOwners, 1)
  // Calling release() while encode holds the raw subarray defers teardown until the op exits.
  source.release()
  source.release()
  assert.equal(source.released, true, "released is immediately true so no new ops are accepted")
  assert.equal(diag.activeRawOwners, 1, "activeRawOwners stays 1 while native encode holds subarray")
  assert.equal(diag.releases, 0, "final release waits for exclusive op exit")
  await assert.rejects(() => source.cropBands([{ y: 0, height: 50 }]), /released/)

  continueEncode()
  const results = await op
  assert.equal(results.length, 2)
  assert.equal(diag.activeRawOwners, 0, "activeRawOwners drops to 0 once op finishes")
  assert.equal(diag.releases, 1)
  assert.equal(source.stats().releaseCount, 1)
  assert.deepEqual(diag.releaseOrder, ["decode:base", "release:base"])
})

test("SM-17: release() during async decode rejects with final release fence and never leaks activeRawOwners", async () => {
  const shot = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 200, g: 50, b: 50 } } }).png().toBuffer()
  const diag = createShotDecodeDiagnostics()
  const source = createShotPixelSource(shot, { scheme: "base", diagnostics: diag })

  const op = source.cropBands([{ y: 0, height: 240 }])
  source.release()
  await assert.rejects(() => op, /released during decode|has been released/)
  assert.equal(source.released, true)
  assert.equal(diag.decodes, 0)
  assert.equal(diag.activeRawOwners, 0)
  assert.equal(diag.releases, 1)
  assert.equal(source.stats().releaseCount, 1)
})
