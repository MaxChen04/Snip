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
}

export type RawBandSlice = {
  data: Buffer
  width: number
  height: number
  channels: 3
}

export interface ShotPixelSource {
  readonly released: boolean
  stats(): ShotDecodeStats
  cropBands(bands: Band[], quality?: number): Promise<Buffer[]>
  encodeBands<T>(
    bands: Band[],
    encode: (slice: RawBandSlice, index: number) => Promise<T>,
    onFallback?: (buffers: Buffer[], bands: Band[]) => Promise<T[]>,
  ): Promise<T[]>
  extractBox(rect: PixelRect, format: "png" | "webp", maxDim?: number): Promise<Buffer | null>
  release(): void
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

type PixelsState =
  | { kind: "encoded"; bytes: Buffer }
  | { kind: "decoded"; raw: DecodedPixels }
  | { kind: "released" }

type DecodeMeta = {
  width: number
  height: number
  channels: 3
  rawBytes: number
  flattened: boolean
}

/**
 * Lazy, single-decode sRGB 8-bit RGB pixel source bound to an immutable final screenshot Buffer.
 * Encodes sequentially, shares one normalized decode across asset boxes and section bands,
 * and drops all owned references when release() is called (deferring teardown while an exclusive
 * operation holds a raw subarray so active-owner accounting stays accurate).
 */
export function createShotPixelSource(bytes: Buffer, options: ShotPixelSourceOptions = {}): ShotPixelSource {
  const background = options.background ?? DEFAULT_FLATTEN_BACKGROUND
  const maxPixels = options.maxPixels ?? MAX_SHOT_PIXELS
  const maxRawBytes = options.maxRawBytes ?? MAX_RAW_BYTES
  const diagnostics = options.diagnostics
  const scheme = options.scheme

  let state: PixelsState = { kind: "encoded", bytes }
  let releasePending = false
  let inOperation = false
  let decodeCount = 0
  let releaseCount = 0
  let fallbackCount = 0
  let lastDecoded: DecodeMeta | null = null
  let tail: Promise<void> = Promise.resolve()

  const finalizeRelease = () => {
    if (state.kind === "released") return
    if (state.kind === "decoded" && diagnostics) {
      diagnostics.activeRawOwners = Math.max(0, diagnostics.activeRawOwners - 1)
    }
    state = { kind: "released" }
    releasePending = false
    releaseCount++
    if (diagnostics) {
      diagnostics.releases++
      if (scheme) diagnostics.releaseOrder.push(`release:${scheme}`)
    }
  }

  const runExclusive = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = tail
    let done!: () => void
    tail = new Promise<void>((resolve) => { done = resolve })
    await prev
    inOperation = true
    try {
      return await fn()
    } finally {
      inOperation = false
      if (releasePending) finalizeRelease()
      done()
    }
  }

  const decode = async (): Promise<DecodedPixels> => {
    if (state.kind === "released" || releasePending) throw new Error("ShotPixelSource has been released")
    if (state.kind === "decoded") return state.raw
    const targetBytes = state.bytes
    if (options.forceFallback) {
      throw new RawDecodeLimitError("Raw decode disabled by low-memory fallback option")
    }
    if (!Buffer.isBuffer(targetBytes) || targetBytes.length === 0) {
      throw new Error("Invalid screenshot buffer")
    }
    // Read header dimensions without enforcing the decode pixel limit so oversized inputs raise RawDecodeLimitError
    // and route cleanly through fallbackCropBands instead of rejecting inside metadata().
    const meta = await sharp(targetBytes, { limitInputPixels: false }).metadata()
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
    if (releasePending) {
      throw new Error("ShotPixelSource was released during decode")
    }
    const decoded: DecodedPixels = { data, width: info.width, height: info.height, channels: 3, flattened }
    state = { kind: "decoded", raw: decoded }
    decodeCount++
    lastDecoded = { width: info.width, height: info.height, channels: 3, rawBytes: data.byteLength, flattened }
    if (diagnostics) {
      diagnostics.decodes++
      diagnostics.activeRawOwners++
      if (diagnostics.activeRawOwners > diagnostics.maxActiveRawOwners) {
        diagnostics.maxActiveRawOwners = diagnostics.activeRawOwners
      }
      diagnostics.events.push({
        ...(scheme ? { scheme } : {}),
        width: info.width,
        height: info.height,
        channels: 3,
        byteLength: data.byteLength,
        flattened,
        bytes: targetBytes,
      })
      if (scheme) diagnostics.releaseOrder.push(`decode:${scheme}`)
    }
    return decoded
  }

