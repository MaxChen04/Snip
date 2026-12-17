// Ported from the Wonder prototype "Snip Hero App Window coded". The sample library is exported from one local capture
// by web/scripts/sample-library.ts: the canvas layout and sprite sheets below, and the data the inspector opens on a click.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { PUBLIC_SITE } from "@/lib/site"
import SAMPLE from "./sample-library.json"

// Layout effects measure real DOM boxes; during prerendering there is none, so
// they degrade to passive effects instead of warning about SSR.
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect

const IC: Record<string, (string | Record<string, string>)[][]> = {"search":[["path",{"d":"M17 17L21 21"}],["path",{"d":"M19 11C19 6.58 15.42 3 11 3C6.58 3 3 6.58 3 11C3 15.42 6.58 19 11 19C15.42 19 19 15.42 19 11Z"}]],"mcp":[["path",{"d":"M3.5 11.75L11.67 3.58C12.78 2.47 14.57 2.47 15.67 3.58C16.78 4.68 16.78 6.47 15.67 7.58M15.67 7.58L9.5 13.75M15.67 7.58C16.78 6.47 18.57 6.47 19.67 7.58C20.78 8.68 20.78 10.47 19.67 11.58L12.71 18.54C12.32 18.93 12.32 19.57 12.71 19.96L14 21.25"}],["path",{"d":"M17.5 9.75L11.33 15.92C10.22 17.03 8.43 17.03 7.33 15.92C6.22 14.82 6.22 13.03 7.33 11.92L13.5 5.75"}]],"plus":[["path",{"d":"M12 4V20"}],["path",{"d":"M20 12L4 12"}]],"grid":[["path",{"d":"M3.89 9.66C4.39 10 5.1 10 6.5 10C7.9 10 8.61 10 9.11 9.66C9.33 9.52 9.52 9.33 9.66 9.11C10 8.61 10 7.9 10 6.5C10 5.1 10 4.39 9.66 3.89C9.52 3.67 9.33 3.48 9.11 3.34C8.61 3 7.9 3 6.5 3C5.1 3 4.39 3 3.89 3.34C3.67 3.48 3.48 3.67 3.34 3.89C3 4.39 3 5.1 3 6.5C3 7.9 3 8.61 3.34 9.11C3.48 9.33 3.67 9.52 3.89 9.66Z"}],["path",{"d":"M14.89 9.66C15.39 10 16.1 10 17.5 10C18.9 10 19.61 10 20.11 9.66C20.33 9.52 20.52 9.33 20.66 9.11C21 8.61 21 7.9 21 6.5C21 5.1 21 4.39 20.66 3.89C20.52 3.67 20.33 3.48 20.11 3.34C19.61 3 18.9 3 17.5 3C16.1 3 15.39 3 14.89 3.34C14.67 3.48 14.48 3.67 14.34 3.89C14 4.39 14 5.1 14 6.5C14 7.9 14 8.61 14.34 9.11C14.48 9.33 14.67 9.52 14.89 9.66Z"}],["path",{"d":"M3.89 20.66C4.39 21 5.1 21 6.5 21C7.9 21 8.61 21 9.11 20.66C9.33 20.52 9.52 20.33 9.66 20.11C10 19.61 10 18.9 10 17.5C10 16.1 10 15.39 9.66 14.89C9.52 14.67 9.33 14.48 9.11 14.34C8.61 14 7.9 14 6.5 14C5.1 14 4.39 14 3.89 14.34C3.67 14.48 3.48 14.67 3.34 14.89C3 15.39 3 16.1 3 17.5C3 18.9 3 19.61 3.34 20.11C3.48 20.33 3.67 20.52 3.89 20.66Z"}],["path",{"d":"M14.89 20.66C15.39 21 16.1 21 17.5 21C18.9 21 19.61 21 20.11 20.66C20.33 20.52 20.52 20.33 20.66 20.11C21 19.61 21 18.9 21 17.5C21 16.1 21 15.39 20.66 14.89C20.52 14.67 20.33 14.48 20.11 14.34C19.61 14 18.9 14 17.5 14C16.1 14 15.39 14 14.89 14.34C14.67 14.48 14.48 14.67 14.34 14.89C14 15.39 14 16.1 14 17.5C14 18.9 14 19.61 14.34 20.11C14.48 20.33 14.67 20.52 14.89 20.66Z"}]],"globe":[["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M8 12C8 18 12 22 12 22C12 22 16 18 16 12C16 6 12 2 12 2C12 2 8 6 8 12Z"}],["path",{"d":"M21 15H3"}],["path",{"d":"M21 9H3"}]],"file":[["path",{"d":"M8 7L16 7"}],["path",{"d":"M8 11L12 11"}],["path",{"d":"M13 21.5V21C13 18.17 13 16.76 13.88 15.88C14.76 15 16.17 15 19 15H19.5M20 13.34V10C20 6.23 20 4.34 18.83 3.17C17.66 2 15.77 2 12 2C8.23 2 6.34 2 5.17 3.17C4 4.34 4 6.23 4 10L4 14.54C4 17.79 4 19.41 4.89 20.51C5.07 20.73 5.27 20.93 5.49 21.11C6.59 22 8.21 22 11.46 22C12.16 22 12.51 22 12.84 21.89C12.9 21.86 12.97 21.84 13.03 21.8C13.34 21.66 13.59 21.41 14.09 20.91L18.83 16.17C19.41 15.59 19.7 15.3 19.85 14.94C20 14.57 20 14.16 20 13.34Z"}]],"sections":[["path",{"d":"M3.89 20.11C2.5 18.72 2.5 16.48 2.5 12C2.5 7.52 2.5 5.28 3.89 3.89C5.28 2.5 7.52 2.5 12 2.5C16.48 2.5 18.72 2.5 20.11 3.89C21.5 5.28 21.5 7.52 21.5 12C21.5 16.48 21.5 18.72 20.11 20.11C18.72 21.5 16.48 21.5 12 21.5C7.52 21.5 5.28 21.5 3.89 20.11Z"}],["path",{"d":"M2.5 9L21.5 9"}],["path",{"d":"M8 21.5L8 9"}]],"play":[["path",{"d":"M18.89 12.85C18.54 14.19 16.87 15.14 13.53 17.04C10.3 18.87 8.68 19.79 7.38 19.42C6.84 19.27 6.35 18.98 5.96 18.58C5 17.61 5 15.74 5 12C5 8.26 5 6.39 5.96 5.42C6.35 5.02 6.84 4.73 7.38 4.58C8.68 4.21 10.3 5.13 13.53 6.96C16.87 8.86 18.54 9.81 18.89 11.15C19.04 11.71 19.04 12.29 18.89 12.85Z"}]],"image":[["circle",{"cx":"7.5","cy":"7.5","r":"1.5"}],["path",{"d":"M2.5 12C2.5 7.52 2.5 5.28 3.89 3.89C5.28 2.5 7.52 2.5 12 2.5C16.48 2.5 18.72 2.5 20.11 3.89C21.5 5.28 21.5 7.52 21.5 12C21.5 16.48 21.5 18.72 20.11 20.11C18.72 21.5 16.48 21.5 12 21.5C7.52 21.5 5.28 21.5 3.89 20.11C2.5 18.72 2.5 16.48 2.5 12Z"}],["path",{"d":"M5 21C9.37 15.78 14.27 8.88 21.5 13.54"}]],"layers":[["path",{"d":"M8.64 3.15L6.94 3.93C4.31 5.15 3 5.75 3 6.75C3 7.75 4.31 8.35 6.94 9.57L8.64 10.35C10.3 11.12 11.12 11.5 12 11.5C12.88 11.5 13.7 11.12 15.36 10.35L17.06 9.57C19.69 8.35 21 7.75 21 6.75C21 5.75 19.69 5.15 17.06 3.93L15.36 3.15C13.7 2.38 12.88 2 12 2C11.12 2 10.3 2.38 8.64 3.15Z"}],["path",{"d":"M20.79 11.1C20.93 11.3 21 11.5 21 11.73C21 12.71 19.69 13.31 17.06 14.51L15.36 15.28C13.7 16.04 12.88 16.41 12 16.41C11.12 16.41 10.3 16.04 8.64 15.28L6.94 14.51C4.31 13.31 3 12.71 3 11.73C3 11.5 3.07 11.3 3.21 11.1"}],["path",{"d":"M20.38 16.27C20.79 16.6 21 16.93 21 17.32C21 18.3 19.69 18.9 17.06 20.09L15.36 20.87C13.7 21.62 12.88 22 12 22C11.12 22 10.3 21.62 8.64 20.87L6.94 20.09C4.31 18.9 3 18.3 3 17.32C3 16.93 3.21 16.6 3.62 16.27"}]],"cursor":[["path",{"d":"M9.8 4.63L15.84 6.99C19.32 8.35 21.06 9.03 21 10.11C20.94 11.19 19.13 11.69 15.49 12.68C14.41 12.97 13.87 13.12 13.5 13.5C13.12 13.87 12.97 14.41 12.68 15.49C11.69 19.12 11.19 20.94 10.11 21C9.03 21.06 8.35 19.32 6.99 15.84L4.63 9.8C3.2 6.16 2.49 4.34 3.41 3.41C4.34 2.49 6.16 3.2 9.8 4.63Z"}]],"hand":[["path",{"d":"M18.5 11.5V8.75C18.5 7.78 19.28 7 20.25 7C21.22 7 22 7.78 22 8.75V14.8C22 18.78 18.78 22 14.8 22H12.06M8 14L5.62 11.22C5.22 10.76 4.65 10.5 4.05 10.5H3.92C2.86 10.5 2 11.36 2 12.42C2 12.8 2.11 13.17 2.32 13.48L5.78 18.67C7.17 20.75 9.5 22 12 22"}],["path",{"d":"M18.5 8.5V5.75C18.5 4.78 17.72 4 16.75 4C15.78 4 15 4.78 15 5.75V10.5"}],["path",{"d":"M15 10.5V3.75C15 2.78 14.22 2 13.25 2C12.28 2 11.5 2.78 11.5 3.75V10"}],["path",{"d":"M11.5 10V5.75C11.5 4.78 10.72 4 9.75 4C8.78 4 8 4.78 8 5.75V14"}]],"lens":[["path",{"d":"M18.5 19.12L21 21.62M20 15.12C20 12.08 17.54 9.62 14.5 9.62C11.46 9.62 9 12.08 9 15.12C9 18.16 11.46 20.62 14.5 20.62C17.54 20.62 20 18.16 20 15.12Z"}],["path",{"d":"M14.5 13.12V17.12M16.5 15.12H12.5"}],["path",{"d":"M10 3.62H14M3 10.62V14.62M6.5 21.62C4.57 21.62 3 20.05 3 18.12M17.5 3.62C19.43 3.62 21 5.19 21 7.12M3 7.12C3 5.19 4.57 3.62 6.5 3.62"}]],"minus":[["path",{"d":"M20 12L4 12"}]],"full":[["path",{"d":"M15.5 21C16.9 21 17.59 21 18.16 20.83C19.44 20.44 20.44 19.44 20.83 18.16C21 17.59 21 16.9 21 15.5M21 8.5C21 7.1 21 6.41 20.83 5.84C20.44 4.56 19.44 3.56 18.16 3.17C17.59 3 16.9 3 15.5 3M8.5 21C7.1 21 6.41 21 5.84 20.83C4.56 20.44 3.56 19.44 3.17 18.16C3 17.59 3 16.9 3 15.5M3 8.5C3 7.1 3 6.41 3.17 5.84C3.56 4.56 4.56 3.56 5.84 3.17C6.41 3 7.1 3 8.5 3"}]],"x":[["path",{"d":"M19 19L5 5"}],["path",{"d":"M19 5L5 19"}]]}

