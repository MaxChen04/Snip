// The fisheye lens on the zoomed-out home canvas: which save the pointer means, and where every tile is drawn while the
// lens works. Pure and free of "@/" imports, so web/tests/fisheye.test.ts runs it under node. The lens never writes a
// position: it only computes where a tile is drawn, relative to the position it has.

import { COLUMN, GAP, type Placement } from "./home-layout"

export type Point = { x: number; y: number }

/** Magnification at the lens's centre. */
export const LENS_MAGNIFY = 5
/** Radius of influence, in tile pitches (a column and a gap). */
export const LENS_RADIUS = 2.5 * (COLUMN + GAP)
/** The lens works while tiles are narrower than this on screen; see lensGate. */
export const LENS_TILE_PX = 96
/** The cursor's proxy: a square this wide on screen, never wider than half a tile. */
export const PROXY_PX = 28
/** The save the lens is on keeps it until another's ghost box takes this much more of the proxy. */
export const PROXY_KEEP = 1.25
/** Other clusters' opacity while one is under the lens. */
export const LENS_DIM = 0.22
/** The lens's motion: no bounce, so 5x tiles never wobble. */
export const LENS_SPRING = { bounce: 0, duration: 380 }

/** How strongly the lens works at a zoom: 1 while tiles are under 3/4 of LENS_TILE_PX wide, fading to 0 at LENS_TILE_PX. */
export function lensGate(zoom: number) {
  const t = Math.min(1, Math.max(0, (COLUMN * zoom - LENS_TILE_PX * 0.75) / (LENS_TILE_PX * 0.25)))
  return 1 - t * t * (3 - 2 * t)
}
/** Whether the canvas counts as zoomed out for the lens's click rule: tiles narrower than LENS_TILE_PX. */
export const zoomedOut = (zoom: number) => COLUMN * zoom < LENS_TILE_PX

/**
 * The save the pointer means. Each tile has a ghost box at its position, grown by half a gap so the boxes of a cluster
 * meet; the pointer is a proxy square; the tile whose ghost box covers most of the proxy wins. The ghost boxes never
 * move, so a tile the lens is drawing larger cannot take the pointer from its neighbours. The current tile keeps the lens
 * until another tile covers PROXY_KEEP times as much, so a pointer on a boundary does not flicker.
 */
export function pickTile(tiles: readonly Placement[], world: Point, zoom: number, current: string | null): string | null {
  const half = Math.min(PROXY_PX / zoom, COLUMN / 2) / 2
  const pad = GAP / 2
  const x0 = world.x - half, x1 = world.x + half, y0 = world.y - half, y1 = world.y + half
  let best: string | null = null
  let bestArea = 0
  let currentArea = 0
  for (const t of tiles) {
    const w = Math.min(x1, t.x + t.w + pad) - Math.max(x0, t.x - pad)
    if (w <= 0) continue
    const h = Math.min(y1, t.y + t.h + pad) - Math.max(y0, t.y - pad)
    if (h <= 0) continue
    const area = w * h
    if (t.key === current) currentArea = area
    if (area > bestArea) {
      bestArea = area
      best = t.key
    }
  }
  return current !== null && currentArea > 0 && currentArea * PROXY_KEEP >= bestArea ? current : best
}

const TABLE = 256
const smoother = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
/** Plateau falloff: full strength to a fifth of the radius, then a smooth fall to nothing at the edge. */
const FALLOFF = Float64Array.from({ length: TABLE + 1 }, (_, i) => {
  const u = i / TABLE
  return u <= 0.2 ? 1 : 1 - smoother((u - 0.2) / 0.8)
})
const sample = (table: Float64Array, u: number) => {
  if (u >= 1) return table[TABLE]!
  const p = u * TABLE
  const i = Math.floor(p)
  return table[i]! + (table[i + 1]! - table[i]!) * (p - i)
}

