// The home canvas's far view (r3's version B): below reading size every save is drawn on one canvas, as an even, cover-
// cropped thumbnail in a round disc per site, and eases into its saved place and shape as tiles grow towards reading
// size, where the DOM tiles take over. Pure and free of "@/" imports, so web/tests/far-view.test.ts runs it under node.
// Nothing here writes a position: the uniform layout is only where a save is drawn while zoomed out.

import type { Geometry, Point } from "./fisheye"
import { COLUMN, GAP, SITE_GAP, type Placement, type Rect } from "./home-layout"

/** The reference's numbers, in world px (uniform, the even thumbnail's side) and screen px (the rest). */
export const FAR = {
  /** The even thumbnail's side, and its pitch on the hexagonal grid as a multiple of it. */
  uniform: 200,
  cell: 1.28,
  /** The lens is at full strength while tiles are under fullPx on screen, and gone at readPx. */
  fullPx: 48,
  readPx: 170,
  /** The even thumbnails ease into the saved layout while they grow from morphLo to morphHi on screen. */
  morphLo: 64,
  morphHi: 150,
  /** A framed disc fills this share of the screen's shorter side. */
  fill: 0.84,
}
/** The camera's spring between the overview and a disc: no bounce. */
export const CAMERA_SPRING = { bounce: 0, duration: 560 }
/**
 * At this zoom the morph is done and the lens is gone, so the drawn field and the DOM tiles show the same thing: the DOM
 * tiles take over from here (and tiles can be moved), with the drawing kept under them up to BAND_ZOOM while their
 * images load.
 */
export const HANDOVER_ZOOM = FAR.morphHi / FAR.uniform
export const BAND_ZOOM = HANDOVER_ZOOM * 1.25
/** Zooming out below this share of a framed disc's zoom returns to the overview. */
export const LEAVE_SHARE = 0.7
/** The overview never needs to be closer than this to fit a library. */
export const FLOOR_MAX = 0.25

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const smooth = (t: number) => {
  const u = clamp(t, 0, 1)
  return u * u * (3 - 2 * u)
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** How far the even thumbnails have eased into the saved layout at a zoom: 0 even, 1 saved. */
export const morphAt = (zoom: number) => smooth((FAR.uniform * zoom - FAR.morphLo) / (FAR.morphHi - FAR.morphLo))
/** A resting tile's width on screen. */
export const tilePx = (zoom: number) => lerp(FAR.uniform, COLUMN, morphAt(zoom)) * zoom
/** The zoom's share of the lens: 1 while tiles are under fullPx on screen, easing to 0 at readPx. */
export const lensGate = (zoom: number) => 1 - smooth((tilePx(zoom) - FAR.fullPx) / (FAR.readPx - FAR.fullPx))
/** The pitch between neighbouring tiles at a zoom (the lens's radius is a number of these). */
export const pitchAt = (zoom: number) => lerp(FAR.uniform * FAR.cell, COLUMN + GAP, morphAt(zoom))
/** Half the space between neighbours: the ghost boxes grow by this, so a disc's boxes meet. */
export const ghostPad = (zoom: number) => lerp((FAR.uniform * (FAR.cell - 1)) / 2, GAP / 2, morphAt(zoom))
export const isFar = (zoom: number) => zoom < HANDOVER_ZOOM

export const apart = (a: Rect, b: Rect) => Math.hypot(
  Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w),
  Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h),
)

/** Tiles in clusters: tiles within SITE_GAP of each other belong to one. */
export function clustersOf<T extends Rect>(tiles: readonly T[]): T[][] {
  const remaining = new Set(tiles)
  const out: T[][] = []
  for (const start of remaining) {
    remaining.delete(start)
    const cluster = [start]
    for (const tile of cluster) {
      for (const other of remaining) {
        if (apart(tile, other) > SITE_GAP) continue
        remaining.delete(other)
        cluster.push(other)
      }
    }
    out.push(cluster)
  }
  return out
}

export type Disc = {
  /** The site's key for its largest cluster, the site's key and the cluster's first tile for a stray one. */
  key: string
  site: string
  /** Its tiles, by index into the field's tiles. */
  tiles: number[]
  /** The centre of its saved tiles' bounds: the even layout is around it, and framing centres on it. */
  cx: number
  cy: number
  /** Radius of its saved tiles, and of its even thumbnails. */
  realR: number
  uniformR: number
}