function Icon({ d, w = 2 }: { d: (string | Record<string, string>)[][]; w?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="block size-full">
      {d.map(([tag, a], i) => (tag === "circle" ? <circle key={i} {...(a as object)} /> : tag === "rect" ? <rect key={i} {...(a as object)} /> : <path key={i} {...(a as object)} />))}
    </svg>
  )
}

type Tile = [key: string, x: number, y: number, h: number, disc: number, label: string, sheet: number, sx: number, sy: number, sw: number, sh: number]
const TILES = SAMPLE.tiles as Tile[]
const SITES = SAMPLE.sites
/** A tile's picture from its sprite sheet, as the background of a box the tile's size. */
function shot([, , , , , , s, x, y, w, h]: Tile) {
  const sheet = SAMPLE.sheets[s]
  return {
    backgroundImage: `url(${sheet.src})`,
    backgroundSize: `${(sheet.w / w) * 100}% ${(sheet.h / h) * 100}%`,
    backgroundPosition: `${(x / (sheet.w - w)) * 100}% ${(y / (sheet.h - h)) * 100}%`,
  }
}

const LENS_TABLE = 256
const FALLOFF = Float64Array.from({ length: LENS_TABLE + 1 }, (_, i) => {
  const u = i / LENS_TABLE
  return ((Math.exp(-4 * u * u) - Math.exp(-4)) / (1 - Math.exp(-4))) ** 1.2
})
const sampleTable = (table: Float64Array, u: number) => {
  if (u >= 1) return table[LENS_TABLE]
  const p = u * LENS_TABLE
  const i = Math.floor(p)
  return table[i] + (table[i + 1] - table[i]) * (p - i)
}
type Geo = { x: Float64Array; y: Float64Array; w: Float64Array; h: Float64Array }

