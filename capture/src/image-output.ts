import sharp, { type OutputInfo, type ResizeOptions } from "sharp"
import type { SnipApi } from "./api"

/** Hard WebP dimension limit on both axes (VP8/VP8L/VP8X bitstream cap). */
export const WEBP_MAX_DIMENSION = 16_383
export const WEBP_FULL_QUALITY = 78
export const WEBP_THUMB_QUALITY = 75
export const WEBP_EFFORT = 4
export const JPEG_FULL_QUALITY = 80
export const JPEG_THUMB_QUALITY = 75
const WHITE_BACKGROUND = { r: 255, g: 255, b: 255 }

/** Single terminal image output used to derive object key suffix, upload Content-Type, bytes, and metadata together. */
export interface EncodedTerminalImage {
  bytes: Buffer
  ext: "webp" | "jpg"
  contentType: "image/webp" | "image/jpeg"
  width: number
  height: number
}

export interface EncodeTerminalImageOptions {
  /** Whether the serving Worker advertised `"webp"` in `job.features`. */
  webp: boolean
  /** Output role controlling default WebP and JPEG quality levels. */
  kind?: "full" | "thumb"
  /** Optional explicit quality override (1-100). */
  quality?: number
  /** Optional WebP encoding effort override (0-6). Defaults to WEBP_EFFORT. */
  effort?: number
  /** Optional thumbnail resize applied before terminal encoding. Never used to shrink oversize WebP inputs. */
  resize?: ResizeOptions
  /** Return an already-encoded JPEG Buffer untouched when `!webp` and no resize is requested. */
  passthroughJpeg?: boolean
}

export const isPngBuffer = (buf: Buffer): boolean =>
  buf.length >= 8 &&
  buf[0] === 0x89 &&
  buf[1] === 0x50 &&
  buf[2] === 0x4e &&
  buf[3] === 0x47 &&
  buf[4] === 0x0d &&
  buf[5] === 0x0a &&
  buf[6] === 0x1a &&
  buf[7] === 0x0a

const isJpegBuffer = (buf: Buffer): boolean => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff

/**
 * Encodes a terminal screenshot or thumbnail for storage.
 *
 * When `webp` is enabled, outputs WebP unless either output axis exceeds 16,383 px or WebP encoding fails, in
 * which case it falls back cleanly to JPEG at the exact same dimensions without resizing. Never feed returned
 * WebP buffers back into PNG/JPEG-only working-frame consumers (gif.ts, sheet.ts, video.ts, or pixel-source.ts).
 */
export async function encodeTerminalImage(
  input: Buffer,
  opts: EncodeTerminalImageOptions,
): Promise<EncodedTerminalImage> {
  if (!Buffer.isBuffer(input) || input.length === 0) {
    throw new Error("Invalid terminal image buffer")
  }
  const kind = opts.kind ?? "full"
  const webpQuality = opts.quality ?? (kind === "thumb" ? WEBP_THUMB_QUALITY : WEBP_FULL_QUALITY)
  const jpegQuality = opts.quality ?? (kind === "thumb" ? JPEG_THUMB_QUALITY : JPEG_FULL_QUALITY)
  const effort = opts.effort ?? WEBP_EFFORT

  const meta = await sharp(input, { limitInputPixels: false }).metadata()
  const rawW = meta.width
  const rawH = meta.height
  if (!rawW || !rawH || !Number.isInteger(rawW) || !Number.isInteger(rawH) || rawW <= 0 || rawH <= 0) {
    throw new Error("Invalid terminal image dimensions")
  }
  const rotated = (meta.orientation ?? 1) >= 5
  const srcW = rotated ? rawH : rawW
  const srcH = rotated ? rawW : rawH

  if (!opts.webp && !opts.resize && opts.passthroughJpeg && isJpegBuffer(input)) {
    return { bytes: input, ext: "jpg", contentType: "image/jpeg", width: srcW, height: srcH }
  }

  const buildPipeline = (flattenAlpha: boolean) => {
    let pipeline = sharp(input, { limitInputPixels: false })
    if (meta.orientation && meta.orientation !== 1) pipeline = pipeline.rotate()
    if (opts.resize) pipeline = pipeline.resize(opts.resize)
    if (flattenAlpha && meta.hasAlpha) pipeline = pipeline.flatten({ background: WHITE_BACKGROUND })
    return pipeline
  }

  const exceedsWebpWithoutResize = !opts.resize && (srcW > WEBP_MAX_DIMENSION || srcH > WEBP_MAX_DIMENSION)
  if (opts.webp && !exceedsWebpWithoutResize) {
    try {
      const { data, info }: { data: Buffer; info: OutputInfo } = await buildPipeline(false)
        .webp({ quality: webpQuality, effort })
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

/** Uploads a terminal image using the exact key suffix, bytes, and Content-Type from one encoder result. */
export async function uploadTerminalImage(
  api: Pick<SnipApi, "upload">,
  baseKeyWithoutExt: string,
  encoded: EncodedTerminalImage,
): Promise<string> {
  return api.upload(`${baseKeyWithoutExt}.${encoded.ext}`, encoded.bytes, encoded.contentType)
}
