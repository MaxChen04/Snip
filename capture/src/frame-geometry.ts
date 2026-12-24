import { imageSize } from "./gif"

export type Size = { width: number; height: number }
export type Rect = { x: number; y: number; width: number; height: number }
export type PixelBox = { left: number; top: number; width: number; height: number }

export type GeometryReason =
  | "invalid-image"
  | "zero-size"
  | "size-mismatch"
  | "scroll-mismatch"
  | "zoom-mismatch"
  | "offset-mismatch"
  | "out-of-bounds"
  | "resize-mismatch"
  | "content-size-failed"
  | "visible-size-failed"
  | "restore-failed"
  | "fallback-failed"
  | "layout-shift"
  | "stale-frame"

export type FrameGeometryDiagnostics = {
  invalidFrames: number
  warmupDropped: number
  contentSizeAttempts: number
  contentSizeFallbacks: number
  visibleSizeAttempts: number
  visibleSizeFallbacks: number
  restoreFailures: number
  windowFallbacks: number
  fallbackFrames: number
  scrollInvalidMisses: number
  events: {
    phase: string
    expected: string
    actual: string
    reason: GeometryReason | "ok"
    crop?: string
  }[]
}

const MAX_DIAGNOSTIC_EVENTS = 64

export function createGeometryDiagnostics(): FrameGeometryDiagnostics {
  return {
    invalidFrames: 0,
    warmupDropped: 0,
    contentSizeAttempts: 0,
    contentSizeFallbacks: 0,
    visibleSizeAttempts: 0,
    visibleSizeFallbacks: 0,
    restoreFailures: 0,
    windowFallbacks: 0,
    fallbackFrames: 0,
    scrollInvalidMisses: 0,
    events: [],
  }
}

export function recordGeometryEvent(
  diag: FrameGeometryDiagnostics | undefined,
  event: FrameGeometryDiagnostics["events"][number],
) {
  if (!diag || diag.events.length >= MAX_DIAGNOSTIC_EVENTS) return
  diag.events.push(event)
}

/** Checks the 8-byte PNG signature for working-frame and terminal-encoding format checks (not WebP). */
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

/** Validate PNG or JPEG header dimensions without trusting caller-supplied metadata. */
export function parseImageSize(buf: Buffer): { ok: true; size: Size } | { ok: false; reason: GeometryReason } {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    // JPEG SOF headers can exist slightly under 24 bytes, though real captures are far larger.
    if (!Buffer.isBuffer(buf) || buf.length < 11 || buf[0] !== 0xff) return { ok: false, reason: "invalid-image" }
  }
  try {
    // Check PNG signature explicitly so arbitrary bytes don't read bogus uint32s from offsets 16..23.
    if (buf[0] !== 0xff) {
      if (buf.length < 24 || !isPngBuffer(buf)) {
        return { ok: false, reason: "invalid-image" }
      }
    }
    const size = imageSize(buf)
    if (!Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width <= 0 || size.height <= 0) {
      return { ok: false, reason: "zero-size" }
    }
    return { ok: true, size }
  } catch {
    return { ok: false, reason: "invalid-image" }
  }
}

export type FrameMetadataCheck = {
  expectedScrollY?: number
  scrollOffsetY?: number
  pageScaleFactor?: number
  offsetTop?: number
  scrollTolerancePx?: number
}

/**
 * Validate decoded header size and optional CDP frame metadata against exact expected dimensions.
 * Does not accept a shorter same-width image as a uniform scale.
 */
export function validateFrameBuffer(
  buf: Buffer,
  expected: Size,
  meta: FrameMetadataCheck = {},
): { ok: true; size: Size } | { ok: false; reason: GeometryReason; actual: Size | null } {
  const parsed = parseImageSize(buf)
  if (!parsed.ok) return { ok: false, reason: parsed.reason, actual: null }
  const { size } = parsed
  if (size.width !== expected.width || size.height !== expected.height) {
    return { ok: false, reason: "size-mismatch", actual: size }
  }
  const tol = meta.scrollTolerancePx ?? 1
  if (meta.expectedScrollY !== undefined && meta.scrollOffsetY !== undefined) {
    if (!Number.isFinite(meta.scrollOffsetY) || Math.abs(meta.scrollOffsetY - meta.expectedScrollY) >= tol) {
      return { ok: false, reason: "scroll-mismatch", actual: size }
    }
  }
  if (meta.pageScaleFactor !== undefined) {
    if (!Number.isFinite(meta.pageScaleFactor) || Math.abs(meta.pageScaleFactor - 1) > 0.01) {
      return { ok: false, reason: "zoom-mismatch", actual: size }
    }
  }
  if (meta.offsetTop !== undefined) {
    if (!Number.isFinite(meta.offsetTop) || Math.abs(meta.offsetTop) >= tol) {
      return { ok: false, reason: "offset-mismatch", actual: size }
    }
  }
  return { ok: true, size }
}