function pickTile(g: Geo, wx: number, wy: number, zoom: number, current: number, ok?: boolean[]) {
  const half = Math.min(28 / zoom, 120) / 2
  const x0 = wx - half, x1 = wx + half, y0 = wy - half, y1 = wy + half
  let best = -1, bestArea = 0, currentArea = 0
  for (let i = 0; i < g.x.length; i++) {
    if (ok && !ok[i]) continue
    const hw = g.w[i] / 2 + 8
    const w = Math.min(x1, g.x[i] + hw) - Math.max(x0, g.x[i] - hw)
    if (w <= 0) continue
    const hh = g.h[i] / 2 + 8
    const h = Math.min(y1, g.y[i] + hh) - Math.max(y0, g.y[i] - hh)
    if (h <= 0) continue
    const area = w * h
    if (i === current) currentArea = area
    if (area > bestArea) {
      bestArea = area
      best = i
    }
  }
  return current >= 0 && currentArea > 0 && currentArea * 1.25 >= bestArea ? current : best
}

function lensTargets(g: Geo, cluster: number[], centres: { x: number; y: number }[], target: number, centre: number, rw: number, zoom: number, width: number, height: number, strength: number, shown?: number) {
  const n = g.x.length
  const out = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) out[i * 3 + 2] = 1
  if (target < 0 || strength <= 0) return out
  const cx = g.x[target], cy = g.y[target], own = cluster[target]
  const tw = g.w[target] * zoom, th = g.h[target] * zoom
  const bound = 0.45 * Math.min(width, height)
  const area = new Float64Array(LENS_TABLE + 1)
  const grow = (magnify: number) => {
    for (let j = 1; j <= LENS_TABLE; j++) {
      const s0 = 1 + (magnify - 1) * FALLOFF[j - 1] * strength, s1 = 1 + (magnify - 1) * FALLOFF[j] * strength
      area[j] = area[j - 1] + (((j - 1) / LENS_TABLE) * (s0 * s0 - 1) + (j / LENS_TABLE) * (s1 * s1 - 1)) / LENS_TABLE
    }
  }
  const moat = 0.06 * rw
  const shift = (u: number) => rw * (Math.sqrt(u * u + sampleTable(area, u)) - u) + moat * strength * Math.min(1, u / 0.35)
  let magnify = Math.max(1, Math.min(Math.max(1.3, centre / tw), bound / tw, bound / th))
  grow(magnify)
  const mine: number[] = []
  if (shown !== undefined) for (let i = 0; i < n; i++) if (cluster[i] === own) mine.push(i)
  const near = mine.flatMap((i, a) => (Math.hypot(g.x[i] - cx, g.y[i] - cy) < rw * 2.2 ? [a] : []))
  const rects = new Float64Array(mine.length * 5)
  const overlap = (a: number, b: number, axis: number) => Math.min(rects[a * 5 + axis] + rects[a * 5 + 2 + axis], rects[b * 5 + axis] + rects[b * 5 + 2 + axis]) - Math.max(rects[a * 5 + axis] - rects[a * 5 + 2 + axis], rects[b * 5 + axis] - rects[b * 5 + 2 + axis])
  const gap = rw * 0.02
  const parted = Uint32Array.from(near), partedLefts = new Float64Array(near.length)
  const every = Uint32Array.from(mine.keys()), everyLefts = new Float64Array(mine.length)
  const sweep = (order: Uint32Array, lefts: Float64Array, pair: (a: number, b: number) => void, reach: number) => {
    for (let p = 0; p < order.length; p++) {
      const a = order[p], l = rects[a * 5] - rects[a * 5 + 2]
      let q = p
      for (; q > 0 && lefts[q - 1] > l; q--) {
        order[q] = order[q - 1]
        lefts[q] = lefts[q - 1]
      }
      order[q] = a
      lefts[q] = l
    }
    for (let p = 0; p < order.length; p++) {
      const a = order[p], edge = rects[a * 5] + rects[a * 5 + 2] + reach
      const top = rects[a * 5 + 1] - rects[a * 5 + 3] - reach, bottom = rects[a * 5 + 1] + rects[a * 5 + 3] + reach
      for (let q = p + 1; q < order.length && lefts[q] < edge; q++) {
        const b = order[q]
        if (rects[b * 5 + 1] + rects[b * 5 + 3] > top && rects[b * 5 + 1] - rects[b * 5 + 3] < bottom) pair(a, b)
      }
    }
  }
  const part = (a: number, b: number, fa: number) => {
    const ox = overlap(a, b, 0) + gap, oy = overlap(a, b, 1) + gap
    if (ox <= 0 || oy <= 0) return false
    const axis = ox < oy ? 0 : 1, push = axis ? oy : ox
    const dir = Math.sign(rects[b * 5 + axis] - rects[a * 5 + axis]) || 1
    rects[a * 5 + axis] = rects[a * 5 + axis] - dir * push * fa
    rects[b * 5 + axis] = rects[b * 5 + axis] + dir * push * (1 - fa)
    return true
  }
  const place = () => {
    mine.forEach((i, a) => {
      const dx = g.x[i] - cx, dy = g.y[i] - cy, r = Math.hypot(dx, dy), u = r / rw
      const s = u < 1 ? 1 + (magnify - 1) * sampleTable(FALLOFF, u) * strength : 1, d = r > 1e-6 ? shift(u) / r : 0
      rects.set([g.x[i] + dx * d, g.y[i] + dy * d, (g.w[i] * s) / 2, (g.h[i] * s) / 2, s], a * 5)
    })
    for (let pass = 0; pass < 12; pass++) {
      let moved = false
      sweep(parted, partedLefts, (a, b) => {
        if (part(a, b, mine[a] === target ? 0 : mine[b] === target ? 1 : 0.5)) moved = true
      }, gap)
      if (!moved) break
    }
    const t = mine.indexOf(target)
    for (const a of near) if (a !== t) part(t, a, 0)
  }
  const hidden = () => {
    place()
    const seen = (a: number, b = -1) => {
      let l = rects[a * 5] - rects[a * 5 + 2], r = rects[a * 5] + rects[a * 5 + 2]
      let t = rects[a * 5 + 1] - rects[a * 5 + 3], u = rects[a * 5 + 1] + rects[a * 5 + 3]
      if (b >= 0) {
        l = Math.max(l, rects[b * 5] - rects[b * 5 + 2])
        r = Math.min(r, rects[b * 5] + rects[b * 5 + 2])
        t = Math.max(t, rects[b * 5 + 1] - rects[b * 5 + 3])
        u = Math.min(u, rects[b * 5 + 1] + rects[b * 5 + 3])
      }
      return Math.max(0, r - l) * Math.max(0, u - t)
    }
    const shows = Float64Array.from(mine, (_, a) => seen(a))
    sweep(every, everyLefts, (a, b) => {
      const over = rects[b * 5 + 4] > rects[a * 5 + 4] || (rects[b * 5 + 4] === rects[a * 5 + 4] && b > a)
      if (over) shows[a] = shows[a] - seen(a, b)
      else shows[b] = shows[b] - seen(b, a)
    }, 0)
    let worst = 0
    for (let a = 0; a < mine.length; a++) worst = Math.max(worst, 1 - Math.max(0, shows[a]) / (4 * rects[a * 5 + 2] * rects[a * 5 + 3]))
    return worst
  }
  if (shown !== undefined && hidden() > 1 - shown + 1e-6) {
    let lo = Math.min(magnify, 1.3), hi = magnify
    for (let step = 0; step < 8; step++) {
      magnify = (lo + hi) / 2
      grow(magnify)
      if (hidden() > 1 - shown + 1e-6) hi = magnify
      else lo = magnify
    }
    magnify = lo
    grow(magnify)
  }
  const slide = centres.map((c, k) => {
    if (k === own) return [0, 0]
    const dx = c.x - cx, dy = c.y - cy, r = Math.hypot(dx, dy), u = r / rw
    if (u >= 6 || r < 1e-6) return [0, 0]
    const fade = Math.min(1, Math.max(0, (u - 3) / 3))
    const d = shift(u) * (1 - fade * fade * (3 - 2 * fade))
    return [(dx / r) * d, (dy / r) * d]
  })
  for (let i = 0; i < n; i++) {
    if (cluster[i] !== own) {
      out[i * 3] = slide[cluster[i]][0]
      out[i * 3 + 1] = slide[cluster[i]][1]
      continue
    }
    const dx = g.x[i] - cx, dy = g.y[i] - cy, r = Math.hypot(dx, dy), u = r / rw
    out[i * 3] = r > 1e-6 ? (dx / r) * shift(u) : 0
    out[i * 3 + 1] = r > 1e-6 ? (dy / r) * shift(u) : 0
    out[i * 3 + 2] = u < 1 ? 1 + (magnify - 1) * sampleTable(FALLOFF, u) * strength : 1
  }
  if (mine.length) {
    place()
    mine.forEach((i, a) => {
      out[i * 3] = rects[a * 5] - g.x[i]
      out[i * 3 + 1] = rects[a * 5 + 1] - g.y[i]
    })
  }
  return out
}

