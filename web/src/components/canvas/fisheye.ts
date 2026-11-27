// The fisheye lens on the home canvas's far view: which save the pointer means, and where every tile is drawn while the
// lens works. Pure and free of "@/" imports, so web/tests/fisheye.test.ts runs it under node. The lens never writes a
// position: it only computes where a tile is drawn, relative to where the far view draws it at rest (see far-view.ts).

export type Point = { x: number; y: number }
/** Tiles as the far view draws them at rest: centres and sizes in world px, by tile index. */
export type Geometry = { x: Float64Array; y: Float64Array; w: Float64Array; h: Float64Array }

/**
 * How big the lens makes the save under it, in one place to tune: its width on screen inside a framed disc and in the
 * overview's preview, and the share of the canvas's shorter side it never exceeds in either dimension (a page two screens
 * tall reaches that bound at its own aspect instead of narrowing). It may grow past its 100% size: it is drawn from the
 * full capture.
 */
export const LENS_SIZE = { disc: 400, overview: 280, bound: 0.45 } as const
/** However small the room, the lens grows the save it is on at least this much (within the viewport bound). */
export const LENS_MIN = 1.3
/** Radius of influence in tile pitches, inside a disc and in the overview. */
export const LENS_RADIUS = 3
export const LENS_PREVIEW_RADIUS = 2
/** The cursor's proxy: a square this wide on screen, never wider than half a tile. */
const PROXY_PX = 28
/** The save the lens is on keeps it until another's ghost box takes this much more of the proxy. */
export const PROXY_KEEP = 1.25
/** Other discs' opacity while one is framed. */
export const LENS_DIM = 0.12
/**
 * Inside a framed disc, the least of every save near the lens that stays in view, so each still shows an edge to point
 * at: neighbours are pushed apart first, and only past this does the centre save grow less.
 */
export const LENS_SHOWN = 0.1
/** Passes that push overlapping neighbours apart, and how far from the lens's save they reach (in radii). */
const PART_PASSES = 12
const PART_REACH = 2.2
/** The lens's motion: no bounce, so a save grown several times never wobbles, and a little longer than a third of a second for the travel. */
export const LENS_SPRING = { bounce: 0, duration: 380 }

/**
 * The save the pointer means, as a tile index or -1. Each tile has a ghost box at its resting place, grown by pad so the
 * boxes of a disc meet; the pointer is a proxy square; the tile whose ghost box covers most of the proxy wins. The ghost
 * boxes never move, so a tile the lens draws larger cannot take the pointer from its neighbours. The current tile keeps
 * the lens until another covers PROXY_KEEP times as much, so a pointer on a boundary does not flicker. width is a resting
 * tile's width (the proxy is never wider than half of it); allow leaves out the tiles the pointer may not mean.
 */
export function pickTile(g: Geometry, world: Point, zoom: number, current: number, opts: { pad: number; width: number; allow?: (i: number) => boolean }): number {
  const half = Math.min(PROXY_PX / zoom, opts.width / 2) / 2
  const x0 = world.x - half, x1 = world.x + half, y0 = world.y - half, y1 = world.y + half
  let best = -1
  let bestArea = 0
  let currentArea = 0
  for (let i = 0; i < g.x.length; i++) {
    const hw = g.w[i]! / 2 + opts.pad
    const w = Math.min(x1, g.x[i]! + hw) - Math.max(x0, g.x[i]! - hw)
    if (w <= 0) continue
    const hh = g.h[i]! / 2 + opts.pad
    const h = Math.min(y1, g.y[i]! + hh) - Math.max(y0, g.y[i]! - hh)
    if (h <= 0 || (opts.allow && !opts.allow(i))) continue
    const area = w * h
    if (i === current) currentArea = area
    if (area > bestArea) {
      bestArea = area
      best = i
    }
  }
  return current >= 0 && currentArea > 0 && currentArea * PROXY_KEEP >= bestArea ? current : best
}

const TABLE = 256
/**
 * Gaussian falloff, measured from the reference: exp(-4u²), shifted and scaled to run from 1 at the centre to 0 at the edge,
 * and raised to 1.2 so the next ring takes 58% of the centre's growth, as in the reference.
 */
const FALLOFF = Float64Array.from({ length: TABLE + 1 }, (_, i) => {
  const u = i / TABLE
  return ((Math.exp(-4 * u * u) - Math.exp(-4)) / (1 - Math.exp(-4))) ** 1.2
})
const sample = (table: Float64Array, u: number) => {
  if (u >= 1) return table[TABLE]!
  const p = u * TABLE
  const i = Math.floor(p)
  return table[i]! + (table[i + 1]! - table[i]!) * (p - i)
}

