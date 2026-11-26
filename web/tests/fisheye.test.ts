import assert from "node:assert/strict"
import { test } from "node:test"
import { LENS_SHOWN, LENS_MIN, LENS_SIZE, lensTargets, pickTile, PROXY_KEEP, springCoefficients, type Geometry } from "../src/components/canvas/fisheye.ts"
import { COLUMN, GAP } from "../src/components/canvas/home-layout.ts"

// A disc of 4 x 4 tiles on the column pitch, and a second disc to its right, as the far view draws them (centres).
const H = COLUMN * 0.75
const centresOf = (x0: number) => Array.from({ length: 16 }, (_, i) => ({ x: x0 + (i % 4) * (COLUMN + GAP) + COLUMN / 2, y: Math.floor(i / 4) * (H + GAP) + H / 2 }))
const points = [...centresOf(0), ...centresOf(4 * (COLUMN + GAP) + 600)]
const geometry: Geometry = {
  x: Float64Array.from(points, (p) => p.x),
  y: Float64Array.from(points, (p) => p.y),
  w: Float64Array.from(points, () => COLUMN),
  h: Float64Array.from(points, () => H),
}
const cluster = points.map((_, i) => (i < 16 ? 0 : 1))
const mean = (from: number) => ({ x: points.slice(from, from + 16).reduce((a, p) => a + p.x, 0) / 16, y: points.slice(from, from + 16).reduce((a, p) => a + p.y, 0) / 16 })
const centres = [mean(0), mean(16)]
const zoom = 0.1
const pad = GAP / 2
const opts = { pad, width: COLUMN }
const radius = 3 * (COLUMN + GAP)
const lens = (target: number, strength = 1, centre: number = LENS_SIZE.disc) => lensTargets({ geometry, cluster, centres, target, strength, centre, radius, zoom, width: 1440, height: 900 })
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9

test("the save under the proxy is the one the lens grows, to the disc's centre width inside a disc and the overview's in the overview", () => {
  const i = pickTile(geometry, points[5]!, zoom, -1, opts)
  assert.equal(i, 5)
  const out = lens(5)
  const scale = (j: number) => out[j * 3 + 2]!
  assert.ok(close(scale(5) * COLUMN * zoom, LENS_SIZE.disc), `the centre save is ${LENS_SIZE.disc} px wide`)
  for (let j = 0; j < 16; j++) if (j !== 5) assert.ok(scale(j) < scale(5), `${j} is smaller than the lensed save`)
  assert.equal(scale(16), 1, "other discs keep their size")
  assert.ok(close(lens(5, 1, LENS_SIZE.overview)[5 * 3 + 2]! * COLUMN * zoom, LENS_SIZE.overview))
  // The next ring is well short of the centre: a gaussian, not a plateau.
  const share = (scale(6) - 1) / (scale(5) - 1)
  assert.ok(share > 0.45 && share < 0.75, `one tile out takes ${share.toFixed(2)} of the centre's growth`)
})

test("it grows past the save's 100% size, but never past the bound of the canvas's shorter side in either dimension", () => {
  const near = lensTargets({ geometry, cluster, centres, target: 5, strength: 1, centre: LENS_SIZE.disc, radius, zoom: 0.5, width: 1440, height: 900 })
  assert.ok(near[5 * 3 + 2]! > 2, "larger than at 100%")
  assert.ok(close(near[5 * 3 + 2]! * COLUMN * 0.5, LENS_SIZE.disc))
  // A page two screens tall reaches the bound by its height and keeps its aspect, rather than narrowing.
  const tall: Geometry = { ...geometry, h: Float64Array.from(points, () => COLUMN * 1.25) }
  const out = lensTargets({ geometry: tall, cluster, centres, target: 5, strength: 1, centre: LENS_SIZE.disc, radius, zoom: 0.4, width: 1440, height: 900 })
  const s = out[5 * 3 + 2]!
  assert.ok(close(s * COLUMN * 1.25 * 0.4, LENS_SIZE.bound * 900), `${Math.round(s * COLUMN * 0.4)} x ${Math.round(s * COLUMN * 1.25 * 0.4)} px`)
  assert.ok(s * COLUMN * 0.4 > 300, "and is wider than 300 px")
  const small = lensTargets({ geometry, cluster, centres, target: 5, strength: 1, centre: LENS_SIZE.disc, radius, zoom: 0.4, width: 800, height: 500 })
  assert.ok(small[5 * 3 + 2]! * COLUMN * 0.4 <= LENS_SIZE.bound * 500 + 1e-9, "a small window bounds it by its shorter side")
  // LENS_MIN never pushes it past the bound: a save already near it grows only to it.
  const near2 = lensTargets({ geometry: tall, cluster, centres, target: 5, strength: 1, centre: LENS_SIZE.disc, radius, zoom: 0.65, width: 800, height: 500 })
  assert.ok(near2[5 * 3 + 2]! * COLUMN * 1.25 * 0.65 <= LENS_SIZE.bound * 500 + 1e-9, `${(near2[5 * 3 + 2]! * COLUMN * 1.25 * 0.65).toFixed(0)} px tall in a 500 px window`)
  assert.ok(near2[5 * 3 + 2]! < LENS_MIN)
})

