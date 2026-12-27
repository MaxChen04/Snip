import { readFileSync } from "node:fs"
import { test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright"
import { finalizeHoverFrames, recordHoversForTest, recordScroll } from "../src/capture"
import { analyzeHover, type GrayFrames } from "../src/keyframes"
import { createSheetRenderer } from "../src/sheet"

const TRANSITION_JS = readFileSync(new URL("../src/inpage/transition-ms.js", import.meta.url), "utf8")
const launch = () => chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })

test("hover timing reads the longest transition or animation on the target, its children and pseudo-elements", async () => {
  const browser = await launch()
  try {
    const page = await browser.newPage()
    await page.setContent(`<style>
      #a { transition: color .2s, transform 250ms }
      #b { transition: opacity .1s } #b img { transition: transform .4s ease .1s }
      #c::after { content: ""; transition: width 0.6s }
      #d span { animation: pulse 0.3s 0.2s infinite } @keyframes pulse { to { opacity: .5 } }
      #e { transition: none }
      #f { transition-property: color, transform; transition-duration: .1s; transition-delay: 0s, .5s }
      #g { transition: color .1s } #g:hover { transition: color .2s .5s }
    </style>
    <a id="a">a</a><div id="b"><img></div><button id="c">c</button><div id="d"><span>d</span></div><p id="e">e</p>
    <p id="f">f</p><p id="g">g</p>`)
    const ms = (sel: string) => page.evaluate(`(${TRANSITION_JS})(${JSON.stringify(sel)})`)
    assert.equal(await ms("#a"), 250)
    assert.equal(await ms("#b"), 500, "a child's duration plus delay")
    assert.equal(await ms("#c"), 600, "a pseudo-element")
    assert.equal(await ms("#d"), 500, "one iteration of an animation")
    assert.equal(await ms("#e"), 0)
    assert.equal(await ms("#missing"), 0)
    assert.equal(await ms("#f"), 600, "a delay list longer than the duration list")
    assert.equal(await ms("#g"), 100, "at rest")
    await page.hover("#g")
    assert.equal(await ms("#g"), 700, "a :hover rule's own timing, read while hovered")
    // Script-driven: an animation started with the Web Animations API counts for the time it has left.
    await page.evaluate(() => document.querySelector("#e")!.animate([{ opacity: 1 }, { opacity: 0.5 }], { duration: 800, delay: 200 }))
    const js = (await ms("#e")) as number
    assert.ok(js > 800 && js <= 1000, `a running script animation's remaining time (${js})`)
  } finally {
    await browser.close()
  }
})

test("a scroll that isn't recording (mobile) leaves the encoder page of a recording running alongside it open", async () => {
  const browser = await launch()
  const owner = createSheetRenderer(browser)
  try {
    const helper = await owner.open()
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.setContent(`<div style="height:3000px"></div>`)
    await recordScroll(page, { kind: "visit" })
    assert.equal(helper.isClosed(), false)
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("finalizeHoverFrames preserves the 700ms enter hold across phase boundaries and feeds analyzeHover", () => {
  const buf = (n: number) => Buffer.from([n])
  const frames = finalizeHoverFrames(
    [
      { png: buf(0), at: 100, phase: "rest" },
      { png: buf(1), at: 180, phase: "enter" },
      { png: buf(2), at: 230, phase: "hold" },
    ],
    [
      { png: buf(3), at: 260, phase: "leave" },
      { png: buf(4), at: 300, phase: "leave" },
    ],
    100,
  )
  assert.deepEqual(
    frames.map((f) => ({ phase: f.phase, delay: f.delay, offsetMs: f.offsetMs })),
    [
      { phase: "rest", delay: 80, offsetMs: 0 },
      { phase: "enter", delay: 50, offsetMs: 80 },
      { phase: "hold", delay: 700, offsetMs: 130 },
      { phase: "leave", delay: 40, offsetMs: 160 },
      { phase: "leave", delay: 900, offsetMs: 200 },
    ],
  )

  // Verify analyzeHover sees the 700ms playback gap after hold.
  const starts: number[] = []
  let t = 0
  for (const f of frames) {
    starts.push(t)
    t += Math.max(20, Math.round(f.delay))
  }
  const restPx = new Uint8Array(16 * 16).fill(200)
  const make = (v: number) => new Uint8Array(16 * 16).fill(v)
  const g: GrayFrames = { width: 16, height: 16, frames: [restPx, make(140), make(60), make(140), restPx], ms: starts }
  const { keyFrames } = analyzeHover(g, {
    cssPerPx: 1,
    recPerPx: 1,
    motion: [],
    stills: [
      { key: "k", width: 16, height: 16, sourceIndex: 0, playbackMs: starts[0]!, captureOffsetMs: 0, scrollY: null, phase: "rest" },
      { key: "k", width: 16, height: 16, sourceIndex: 2, playbackMs: starts[2]!, captureOffsetMs: 130, scrollY: null, phase: "hold" },
      { key: "k", width: 16, height: 16, sourceIndex: 4, playbackMs: starts[4]!, captureOffsetMs: 200, scrollY: null, phase: "leave" },
    ],
  })
  assert.ok(keyFrames.frames.some((f) => f.role === "leaving" || f.role === "end"), "leave phase detected from preserved 700ms hold")

  // Empty enter still preserves 700ms before leave; empty leave still ends with 900ms hold.
  const noEnter = finalizeHoverFrames([{ png: buf(0), at: 10, phase: "rest" }], [{ png: buf(1), at: 35, phase: "leave" }], 10)
  assert.deepEqual(noEnter.map((f) => f.delay), [700, 900])
  const noLeave = finalizeHoverFrames([{ png: buf(0), at: 10, phase: "rest" }, { png: buf(1), at: 70, phase: "hold" }], [], 10)
  assert.deepEqual(noLeave.map((f) => f.delay), [60, 900])
})

test("recordHovers preserves the 700ms hold before the first changed leave frame", { timeout: 60_000 }, async () => {
  const browser = await launch()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.setContent(`
      <style>
        button { width: 200px; height: 80px; background: rgb(240, 240, 240); color: #111; border: none; transition: background-color 120ms linear; }
        button:hover { background: rgb(20, 40, 200); }
      </style>
      <button>Hover me</button>
    `)
    const hovers = await recordHoversForTest(page, owner, new Set(), "webm")
    assert.equal(hovers.length, 1, "recorded the hover button")
    const frames = hovers[0]!.frames
    const leaveIdx = frames.findIndex((f) => f.phase === "leave")
    assert.ok(leaveIdx > 0, `expected a leave frame after pre-leave frames, got phases ${frames.map((f) => f.phase).join(",")}`)
    assert.equal(frames[leaveIdx - 1]!.delay, 700, "first changed leave frame must not overwrite the 700ms enter hold")
    assert.equal(frames.at(-1)!.delay, 900, "final frame must keep the 900ms hold")
  } finally {
    await owner.dispose()
    await browser.close()
  }
})