export type LensInput = {
  geometry: Geometry
  /** Each tile's disc, by tile index. */
  cluster: ArrayLike<number>
  /** Each disc's centre. */
  centres: readonly Point[]
  /** The tile under the lens, or -1. */
  target: number
  /** 0 to 1: the toggle's and the zoom's share of the lens. */
  strength: number
  /** The width the centre save grows to on screen, in px (LENS_SIZE.disc or LENS_SIZE.overview). */
  centre: number
  /** In a framed disc that fits the screen: the screen in world px, which every save keeps `shown` of itself on. */
  room?: { x0: number; y0: number; x1: number; y1: number }
  /** In a framed disc (LENS_SHOWN): the least of every save near the lens that stays in view; neighbours are parted. */
  shown?: number
  /** Radius of influence in world px. */
  radius: number
  zoom: number
  /** The canvas in screen px: the centre save never exceeds LENS_SIZE.bound of its shorter side. */
  width: number
  height: number
}

/**
 * Each tile's drawn offset (world px) and scale: x, y and s in runs of three. Tiles at rest are 0, 0, 1. The centre save's
 * magnification is chosen for the screen (its centre width, within the viewport bound, as far as leaves every save in view), and every ring
 * scales from it on the same falloff, so the centre is always the largest and each ring steps down.
 */
