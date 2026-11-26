import assert from "node:assert/strict"
import { test } from "node:test"
import { BAND_ZOOM, discRadius, discZoom, FAR, farLayout, floorZoom, geometryAt, HANDOVER_ZOOM, lensGate, morphAt, tilePx, tileToward } from "../src/components/canvas/far-view.ts"
import { layoutHome, PLAZA, type HomeItem, type Placement } from "../src/components/canvas/home-layout.ts"

// A library like the fixtures: one big site, a long tail of small ones, a few uploads.
function library(size: number): HomeItem[] {
  const items: HomeItem[] = []
  const sites = size <= 40 ? 5 : size <= 400 ? 14 : 40
  const big = size >= 400 ? Math.round(size / 4) : 0
  let n = 0
  for (let s = 0; n < size; s++) {
    const count = s === 0 && big ? big : Math.max(3, Math.round((size - big) / sites / (1 + (s % 5) * 0.3)))
    for (let k = 0; k < count && n < size; k++, n++) items.push({ key: `page:${s}-${k}`, aspect: [1.6, 1.2, 0.8, 2.4][(n * 7) % 4]!, site: s % 9 === 8 ? undefined : `domain:site${s}.com` })
  }
  return items
}
const siteOf = (items: HomeItem[]) => (t: Placement) => items[t.index]!.site ?? "uploads"
const plaza = { x: -PLAZA.w / 2, y: -PLAZA.h / 2, w: PLAZA.w, h: PLAZA.h }
const square = (f: ReturnType<typeof farLayout>, i: number) => ({ x: f.ux[i]! - FAR.uniform / 2, y: f.uy[i]! - FAR.uniform / 2, w: FAR.uniform, h: FAR.uniform })
const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

for (const size of [40, 400, 1200]) {
  test(`${size} saves: every save has an even thumbnail of its own, clear of the plaza, in its site's disc`, () => {
    const items = library(size)
    const { tiles } = layoutHome(items, PLAZA)
    const f = farLayout(tiles, siteOf(items), plaza)
    assert.equal(f.ux.length, tiles.length)
    for (let i = 0; i < tiles.length; i++) {
      const a = square(f, i)
      assert.ok(!overlaps(a, plaza), `${tiles[i]!.key} is clear of the plaza`)
      const d = f.discs[f.disc[i]!]!
      assert.ok(Math.hypot(f.ux[i]! - d.cx, f.uy[i]! - d.cy) + FAR.uniform / 2 <= d.uniformR + 1e-6)
    }
    // No two even thumbnails overlap, in one disc or across neighbouring discs.
    for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) assert.ok(!overlaps(square(f, i), square(f, j)), `${tiles[i]!.key} and ${tiles[j]!.key} do not overlap`)
    // The same library gives the same picture on every load.
    const again = farLayout(tiles, siteOf(items), plaza)
    assert.deepEqual([...again.ux], [...f.ux])
  })
}

test("the morph runs from the even layout to the saved one, and is done at the handover", () => {
  const items = library(40)
  const { tiles } = layoutHome(items, PLAZA)
  const f = farLayout(tiles, siteOf(items), plaza)
  assert.equal(morphAt(0.1), 0)
  assert.equal(morphAt(HANDOVER_ZOOM), 1)
  const even = geometryAt(f, 0), saved = geometryAt(f, 1)
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i]!
    assert.equal(even.w[i], FAR.uniform)
    assert.deepEqual([saved.x[i], saved.y[i], saved.w[i], saved.h[i]], [t.x + t.w / 2, t.y + t.h / 2, t.w, t.h])
  }
  assert.ok(BAND_ZOOM > HANDOVER_ZOOM)
})

test("the lens follows the on-screen tile size: full under 48 px, gone at reading size", () => {
  assert.equal(lensGate(0.2), 1)
  assert.ok(tilePx(0.2) < FAR.fullPx)
  assert.equal(lensGate(HANDOVER_ZOOM), 0)
  assert.ok(tilePx(HANDOVER_ZOOM) >= FAR.readPx)
  assert.ok(lensGate(0.4) > 0 && lensGate(0.4) < 1)
})

test("the overview fits the whole library, and is never closer than 25%", () => {
  for (const [size, most] of [[40, 0.25], [400, 0.16], [1200, 0.1]] as const) {
    const items = library(size)
    const { tiles } = layoutHome(items, PLAZA)
    const f = farLayout(tiles, siteOf(items), plaza)
    const { zoom, centre } = floorZoom(f.discs, plaza, 1440, 900)
    assert.ok(zoom <= most, `${size} saves: ${(zoom * 100).toFixed(1)}%`)
    for (const d of f.discs) {
      assert.ok(Math.abs(d.cx - centre.x) + d.uniformR <= (1440 * 0.5) / zoom + 1e-6)
      assert.ok(Math.abs(d.cy - centre.y) + d.uniformR <= (900 * 0.5) / zoom + 1e-6)
    }
  }
})

test("a framed disc fills 84% of the screen's shorter side", () => {
  const items = library(400)
  const { tiles } = layoutHome(items, PLAZA)
  const f = farLayout(tiles, siteOf(items), plaza)
  const d = f.discs.reduce((a, b) => (b.tiles.length > a.tiles.length ? b : a))
  const k = discZoom(d, 1440, 900, 0.05, 2)
  assert.ok(Math.abs(2 * discRadius(d, morphAt(k)) * k - 900 * FAR.fill) < 2)
})

test("a stray cluster of a site is a disc of its own", () => {
  const tiles: Placement[] = [
    ...Array.from({ length: 6 }, (_, i) => ({ key: `a${i}`, index: i, x: (i % 3) * 256, y: Math.floor(i / 3) * 200, w: 240, h: 150 })),
    { key: "stray", index: 6, x: 5000, y: 5000, w: 240, h: 150 },
  ]
  const f = farLayout(tiles, () => "domain:a.com")
  assert.equal(f.discs.length, 2)
  assert.equal(f.discs[0]!.key, "domain:a.com")
  assert.equal(f.discs[0]!.tiles.length, 6)
  assert.equal(f.discs[1]!.key, "domain:a.com~stray")
})

test("discs whose saves interleave (moved by hand) still draw without overlapping", () => {
  const tiles: Placement[] = Array.from({ length: 30 }, (_, i) => ({ key: `t${i}`, index: i, x: (i % 6) * 256, y: Math.floor(i / 6) * 200, w: 240, h: 150 }))
  const f = farLayout(tiles, (t) => (t.index % 2 ? "domain:a.com" : "domain:b.com"))
  for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) assert.ok(!overlaps(square(f, i), square(f, j)), `${i} and ${j}`)
})

test("arrow keys move to the nearest save that way", () => {
  const g = { x: Float64Array.from([0, 300, 0, 300]), y: Float64Array.from([0, 0, 300, 300]), w: new Float64Array(4).fill(200), h: new Float64Array(4).fill(200) }
  assert.equal(tileToward(g, 0, 1, 0), 1)
  assert.equal(tileToward(g, 0, 0, 1), 2)
  assert.equal(tileToward(g, 3, -1, 0), 2)
  assert.equal(tileToward(g, 0, -1, 0), -1)
})
