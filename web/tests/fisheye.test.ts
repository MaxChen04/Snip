import assert from "node:assert/strict"
import { test } from "node:test"
import { LENS_DISC_SHARE, LENS_MAGNIFY, LENS_MIN, LENS_PREVIEW, lensTargets, pickTile, PROXY_KEEP, springCoefficients, type Geometry } from "../src/components/canvas/fisheye.ts"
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
const lens = (target: number, strength = 1, magnify = LENS_MAGNIFY) => lensTargets({ geometry, cluster, centres, target, strength, magnify, radius, zoom, width: 1440, height: 900 })

test("the save under the proxy is the one the lens grows, 5.5x inside a disc and 2.4x in the overview", () => {
  const i = pickTile(geometry, points[5]!, zoom, -1, opts)
  assert.equal(i, 5)
  const out = lens(5)
  const scale = (j: number) => out[j * 3 + 2]!
  assert.equal(scale(5), LENS_MAGNIFY)
  for (let j = 0; j < 16; j++) if (j !== 5) assert.ok(scale(j) < LENS_MAGNIFY, `${j} is smaller than the lensed save`)
  assert.equal(scale(16), 1, "other discs keep their size")
  assert.equal(lens(5, 1, LENS_PREVIEW)[5 * 3 + 2], LENS_PREVIEW)
  // The next ring is well short of the centre: a gaussian, not a plateau.
  assert.ok(scale(6) > 2.5 && scale(6) < 4.5, `one tile out is ${scale(6).toFixed(2)}x`)
})

test("never larger than the save at 100%, nor than 60% of the screen", () => {
  const near = lensTargets({ geometry, cluster, centres, target: 5, strength: 1, magnify: LENS_MAGNIFY, radius, zoom: 0.5, width: 1440, height: 900 })
  assert.equal(near[5 * 3 + 2], 2)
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

test("the lens spring has no bounce and settles 99% in about a third of a second", () => {
  const [a, b, c, d] = springCoefficients(4)
  let x = 1, v = 0, t = 0
  while (Math.abs(x) > 0.01) {
    ;[x, v] = [a * x + b * v, c * x + d * v]
    assert.ok(x >= -1e-9, "never past the target")
    t += 4
  }
  assert.ok(t > 250 && t < 400, `99% at ${t} ms`)
})

test("inside a framed disc the centre save is the largest and each ring steps down, at any framing zoom", () => {
  // A disc of even thumbnails on a hexagonal lattice, four rings out, as the far view draws it in the overview.
  const side = 200, pitch = side * 1.28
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
  // Framed, the disc fills 84% of a 900 px screen's height, whatever zoom that takes.
  const diameter = 0.84 * 900
  const sizes: number[] = []
  for (const zoom of [0.14, 0.24, 0.35]) {
    const out = lensTargets({ geometry: g, cluster: cells.map(() => 0), centres: [{ x: 0, y: 0 }], target, strength: 1, magnify: LENS_MAGNIFY, radius: 3 * pitch, zoom, width: 1440, height: 900, centrePx: LENS_DISC_SHARE * diameter })
    const largest = [0, 1, 2, 3].map((n) => Math.max(...cells.map((c, i) => (ring(c) === n ? out[i * 3 + 2]! : 0))))
    const at = `at ${zoom * 100}% (tiles rest at ${Math.round(side * zoom)} px): ${largest.map((s) => s.toFixed(2)).join(" > ")}`
    for (let n = 1; n < 4; n++) assert.ok(largest[n - 1]! > largest[n]!, `ring ${n - 1} is strictly larger than ring ${n} ${at}`)
    const share = (largest[1]! - 1) / (largest[0]! - 1)
    assert.ok(share > 0.55 && share < 0.75, `the next ring keeps the falloff's share of the centre's growth (${share.toFixed(2)}) ${at}`)
    sizes.push(largest[0]! * side * zoom)
    assert.ok(sizes.at(-1)! <= LENS_DISC_SHARE * diameter + 0.5, `the centre save is at most ${LENS_DISC_SHARE} of the disc across ${at}`)
  }
  assert.ok(Math.abs(sizes[0]! - sizes[1]!) < 1, `a big disc framed far and a smaller one framed closer magnify the centre to the same size: ${sizes.map(Math.round).join(", ")} px`)
})


test("however small the size budget, the lens still grows the save it is on", () => {
  const out = lensTargets({ geometry, cluster, centres, target: 5, strength: 1, magnify: LENS_MAGNIFY, radius, zoom: 0.25, width: 1440, height: 620, centrePx: 20 })
  assert.equal(out[5 * 3 + 2], LENS_MIN)
  assert.ok(out[6 * 3 + 2]! > 1 && out[6 * 3 + 2]! < LENS_MIN, "its neighbour grows less")
})