export type LensInput = {
  tiles: readonly Placement[]
  /** Each tile's cluster, by index into tiles. */
  cluster: readonly number[]
  /** Each cluster's centre. */
  centres: readonly Point[]
  /** The tile under the lens, as an index into tiles, or -1. */
  target: number
  /** 0 to 1: the toggle's and the zoom's share of the lens (see lensGate). */
  strength: number
  zoom: number
  /** The viewport in screen px: a tile is never drawn larger than 60% of it, nor larger than at 100% zoom. */
  width: number
  height: number
}

/** Each tile's drawn offset (world px) and scale: x, y and s in runs of three. Tiles at rest are 0, 0, 1. */
export function lensTargets(input: LensInput, out = new Float64Array(input.tiles.length * 3)): Float64Array {
  const { tiles, cluster, centres, target, strength, zoom, width, height } = input
  for (let i = 0; i < tiles.length; i++) out.set([0, 0, 1], i * 3)
  if (target < 0 || strength <= 0) return out
  const t = tiles[target]!
  const cx = t.x + t.w / 2
  const cy = t.y + t.h / 2
  const own = cluster[target]!
  const rw = LENS_RADIUS
  // The push keeps area: a ring at radius r moves out to g(r), with g(r)^2 = r^2 + C(r) and C the extra area inside r.
  const area = new Float64Array(TABLE + 1)
  for (let j = 1; j <= TABLE; j++) {
    const s0 = 1 + (LENS_MAGNIFY - 1) * FALLOFF[j - 1]! * strength
    const s1 = 1 + (LENS_MAGNIFY - 1) * FALLOFF[j]! * strength
    area[j] = area[j - 1]! + (((j - 1) / TABLE) * (s0 * s0 - 1) + (j / TABLE) * (s1 * s1 - 1)) / TABLE
  }
  const moat = 0.06 * rw
  const shift = (u: number) => rw * (Math.sqrt(u * u + sample(area, u)) - u) + moat * strength * Math.min(1, u / 0.35)
  // Neighbouring clusters slide away as whole units, so they keep their shape.
  const slide = centres.map((c, k) => {
    if (k === own) return [0, 0] as const
    const dx = c.x - cx, dy = c.y - cy, r = Math.hypot(dx, dy), u = r / rw
    if (u >= 6 || r < 1e-6) return [0, 0] as const
    const fade = Math.min(1, Math.max(0, (u - 3) / 3))
    const d = shift(u) * (1 - fade * fade * (3 - 2 * fade))
    return [(dx / r) * d, (dy / r) * d] as const
  })
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i]!
    const dx = tile.x + tile.w / 2 - cx, dy = tile.y + tile.h / 2 - cy
    const r = Math.hypot(dx, dy), u = r / rw
    let s = 1
    // Only the cluster under the lens grows; the others slide as units and keep their shape.
    if (u < 1 && cluster[i] === own) {
      const cap = Math.max(1, Math.min(1 / zoom, (0.6 * height) / (tile.h * zoom), (0.6 * width) / (tile.w * zoom)))
      s = Math.min(cap, 1 + (LENS_MAGNIFY - 1) * sample(FALLOFF, u) * strength)
    }
    if (cluster[i] === own) {
      const d = r > 1e-6 ? shift(u) : 0
      out.set([r > 1e-6 ? (dx / r) * d : 0, r > 1e-6 ? (dy / r) * d : 0, s], i * 3)
    } else {
      const [ox, oy] = slide[cluster[i]!]!
      out.set([ox, oy, s], i * 3)
    }
  }
  return out
}

/** The lens's spring, exact for any dt: [a, b, c, d] with x' = a x + b v and v' = c x + d v. */
export function springCoefficients(dt: number, spring = LENS_SPRING): [number, number, number, number] {
  const w = (2 * Math.PI) / spring.duration, z = 1 - spring.bounce, decay = Math.exp(-z * w * dt)
  if (z >= 1) return [decay * (1 + w * dt), decay * dt, -decay * w * w * dt, decay * (1 - w * dt)]
  const wd = w * Math.sqrt(1 - z * z), cos = Math.cos(wd * dt), sin = Math.sin(wd * dt)
  return [decay * (cos + ((z * w) / wd) * sin), (decay * sin) / wd, (-decay * sin * w * w) / wd, decay * (cos - ((z * w) / wd) * sin)]
}
