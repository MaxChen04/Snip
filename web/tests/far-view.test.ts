import assert from "node:assert/strict"
import { test } from "node:test"
import { BAND_ZOOM, discRoom, discZoom, FAR, farLayout, floorZoom, frameCentre, GHOST_PAD, HANDOVER_ZOOM, lensGate, SHARP_SIZES, SMALL_W, sourceFor, tileToward } from "../src/components/canvas/far-view.ts"
import { COLUMN, layoutHome, PLAZA, type HomeItem, type Placement } from "../src/components/canvas/home-layout.ts"
import { LENS_SHOWN, LENS_RADIUS, LENS_SIZE, lensTargets, pickTile } from "../src/components/canvas/fisheye.ts"
import { PITCH } from "../src/components/canvas/far-view.ts"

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
const drawn = (f: ReturnType<typeof farLayout>, i: number) => ({ x: f.geometry.x[i]! - f.geometry.w[i]! / 2, y: f.geometry.y[i]! - f.geometry.h[i]! / 2, w: f.geometry.w[i]!, h: f.geometry.h[i]! })
const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

for (const size of [40, 400, 1200]) {
  test(`${size} saves: every save is drawn whole at its saved place and size, in its site's disc, clear of the plaza`, () => {
    const items = library(size)
    const { tiles } = layoutHome(items, PLAZA)
    const f = farLayout(tiles, siteOf(items))
    assert.equal(f.geometry.x.length, tiles.length)
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i]!, a = drawn(f, i)
      // The rect the DOM tile has at reading size: nothing reflows at the handover, and no save is cropped to a square.
      for (const [got, saved] of [[a.x, t.x], [a.y, t.y], [a.w, t.w], [a.h, t.h]]) assert.ok(Math.abs(got - saved) < 1e-9, `${t.key} is drawn at its saved rect`)
      assert.ok(Math.abs(a.w / a.h - items[i]!.aspect) < 1e-9, `${t.key} keeps its real shape`)
      assert.ok(!overlaps(a, plaza), `${t.key} is clear of the plaza`)
      const d = f.discs[f.disc[i]!]!
      for (const [x, y] of [[a.x, a.y], [a.x + a.w, a.y], [a.x, a.y + a.h], [a.x + a.w, a.y + a.h]] as const) assert.ok(Math.hypot(x - d.cx, y - d.cy) <= d.r + 1e-6)
    }
    for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) assert.ok(!overlaps(drawn(f, i), drawn(f, j)), `${tiles[i]!.key} and ${tiles[j]!.key} do not overlap`)
  })
}

test("the lens follows the on-screen tile size: full while tiles are small, gone at the handover", () => {
  assert.equal(lensGate(0.2), 1)
  assert.ok(COLUMN * 0.2 < FAR.fullPx)
  assert.equal(lensGate(HANDOVER_ZOOM), 0)
  assert.ok(COLUMN * HANDOVER_ZOOM >= FAR.readPx)
  assert.ok(lensGate(0.6) > 0 && lensGate(0.6) < 1)
  assert.ok(BAND_ZOOM > HANDOVER_ZOOM)
})

test("the overview fits the library when its tiles stay legible, and is panned past that", () => {
  const legible = FAR.overviewPx / COLUMN
  const floors: number[] = []
  for (const size of [40, 400, 1200]) {
    const items = library(size)
    const { tiles } = layoutHome(items, PLAZA)
    const f = farLayout(tiles, siteOf(items))
    const { zoom, centre } = floorZoom(f.discs, plaza, 1440, 900)
    floors.push(zoom)
    assert.ok(zoom >= legible - 1e-9 && zoom <= 0.25, `${size} saves: ${(zoom * 100).toFixed(1)}%`)
    if (zoom <= legible + 1e-9) continue
    for (const d of f.discs) {
      assert.ok(Math.abs(d.cx - centre.x) + d.r <= (1440 * 0.5) / zoom + 1e-6)
      assert.ok(Math.abs(d.cy - centre.y) + d.r <= (900 * 0.5) / zoom + 1e-6)
    }
  }
  assert.equal(floors.at(-1), legible, "1,200 saves do not fit at a legible size: the overview stops there")
})

test("a framed disc fills 84% of the screen's shorter side, or shows a big site's saves at a recognisable size", () => {
  const items = library(400)
  const { tiles } = layoutHome(items, PLAZA)
  const f = farLayout(tiles, siteOf(items))
  const big = f.discs.reduce((a, b) => (b.tiles.length > a.tiles.length ? b : a))
  assert.equal(discZoom(big, 1440, 900, 0.05, 2), FAR.insidePx / COLUMN)
  for (const d of f.discs) {
    const k = discZoom(d, 1440, 900, 0.05, 2)
    assert.ok(COLUMN * k >= FAR.insidePx - 1e-9 && COLUMN * k <= FAR.insideMaxPx + 1e-9)
    if (COLUMN * k > FAR.insidePx + 1e-6 && COLUMN * k < FAR.insideMaxPx - 1e-6) assert.ok(Math.abs(2 * d.r * k - 900 * FAR.fill) < 1)
  }
})