export type FarLayout = {
  discs: Disc[]
  /** Each tile's disc, by tile index. */
  disc: Int32Array
  /** Each tile's even thumbnail: its centre (its side is FAR.uniform). */
  ux: Float64Array
  uy: Float64Array
  /** Each tile's saved centre and size. */
  rx: Float64Array
  ry: Float64Array
  rw: Float64Array
  rh: Float64Array
}

/** A stable number in [0, 1) for a key, so the even layout's jitter is the same on every load. */
const hash = (key: string) => {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  return (h >>> 0) / 4294967296
}

/**
 * The discs and the even layout. A disc is a site's cluster (SITE_GAP apart, as the site labels count them). Its even
 * thumbnails sit on a lightly jittered hexagonal grid, nearest the centre first, so each disc reads as round, and each
 * save takes the free spot nearest its own direction from the centre, so easing into the saved layout moves it as
 * little as possible. Spots that would cover the plaza are left out.
 */
export function farLayout(tiles: readonly Placement[], siteOf: (tile: Placement) => string, plaza?: Rect): FarLayout {
  const n = tiles.length
  const disc = new Int32Array(n)
  const ux = new Float64Array(n), uy = new Float64Array(n)
  const rx = new Float64Array(n), ry = new Float64Array(n), rw = new Float64Array(n), rh = new Float64Array(n)
  const index = new Map<Placement, number>()
  const bySite = new Map<string, Placement[]>()
  tiles.forEach((t, i) => {
    index.set(t, i)
    rx[i] = t.x + t.w / 2
    ry[i] = t.y + t.h / 2
    rw[i] = t.w
    rh[i] = t.h
    const site = siteOf(t)
    const list = bySite.get(site)
    if (list) list.push(t)
    else bySite.set(site, [t])
  })
  const discs: Disc[] = []
  for (const [site, own] of bySite) {
    const clusters = clustersOf(own).sort((a, b) => b.length - a.length)
    clusters.forEach((cluster, c) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (const t of cluster) {
        x0 = Math.min(x0, t.x)
        y0 = Math.min(y0, t.y)
        x1 = Math.max(x1, t.x + t.w)
        y1 = Math.max(y1, t.y + t.h)
      }
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
      let realR = 0
      for (const t of cluster) realR = Math.max(realR, Math.hypot(Math.max(Math.abs(t.x - cx), Math.abs(t.x + t.w - cx)), Math.max(Math.abs(t.y - cy), Math.abs(t.y + t.h - cy))))
      const id = discs.length
      const ids = cluster.map((t) => index.get(t)!)
      for (const i of ids) disc[i] = id
      discs.push({ key: c === 0 ? site : `${site}~${cluster[0]!.key}`, site, tiles: ids, cx, cy, realR, uniformR: 0 })
    })
  }
  // One hexagonal lattice for every disc, so discs whose saved tiles interleave (moved by hand) still never overlap:
  // the biggest disc takes its spots first, and the others take the free spots nearest their own centres.
  const U = FAR.uniform, P = U * FAR.cell, RH = P * 0.866
  const blocked = (x: number, y: number) => !!plaza && plaza.w > 0 && Math.abs(x - (plaza.x + plaza.w / 2)) < plaza.w / 2 + P / 2 && Math.abs(y - (plaza.y + plaza.h / 2)) < plaza.h / 2 + P / 2
  const taken = new Set<string>()
  for (const d of discs.slice().sort((p, q) => q.tiles.length - p.tiles.length || (p.key < q.key ? -1 : 1))) {
    const count = d.tiles.length
    const row0 = Math.round(d.cy / RH)
    const col0 = Math.round(d.cx / P - (row0 & 1 ? 0.5 : 0))
    let pts: { x: number; y: number; r: number; a: number; id: string }[] = []
    for (let ring = Math.ceil(Math.sqrt(count / 2.6)) + 3; pts.length < count; ring += 2) {
      pts = []
      for (let row = row0 - ring; row <= row0 + ring; row++) for (let col = col0 - ring; col <= col0 + ring; col++) {
        const id = `${row},${col}`
        const x = (col + (row & 1 ? 0.5 : 0)) * P, y = row * RH
        if (!taken.has(id) && !blocked(x, y)) pts.push({ x, y, r: Math.hypot(x - d.cx, y - d.cy), a: Math.atan2(y - d.cy, x - d.cx), id })
      }
    }
    pts.sort((p, q) => p.r - q.r || p.a - q.a)
    const order = d.tiles.slice().sort((p, q) => Math.hypot(rx[p]! - d.cx, ry[p]! - d.cy) - Math.hypot(rx[q]! - d.cx, ry[q]! - d.cy))
    const used = new Uint8Array(pts.length)
    let first = 0
    order.forEach((i, rank) => {
      while (used[first]) first++
      const a = Math.atan2(ry[i]! - d.cy, rx[i]! - d.cx)
      let best = first, bestCost = Infinity
      for (let j = first, seen = 0; j < pts.length && seen < (rank === 0 ? 1 : 14); j++) {
        if (used[j]) continue
        seen++
        let da = Math.abs(pts[j]!.a - a)
        if (da > Math.PI) da = 2 * Math.PI - da
        const cost = da + (pts[j]!.r - pts[first]!.r) / P
        if (cost < bestCost) {
          bestCost = cost
          best = j
        }
      }
      used[best] = 1
      taken.add(pts[best]!.id)
      const jitter = rank === 0 ? 0 : U * 0.06
      const h = hash(tiles[i]!.key)
      ux[i] = pts[best]!.x + (h - 0.5) * jitter
      uy[i] = pts[best]!.y + (((h * 7919) % 1) - 0.5) * jitter
      d.uniformR = Math.max(d.uniformR, pts[best]!.r + U * 0.72)
    })
  }
  return { discs, disc, ux, uy, rx, ry, rw, rh }
}