const COLUMN = 240
const siteOfDisc = SAMPLE.discs.map((d) => d[3])
const farGeo: Geo = { x: Float64Array.from(TILES, (t) => t[1]), y: Float64Array.from(TILES, (t) => t[2]), w: Float64Array.from(TILES, () => COLUMN), h: Float64Array.from(TILES, (t) => t[3]) }
const farCluster = TILES.map((t) => t[4])
const farCentres = SAMPLE.discs.map(([x, y]) => ({ x, y }))
const discTops = SAMPLE.discs.map((_, k) => {
  let best = -1
  TILES.forEach((t, i) => {
    if (t[4] === k && (best < 0 || t[2] - t[3] / 2 < TILES[best][2] - TILES[best][3] / 2)) best = i
  })
  return { x: TILES[best][1], y: TILES[best][2] - TILES[best][3] / 2 }
})
const isPage = TILES.map(([key]) => key.startsWith("page:"))
/** The page tile each tile belongs to (a section's page, a page itself): what takes focus back when the inspector closes. */
const pageTile = TILES.map(([key]) => TILES.findIndex(([other]) => other === "page:" + key.split(":")[1]))
const HOMES = SITES.map((s) => s.home)
const siteOfTile = TILES.map((t) => SITES[siteOfDisc[t[4]]])
const TEXT = TILES.map(([, , , , , label], i) => (siteOfTile[i].domain + " " + siteOfTile[i].title + " " + label).toLowerCase())
const MATCH: Record<string, (i: number) => boolean> = {
  all: () => true,
  websites: (i) => HOMES.includes(TILES[i][0]),
  pages: (i) => isPage[i],
  sections: (i) => !isPage[i],
  animations: () => false,
  images: () => false,
}
const FILTERS = [
  { key: "all", label: "All", icon: "grid" },
  { key: "websites", label: "Websites", icon: "globe" },
  { key: "pages", label: "Pages", icon: "file" },
  { key: "sections", label: "Sections", icon: "sections" },
  { key: "animations", label: "Animations", icon: "play" },
  { key: "images", label: "Images", icon: "image" },
].map((f) => ({ ...f, count: TILES.filter((_, i) => MATCH[f.key](i)).length }))
const BOX = SAMPLE.discs.reduce((b, [x, y, r]) => [Math.min(b[0], x - r), Math.min(b[1], y - r), Math.max(b[2], x + r), Math.max(b[3], y + r)], [Infinity, Infinity, -Infinity, -Infinity])
const MAX_Z = 1
/** Where the lens rests while the pointer is away: the page with the sample's recording, so every tab has something. */
const REST = TILES.findIndex(([key]) => key === SAMPLE.recording)
const CAM_TRANSITION = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1)"
const DISC_TRANSITION = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease-out"
const TILE_TRANSITION = "transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out"
type View = { x: number; y: number; z: number; disc: number }
const overviewFor = (h: number, W: number): View => {
  const z = Math.min(0.25, (W - 48) / (BOX[2] - BOX[0]), (h - 188) / (BOX[3] - BOX[1]))
  return { x: (BOX[0] + BOX[2]) / 2, y: (BOX[1] + BOX[3]) / 2 - 14 / z, z, disc: -1 }
}
const framing = (k: number, h: number): View => ({ x: SAMPLE.discs[k][0], y: SAMPLE.discs[k][1], z: Math.min(0.5, Math.max(0.4, (h * 0.84) / (2 * SAMPLE.discs[k][2]))), disc: k })
const lensGate = (z: number) => {
  const u = Math.min(1, Math.max(0, (240 * z - 110) / 65))
  return 1 - u * u * (3 - 2 * u)
}