test("a big site framed from an outer save keeps that save on the screen; a small one is framed at its centre", () => {
  const items = library(400)
  const { tiles } = layoutHome(items, PLAZA)
  const f = farLayout(tiles, siteOf(items))
  const big = f.discs.reduce((a, b) => (b.tiles.length > a.tiles.length ? b : a))
  const k = discZoom(big, 1440, 900, 0.05, 2)
  assert.ok(2 * big.r * k > 900, "the big site does not fit the screen")
  const outer = big.tiles.reduce((a, b) => (Math.hypot(f.geometry.x[b]! - big.cx, f.geometry.y[b]! - big.cy) > Math.hypot(f.geometry.x[a]! - big.cx, f.geometry.y[a]! - big.cy) ? b : a))
  const save = { x: f.geometry.x[outer]!, y: f.geometry.y[outer]!, w: f.geometry.w[outer]!, h: f.geometry.h[outer]! }
  const at = frameCentre(big, k, 1440, 900, save)
  const sx = (save.x - at.x) * k + 720, sy = (save.y - at.y) * k + 450
  const hw = (save.w * k) / 2, hh = (save.h * k) / 2
  assert.ok(sx - hw >= 23.9 && sx + hw <= 1440 - 23.9 && sy - hh >= 23.9 && sy + hh <= 900 - 23.9, `the outer save is on screen at ${Math.round(sx)}, ${Math.round(sy)}`)
  assert.deepEqual(frameCentre(big, k, 1440, 900), { x: big.cx, y: big.cy }, "a label frames the centre")
  const small = f.discs.find((d) => 2 * d.r * discZoom(d, 1440, 900, 0.05, 2) < 900 * 0.9)!
  const i = small.tiles[0]!
  assert.deepEqual(frameCentre(small, discZoom(small, 1440, 900, 0.05, 2), 1440, 900, { x: f.geometry.x[i]!, y: f.geometry.y[i]!, w: f.geometry.w[i]!, h: f.geometry.h[i]! }), { x: small.cx, y: small.cy }, "a site that fits stays centred")
})