export function lensTargets(input: LensInput, out = new Float64Array(input.geometry.x.length * 3)): Float64Array {
  const { geometry: g, cluster, centres, target, strength, radius: rw, zoom, width, height, centre, room, shown } = input
  const n = g.x.length
  for (let i = 0; i < n; i++) {
    out[i * 3] = 0
    out[i * 3 + 1] = 0
    out[i * 3 + 2] = 1
  }
  if (target < 0 || strength <= 0) return out
  const cx = g.x[target]!
  const cy = g.y[target]!
  const own = cluster[target]!
  const tw = g.w[target]! * zoom, th = g.h[target]! * zoom
  const bound = LENS_SIZE.bound * Math.min(width, height)
  // The push keeps area: a ring at radius r moves out to g(r), with g(r)^2 = r^2 + C(r) and C the extra area inside r.
  const area = new Float64Array(TABLE + 1)
  const grow = (magnify: number) => {
    for (let j = 1; j <= TABLE; j++) {
      const s0 = 1 + (magnify - 1) * FALLOFF[j - 1]! * strength
      const s1 = 1 + (magnify - 1) * FALLOFF[j]! * strength
      area[j] = area[j - 1]! + (((j - 1) / TABLE) * (s0 * s0 - 1) + (j / TABLE) * (s1 * s1 - 1)) / TABLE
    }
  }
  const moat = 0.06 * rw
  const shift = (u: number) => rw * (Math.sqrt(u * u + sample(area, u)) - u) + moat * strength * Math.min(1, u / 0.35)
  let magnify = Math.max(1, Math.min(Math.max(LENS_MIN, centre / tw), bound / tw, bound / th))
  grow(magnify)
  // Inside a framed disc neighbours part: the saves near the lens are pushed apart until none overlap (the save the lens
  // is on stays put), and the centre grows only as far as leaves `shown` of every save in view, uncovered and, when the
  // disc fits the screen (`room`), on it. So the disc bulges past its resting edge but every save shows an edge.
  const mine: number[] = []
  if (shown !== undefined) for (let i = 0; i < n; i++) if (cluster[i] === own) mine.push(i)
  // The saves the parting moves, by their place in `mine`: only these pairs are ever checked.
  const near = mine.flatMap((i, a) => (Math.hypot(g.x[i]! - cx, g.y[i]! - cy) < rw * PART_REACH ? [a] : []))
  const rects = new Float64Array(mine.length * 5)
  const overlap = (a: number, b: number, axis: 0 | 1) =>
    Math.min(rects[a * 5 + axis]! + rects[a * 5 + 2 + axis]!, rects[b * 5 + axis]! + rects[b * 5 + 2 + axis]!) - Math.max(rects[a * 5 + axis]! - rects[a * 5 + 2 + axis]!, rects[b * 5 + axis]! - rects[b * 5 + 2 + axis]!)
  const gap = rw * 0.02
  // Pairs are found by sweeping saves in order of their left edge, so only saves that meet are compared.
  const parted = Uint32Array.from(near)
  const rank = new Uint32Array(mine.length)
  near.forEach((a, p) => (rank[a] = p))
  const partedLefts = new Float64Array(near.length)
  const every = Uint32Array.from(mine.keys()), everyLefts = new Float64Array(mine.length)
  const sweep = (order: Uint32Array, lefts: Float64Array, pair: (a: number, b: number) => void, reach: number) => {
    // An insertion sort: between passes the order barely changes.
    for (let p = 0; p < order.length; p++) {
      const a = order[p]!, l = rects[a * 5]! - rects[a * 5 + 2]!
      let q = p
      for (; q > 0 && lefts[q - 1]! > l; q--) {
        order[q] = order[q - 1]!
        lefts[q] = lefts[q - 1]!
      }
      order[q] = a
      lefts[q] = l
    }
    for (let p = 0; p < order.length; p++) {
      const a = order[p]!, edge = rects[a * 5]! + rects[a * 5 + 2]! + reach
      const top = rects[a * 5 + 1]! - rects[a * 5 + 3]! - reach, bottom = rects[a * 5 + 1]! + rects[a * 5 + 3]! + reach
      for (let q = p + 1; q < order.length && lefts[q]! < edge; q++) {
        const b = order[q]!
        if (rects[b * 5 + 1]! + rects[b * 5 + 3]! > top && rects[b * 5 + 1]! - rects[b * 5 + 3]! < bottom) pair(a, b)
      }
    }
  }
  const part = (a: number, b: number, fa: number) => {
    const ox = overlap(a, b, 0) + gap, oy = overlap(a, b, 1) + gap
    if (ox <= 0 || oy <= 0) return false
    const axis = ox < oy ? 0 : 1, push = axis ? oy : ox
    const dir = Math.sign(rects[b * 5 + axis]! - rects[a * 5 + axis]!) || 1
    rects[a * 5 + axis] = rects[a * 5 + axis]! - dir * push * fa
    rects[b * 5 + axis] = rects[b * 5 + axis]! + dir * push * (1 - fa)
    return true
  }
  // A save pushed against the screen's edge stops with an edge of itself still on it, and overlaps instead.
  const keepOn = () => {
    let moved = false
    // Each axis keeps `shown` of the save on the screen, or its square root at a corner, where both are cut.
    const clamp = (a: number, axis: 0 | 1, keep: number) => {
      const half = rects[a * 5 + 2 + axis]!, lo = (axis ? room!.y0 : room!.x0) - half + 2 * half * keep, hi = (axis ? room!.y1 : room!.x1) + half - 2 * half * keep
      const c = rects[a * 5 + axis]!
      if (c >= lo && c <= hi) return false
      rects[a * 5 + axis] = Math.min(hi, Math.max(lo, c))
      return true
    }
    if (room) mine.forEach((_, a) => {
      if (mine[a] === target) return
      const x = clamp(a, 0, shown!), y = clamp(a, 1, shown!)
      if (x && y) {
        clamp(a, 0, Math.sqrt(shown!))
        clamp(a, 1, Math.sqrt(shown!))
      }
      if (x || y) moved = true
    })
    return moved
  }
  const place = () => {
    mine.forEach((i, a) => {
      const dx = g.x[i]! - cx, dy = g.y[i]! - cy, r = Math.hypot(dx, dy), u = r / rw
      const s = u < 1 ? 1 + (magnify - 1) * sample(FALLOFF, u) * strength : 1, d = r > 1e-6 ? shift(u) / r : 0
      rects.set([g.x[i]! + dx * d, g.y[i]! + dy * d, (g.w[i]! * s) / 2, (g.h[i]! * s) / 2, s], a * 5)
    })
    for (let pass = 0; pass < PART_PASSES; pass++) {
      let moved = false
      // The sweep only finds the pairs close enough to meet; they are parted in the order of `near`, on live rects.
      const pairs: number[] = []
      sweep(parted, partedLefts, (a, b) => {
        const p = rank[a]!, q = rank[b]!
        pairs.push(p < q ? p * near.length + q : q * near.length + p)
      }, gap + rw * 0.1)
      for (const k of Float64Array.from(pairs).sort()) {
        const a = near[Math.floor(k / near.length)]!, b = near[k % near.length]!
        if (part(a, b, mine[a] === target ? 0 : mine[b] === target ? 1 : 0.5)) moved = true
      }
      if (keepOn()) moved = true
      if (!moved) break
    }
    const t = mine.indexOf(target)
    for (const a of near) if (a !== t) part(t, a, 0)
    keepOn()
  }
  /** After placing: the most of any save hidden, off the screen or, on it, under saves drawn over it (as large or larger). */
  const hidden = () => {
    place()
    const x0 = room?.x0 ?? -Infinity, x1 = room?.x1 ?? Infinity, y0 = room?.y0 ?? -Infinity, y1 = room?.y1 ?? Infinity
    // The part of save a on the screen, and of that the part also inside save b.
    const seen = (a: number, b = -1) => {
      let l = Math.max(rects[a * 5]! - rects[a * 5 + 2]!, x0), r = Math.min(rects[a * 5]! + rects[a * 5 + 2]!, x1)
      let t = Math.max(rects[a * 5 + 1]! - rects[a * 5 + 3]!, y0), u = Math.min(rects[a * 5 + 1]! + rects[a * 5 + 3]!, y1)
      if (b >= 0) {
        l = Math.max(l, rects[b * 5]! - rects[b * 5 + 2]!)
        r = Math.min(r, rects[b * 5]! + rects[b * 5 + 2]!)
        t = Math.max(t, rects[b * 5 + 1]! - rects[b * 5 + 3]!)
        u = Math.min(u, rects[b * 5 + 1]! + rects[b * 5 + 3]!)
      }
      return Math.max(0, r - l) * Math.max(0, u - t)
    }
    const shows = Float64Array.from(mine, (_, a) => seen(a))
    sweep(every, everyLefts, (a, b) => {
      const over = rects[b * 5 + 4]! > rects[a * 5 + 4]! || (rects[b * 5 + 4] === rects[a * 5 + 4] && b > a)
      if (over) shows[a] = shows[a]! - seen(a, b)
      else shows[b] = shows[b]! - seen(b, a)
    }, 0)
    let worst = 0
    for (let a = 0; a < mine.length; a++) worst = Math.max(worst, 1 - Math.max(0, shows[a]!) / (4 * rects[a * 5 + 2]! * rects[a * 5 + 3]!))
    return worst
  }
  if (shown !== undefined && hidden() > 1 - shown + 1e-6) {
    let lo = Math.min(magnify, LENS_MIN), hi = magnify
    for (let step = 0; step < 8; step++) {
      magnify = (lo + hi) / 2
      grow(magnify)
      if (hidden() > 1 - shown + 1e-6) hi = magnify
      else lo = magnify
    }
    magnify = lo
    grow(magnify)
  }
  // Neighbouring discs slide away as whole units, so they keep their shape.
  const slide = centres.map((c, k) => {
    if (k === own) return [0, 0] as const
    const dx = c.x - cx, dy = c.y - cy, r = Math.hypot(dx, dy), u = r / rw
    if (u >= 6 || r < 1e-6) return [0, 0] as const
    const fade = Math.min(1, Math.max(0, (u - 3) / 3))
    const d = shift(u) * (1 - fade * fade * (3 - 2 * fade))
    return [(dx / r) * d, (dy / r) * d] as const
  })
  for (let i = 0; i < n; i++) {
    if (cluster[i] !== own) {
      const [ox, oy] = slide[cluster[i]!]!
      out[i * 3] = ox
      out[i * 3 + 1] = oy
      continue
    }
    const dx = g.x[i]! - cx, dy = g.y[i]! - cy
    const r = Math.hypot(dx, dy), u = r / rw
    const s = u < 1 ? 1 + (magnify - 1) * sample(FALLOFF, u) * strength : 1
    const d = r > 1e-6 ? shift(u) : 0
    out[i * 3] = r > 1e-6 ? (dx / r) * d : 0
    out[i * 3 + 1] = r > 1e-6 ? (dy / r) * d : 0
    out[i * 3 + 2] = s
  }
  if (mine.length) {
    place()
    mine.forEach((i, a) => {
      out[i * 3] = rects[a * 5]! - g.x[i]!
      out[i * 3 + 1] = rects[a * 5 + 1]! - g.y[i]!
    })
  }
  return out
}

/** A spring, exact for any dt: [a, b, c, d] with x' = a x + b v and v' = c x + d v. */
export function springCoefficients(dt: number, spring = LENS_SPRING): [number, number, number, number] {
  const w = (2 * Math.PI) / spring.duration, z = 1 - spring.bounce, decay = Math.exp(-z * w * dt)
  if (z >= 1) return [decay * (1 + w * dt), decay * dt, -decay * w * w * dt, decay * (1 - w * dt)]
  const wd = w * Math.sqrt(1 - z * z), cos = Math.cos(wd * dt), sin = Math.sin(wd * dt)
  return [decay * (cos + ((z * w) / wd) * sin), (decay * sin) / wd, (-decay * sin * w * w) / wd, decay * (cos - ((z * w) / wd) * sin)]
}