function Tip({ label, hint, side = "up" }: { label: string; hint?: string | number; side?: string }) {
  return (
    <span aria-hidden="true" data-side={side} className="pointer-events-none absolute bottom-[calc(100%+12px)] left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] font-medium leading-4 [background-color:var(--ink-12)] [color:var(--ink-1)] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-hover:delay-200 data-[side=down]:top-[calc(100%+10px)] data-[side=down]:right-0 data-[side=down]:bottom-auto data-[side=down]:left-auto data-[side=down]:translate-x-0 data-[side=end]:right-0 data-[side=end]:left-auto data-[side=end]:translate-x-0">
      {label}
      {hint !== undefined && <span className="[color:var(--ink-9)]">{hint}</span>}
    </span>
  )
}

/** Messages between the hero and the inspector frame (src/site/entry-inspector.tsx), same origin only. */
export type InspectorMessage =
  | { type: "open"; key: string; keys: string[] }
  | { type: "ready" }
  | { type: "shown" }
  | { type: "closed" }
  | { type: "failed" }
  | { type: "site"; id: string }

/**
 * The app's own inspector, in a frame of its own so none of its code or styles reach the homepage's first load: the frame
 * loads once a visitor reaches for the window (a pointer over it, a touch, or focus inside it) after the page has
 * loaded, so a visit that never does pays nothing for it. Only the public site builds the frame
 * (site/inspector.html); a self-hosted Snip's signed-out page has its own library behind the sign-in.
 */
function useInspector(onSite: (id: string) => void) {
  const frame = useRef<HTMLIFrameElement>(null)
  const ready = useRef(false)
  const queued = useRef<InspectorMessage | null>(null)
  const opener = useRef<{ el: HTMLElement | null; keyboard: boolean }>({ el: null, keyboard: false })
  const site = useRef(onSite)
  site.current = onSite
  const [mounted, setMounted] = useState(false)
  const [state, setState] = useState<"closed" | "opening" | "open" | "failed">("closed")

  useEffect(() => {
    if (!PUBLIC_SITE) return
    const onMessage = (e: MessageEvent<InspectorMessage>) => {
      if (e.origin !== window.location.origin || !frame.current || e.source !== frame.current.contentWindow) return
      const m = e.data
      if (m.type === "ready") {
        ready.current = true
        if (queued.current) frame.current.contentWindow!.postMessage(queued.current, window.location.origin)
        queued.current = null
      } else if (m.type === "shown") {
        setState("open")
        frame.current.focus()
      } else if (m.type === "closed") {
        setState("closed")
        // A ring only for the keyboard: a click that opened it leaves the tile looking as it did.
        opener.current.el?.focus({ preventScroll: true, focusVisible: opener.current.keyboard })
      } else if (m.type === "failed") setState("failed")
      else if (m.type === "site") site.current(m.id)
    }
    window.addEventListener("message", onMessage)
    return () => {
      window.removeEventListener("message", onMessage)
    }
  }, [])

  // The page behind stays put while the inspector is over it.
  useEffect(() => {
    if (state !== "open") return
    const root = document.documentElement
    const before = [root.style.overflow, root.style.scrollbarGutter]
    root.style.overflow = "hidden"
    root.style.scrollbarGutter = "stable"
    return () => {
      ;[root.style.overflow, root.style.scrollbarGutter] = before
    }
  }, [state])

  const asked = useRef(false)
  // The frame boots on this page's thread, so it waits for an idle moment: the gesture that asked for it stays quick.
  const prefetch = () => {
    if (!PUBLIC_SITE || asked.current) return
    asked.current = true
    const mount = () => (typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(() => setMounted(true), { timeout: 2000 }) : window.setTimeout(() => setMounted(true), 300))
    if (document.readyState === "complete") mount()
    else window.addEventListener("load", mount, { once: true })
  }

  // A frame that never answers (offline, a failed load) gives up instead of saying "Opening…" for ever.
  useEffect(() => {
    if (state !== "opening") return
    const t = window.setTimeout(() => setState("failed"), 15000)
    return () => window.clearTimeout(t)
  }, [state])

  // Focus goes back to the tile that opened it: Safari does not focus a button on a click, so it is passed, not read.
  const open = (key: string, keys: string[], from: HTMLElement | null, keyboard: boolean) => {
    opener.current = { el: from, keyboard }
    setState("opening")
    setMounted(true)
    const m: InspectorMessage = { type: "open", key, keys }
    if (ready.current && frame.current?.contentWindow) frame.current.contentWindow.postMessage(m, window.location.origin)
    else queued.current = m
  }

  const element = mounted
    ? createPortal(
        <iframe
          ref={frame}
          src="/site/inspector"
          title="Snip inspector"
          allow="clipboard-write"
          tabIndex={state === "open" ? 0 : -1}
          aria-hidden={state !== "open" || undefined}
          data-open={state === "open"}
          className="invisible fixed inset-0 z-[1000] size-full border-0 bg-transparent [color-scheme:light] data-[open=true]:visible"
        />,
        document.body,
      )
    : null
  return { open, prefetch, opening: state === "opening", failed: state === "failed", element }
}

