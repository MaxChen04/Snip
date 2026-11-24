import assert from "node:assert/strict"
import { test } from "node:test"
import { LENS_MAGNIFY, lensGate, lensTargets, pickTile, PROXY_KEEP, springCoefficients, zoomedOut } from "../src/components/canvas/fisheye.ts"
import { COLUMN, GAP, type Placement } from "../src/components/canvas/home-layout.ts"

// A cluster of 4 x 4 tiles on the column pitch, and a second cluster to its right.
const grid = (x0: number, prefix: string): Placement[] =>
  Array.from({ length: 16 }, (_, i) => ({ key: `${prefix}${i}`, index: i, x: x0 + (i % 4) * (COLUMN + GAP), y: Math.floor(i / 4) * (COLUMN * 0.75 + GAP), w: COLUMN, h: COLUMN * 0.75 }))
const tiles = [...grid(0, "a"), ...grid(4 * (COLUMN + GAP) + 600, "b")]
const cluster = tiles.map((t) => (t.key.startsWith("a") ? 0 : 1))
const centre = (prefix: string) => {
  const own = tiles.filter((t) => t.key.startsWith(prefix))
  const x = Math.min(...own.map((t) => t.x)), x1 = Math.max(...own.map((t) => t.x + t.w))
  const y = Math.min(...own.map((t) => t.y)), y1 = Math.max(...own.map((t) => t.y + t.h))
  return { x: (x + x1) / 2, y: (y + y1) / 2 }
}
const centres = [centre("a"), centre("b")]
const mid = (t: Placement) => ({ x: t.x + t.w / 2, y: t.y + t.h / 2 })
const zoom = 0.25

test("the lens works only while tiles are under 96 px, and the click rule switches with it", () => {
  assert.equal(lensGate(0.25), 1)
  assert.equal(lensGate(0.3), 1)
  assert.equal(lensGate(96 / COLUMN), 0)
  assert.equal(lensGate(1), 0)
  assert.ok(lensGate(0.35) > 0 && lensGate(0.35) < 1)
  assert.equal(zoomedOut(0.39), true)
  assert.equal(zoomedOut(0.4), false)
})

test("the save under the proxy is the one the lens grows", () => {
  const a5 = tiles.find((t) => t.key === "a5")!
  const key = pickTile(tiles, mid(a5), zoom, null)
  assert.equal(key, "a5")
  const out = lensTargets({ tiles, cluster, centres, target: tiles.indexOf(a5), strength: 1, zoom, width: 1440, height: 900 })
  const scale = (k: string) => out[tiles.findIndex((t) => t.key === k) * 3 + 2]!
  assert.equal(scale("a5"), Math.min(LENS_MAGNIFY, 1 / zoom), "5x, but never larger than the save at 100%")
  for (const t of tiles) if (t.key !== "a5") assert.ok(scale(t.key) < LENS_MAGNIFY, `${t.key} is smaller than the lensed save`)
  assert.equal(scale("b0"), 1, "other clusters keep their size")
})

test("a slow sweep across a boundary never flips back, and the gap between tiles still belongs to one", () => {
  const a5 = tiles.find((t) => t.key === "a5")!
  const y = mid(a5).y
  let current: string | null = null
  const seen: string[] = []
  for (let x = mid(a5).x; x <= mid(a5).x + COLUMN + GAP; x += 0.5) {
    current = pickTile(tiles, { x, y }, zoom, current)
    assert.ok(current, "the gap between two tiles of a cluster is never empty")
    if (seen.at(-1) !== current) seen.push(current)
  }
  assert.deepEqual(seen, ["a5", "a6"], "one handover, no flicker")
  // Back over the boundary: the lens stays on a6 until a5 covers PROXY_KEEP times as much of the proxy.
  const boundary = a5.x + a5.w + GAP / 2
  assert.equal(pickTile(tiles, { x: boundary - 1, y }, zoom, "a6"), "a6")
  assert.ok(PROXY_KEEP > 1)
})

test("a run of wheel steps under a still pointer keeps the same save", () => {
  const a10 = tiles.find((t) => t.key === "a10")!
  const p = { x: mid(a10).x + COLUMN * 0.3, y: mid(a10).y }
  let current: string | null = null
  const seen = new Set<string>()
  for (let z = 0.25; z < 0.4; z *= 1.04) {
    current = pickTile(tiles, p, z, current)
    seen.add(current!)
  }
  assert.deepEqual([...seen], ["a10"])
})

test("the lens never changes a position, however long it hovers", () => {
  const before = JSON.stringify(tiles)
  for (let i = 0; i < 2000; i++) {
    const t = tiles[i % tiles.length]!
    pickTile(tiles, mid(t), zoom, null)
    lensTargets({ tiles, cluster, centres, target: i % tiles.length, strength: (i % 10) / 10, zoom, width: 1440, height: 900 })
  }
  assert.equal(JSON.stringify(tiles), before)
})

test("its own cluster pushes outward and the next cluster slides as one unit", () => {
  const a5 = tiles.find((t) => t.key === "a5")!
  const out = lensTargets({ tiles, cluster, centres, target: tiles.indexOf(a5), strength: 1, zoom, width: 1440, height: 900 })
  const at = (k: string) => { const i = tiles.findIndex((t) => t.key === k); return { x: out[i * 3]!, y: out[i * 3 + 1]! } }
  assert.ok(at("a7").x > 0, "a tile to the right moves right")
  assert.ok(at("a4").x < 0, "a tile to the left moves left")
  const b = tiles.filter((t) => t.key.startsWith("b")).map((t) => at(t.key))
  assert.ok(b[0]!.x > 0, "the neighbouring cluster moves away")
  for (const o of b) assert.deepEqual(o, b[0], "every tile of it by the same amount")
})

test("strength 0 is rest, so turning the lens off returns every tile to its place", () => {
  const out = lensTargets({ tiles, cluster, centres, target: 3, strength: 0, zoom, width: 1440, height: 900 })
  for (let i = 0; i < tiles.length; i++) assert.deepEqual([...out.subarray(i * 3, i * 3 + 3)], [0, 0, 1])
})

test("the lens spring has no bounce: it never overshoots", () => {
  const [a, b, c, d] = springCoefficients(16)
  let x = 1, v = 0
  for (let i = 0; i < 120; i++) {
    ;[x, v] = [a * x + b * v, c * x + d * v]
    assert.ok(x >= -1e-9, "never past the target")
  }
  assert.ok(Math.abs(x) < 1e-3, "settled within two seconds")
})
