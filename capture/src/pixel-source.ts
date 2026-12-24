import sharp, { type OutputInfo } from "sharp"
import { parseImageSize } from "./frame-geometry"
import "./gif" // ensures sharp.cache(false) and sharp.concurrency(1)

// Full-height screenshots at the widest supported desktop width (1920x16000) are 30.72M px (~87.9 MiB RGB8).
export const MAX_SHOT_PIXELS = 40_000_000
export const MAX_RAW_BYTES = 128 * 1024 * 1024
export const DEFAULT_FLATTEN_BACKGROUND = { r: 0, g: 0, b: 0 } as const

export type Band = { y: number; height: number }
export type PixelRect = readonly [number, number, number, number]
export type RgbBackground = { r: number; g: number; b: number }

/** Raised when raw RGB8 normalization is refused by size limits, allocation failure, or explicit fallback mode. */
export class RawDecodeLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RawDecodeLimitError"
  }
}

export interface ShotDecodeEvent {
  scheme?: string
  width: number
  height: number
  channels: 3
  byteLength: number
  flattened: boolean
  /** Exact Buffer reference that was decoded (final repaired shot bytes). */
  bytes: Buffer
}

export interface ShotDecodeDiagnostics {
  decodes: number
  releases: number
  fallbacks: number
  activeRawOwners: number
  maxActiveRawOwners: number
  events: ShotDecodeEvent[]
  releaseOrder: string[]
}

export function createShotDecodeDiagnostics(): ShotDecodeDiagnostics {
  return {
    decodes: 0,
    releases: 0,
    fallbacks: 0,
    activeRawOwners: 0,
    maxActiveRawOwners: 0,
    events: [],
    releaseOrder: [],
  }
}

export interface ShotDecodeStats {
  decodeCount: number
  releaseCount: number
  fallbackCount: number
  released: boolean
  width: number | null
  height: number | null
  channels: 3 | null
  rawBytes: number
  flattened: boolean | null
}

export interface ShotPixelSourceOptions {
  /** RGB background used to flatten screenshots with real alpha before dropping alpha. Defaults to black (canvas JPEG parity). */
  background?: RgbBackground
  /** Upper bound on decoded pixel count (width * height). Defaults to MAX_SHOT_PIXELS. */
  maxPixels?: number
  /** Upper bound on normalized sRGB RGB8 buffer bytes. Defaults to MAX_RAW_BYTES. */
  maxRawBytes?: number
  /** Skip raw RGB8 decode and use fallbackCropBands when available (low-memory fallback path). */
  forceFallback?: boolean
  /** Optional label (e.g. "base" or "alt") recorded in diagnostics. */
  scheme?: string
  /** Optional diagnostics collector (zero overhead when omitted). */
  diagnostics?: ShotDecodeDiagnostics
  /** Single-decode fallback (e.g. browser canvas) used for cropBands when raw decode hits a limit. */
  fallbackCropBands?: (bytes: Buffer, bands: Band[]) => Promise<Buffer[]>
  /** Optional hook invoked each time the source decodes bytes into normalized raw RGB8 pixels. */
  onDecode?: (info: ShotDecodeEvent) => void
  /** Optional hook invoked once when release() clears owned raw memory. */
  onRelease?: () => void
}

const PIXEL_SOURCE_BRAND = Symbol("ShotPixelSource")

export interface ShotPixelSource {
  readonly [PIXEL_SOURCE_BRAND]: true
  readonly released: boolean
  stats(): ShotDecodeStats
  cropBands(bands: Band[], quality?: number): Promise<Buffer[]>
  extractBox(rect: PixelRect, format: "png" | "webp", maxDim?: number): Promise<Buffer | null>
  release(): void
}

export function isShotPixelSource(value: unknown): value is ShotPixelSource {
  return typeof value === "object" && value !== null && PIXEL_SOURCE_BRAND in value
}