/** The playable sample library in the hero: lens, framing, search, dock filters, zoom and the hand tool; a page or section opens in the app's inspector. */
export function HeroAppWindow() {
  const body = useRef<HTMLDivElement>(null)
  const tileButtons = useRef<(HTMLButtonElement | null)[]>([])
  const input = useRef<HTMLInputElement>(null)
  const grab = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const current = useRef(-1)
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  const [size, setSize] = useState({ w: 1080, h: 592 })
  const [view, setView] = useState<View | null>(null)
  const [ptr, setPtr] = useState<{ x: number; y: number } | null>(null)
  const [away, setAway] = useState(true)
  const [tool, setTool] = useState("arrow")
  const [lensOn, setLensOn] = useState(true)
  const [filter, setFilter] = useState("all")
  const [query, setQuery] = useState("")
  const [dragging, setDragging] = useState(false)
  const [focused, setFocused] = useState(-1)
  const [opened, setOpened] = useState(false)

  useIsoLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Phones lay the app out at 560 px instead of 1280 so its controls stay readable.
  const compact = size.w < 640
  const W = compact ? 560 : 1280
  const k = size.w / W
  const H = size.h / k
  const home = overviewFor(H, W)
  const v = view ?? home
  const pct = Math.round(v.z * 100)
  const q = query.trim().toLowerCase()
  const ok = useMemo(() => TILES.map((_, i) => MATCH[filter](i) && (!q || TEXT[i].includes(q))), [filter, q])
  const shown = ok.filter(Boolean).length
  const strength = lensOn && tool === "arrow" ? lensGate(v.z) : 0
  const toWorld = (p: { x: number; y: number }) => ({ x: (p.x - W / 2) / v.z + v.x, y: (p.y - H / 2) / v.z + v.y })
  const toApp = (e: { clientX: number; clientY: number }) => {
    const r = body.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }
  }

  let target = -1
  if (focused >= 0) target = focused
  else if (ptr && !dragging) {
    const w = toWorld(ptr)
    const hit = pickTile(farGeo, w.x, w.y, v.z, current.current, ok)
    target = hit >= 0 && (v.disc < 0 || farCluster[hit] === v.disc) ? hit : -1
  } else if (away && v.disc < 0 && ok[REST]) target = REST
  current.current = target
  const lens = useMemo(() => (v.disc >= 0 ? lensTargets(farGeo, farCluster, farCentres, target, 400, 768, v.z, W, H, strength, 0.1) : lensTargets(farGeo, farCluster, farCentres, target, 280, 512, v.z, W, H, strength)), [target, v.disc, v.z, H, strength])

  const inspector = useInspector((id) => {
    const k = SAMPLE.discs.findIndex((d) => SITES[d[3]].id === id)
    if (k >= 0) setView(framing(k, H))
  })
  // Stepping in the inspector goes through what is shown of the same website, in canvas order.
  const inspect = (i: number, keyboard = false) => {
    if (!PUBLIC_SITE) return setView(framing(farCluster[i], H))
    setOpened(true)
    inspector.open(TILES[i][0], TILES.flatMap((t, j) => (ok[j] && t[4] === TILES[i][4] ? [t[0]] : [])), tileButtons.current[pageTile[i]] ?? null, keyboard)
  }

  const zoomTo = (z: number) => {
    const nz = Math.min(MAX_Z, Math.max(home.z, z))
    if (v.disc >= 0 && nz < framing(v.disc, H).z * 0.7) setView(null)
    else setView({ ...v, z: nz })
  }

  useIsoLayoutEffect(() => {
    keys.current = (e) => {
      const root = body.current?.parentElement
      if (!root || !(root.matches(":hover") || root.contains(document.activeElement))) return
      const typing = (e.target as HTMLElement | null)?.tagName === "INPUT"
      if (e.key === "Escape") {
        if (typing && query) setQuery("")
        else if (typing) input.current?.blur()
        else setView(null)
        return
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "/") {
        e.preventDefault()
        input.current?.focus()
      } else if (e.key === "l" || e.key === "L") setLensOn((on) => !on)
      else if (e.key === "v" || e.key === "V") setTool("arrow")
      else if (e.key === "h" || e.key === "H") setTool("hand")
      else if (e.key === "+" || e.key === "=") zoomTo(v.z * 1.25)
      else if (e.key === "-" || e.key === "_") zoomTo(v.z / 1.25)
      else if (e.key === "0") setView(null)
      else if (e.key.startsWith("Arrow")) {
        e.preventDefault()
        const d = 60 / (k * v.z)
        setView({ ...v, x: v.x + (e.key === "ArrowRight" ? d : e.key === "ArrowLeft" ? -d : 0), y: v.y + (e.key === "ArrowDown" ? d : e.key === "ArrowUp" ? -d : 0) })
      }
    }
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-island]")) return
    grab.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, moved: false }
    body.current?.setPointerCapture(e.pointerId)
  }

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = grab.current
    if (g) {
      const dx = e.clientX - g.x
      const dy = e.clientY - g.y
      if (!g.moved && Math.abs(dx) + Math.abs(dy) > 3) {
        g.moved = true
        setDragging(true)
      }
      if (g.moved) setView({ ...v, x: g.vx - dx / (k * v.z), y: g.vy - dy / (k * v.z) })
      return
    }
    if ((e.target as HTMLElement).closest("[data-island]")) setPtr(null)
    else setPtr(toApp(e))
  }

  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = grab.current
    grab.current = null
    if (body.current?.hasPointerCapture(e.pointerId)) body.current.releasePointerCapture(e.pointerId)
    if (!g) return
    if (g.moved) return setDragging(false)
    if (tool === "hand") return
    const w = toWorld(toApp(e))
    const hit = pickTile(farGeo, w.x, w.y, v.z, target, ok)
    if (hit >= 0 && v.disc >= 0 && farCluster[hit] !== v.disc) setView(framing(farCluster[hit], H))
    else if (hit >= 0) inspect(hit)
    else if (v.disc >= 0) setView(null)
  }

  return (
    <div className="flex w-full flex-1 flex-col [background-color:var(--card)] border-t [border-top-color:var(--dev-fiber)] border-b [border-bottom-color:var(--dev-fiber)] border-l [border-left-color:var(--dev-fiber)] border-r [border-right-color:var(--dev-fiber)] shadow-[0px_2px_4px_var(--dev-shadow),0px_24px_60px_var(--dev-shadow)] font-sans text-base font-normal not-italic leading-normal tracking-[0px] rounded-[20px] overflow-clip">
      <div ref={body} data-tool={tool} data-dragging={dragging} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerEnter={() => { setAway(false); inspector.prefetch() }} onPointerDownCapture={inspector.prefetch} onFocusCapture={inspector.prefetch} onPointerLeave={() => { setAway(true); setPtr(null) }} className="relative w-full flex-1 overflow-clip select-none touch-pan-y [background-color:var(--ground)] data-[tool=hand]:cursor-grab data-[dragging=true]:cursor-grabbing">
        <div style={{ width: W, height: H, transform: `scale(${k})` }} className="absolute left-0 top-0 origin-top-left [color:var(--ink-12)]">
          <div className="absolute inset-0 isolate overflow-clip">
            <div style={{ transform: `translate3d(${W / 2 - v.x * v.z}px, ${H / 2 - v.y * v.z}px, 0) scale(${v.z})`, transition: dragging ? "none" : CAM_TRANSITION, "--ring": 2 / (k * v.z) + "px" } as React.CSSProperties} className="absolute top-0 left-0 origin-top-left">
              {TILES.map((tile, i) => {
                const lx = lens[i * 3]
                const ly = lens[i * 3 + 1]
                const ls = lens[i * 3 + 2]
                const dimmed = !ok[i] || (v.disc >= 0 && farCluster[i] !== v.disc)
                const style = {
                  left: tile[1] - COLUMN / 2,
                  top: tile[2] - tile[3] / 2,
                  width: COLUMN,
                  height: tile[3],
                  zIndex: i === target ? 999 : Math.round(ls * 100),
                  transform: lx || ly || ls !== 1 ? `translate3d(${lx}px, ${ly}px, 0) scale(${ls})` : undefined,
                  opacity: dimmed ? 0.12 : undefined,
                  transition: TILE_TRANSITION,
                  ...shot(tile),
                }
                // Pages take focus, so the keyboard can open them; the many sections open by pointer only.
                return isPage[i] ? (
                  <button
                    key={tile[0]}
                    ref={(el) => {
                      tileButtons.current[i] = el
                    }}
                    type="button"
                    aria-label={(PUBLIC_SITE ? "Open " : "Show ") + tile[5] + ", " + siteOfTile[i].domain}
                    tabIndex={ok[i] ? undefined : -1}
                    onFocus={(e) => {
                      // The keyboard's focus leads the lens and the camera; a click's focus leaves both to the pointer.
                      if (!e.currentTarget.matches(":focus-visible")) return
                      setFocused(i)
                      if (v.disc >= 0 && farCluster[i] !== v.disc) setView(framing(farCluster[i], H))
                    }}
                    onBlur={() => setFocused(-1)}
                    onClick={(e) => e.detail === 0 && inspect(i, true)}
                    className="absolute block overflow-hidden [background-color:var(--ink-3)] [mask-image:linear-gradient(to_bottom,#000_78%,transparent)] outline-none focus-visible:[mask-image:none] focus-visible:[outline:var(--ring)_solid_var(--ink-12)]"
                    style={style}
                  />
                ) : (
                  <div key={tile[0]} className="absolute overflow-hidden [background-color:var(--ink-3)]" style={style} />
                )
              })}
            </div>
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-20 bg-linear-to-b from-(--ground) to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-linear-to-t from-(--ground) to-transparent" />
          <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
            {discTops.map((top, i) => {
              const showDisc = v.z < 0.3
              const dx = (top.x - v.x) * v.z + W / 2
              const dy = (top.y - v.y) * v.z + H / 2 - 33
              return (
                <button
                  key={SITES[siteOfDisc[i]].id}
                  type="button"
                  data-island="true"
                  aria-label={"Focus " + SITES[siteOfDisc[i]].domain}
                  tabIndex={showDisc ? undefined : -1}
                  aria-hidden={!showDisc || undefined}
                  onClick={() => setView(framing(i, H))}
                  style={{
                    transform: `translate3d(${dx}px, ${dy}px, 0) translateX(-50%)`,
                    opacity: showDisc ? 1 : 0,
                    transition: dragging ? "opacity 140ms ease-out" : DISC_TRANSITION,
                  }}
                  className={`site-pop-in absolute left-0 top-0 flex h-7 items-center gap-1.5 rounded-full px-2 [animation-delay:350ms] [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] hover:[background-color:var(--ink-2)] ${showDisc ? "pointer-events-auto" : "pointer-events-none"}`}
                >
                  <img src={SAMPLE.base + SITES[siteOfDisc[i]].favicon} alt="" width={14} height={14} loading="lazy" className="block size-3.5 shrink-0 rounded-[4px]" />
                  {SITES[siteOfDisc[i]].title}
                </button>
              )
            })}
          </div>
          {shown === 0 && (
            <div data-island="true" className="site-pop-in absolute top-[46%] left-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5 text-center">
              <span className="text-[15px] font-medium [color:var(--ink-12)]">{q ? "No matches for “" + query.trim() + "”" : filter === "animations" ? "No animations yet" : "No images yet"}</span>
              {q ? (
                <button type="button" onClick={() => { setQuery(""); setFilter("all") }} className="text-[13px] underline decoration-(--ink-7) underline-offset-2 [color:var(--ink-11)] hover:[color:var(--ink-12)]">Clear the search</button>
              ) : (
                <span className="max-w-[320px] text-[13px] leading-5 [color:var(--ink-11)]">{filter === "animations" ? "Hover and scroll recordings land here as Snip captures sites." : "Images you drop on the canvas land here."}</span>
              )}
            </div>
          )}
          {PUBLIC_SITE && (!opened || inspector.opening || inspector.failed) && (
            <span role="status" className="site-pop-in pointer-events-none absolute top-[72px] left-1/2 z-40 flex h-8 -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full px-3 text-[13px] font-[450] leading-none [color:var(--play-ink-soft)] [animation-delay:600ms] [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
              {inspector.opening ? "Opening…" : inspector.failed ? "Couldn’t open it. Try again" : (
                <>
                  <span className="pointer-coarse:hidden">Click a page to inspect it</span>
                  <span className="hidden pointer-coarse:inline">Tap a page to inspect it</span>
                </>
              )}
            </span>
          )}
          {v.disc >= 0 && (
            <button type="button" data-island="true" onClick={() => setView(null)} className="site-pop-in absolute top-[72px] left-6 z-40 flex h-8 items-center gap-1 rounded-full pr-3 pl-2 text-[13px] [color:var(--ink-12)] [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] hover:[background-color:var(--ink-2)] active:scale-[0.97]">
              <span className="size-4">
                <Icon d={[["path", { d: "M15 6L9 12L15 18" }]]} />
              </span>
              All sites
            </button>
          )}
          {inspector.element}
          <div className="absolute top-[26px] left-[18px] z-[70] flex gap-2">
            <div className="size-3 rounded-full [background-color:var(--video-red)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
            <div className="size-3 rounded-full [background-color:var(--video-yellow)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
            <div className="size-3 rounded-full [background-color:var(--play-mint)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-0 z-50 grid grid-cols-[64px_minmax(0,1fr)] items-center gap-3 px-6 py-3 sm:grid-cols-[minmax(0,1fr)_384px_minmax(0,1fr)] *:pointer-events-auto">
            <div />
            <label data-island="true" className="flex h-10 w-full cursor-text items-center gap-2 rounded-full px-3 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md transition-[scale] duration-(--spring-duration) ease-(--spring-ease) motion-safe:hover:scale-[1.02] motion-safe:has-[input:focus]:scale-[1.02]">
              <span className="size-3.5 shrink-0 [color:var(--ink-9)]">
                <Icon d={IC.search} />
              </span>
              <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search saves or paste a link" aria-label="Search your saves" className="min-w-0 flex-1 bg-transparent outline-none [color:var(--ink-12)] placeholder:[color:var(--ink-10)]" />
              {query && (
                <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="grid size-5 shrink-0 place-items-center rounded-full [background-color:var(--ink-3)] [color:var(--ink-11)] hover:[color:var(--ink-12)]">
                  <span className="size-3">
                    <Icon d={IC.x} w={2.5} />
                  </span>
                </button>
              )}
            </label>
            <div className="hidden items-center gap-3 justify-self-end sm:flex">
              <span className="flex h-8 w-fit items-center whitespace-nowrap rounded-full px-3 text-left text-[13px] leading-none font-[450] not-italic [color:var(--play-ink-soft)] [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">Sample library</span>
              <div data-island="true" className="flex h-10 items-center gap-1.5 rounded-full p-1 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
                <button type="button" aria-label="Connect MCP" className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.mcp} />
                  </span>
                  <Tip label="Connect MCP" side="down" />
                </button>
                <div className="grid size-8 place-items-center rounded-full text-[12px] uppercase [background-color:var(--ink-3)] [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-4)]">
                  <span>M</span>
                </div>
              </div>
            </div>
          </div>
          <div className={"pointer-events-none absolute inset-x-0 bottom-0 z-50 items-end gap-3 px-6 pb-6 *:pointer-events-auto " + (compact ? "flex justify-between" : "grid grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)]")}>
            <div className="flex justify-start gap-2">
              {!compact && (
                <div aria-hidden data-island="true" className="flex h-10 shrink-0 items-center gap-0.5 rounded-full p-1 text-xs font-medium tracking-[-0.01em] [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
                  <span className="grid h-8 place-items-center rounded-full px-3 [background-color:var(--ink-3)] [color:var(--ink-12)] [box-shadow:inset_0_0_0_1px_var(--ink-6)]">Canvas</span>
                  <span className="grid h-8 place-items-center rounded-full px-3 [color:var(--ink-11)]">Grid</span>
                </div>
              )}
              <div data-island="true" className="flex h-10 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
                {!compact && (<>
<button type="button" aria-label="Select" aria-pressed={tool === "arrow"} onClick={() => setTool("arrow")} className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.cursor} w={1.5} />
                  </span>
                  <Tip label="Select" hint="V" />
                </button>
                <button type="button" aria-label="Hand" aria-pressed={tool === "hand"} onClick={() => setTool("hand")} className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.hand} w={1.5} />
                  </span>
                  <Tip label="Hand" hint="H" />
                </button>
