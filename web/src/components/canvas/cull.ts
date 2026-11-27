// Which part of the world a canvas keeps mounted. Pure and free of `@/` imports: web/tests/canvas-cull.test.ts runs it under node.

/** A rectangle in world px. */
export type Rect = { x: number; y: number; w: number; h: number }

/** Below this zoom a tiled canvas (see InfiniteCanvas) is far out: its tiles are a few dozen px wide. */
export const FAR_ZOOM = 0.5

/**
 * The visible world rect plus a margin, snapped outward to a grid, so children re-render only when it crosses a grid
 * line. `tiled` canvases halve both below FAR_ZOOM, since the rect's area grows with 1/zoom^2; heavy board items cost
 * more to remount than to keep, so other canvases keep one size.
 */
export function cullRect({ tx, ty, k, w, h }: { tx: number; ty: number; k: number; w: number; h: number }, tiled = false): Rect {
  const far = tiled && k < FAR_ZOOM
  const step = (far ? 128 : 256) * 2 ** Math.max(0, Math.round(Math.log2(1 / k)))
  const m = (Math.max(w, h) * (far ? 0.12 : 0.25)) / k
  const x = Math.floor((-tx / k - m) / step) * step
  const y = Math.floor((-ty / k - m) / step) * step
  return { x, y, w: Math.ceil(((w - tx) / k + m) / step) * step - x, h: Math.ceil(((h - ty) / k + m) / step) * step - y }
}