/**
 * Map a horizontal band [y, y + height) onto rounded, clipped pixel rows [top, top + height) within [0, imageHeight).
 * Rounding both endpoints keeps adjacent bands seamless with zero gaps or overlaps.
 */
export function bandPixelRows(band: Band, imageHeight: number): { top: number; height: number } {
  if (!Number.isInteger(imageHeight) || imageHeight <= 0) {
    throw new Error(`Invalid image height ${imageHeight}`)
  }
  if (!Number.isFinite(band.y) || !Number.isFinite(band.height) || band.height <= 0) {
    throw new Error(`Invalid band ${band.y}+${band.height}`)
  }
  const top = Math.min(imageHeight - 1, Math.max(0, Math.round(band.y)))
  const bottom = Math.min(imageHeight, Math.max(top + 1, Math.round(band.y + band.height)))
  return { top, height: bottom - top }
}

/**
 * Map an asset rectangle [x, y, width, height] onto rounded, clipped pixel bounds within [0, imageWidth) x [0, imageHeight).
 * Returns null if the clipped box is smaller than 4x4 px or invalid.
 */
export function rectPixelBox(
  rect: PixelRect,
  imageWidth: number,
  imageHeight: number,
): { left: number; top: number; width: number; height: number } | null {
  if (!rect.every(Number.isFinite) || rect[2] <= 0 || rect[3] <= 0) return null
  if (!Number.isInteger(imageWidth) || !Number.isInteger(imageHeight) || imageWidth <= 0 || imageHeight <= 0) return null
  const left = Math.max(0, Math.round(rect[0]))
  const top = Math.max(0, Math.round(rect[1]))
  const right = Math.min(imageWidth, Math.round(rect[0] + rect[2]))
  const bottom = Math.min(imageHeight, Math.round(rect[1] + rect[3]))
  const width = right - left
  const height = bottom - top
  if (width < 4 || height < 4) return null
  return { left, top, width, height }
}

const isMemoryError = (error: unknown) =>
  error instanceof RangeError || (error instanceof Error && /cannot allocate|out of memory|memory|buffer.*too large/i.test(error.message))

type DecodedPixels = {
  data: Buffer
  width: number
  height: number
  channels: 3
  flattened: boolean
}

/**
 * Lazy, single-decode sRGB 8-bit RGB pixel source bound to an immutable final screenshot Buffer.
 * Encodes sequentially, shares one normalized decode across asset boxes and section bands,
 * and drops all owned references when release() is called.
 */