/** Where every tile is drawn at rest at a morph (see morphAt): centres and sizes in world px. */
export function geometryAt(f: FarLayout, m: number, out?: Geometry): Geometry {
  const n = f.ux.length
  const g = out && out.x.length === n ? out : { x: new Float64Array(n), y: new Float64Array(n), w: new Float64Array(n), h: new Float64Array(n) }
  const U = FAR.uniform
  for (let i = 0; i < n; i++) {
    g.x[i] = lerp(f.ux[i]!, f.rx[i]!, m)
    g.y[i] = lerp(f.uy[i]!, f.ry[i]!, m)
    g.w[i] = lerp(U, f.rw[i]!, m)
    g.h[i] = lerp(U, f.rh[i]!, m)
  }
  return g
}

/** A disc's drawn radius at a morph. */
export const discRadius = (d: Disc, m: number) => lerp(d.uniformR, d.realR, m)

/** The overview's zoom: the whole library and the plaza on screen, and never closer than FLOOR_MAX. */
export function floorZoom(discs: readonly Disc[], plaza: Rect | undefined, width: number, height: number) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const d of discs) {
    x0 = Math.min(x0, d.cx - d.uniformR)
    y0 = Math.min(y0, d.cy - d.uniformR)
    x1 = Math.max(x1, d.cx + d.uniformR)
    y1 = Math.max(y1, d.cy + d.uniformR)
  }
  if (plaza && plaza.w > 0) {
    x0 = Math.min(x0, plaza.x)
    y0 = Math.min(y0, plaza.y)
    x1 = Math.max(x1, plaza.x + plaza.w)
    y1 = Math.max(y1, plaza.y + plaza.h)
  }
  if (!(x1 > x0) || !width || !height) return { zoom: FLOOR_MAX, centre: { x: 0, y: 0 } }
  return {
    zoom: Math.min(FLOOR_MAX, (width * 0.92) / (x1 - x0), (height * 0.84) / (y1 - y0)),
    centre: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
  }
}

/** The zoom that frames a disc: its drawn diameter fills FAR.fill of the screen's shorter side, at the morph of that zoom. */
export function discZoom(d: Disc, width: number, height: number, floor: number, max: number) {
  const fill = Math.min(width, height) * FAR.fill
  let k = fill / (2 * d.uniformR)
  for (let i = 0; i < 4; i++) k = fill / (2 * discRadius(d, morphAt(k)))
  return clamp(k, floor, max)
}

/** The tile nearest a point in one direction (arrow-key focus in the far view), or -1. */
export function tileToward(g: Geometry, from: number, dx: number, dy: number): number {
  let best = -1, bestCost = Infinity
  for (let i = 0; i < g.x.length; i++) {
    if (i === from) continue
    const ox = g.x[i]! - g.x[from]!, oy = g.y[i]! - g.y[from]!
    const along = ox * dx + oy * dy
    if (along <= 1) continue
    const across = Math.abs(ox * dy - oy * dx)
    const cost = along + across * 2
    if (cost < bestCost) {
      bestCost = cost
      best = i
    }
  }
  return best
}

export const centreOf = (g: Geometry, i: number): Point => ({ x: g.x[i]!, y: g.y[i]! })