</>)}
                <button type="button" aria-label="Lens" aria-pressed={lensOn} onClick={() => setLensOn((on) => !on)} className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.lens} w={1.5} />
                  </span>
                  <Tip label={lensOn ? "Lens on" : "Lens off"} hint="L" />
                </button>
              </div>
            </div>
            <div data-island="true" className="flex h-12 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
              {FILTERS.map((f) => (
                <button key={f.key} type="button" aria-label={f.label} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)} className="group relative grid size-10 shrink-0 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)] active:scale-[0.97] aria-pressed:[background-color:var(--ink-12)] aria-pressed:[color:var(--ink-1)] aria-pressed:hover:[background-color:var(--ink-12)] aria-pressed:hover:[color:var(--ink-1)]">
                  <span className="size-[18px] shrink-0">
                    <Icon d={IC[f.icon]} />
                  </span>
                  <Tip label={f.label} hint={f.count} />
                </button>
              ))}
              {!compact && (<>
<span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
              <button type="button" aria-label="Boards, in All saves" className="group relative grid size-10 shrink-0 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)]">
                <span className="size-[18px]">
                  <Icon d={IC.layers} />
                </span>
                <Tip label="Boards" hint="All saves" />
              </button>
</>)}
            </div>
            <div className={compact ? "hidden" : "flex justify-end"}>
              <div data-island="true" className="flex h-10 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
                <button type="button" aria-label="Zoom out" aria-disabled={v.z <= home.z + 0.001} onClick={() => zoomTo(v.z / 1.25)} className="grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92] aria-disabled:pointer-events-none aria-disabled:opacity-40">
                  <span className="size-4">
                    <Icon d={IC.minus} />
                  </span>
                </button>
                <button type="button" aria-label={"Zoom " + pct + "%, reset to 100%"} onClick={() => zoomTo(1)} className="grid h-8 w-11 place-items-center rounded-full text-[12px] tabular-nums transition-colors duration-150 hover:[background-color:var(--ink-3)]">{pct + "%"}</button>
                <button type="button" aria-label="Zoom in" aria-disabled={v.z >= MAX_Z - 0.001} onClick={() => zoomTo(v.z * 1.25)} className="grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92] aria-disabled:pointer-events-none aria-disabled:opacity-40">
                  <span className="size-4">
                    <Icon d={IC.plus} />
                  </span>
                </button>
                <button type="button" aria-label="Recenter" onClick={() => setView(null)} className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92]">
                  <span className="size-4">
                    <Icon d={IC.full} />
                  </span>
                  <Tip label="Recenter" hint="0" side="end" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