export function createShotPixelSource(bytes: Buffer, options: ShotPixelSourceOptions = {}): ShotPixelSource {
  const background = options.background ?? DEFAULT_FLATTEN_BACKGROUND
  const maxPixels = options.maxPixels ?? MAX_SHOT_PIXELS
  const maxRawBytes = options.maxRawBytes ?? MAX_RAW_BYTES
  const diagnostics = options.diagnostics
  const scheme = options.scheme

  let sourceBytes: Buffer | null = bytes
  let cached: DecodedPixels | null = null
  let inFlight: Promise<DecodedPixels> | null = null
  let released = false
  let decodeCount = 0
  let releaseCount = 0
  let fallbackCount = 0
  let countedActive = false
  let lastWidth: number | null = null
  let lastHeight: number | null = null
  let lastChannels: 3 | null = null
  let lastRawBytes = 0
  let lastFlattened: boolean | null = null
  let tail: Promise<void> = Promise.resolve()

  const runExclusive = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = tail
    let done!: () => void
    tail = new Promise<void>((resolve) => { done = resolve })
    await prev
    try {
      return await fn()
    } finally {
      done()
    }
  }

  const getBytes = (): Buffer => {
    if (released || !sourceBytes) throw new Error("ShotPixelSource has been released")
    return sourceBytes
  }

  const decode = async (): Promise<DecodedPixels> => {
    if (released) throw new Error("ShotPixelSource has been released")
    if (cached) return cached
    if (inFlight) return inFlight
    const targetBytes = getBytes()
    inFlight = (async () => {
      if (options.forceFallback) {
        throw new RawDecodeLimitError("Raw decode disabled by low-memory fallback option")
      }
      if (!Buffer.isBuffer(targetBytes) || targetBytes.length === 0) {
        throw new Error("Invalid screenshot buffer")
      }
      const meta = await sharp(targetBytes, { limitInputPixels: maxPixels }).metadata()
      const rawW = meta.width
      const rawH = meta.height
      if (!rawW || !rawH || !Number.isInteger(rawW) || !Number.isInteger(rawH) || rawW <= 0 || rawH <= 0) {
        throw new Error("Invalid screenshot dimensions")
      }
      const rotated = (meta.orientation ?? 1) >= 5
      const expectedW = rotated ? rawH : rawW
      const expectedH = rotated ? rawW : rawH
      if (expectedW * expectedH > maxPixels) {
        throw new RawDecodeLimitError(`Screenshot ${expectedW}x${expectedH} exceeds pixel limit ${maxPixels}`)
      }
      const expectedBytes = expectedW * expectedH * 3
      if (expectedBytes > maxRawBytes) {
        throw new RawDecodeLimitError(`Screenshot ${expectedW}x${expectedH} RGB8 buffer (${expectedBytes} bytes) exceeds raw limit ${maxRawBytes}`)
      }
      // flatten() blends pixels with alpha < 255 onto `background` and leaves opaque alpha = 255 pixels intact in one decode.
      const flattened = Boolean(meta.hasAlpha)
      let pipeline = sharp(targetBytes, { limitInputPixels: maxPixels })
      if (meta.orientation && meta.orientation !== 1) pipeline = pipeline.rotate()
      pipeline = pipeline.toColorspace("srgb")
      if (flattened) pipeline = pipeline.flatten({ background })
      let result: { data: Buffer; info: OutputInfo }
      try {
        result = await pipeline.raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true })
      } catch (error) {
        if (isMemoryError(error)) {
          throw new RawDecodeLimitError(`Screenshot ${expectedW}x${expectedH} raw decode ran out of memory: ${(error as Error).message}`)
        }
        throw error
      }
      const { data, info } = result
      if (info.width !== expectedW || info.height !== expectedH || info.channels !== 3 || data.byteLength !== expectedBytes) {
        throw new Error(
          `Unexpected decoded screenshot layout: got ${info.width}x${info.height}x${info.channels} (${data.byteLength} bytes), expected ${expectedW}x${expectedH}x3 (${expectedBytes} bytes)`,
        )
      }
      if (released) {
        throw new Error("ShotPixelSource was released during decode")
      }
      decodeCount++
      lastWidth = info.width
      lastHeight = info.height
      lastChannels = 3
      lastRawBytes = data.byteLength
      lastFlattened = flattened
      const decoded: DecodedPixels = { data, width: info.width, height: info.height, channels: 3, flattened }
      cached = decoded
      const event: ShotDecodeEvent = {
        ...(scheme ? { scheme } : {}),
        width: info.width,
        height: info.height,
        channels: 3,
        byteLength: data.byteLength,
        flattened,
        bytes: targetBytes,
      }
      if (diagnostics) {
        diagnostics.decodes++
        countedActive = true
        diagnostics.activeRawOwners++
        if (diagnostics.activeRawOwners > diagnostics.maxActiveRawOwners) {
          diagnostics.maxActiveRawOwners = diagnostics.activeRawOwners
        }
        diagnostics.events.push(event)
        if (scheme) diagnostics.releaseOrder.push(`decode:${scheme}`)
      }
      options.onDecode?.(event)
      return decoded
    })().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  return {
    [PIXEL_SOURCE_BRAND]: true,
    get released() { return released },

    stats: () => ({
      decodeCount,
      releaseCount,
      fallbackCount,
      released,
      width: lastWidth,
      height: lastHeight,
      channels: lastChannels,
      rawBytes: lastRawBytes,
      flattened: lastFlattened,
    }),

    async cropBands(bands: Band[], quality = 80): Promise<Buffer[]> {
      if (!bands.length) return []
      if (released) throw new Error("ShotPixelSource has been released")
      return runExclusive(async () => {
        let raw: DecodedPixels
        try {
          raw = await decode()
        } catch (error) {
          if (error instanceof RawDecodeLimitError && options.fallbackCropBands) {
            fallbackCount++
            if (diagnostics) {
              diagnostics.fallbacks++
              if (scheme) diagnostics.releaseOrder.push(`fallback:${scheme}`)
            }
            return await options.fallbackCropBands(getBytes(), bands)
          }
          throw error
        }
        const rowStride = raw.width * 3
        const out: Buffer[] = []
        for (const band of bands) {
          const { top, height } = bandPixelRows(band, raw.height)
          const start = top * rowStride
          const end = (top + height) * rowStride
          // Row-stride view pins the parent buffer until this sequential JPEG encode completes.
          const view = raw.data.subarray(start, end)
          if (view.byteLength !== raw.width * height * 3) {
            throw new Error(`Band ${top}+${height} view size ${view.byteLength} did not match ${raw.width * height * 3}`)
          }
          out.push(await sharp(view, { raw: { width: raw.width, height, channels: 3 } }).jpeg({ quality }).toBuffer())
        }
        return out
      })
    },

    async extractBox(rect: PixelRect, format: "png" | "webp", maxDim = 320): Promise<Buffer | null> {
      if (released) throw new Error("ShotPixelSource has been released")
      if (!rect.every(Number.isFinite) || rect[2] <= 0 || rect[3] <= 0) return null
      // Skip decode lazily when the rectangle cannot possibly produce a >= 4x4 box.
      const minLeft = Math.max(0, Math.round(rect[0]))
      const minTop = Math.max(0, Math.round(rect[1]))
      if (Math.round(rect[0] + rect[2]) - minLeft < 4 || Math.round(rect[1] + rect[3]) - minTop < 4) return null
      if (cached) {
        if (!rectPixelBox(rect, cached.width, cached.height)) return null
      } else if (sourceBytes) {
        const parsed = parseImageSize(sourceBytes)
        if (parsed.ok && !rectPixelBox(rect, parsed.size.width, parsed.size.height)) return null
      }
      return runExclusive(async () => {
        const raw = await decode()
        const box = rectPixelBox(rect, raw.width, raw.height)
        if (!box) return null
        const rowStride = raw.width * 3
        let input: Buffer
        if (box.left === 0 && box.width === raw.width) {
          input = raw.data.subarray(box.top * rowStride, (box.top + box.height) * rowStride)
        } else {
          const boxStride = box.width * 3
          const copied = Buffer.allocUnsafe(boxStride * box.height)
          for (let r = 0; r < box.height; r++) {
            const srcStart = (box.top + r) * rowStride + box.left * 3
            raw.data.copy(copied, r * boxStride, srcStart, srcStart + boxStride)
          }
          input = copied
        }
        const pipeline = sharp(input, { raw: { width: box.width, height: box.height, channels: 3 } }).resize(maxDim, maxDim, { fit: "inside", withoutEnlargement: true })
        return format === "png" ? await pipeline.png().toBuffer() : await pipeline.webp({ quality: 75 }).toBuffer()
      })
    },

    release() {
      if (released) return
      released = true
      releaseCount++
      if (countedActive) {
        countedActive = false
        if (diagnostics) diagnostics.activeRawOwners = Math.max(0, diagnostics.activeRawOwners - 1)
      }
      if (diagnostics) {
        diagnostics.releases++
        if (scheme) diagnostics.releaseOrder.push(`release:${scheme}`)
      }
      cached = null
      inFlight = null
      sourceBytes = null
      options.onRelease?.()
    },
  }
}