// What shows of each of the 16 saves of the first disc: the share neither under a save drawn over it nor off the room.
const visible = (out: Float64Array, room?: { x0: number; y0: number; x1: number; y1: number }) => {
  const r = (i: number) => { const s = out[i * 3 + 2]!; return { x: points[i]!.x + out[i * 3]!, y: points[i]!.y + out[i * 3 + 1]!, w: (COLUMN * s) / 2, h: (H * s) / 2, s } }
  let least = 1
  for (let i = 0; i < 16; i++) {
    const a = r(i)
    let under = 0
    for (let j = 0; j < 16; j++) {
      const b = r(j)
      if (j === i || b.s < a.s || (b.s === a.s && j < i)) continue
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x - a.w, b.x - b.w), oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y - a.h, b.y - b.h)
      if (ox > 0 && oy > 0) under += ox * oy
    }
    least = Math.min(least, 1 - under / (4 * a.w * a.h))
    if (room) least = Math.min(least, (Math.max(0, Math.min(a.x + a.w, room.x1) - Math.max(a.x - a.w, room.x0)) * Math.max(0, Math.min(a.y + a.h, room.y1) - Math.max(a.y - a.h, room.y0))) / (4 * a.w * a.h))
  }
  return least
}

test("in a framed disc the neighbours are pushed apart, and the centre save grows only as far as leaves an edge of every save in view", () => {
  const free = lens(5)
  const parted = lensTargets({ geometry, cluster, centres, target: 5, strength: 1, centre: LENS_SIZE.disc, shown: LENS_SHOWN, radius, zoom, width: 1440, height: 900 })
  assert.ok(visible(free) < LENS_SHOWN, `unparted at ${free[5 * 3 + 2]!.toFixed(1)}x, a save shows ${visible(free).toFixed(2)} of itself`)
  assert.ok(visible(parted) >= LENS_SHOWN - 1e-6, `parted at ${parted[5 * 3 + 2]!.toFixed(1)}x, every save shows at least ${visible(parted).toFixed(2)}`)
  // A room as small as the disc itself: the centre grows less, still at least LENS_MIN, and every save keeps an edge on it.
  const room = { x0: points[0]!.x - COLUMN, y0: points[0]!.y - H, x1: points[15]!.x + COLUMN, y1: points[15]!.y + H }
  const tight = lensTargets({ geometry, cluster, centres, target: 5, strength: 1, centre: LENS_SIZE.disc, shown: LENS_SHOWN, room, radius, zoom, width: 1440, height: 900 })
  assert.ok(tight[5 * 3 + 2]! < parted[5 * 3 + 2]! && tight[5 * 3 + 2]! >= LENS_MIN, `${tight[5 * 3 + 2]!.toFixed(2)}x in the small room, against ${parted[5 * 3 + 2]!.toFixed(2)}x`)
  assert.ok(visible(tight, room) >= LENS_SHOWN - 1e-6 || tight[5 * 3 + 2]! === LENS_MIN)
})

test("a slow sweep across a boundary never flips back, and the gap between tiles still belongs to one", () => {
  const y = points[5]!.y
  let current = -1
  const seen: number[] = []
  for (let x = points[5]!.x; x <= points[6]!.x; x += 0.5) {
    current = pickTile(geometry, { x, y }, zoom, current, opts)
    assert.ok(current >= 0, "the gap between two tiles of a disc is never empty")
    if (seen.at(-1) !== current) seen.push(current)
  }
  assert.deepEqual(seen, [5, 6], "one handover, no flicker")
  const boundary = points[5]!.x + COLUMN / 2 + GAP / 2
  assert.equal(pickTile(geometry, { x: boundary - 1, y }, zoom, 6, opts), 6)
  assert.ok(PROXY_KEEP > 1)
})

test("a run of wheel steps under a still pointer keeps the same save", () => {
  const p = { x: points[10]!.x + COLUMN * 0.3, y: points[10]!.y }
  let current = -1
  const seen = new Set<number>()
  for (let z = 0.08; z < 0.4; z *= 1.04) {
    current = pickTile(geometry, p, z, current, opts)
    seen.add(current)
  }
  assert.deepEqual([...seen], [10])
})

test("allow keeps the pointer to the framed disc", () => {
  assert.equal(pickTile(geometry, points[20]!, zoom, -1, { ...opts, allow: (i) => cluster[i] === 0 }), -1)
  assert.equal(pickTile(geometry, points[20]!, zoom, -1, opts), 20)
})