test("a save is drawn from a copy at least as wide as it is on the screen in device px", () => {
  assert.equal(sourceFor(SMALL_W), 0, "the atlas copy covers a small tile")
  for (let px = SMALL_W + 1; px <= SHARP_SIZES.at(-1)!; px += 7) assert.ok(sourceFor(px) >= px, `${px} device px`)
  assert.equal(sourceFor(129), SHARP_SIZES[0])
  assert.equal(sourceFor(480), 512)
  assert.equal(sourceFor(4000), SHARP_SIZES.at(-1))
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

test("arrow keys move to the nearest save that way", () => {
  const g = { x: Float64Array.from([0, 300, 0, 300]), y: Float64Array.from([0, 0, 300, 300]), w: new Float64Array(4).fill(200), h: new Float64Array(4).fill(200) }
  assert.equal(tileToward(g, 0, 1, 0), 1)
  assert.equal(tileToward(g, 0, 0, 1), 2)
  assert.equal(tileToward(g, 3, -1, 0), 2)
  assert.equal(tileToward(g, 0, -1, 0), -1)
})

for (const size of [12, 30, 60]) {
  test(`in a framed disc of ${size} saves the neighbours part around the grown save, and around the middle one the outer ring stays in view`, () => {
    const items: HomeItem[] = Array.from({ length: size }, (_, k) => ({ key: `page:${k}`, aspect: [1.6, 0.8, 1.2, 1.6, 2.4][k % 5]!, site: "domain:small.com" }))
    const { tiles } = layoutHome(items, PLAZA)
    const f = farLayout(tiles, siteOf(items))
    const d = f.discs[0]!, g = f.geometry
    const k = discZoom(d, 1440, 900, 0.05, 2)
    const away = (i: number) => Math.hypot(g.x[i]! - d.cx, g.y[i]! - d.cy)
    const outer = Math.max(...d.tiles.map(away))
    const middle = d.tiles.reduce((a, b) => (away(b) < away(a) ? b : a))
    let worst = 1, grown = 0, covered = 0
    const fits = 2 * d.r * k <= 900
    for (const target of d.tiles) {
      const out = lensTargets({ geometry: g, cluster: f.disc, centres: [{ x: d.cx, y: d.cy }], target, strength: 1, centre: LENS_SIZE.disc, room: discRoom(d, { x: d.cx, y: d.cy, zoom: k, width: 1440, height: 900 }), shown: LENS_SHOWN, radius: LENS_RADIUS * PITCH, zoom: k, width: 1440, height: 900 })
      const rect = (i: number) => {
        const s = out[i * 3 + 2]!, w = g.w[i]! * s * k, h = g.h[i]! * s * k
        return { x: (g.x[i]! + out[i * 3]! - d.cx) * k + 720 - w / 2, y: (g.y[i]! + out[i * 3 + 1]! - d.cy) * k + 450 - h / 2, w, h }
      }
      const centre = rect(target)
      if (target === middle) grown = Math.round(centre.w)
      for (const i of d.tiles) {
        if (i === target) continue
        const r = rect(i)
        const shrunk = { x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2 }
        assert.ok(!overlaps(shrunk, centre), `save ${i} is pushed clear of the grown save ${target}`)
        if (Math.hypot(g.x[i]! - g.x[target]!, g.y[i]! - g.y[target]!) < LENS_RADIUS * PITCH) for (const j of d.tiles) {
          if (j === i || j === target) continue
          const o = rect(j), area = (Math.max(0, Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x)) * Math.max(0, Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y))) / Math.min(r.w * r.h, o.w * o.h)
          covered = Math.max(covered, area)
        }
        if (target !== middle || !fits || Math.hypot(g.x[i]! - d.cx, g.y[i]! - d.cy) < outer - PITCH) continue
        const shown = (Math.min(r.x + r.w, 1440) - Math.max(r.x, 0)) * (Math.min(r.y + r.h, 900) - Math.max(r.y, 0)) / (r.w * r.h)
        worst = Math.min(worst, shown)
      }
    }
    if (fits) assert.ok(worst >= LENS_SHOWN - 0.01, `an edge of every outer save stays on the screen around the middle one (${worst.toFixed(2)})`)
    assert.ok(grown > 240, `and the middle save still grows past its old 240 px (${grown} px)`)
    assert.ok(covered <= 1 - LENS_SHOWN + 0.01, `no save in the lens is more than ${(1 - LENS_SHOWN) * 100}% under a neighbour (${covered.toFixed(2)})`)
    console.log(JSON.stringify({ saves: size, middleSaveWidth: grown, outerShown: +worst.toFixed(2), mostCovered: +covered.toFixed(2) }))
  })
}

test("in a dense disc like Linear's the middle save grows to about 360 px or more, and a slow sweep still reaches every save", () => {
  // Long pages cut at two screens and wide section strips, as a docs site saves them.
  const aspects = [0.8, 2.4, 0.8, 3.2, 1.2, 0.8, 2.8, 0.8, 1.6, 3.6, 0.8, 2.0, 0.8, 1.4, 3.0, 0.8, 2.2, 1.6, 0.8, 2.6]
  const items: HomeItem[] = aspects.map((aspect, k) => ({ key: `page:${k}`, aspect, site: "domain:linear.app" }))
  const f = farLayout(layoutHome(items, PLAZA).tiles, siteOf(items))
  const d = f.discs[0]!, g = f.geometry, k = discZoom(d, 1440, 900, 0.05, 2)
  const middle = d.tiles.reduce((a, b) => (Math.hypot(g.x[b]! - d.cx, g.y[b]! - d.cy) < Math.hypot(g.x[a]! - d.cx, g.y[a]! - d.cy) ? b : a))
  const lens = (target: number) => lensTargets({ geometry: g, cluster: f.disc, centres: [{ x: d.cx, y: d.cy }], target, strength: 1, centre: LENS_SIZE.disc, room: discRoom(d, { x: d.cx, y: d.cy, zoom: k, width: 1440, height: 900 }), shown: LENS_SHOWN, radius: LENS_RADIUS * PITCH, zoom: k, width: 1440, height: 900 })
  const s = lens(middle)[middle * 3 + 2]!
  const side = Math.max(g.w[middle]!, g.h[middle]!) * s * k
  assert.ok(side >= 355, `the middle save is ${Math.round(g.w[middle]! * s * k)} x ${Math.round(g.h[middle]! * s * k)} px`)
  // The pointer picks from where saves rest (their ghost boxes), so however far the lens parts them each stays reachable.
  const reached = new Set<number>()
  let current = -1
  for (let y = d.cy - d.r; y <= d.cy + d.r; y += 4 / k) for (let x = d.cx - d.r; x <= d.cx + d.r; x += 4 / k) {
    current = pickTile(g, { x, y }, k, current, { pad: GHOST_PAD, width: COLUMN, allow: (i) => f.disc[i] === f.disc[middle] })
    if (current >= 0) reached.add(current)
  }
  assert.deepEqual([...reached].sort((a, b) => a - b), [...d.tiles].sort((a, b) => a - b))
})