  const source: ShotPixelSource = {
    get released() { return state.kind === "released" || releasePending },

    stats: () => ({
      decodeCount,
      releaseCount,
      fallbackCount,
      released: state.kind === "released" || releasePending,
      width: lastDecoded?.width ?? null,
      height: lastDecoded?.height ?? null,
      channels: lastDecoded?.channels ?? null,
      rawBytes: lastDecoded?.rawBytes ?? 0,
      flattened: lastDecoded?.flattened ?? null,
    }),

    async encodeBands<T>(
      bands: Band[],
      encode: (slice: RawBandSlice, index: number) => Promise<T>,
      onFallback?: (buffers: Buffer[], bands: Band[]) => Promise<T[]>,
    ): Promise<T[]> {
      if (!bands.length) return []
      if (state.kind === "released" || releasePending) throw new Error("ShotPixelSource has been released")
      return runExclusive(async () => {
        if (state.kind === "released" || releasePending) throw new Error("ShotPixelSource has been released")
        let raw: DecodedPixels
        try {
          raw = await decode()
        } catch (error) {
          if (error instanceof RawDecodeLimitError && options.fallbackCropBands && onFallback) {
            if (state.kind !== "encoded") throw error
            fallbackCount++
            if (diagnostics) {
              diagnostics.fallbacks++
              if (scheme) diagnostics.releaseOrder.push(`fallback:${scheme}`)
            }
            const buffers = await options.fallbackCropBands(state.bytes, bands)
            return await onFallback(buffers, bands)
          }
          throw error
        }
        const rowStride = raw.width * 3
        const out: T[] = []
        for (let i = 0; i < bands.length; i++) {
          const { top, height } = bandPixelRows(bands[i]!, raw.height)
          const start = top * rowStride
          const end = (top + height) * rowStride
          // Row-stride view pins the parent buffer until this sequential encode completes.
          const view = raw.data.subarray(start, end)
          if (view.byteLength !== raw.width * height * 3) {
            throw new Error(`Band ${top}+${height} view size ${view.byteLength} did not match ${raw.width * height * 3}`)
          }
          out.push(await encode({ data: view, width: raw.width, height, channels: 3 }, i))
        }
        return out
      })
    },

    cropBands(bands: Band[], quality = 80): Promise<Buffer[]> {
      return source.encodeBands(
        bands,
        (slice) => sharp(slice.data, { raw: { width: slice.width, height: slice.height, channels: 3 } }).jpeg({ quality }).toBuffer(),
        async (buffers) => buffers,
      )
    },

    async extractBox(rect: PixelRect, format: "png" | "webp", maxDim = 320): Promise<Buffer | null> {
      if (state.kind === "released" || releasePending) throw new Error("ShotPixelSource has been released")
      if (!rect.every(Number.isFinite) || rect[2] <= 0 || rect[3] <= 0) return null
      // Skip decode lazily when the rectangle cannot possibly produce a >= 4x4 box.
      const minLeft = Math.max(0, Math.round(rect[0]))
      const minTop = Math.max(0, Math.round(rect[1]))
      if (Math.round(rect[0] + rect[2]) - minLeft < 4 || Math.round(rect[1] + rect[3]) - minTop < 4) return null
      if (state.kind === "decoded") {
        if (!rectPixelBox(rect, state.raw.width, state.raw.height)) return null
      } else if (state.kind === "encoded") {
        const parsed = parseImageSize(state.bytes)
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
      if (state.kind === "released" || releasePending) return
      if (inOperation) {
        releasePending = true
        return
      }
      finalizeRelease()
    },
  }
  return source
}
