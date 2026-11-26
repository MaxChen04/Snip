// The home canvas's far view: below reading size every save is drawn on one canvas, whole and at its real shape, at its
// saved place and size, in its site's disc (the one-time repack packed real-shaped tiles into a disc per site). The DOM
// tiles take over at reading size with nothing moving. Pure and free of "@/" imports, so web/tests/far-view.test.ts runs
// it under node. Nothing here writes a position.

import type { Geometry } from "./fisheye"
import { COLUMN, GAP, SITE_GAP, type Placement, type Rect } from "./home-layout"

/** The far view's sizes, in screen px: a resting tile's width (every tile is COLUMN world px wide). */
export const FAR = {
  /** The overview never draws a tile narrower than this: the floor stops here, and a bigger library is panned. */
  overviewPx: 56,
  /** A framed disc shows its tiles at least this wide (a big site does not fit whole), and at most insideMaxPx. */
  insidePx: 96,
  insideMaxPx: 120,
  /** The lens is at full strength while tiles are under fullPx on screen, and gone at readPx. */
  fullPx: 110,
  readPx: 175,
  /** A framed disc fills this share of the screen's shorter side when it fits. */
  fill: 0.84,
}
/** The camera's spring between the overview and a disc: no bounce. */
export const CAMERA_SPRING = { bounce: 0, duration: 560 }
/**
 * At this zoom the lens is gone, so the drawn field and the DOM tiles show the same thing: the DOM tiles take over from
 * here (and tiles can be moved), with the drawing kept under them up to BAND_ZOOM while their images load.
 */
export const HANDOVER_ZOOM = 0.75
export const BAND_ZOOM = HANDOVER_ZOOM * 1.25
/** Zooming out below this share of a framed disc's zoom returns to the overview. */
export const LEAVE_SHARE = 0.7
/** The overview never needs to be closer than this to fit a library. */
const FLOOR_MAX = 0.25
/** Half the space between neighbours: the ghost boxes grow by this, so a disc's boxes meet. */
export const GHOST_PAD = GAP / 2
/** The pitch between neighbouring tiles (the lens's radius is a number of these). */
export const PITCH = COLUMN + GAP
/** Every save keeps a copy this wide on the atlas pages: it covers a tile drawn up to this many device px wide. */
export const SMALL_W = 128
/** The widths sharper copies are made at (the file's own width caps them): a few sizes, so a zoom reuses one. */
export const SHARP_SIZES = [152, 181, 215, 256, 304, 362, 431, 512, 609, 724, 861, 1024] as const

/**
 * The copy a save drawn this many device px wide is drawn from: 0 for its atlas copy (SMALL_W covers it), else the
 * smallest sharper width that covers it, or the largest there is. A save is never drawn from a copy narrower than it is
 * on the screen when the file has the pixels.
 */
export function sourceFor(devicePx: number): number {
  if (devicePx <= SMALL_W) return 0
  return SHARP_SIZES.find((w) => w >= devicePx) ?? SHARP_SIZES[SHARP_SIZES.length - 1]!
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const smooth = (t: number) => {
  const u = clamp(t, 0, 1)
  return u * u * (3 - 2 * u)
}

/** The zoom's share of the lens: 1 while tiles are under fullPx on screen, easing to 0 at readPx. */
export const lensGate = (zoom: number) => 1 - smooth((COLUMN * zoom - FAR.fullPx) / (FAR.readPx - FAR.fullPx))
export const isFar = (zoom: number) => zoom < HANDOVER_ZOOM

const apart = (a: Rect, b: Rect) => Math.hypot(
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
  /** The centre of its tiles' bounds: framing centres on it. */
  cx: number
  cy: number
  /** The distance from the centre to its farthest tile corner. */
  r: number
}

export type FarLayout = {
  discs: Disc[]
  /** Each tile's disc, by tile index. */
  disc: Int32Array
  /** Where each tile is drawn: its saved centre and size, as its DOM tile has them. */
  geometry: Geometry
}

/** The discs: a disc is a site's cluster (SITE_GAP apart, as the site labels count them), drawn where its tiles are saved. */
export function farLayout(tiles: readonly Placement[], siteOf: (tile: Placement) => string): FarLayout {
  const n = tiles.length
  const disc = new Int32Array(n)
  const geometry: Geometry = { x: new Float64Array(n), y: new Float64Array(n), w: new Float64Array(n), h: new Float64Array(n) }
  const index = new Map<Placement, number>()
  const bySite = new Map<string, Placement[]>()
  tiles.forEach((t, i) => {
    index.set(t, i)
    geometry.x[i] = t.x + t.w / 2
    geometry.y[i] = t.y + t.h / 2
    geometry.w[i] = t.w
    geometry.h[i] = t.h
    const site = siteOf(t)
    const list = bySite.get(site)
    if (list) list.push(t)
    else bySite.set(site, [t])
  })
  const discs: Disc[] = []
  for (const [site, own] of bySite) {
    clustersOf(own).sort((a, b) => b.length - a.length).forEach((cluster, c) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (const t of cluster) {
        x0 = Math.min(x0, t.x)
        y0 = Math.min(y0, t.y)
        x1 = Math.max(x1, t.x + t.w)
        y1 = Math.max(y1, t.y + t.h)
      }
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
      let r = 0
      for (const t of cluster) r = Math.max(r, Math.hypot(Math.max(Math.abs(t.x - cx), Math.abs(t.x + t.w - cx)), Math.max(Math.abs(t.y - cy), Math.abs(t.y + t.h - cy))))
      const ids = cluster.map((t) => index.get(t)!)
      for (const i of ids) disc[i] = discs.length
      discs.push({ key: c === 0 ? site : `${site}~${cluster[0]!.key}`, site, tiles: ids, cx, cy, r })
    })
  }
  return { discs, disc, geometry }
}

