import sharp, { type OutputInfo, type ResizeOptions } from "sharp"
import type { SnipApi } from "./api"

/** Hard WebP dimension limit on both axes (VP8/VP8L/VP8X bitstream cap). */
export const WEBP_MAX_DIMENSION = 16_383
const WEBP_FULL_QUALITY = 78
const WEBP_THUMB_QUALITY = 75
const WEBP_EFFORT = 4
const JPEG_FULL_QUALITY = 80
const JPEG_THUMB_QUALITY = 75
const WHITE_BACKGROUND = { r: 255, g: 255, b: 255 }

type ImageEncoding =
  | { ext: "jpg"; contentType: "image/jpeg" }
  | { ext: "webp"; contentType: "image/webp" }

/** Single terminal image output used to derive object key suffix, upload Content-Type, bytes, and metadata together. */
export type EncodedTerminalImage = ImageEncoding & {
  bytes: Buffer
  width: number
  height: number
}

export type RawTerminalImageInput = {
  data: Buffer
  width: number
  height: number
  channels: 3
}

export type TerminalImageInput = Buffer | RawTerminalImageInput

export type EncodeTerminalImageOptions =
  | { webp: boolean; kind: "full" }
  | { webp: boolean; kind: "thumb"; resize: ResizeOptions }

const isJpegBuffer = (buf: Buffer): boolean => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff

/**
 * Encodes a terminal screenshot, raw RGB8 band slice, or thumbnail for storage.
 *
 * When `webp` is enabled, outputs WebP unless either output axis exceeds 16,383 px or WebP encoding fails, in
 * which case it falls back cleanly to JPEG at the exact same dimensions without resizing. Unnegotiated full
 * JPEG inputs are returned untouched without re-encoding. Never feed returned WebP buffers back into
 * PNG/JPEG-only working-frame consumers (gif.ts, sheet.ts, video.ts, or pixel-source.ts).
 */
export async function encodeTerminalImage(
  input: TerminalImageInput,
  opts: EncodeTerminalImageOptions,
): Promise<EncodedTerminalImage> {
  const webpQuality = opts.kind === "thumb" ? WEBP_THUMB_QUALITY : WEBP_FULL_QUALITY
  const jpegQuality = opts.kind === "thumb" ? JPEG_THUMB_QUALITY : JPEG_FULL_QUALITY
  const resize = opts.kind === "thumb" ? opts.resize : undefined

  let srcW: number
  let srcH: number
  let hasAlpha = false
  let orientation = 1
  if (Buffer.isBuffer(input)) {
    if (input.length === 0) throw new Error("Invalid terminal image buffer")
    const meta = await sharp(input, { limitInputPixels: false }).metadata()
    const rawW = meta.width
    const rawH = meta.height
    if (!rawW || !rawH || !Number.isInteger(rawW) || !Number.isInteger(rawH) || rawW <= 0 || rawH <= 0) {
      throw new Error("Invalid terminal image dimensions")
    }
    orientation = meta.orientation ?? 1
    const rotated = orientation >= 5
    srcW = rotated ? rawH : rawW
    srcH = rotated ? rawW : rawH
    hasAlpha = Boolean(meta.hasAlpha)
    if (!opts.webp && opts.kind === "full" && isJpegBuffer(input)) {
      return { bytes: input, ext: "jpg", contentType: "image/jpeg", width: srcW, height: srcH }
    }
  } else {
    if (!Buffer.isBuffer(input.data) || input.data.length === 0) {
      throw new Error("Invalid terminal image buffer")
    }
    srcW = input.width
    srcH = input.height
    if (
      input.channels !== 3 ||
      !Number.isInteger(srcW) || !Number.isInteger(srcH) || srcW <= 0 || srcH <= 0 ||
      input.data.byteLength !== srcW * srcH * 3
    ) {
      throw new Error("Invalid terminal image dimensions")
    }
  }

  const buildPipeline = (flattenAlpha: boolean) => {
    let pipeline = Buffer.isBuffer(input)
      ? sharp(input, { limitInputPixels: false })
      : sharp(input.data, { raw: { width: srcW, height: srcH, channels: 3 }, limitInputPixels: false })
    if (orientation !== 1) pipeline = pipeline.rotate()
    if (resize) pipeline = pipeline.resize(resize)
    if (flattenAlpha && hasAlpha) pipeline = pipeline.flatten({ background: WHITE_BACKGROUND })
    return pipeline
  }

  const exceedsWebpWithoutResize = !resize && (srcW > WEBP_MAX_DIMENSION || srcH > WEBP_MAX_DIMENSION)
  if (opts.webp && !exceedsWebpWithoutResize) {
    try {
      const { data, info }: { data: Buffer; info: OutputInfo } = await buildPipeline(false)
        .webp({ quality: webpQuality, effort: WEBP_EFFORT })
        .toBuffer({ resolveWithObject: true })
      if (info.width <= WEBP_MAX_DIMENSION && info.height <= WEBP_MAX_DIMENSION) {
        return { bytes: data, ext: "webp", contentType: "image/webp", width: info.width, height: info.height }
      }
    } catch {
      // Fall back to JPEG at original/requested dimensions on WebP size limit or unsupported encode errors.
    }
  }

  const { data, info }: { data: Buffer; info: OutputInfo } = await buildPipeline(true)
    .jpeg({ quality: jpegQuality })
    .toBuffer({ resolveWithObject: true })
  return { bytes: data, ext: "jpg", contentType: "image/jpeg", width: info.width, height: info.height }
}

/**
 * Encodes a section crop and optional smaller `fit: "outside"` thumbnail from the same working image input.
 * Preserves narrow-strip omission (no enlargement, no width reduction) and omits thumbs not smaller than full.
 */
export async function encodeSectionImage(
  input: TerminalImageInput,
  opts: { webp: boolean; thumb?: { width: number; height: number } },
): Promise<{ full: EncodedTerminalImage; thumb: EncodedTerminalImage | null }> {
  const full = await encodeTerminalImage(input, { webp: opts.webp, kind: "full" })
  if (!opts.thumb) return { full, thumb: null }
  if (full.width <= opts.thumb.width || full.height <= opts.thumb.height) return { full, thumb: null }
  const thumb = await encodeTerminalImage(input, {
    webp: opts.webp,
    kind: "thumb",
    resize: { ...opts.thumb, fit: "outside", withoutEnlargement: true },
  })
  return {
    full,
    thumb: thumb.width < full.width && thumb.bytes.length < full.bytes.length ? thumb : null,
  }
}

/** Uploads a terminal image using the exact key suffix, bytes, and Content-Type from one encoder result. */
export async function uploadTerminalImage(
  api: Pick<SnipApi, "upload">,
  baseKeyWithoutExt: string,
  encoded: EncodedTerminalImage,
): Promise<string> {
  return api.upload(`${baseKeyWithoutExt}.${encoded.ext}`, encoded.bytes, encoded.contentType)
}