/**
 * Map a CSS rectangle into half-open pixel bounds [x0, x1) x [y0, y1) on `image` at known scale `k`.
 * Fails closed with null if bounds are non-finite, non-positive, or fall outside the image.
 */
export function cssRectToPixelBox(rect: Rect, k: number, image: Size): PixelBox | null {
  if (!Number.isFinite(k) || k <= 0 || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width <= 0 || image.height <= 0) {
    return null
  }
  if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return null
  }
  const x0 = Math.round(rect.x * k)
  const x1 = Math.round((rect.x + rect.width) * k)
  const y0 = Math.round(rect.y * k)
  const y1 = Math.round((rect.y + rect.height) * k)
  if (x0 < 0 || y0 < 0 || x1 > image.width || y1 > image.height) return null
  const width = x1 - x0
  const height = y1 - y0
  if (width <= 0 || height <= 0) return null
  return { left: x0, top: y0, width, height }
}

/**
 * Map a horizontal band [top, top + height) in CSS px into half-open pixel rows on `image` at known scale `k`.
 * Preserves fractional-DPR edge rounding while rejecting out-of-range or empty intervals.
 */
export function cssBandToPixelRows(top: number, height: number, k: number, image: Size): { top: number; height: number } | null {
  const box = cssRectToPixelBox({ x: 0, y: top, width: image.width / k, height }, k, image)
  if (!box) return null
  return { top: box.top, height: box.height }
}

/**
 * Compute the even CSS height of a live recording crop once, clamped to the visible viewport band.
 * Returns null if the visible band is shorter than the 40 px minimum.
 */
export function liveClipCssHeight(band: number, view: number, top: number): number | null {
  if (!Number.isFinite(band) || !Number.isFinite(view) || !Number.isFinite(top) || top < 0) return null
  const height = Math.floor(Math.min(band, view - top) / 2) * 2
  return height >= 40 ? height : null
}

/**
 * Clip a patch rectangle in CSS space to the target shot bounds [0, shotCssW) x [0, shotCssH).
 * Returns null when there is no positive overlap; callers shorten both source and destination identically instead of stretching.
 */
export function clipCssRectToShot(rect: Rect, shotCssWidth: number, shotCssHeight: number): {
  srcOffsetX: number
  srcOffsetY: number
  dest: Rect
} | null {
  if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return null
  if (rect.width <= 0 || rect.height <= 0 || shotCssWidth <= 0 || shotCssHeight <= 0) return null
  const x0 = Math.max(0, rect.x)
  const y0 = Math.max(0, rect.y)
  const x1 = Math.min(shotCssWidth, rect.x + rect.width)
  const y1 = Math.min(shotCssHeight, rect.y + rect.height)
  const width = x1 - x0
  const height = y1 - y0
  if (width <= 0 || height <= 0) return null
  return { srcOffsetX: x0 - rect.x, srcOffsetY: y0 - rect.y, dest: { x: x0, y: y0, width, height } }
}

/**
 * Compute the exact pixel crop inside a patch buffer when the patch overhangs the shot boundary in CSS space.
 * Returns null if the resulting crop is invalid or out of bounds.
 */
export function clipPatchSourceBox(
  patchSize: Size,
  patchCss: { width: number; height: number },
  srcOffsetX: number,
  srcOffsetY: number,
  visibleCss: { width: number; height: number },
): PixelBox | null {
  if (patchSize.width <= 0 || patchSize.height <= 0 || patchCss.width <= 0 || patchCss.height <= 0) return null
  const kx = patchSize.width / patchCss.width
  const ky = patchSize.height / patchCss.height
  const x0 = Math.round(srcOffsetX * kx)
  const x1 = Math.round((srcOffsetX + visibleCss.width) * kx)
  const y0 = Math.round(srcOffsetY * ky)
  const y1 = Math.round((srcOffsetY + visibleCss.height) * ky)
  if (x0 < 0 || y0 < 0 || x1 > patchSize.width || y1 > patchSize.height) return null
  const width = x1 - x0
  const height = y1 - y0
  if (width <= 0 || height <= 0) return null
  return { left: x0, top: y0, width, height }
}

/** Compute expected half-size scroll screencast dimensions matching recordScroll(). */
export function scrollCastSize(viewport: Size, scale = 2): Size {
  return { width: Math.round(viewport.width / scale), height: Math.round(viewport.height / scale) }
}

/** Compute expected viewport screenshot dimensions at a known DPR. */
export function screenshotSize(viewport: Size, dpr = 1): Size {
  return { width: Math.round(viewport.width * dpr), height: Math.round(viewport.height * dpr) }
}

/** Decide whether a wrong-sized frame arrived during the bounded initial warm-up window. */
export function isWithinWarmup(frameTimeMs: number, castStartMs: number, warmupMs = 250): boolean {
  return frameTimeMs - castStartMs <= warmupMs
}