test("a dense single-site disc of 320 saves parts around the lens within a frame's budget", () => {
  const items: HomeItem[] = []
  for (let p = 0; p < 40; p++) {
    items.push({ key: `page:${p}`, aspect: 0.8, site: "domain:big.app" })
    for (let s = 0; s < 7; s++) items.push({ key: `section:${p}-${s}`, aspect: [2.4, 3.2, 1.6, 2.8, 3.6, 2.0, 1.4][s]!, site: "domain:big.app" })
  }
  const f = farLayout(layoutHome(items, PLAZA).tiles, siteOf(items))
  const d = f.discs[0]!, g = f.geometry
  const nearest = [...d.tiles].sort((a, b) => Math.hypot(g.x[a]! - d.cx, g.y[a]! - d.cy) - Math.hypot(g.x[b]! - d.cx, g.y[b]! - d.cy)).slice(0, 8)
  const times: number[] = []
  for (const k of [0.1, 0.15, 0.2, discZoom(d, 1440, 900, 0.05, 2)]) for (const target of nearest) {
    const t0 = performance.now()
    lensTargets({ geometry: g, cluster: f.disc, centres: [{ x: d.cx, y: d.cy }], target, strength: 1, centre: LENS_SIZE.disc, room: discRoom(d, { x: d.cx, y: d.cy, zoom: k, width: 1440, height: 900 }), shown: LENS_SHOWN, radius: LENS_RADIUS * PITCH, zoom: k, width: 1440, height: 900 })
    times.push(performance.now() - t0)
  }
  const slowest = Math.max(...times.slice(1))
  assert.ok(slowest < 60, `the slowest hover in a 320-save disc takes ${slowest.toFixed(1)} ms`)
})

for (const pages of [24, 80]) test(`hovering any save of a framed ${pages}-page disc leaves every save at least LENS_SHOWN in view`, () => {
  const items: HomeItem[] = Array.from({ length: pages }, (_, k) => ({ key: `page:${k}`, aspect: 0.8, site: "domain:dense.app" }))
  const f = farLayout(layoutHome(items, PLAZA).tiles, siteOf(items))
  const d = f.discs[0]!, g = f.geometry, W = 1920, H = 1080, k = discZoom(d, W, H, 0.05, 2)
  const view = { x: d.cx, y: d.cy, zoom: k, width: W, height: H }
  const room = discRoom(d, view)
  // A disc that fits keeps every save on the screen; a bigger one may be pushed past its edge (it is panned), so only cover counts.
  assert.equal(!!room, pages < 80)
  const screen = room ?? { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity }
  let worst = 1
  for (const target of d.tiles) {
    const out = lensTargets({ geometry: g, cluster: f.disc, centres: [{ x: d.cx, y: d.cy }], target, strength: 1, centre: LENS_SIZE.disc, room, shown: LENS_SHOWN, radius: LENS_RADIUS * PITCH, zoom: k, width: W, height: H })
    const r = d.tiles.map((i) => ({ i, s: out[i * 3 + 2]!, x0: g.x[i]! + out[i * 3]! - (g.w[i]! * out[i * 3 + 2]!) / 2, y0: g.y[i]! + out[i * 3 + 1]! - (g.h[i]! * out[i * 3 + 2]!) / 2, w: g.w[i]! * out[i * 3 + 2]!, h: g.h[i]! * out[i * 3 + 2]! }))
    const clip = (a: (typeof r)[number], b?: (typeof r)[number]) => {
      const l = Math.max(a.x0, screen.x0, b?.x0 ?? -Infinity), rr = Math.min(a.x0 + a.w, screen.x1, b ? b.x0 + b.w : Infinity)
      const t = Math.max(a.y0, screen.y0, b?.y0 ?? -Infinity), u = Math.min(a.y0 + a.h, screen.y1, b ? b.y0 + b.h : Infinity)
      return Math.max(0, rr - l) * Math.max(0, u - t)
    }
    for (const a of r) {
      if (a.i === target) continue
      let shows = clip(a)
      for (const b of r) if (b !== a && (b.s > a.s || (b.s === a.s && b.i > a.i))) shows -= clip(a, b)
      worst = Math.min(worst, Math.max(0, shows) / (a.w * a.h))
    }
  }
  assert.ok(worst >= LENS_SHOWN - 0.02, `the least visible save shows ${(worst * 100).toFixed(0)}%`)
})