test("the lens never changes the geometry, however long it hovers", () => {
  const before = JSON.stringify([...geometry.x, ...geometry.y])
  for (let i = 0; i < 2000; i++) {
    pickTile(geometry, points[i % points.length]!, zoom, -1, opts)
    lens(i % points.length, (i % 10) / 10)
  }
  assert.equal(JSON.stringify([...geometry.x, ...geometry.y]), before)
})

test("its own disc pushes outward and the next disc slides as one unit", () => {
  const out = lens(5)
  assert.ok(out[7 * 3]! > 0, "a tile to the right moves right")
  assert.ok(out[4 * 3]! < 0, "a tile to the left moves left")
  const b = Array.from({ length: 16 }, (_, j) => [out[(16 + j) * 3]!, out[(16 + j) * 3 + 1]!])
  assert.ok(b[0]![0]! > 0, "the neighbouring disc moves away")
  for (const o of b) assert.deepEqual(o, b[0], "every tile of it by the same amount")
})

test("strength 0 is rest, so turning the lens off returns every tile to its place", () => {
  const out = lens(3, 0)
  for (let i = 0; i < points.length; i++) assert.deepEqual([...out.subarray(i * 3, i * 3 + 3)], [0, 0, 1])
})

test("the lens spring has no bounce and settles 99% in about two fifths of a second", () => {
  const [a, b, c, d] = springCoefficients(4)
  let x = 1, v = 0, t = 0
  while (Math.abs(x) > 0.01) {
    ;[x, v] = [a * x + b * v, c * x + d * v]
    assert.ok(x >= -1e-9, "never past the target")
    t += 4
  }
  assert.ok(t > 300 && t < 480, `99% at ${t} ms`)
})

test("inside a framed disc the centre save is the largest and each ring steps down, at any framing zoom", () => {
  // Saves in rings around the one the lens is on, four rings out: each ring steps down whatever the layout.
  const side = 240, pitch = side + 16
  const cells: { q: number; r: number }[] = []
  for (let q = -4; q <= 4; q++) for (let r = -4; r <= 4; r++) if (Math.abs(q + r) <= 4) cells.push({ q, r })
  const ring = (c: { q: number; r: number }) => Math.max(Math.abs(c.q), Math.abs(c.r), Math.abs(c.q + c.r))
  const g: Geometry = {
    x: Float64Array.from(cells, (c) => pitch * (c.q + c.r / 2)),
    y: Float64Array.from(cells, (c) => pitch * (Math.sqrt(3) / 2) * c.r),
    w: Float64Array.from(cells, () => side),
    h: Float64Array.from(cells, () => side),
  }
  const target = cells.findIndex((c) => c.q === 0 && c.r === 0)
  // Framed, a disc's saves rest between 96 and 120 px wide, whatever zoom that takes.
  const sizes: number[] = []
  for (const zoom of [0.4, 0.45, 0.5]) {
    const out = lensTargets({ geometry: g, cluster: cells.map(() => 0), centres: [{ x: 0, y: 0 }], target, strength: 1, centre: LENS_SIZE.disc, radius: 3 * pitch, zoom, width: 1440, height: 900 })
    const largest = [0, 1, 2, 3].map((n) => Math.max(...cells.map((c, i) => (ring(c) === n ? out[i * 3 + 2]! : 0))))
    const at = `at ${zoom * 100}% (tiles rest at ${Math.round(side * zoom)} px): ${largest.map((s) => s.toFixed(2)).join(" > ")}`
    for (let n = 1; n < 4; n++) assert.ok(largest[n - 1]! > largest[n]!, `ring ${n - 1} is strictly larger than ring ${n} ${at}`)
    const share = (largest[1]! - 1) / (largest[0]! - 1)
    assert.ok(share > 0.55 && share < 0.75, `the next ring keeps the falloff's share of the centre's growth (${share.toFixed(2)}) ${at}`)
    sizes.push(largest[0]! * side * zoom)
    assert.ok(sizes.at(-1)! <= LENS_SIZE.disc + 0.5, `the centre save is at most ${LENS_SIZE.disc} px across ${at}`)
  }
  assert.ok(Math.abs(sizes[0]! - sizes[2]!) < 1, `a big disc framed far and a smaller one framed closer magnify the centre to the same size: ${sizes.map(Math.round).join(", ")} px`)
})


test("however little room, the lens still grows the save it is on", () => {
  const room = { x0: points[5]!.x - COLUMN / 2, y0: points[5]!.y - H / 2, x1: points[5]!.x + COLUMN / 2, y1: points[5]!.y + H / 2 }
  const out = lensTargets({ geometry, cluster, centres, target: 5, strength: 1, centre: LENS_SIZE.disc, shown: LENS_SHOWN, room, radius, zoom: 0.25, width: 1440, height: 620 })
  assert.ok(Math.abs(out[5 * 3 + 2]! - LENS_MIN) < 1e-3, `${out[5 * 3 + 2]!.toFixed(3)}x`)
  assert.ok(out[6 * 3 + 2]! > 1 && out[6 * 3 + 2]! < LENS_MIN, "its neighbour grows less")
})