/**
 * The overview's zoom: the whole library and the plaza on screen, never closer than FLOOR_MAX, and never so far that a
 * tile is narrower than FAR.overviewPx (a library too big for that is panned at the floor).
 */
export function floorZoom(discs: readonly Disc[], plaza: Rect | undefined, width: number, height: number) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const d of discs) {
    x0 = Math.min(x0, d.cx - d.r)
    y0 = Math.min(y0, d.cy - d.r)
    x1 = Math.max(x1, d.cx + d.r)
    y1 = Math.max(y1, d.cy + d.r)
  }
  if (plaza && plaza.w > 0) {
    x0 = Math.min(x0, plaza.x)
    y0 = Math.min(y0, plaza.y)
    x1 = Math.max(x1, plaza.x + plaza.w)
    y1 = Math.max(y1, plaza.y + plaza.h)
  }
  if (!(x1 > x0) || !width || !height) return { zoom: FLOOR_MAX, centre: { x: 0, y: 0 } }
  return {
    zoom: clamp(Math.min((width * 0.92) / (x1 - x0), (height * 0.84) / (y1 - y0)), FAR.overviewPx / COLUMN, FLOOR_MAX),
    centre: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
  }
}

/**
 * The lens's room in a framed disc that fits the screen (see LensInput.room): the rim nearest the save, and how far past
 * it the outer ring may be pushed while part of it still shows on the screen's shorter side. A disc larger than the
 * screen shows no rim to keep, so the lens has no such limit there.
 */
export function discRoom(d: Disc, x: number, y: number, zoom: number, width: number, height: number) {
  const side = Math.min(width, height) / 2 / zoom
  if (d.r > side) return undefined
  return { rim: Math.max(PITCH, d.r - Math.hypot(x - d.cx, y - d.cy)), margin: side - d.r + PITCH * 0.75 }
}

/**
 * The zoom that frames a disc: it fills FAR.fill of the screen's shorter side if its tiles are then at least
 * FAR.insidePx wide; a bigger site is framed at that size around its centre instead, and a small one no closer than
 * FAR.insideMaxPx, so the lens stays full.
 */
export function discZoom(d: Disc, width: number, height: number, floor: number, max: number) {
  const fit = (Math.min(width, height) * FAR.fill) / (2 * Math.max(d.r, 1))
  return clamp(fit, Math.max(floor, FAR.insidePx / COLUMN), Math.min(max, FAR.insideMaxPx / COLUMN))
}

/**
 * Where the camera centres a framed disc: its centre, moved only as far as keeps the save that framed it (its centre and
 * size in world px) on the screen with a 24 px margin, so a big site framed from an outer save keeps that save in view.
 */
export function frameCentre(d: Disc, zoom: number, width: number, height: number, save?: { x: number; y: number; w: number; h: number }) {
  if (!save) return { x: d.cx, y: d.cy }
  const margin = 24 / zoom
  const rx = Math.max(0, width / 2 / zoom - save.w / 2 - margin), ry = Math.max(0, height / 2 / zoom - save.h / 2 - margin)
  return { x: clamp(d.cx, save.x - rx, save.x + rx), y: clamp(d.cy, save.y - ry, save.y + ry) }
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

