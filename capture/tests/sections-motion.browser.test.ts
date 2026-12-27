import { readFileSync } from "node:fs"
import { test } from "node:test"
import assert from "node:assert/strict"
import { launchTestBrowser } from "./browser-launcher"

const SECTIONS_JS = readFileSync(new URL("../src/inpage/sections.js", import.meta.url), "utf8")
const MOTION_JS = readFileSync(new URL("../src/inpage/motion.js", import.meta.url), "utf8")
const launch = async () => (await launchTestBrowser()).browser

test("sections are found through wrapper divs, open up a tall main, join heading bands, fold slivers and tile the page", async () => {
  const browser = await launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`<style>body { margin: 0 } section, header, footer { display: block }</style>
      <div id="__next"><div class="app">
        <header style="height:80px"><nav>Logo</nav></header>
        <main>
          <section style="height:700px"><h1>Ship faster</h1></section>
          <section style="height:250px"><h2>Loved by teams</h2><p>Some intro text.</p></section>
          <section style="height:900px" aria-label="Customer logos"><img alt="" style="height:40px"></section>
          <div style="height:40px">divider</div>
          <section id="pricing-table" style="height:800px"></section>
          <section style="height:600px"><h2>  Frequently   asked </h2></section>
        </main>
        <div style="position:fixed;top:0;height:50px;width:100%">sticky bar</div>
        <footer style="height:300px">© 2026</footer>
      </div></div>`)
    const sections = await page.evaluate(`(${SECTIONS_JS})({})`) as { kind: string; label: string; y: number; height: number }[]
    assert.deepEqual(sections.map((s) => [s.kind, s.label]), [
      ["header", "Header"],
      ["hero", "Ship faster"],
      ["section", "Loved by teams"],
      ["section", "pricing table"],
      ["section", "Frequently asked"],
      ["footer", "Footer"],
    ])
    // Tiles top to bottom with no gaps: the 40px divider folds into its neighbour.
    assert.equal(sections[0]!.y, 0)
    for (let i = 1; i < sections.length; i++) assert.equal(sections[i]!.y, sections[i - 1]!.y + sections[i - 1]!.height)
    const last = sections.at(-1)!
    assert.equal(last.y + last.height, await page.evaluate(() => document.documentElement.scrollHeight))

    assert.equal((await page.evaluate(`(${SECTIONS_JS})({ max: 3 })`) as unknown[]).length, 3, "merged down to the cap")
    await page.setContent(`<div style="height:3000px">one long block</div>`)
    assert.deepEqual(await page.evaluate(`(${SECTIONS_JS})({})`), [], "a page that doesn't break up has no sections")
  } finally {
    await browser.close()
  }
})

test("motion logging reports transitions, CSS animations and element.animate() with their real timing", async () => {
  const browser = await launch()
  try {
    const page = await browser.newPage()
    await page.setContent(`<style>
      #card { transition: transform 300ms cubic-bezier(0.2, 0, 0, 1) 50ms } #card.on { transform: translateY(-8px) }
      .spin { animation: spin 1s linear infinite } @keyframes spin { to { rotate: 1turn } }
      .pop { animation: pop 400ms ease-out } @keyframes pop { from { opacity: 0 } }
    </style><div id="card">card</div><div class="spin">loading</div><div id="pop">pop</div><div id="wa">wa</div>`)
    const motion = (arg: object) => page.evaluate(`(${MOTION_JS})(${JSON.stringify(arg)})`) as Promise<Record<string, unknown>[]>
    await motion({ op: "install" })
    assert.deepEqual(await motion({ op: "take" }), [], "animations running before install don't count")

    await page.evaluate(() => {
      document.querySelector("#card")!.classList.add("on")
      document.querySelector("#pop")!.classList.add("pop")
      document.querySelector("#wa")!.animate([{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "none" }], { duration: 250, easing: "ease-in-out" })
    })
    await page.waitForTimeout(100)
    const entries = await motion({ op: "take" })
    const by = (target: string) => entries.find((e) => e.target === target)!

    const { box, ...card } = by("div#card")
    const rect = await page.evaluate(() => { const el = document.querySelector<HTMLElement>("#card")!; return [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight] })
    const [x, y, w, h] = box as number[]
    assert.deepEqual([x, w, h], [rect[0], rect[2], rect[3]], "where the element sits, in page px")
    assert.ok(y <= rect[1] && y >= rect[1] - 8, "its top, mid-way through the translate")
    assert.deepEqual(
      { ...card, startMs: 0, scrollY: 0 },
      { type: "transition", target: "div#card", property: "transform", durationMs: 300, delayMs: 50, easing: "cubic-bezier(0.2, 0, 0, 1)", iterations: 1,
        keyframes: [{ offset: 0, transform: "none" }, { offset: 1, transform: "translateY(-8px)" }], startMs: 0, scrollY: 0 },
    )
    assert.equal(by("div#pop").type, "animation")
    assert.equal(by("div#pop").property, "pop")
    assert.equal(by("div#pop").durationMs, 400)
    assert.equal(by("div#wa").type, "web-animation")
    assert.equal(by("div#wa").easing, "ease-in-out")
    assert.ok(!entries.some((e) => e.property === "spin"), "the spinner was already running")
    assert.equal(entries.length, 3)
    assert.deepEqual(await motion({ op: "take" }), [], "each entry is reported once")

    // Keyframes are read when the log is taken, so an effect that already finished is still described. It has to be
    // running when transitionrun fires: a slow frame can outlast a very short transition, and a finished one is gone.
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("#card")!
      el.style.transition = "opacity 200ms ease-in"
      el.style.opacity = "0.5"
    })
    await page.waitForTimeout(600)
    const done = (await motion({ op: "take" })).find((e) => e.property === "opacity")!
    assert.ok(done, "the finished transition was logged")
    assert.equal(done.durationMs, 200)
    assert.deepEqual(done.keyframes, [{ offset: 0, opacity: "1" }, { offset: 1, opacity: "0.5" }])
  } finally {
    await browser.close()
  }
})

test("motion logging places each element in page px, and a fixed one in viewport px", async () => {
  const browser = await launch()
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.setContent(`<style>body{margin:0;height:3000px} #bar{position:fixed;top:0;left:0;width:800px;height:40px;transition:opacity 200ms}
      .card{position:absolute;left:100px;width:200px;height:50px;transition:opacity 200ms} .off{opacity:0}</style>
      <div id="bar"></div><div class="card" style="top:1200px"></div><div class="card" style="top:1300px"></div>`)
    const motion = (arg: object) => page.evaluate(`(${MOTION_JS})(${JSON.stringify(arg)})`) as Promise<Record<string, unknown>[]>
    await motion({ op: "install" })
    await page.evaluate(() => { scrollTo(0, 1000); document.querySelectorAll("#bar, .card").forEach((el) => el.classList.add("off")) })
    await page.waitForTimeout(100)
    const entries = await motion({ op: "take" })
    const bar = entries.find((e) => e.target === "div#bar")!
    assert.deepEqual([bar.box, bar.position], [[0, 0, 800, 40], "fixed"])
    const cards = entries.find((e) => e.target === "div.card.off")!
    assert.equal(cards.count, 2)
    assert.deepEqual(cards.box, [100, 1200, 200, 150], "both cards, wherever the page was scrolled")
    assert.equal(cards.position, undefined)
  } finally {
    await browser.close()
  }
})

test("motion logging preserves a long sampled spring easing as valid, replayable CSS", async () => {
  const browser = await launch()
  try {
    const page = await browser.newPage()
    const spring = `linear(${Array.from({ length: 81 }, (_, i) => {
      const t = i / 80
      const y = i === 80 ? 1 : 1 - Math.exp(-6 * t) * Math.cos(12 * t)
      return `${y.toFixed(5)} ${(t * 100).toFixed(2)}%`
    }).join(", ")})`
    await page.setContent(`<style>
      .spring { animation: enter 2s ${spring} both }
      @keyframes enter { from { opacity: 0; transform: translateY(20px) } }
    </style><div id="spring">Spring</div><div id="replay">Replay</div>`)
    assert.ok(await page.evaluate((easing) => CSS.supports("animation-timing-function", easing), spring))
    await page.evaluate(`(${MOTION_JS})({ "op": "install" })`)
    await page.evaluate(() => document.querySelector("#spring")!.classList.add("spring"))
    await page.waitForFunction(() => document.querySelector("#spring")!.getAnimations().length === 1)
    const expected = await page.evaluate(() => document.querySelector("#spring")!.getAnimations()[0]!.effect!.getKeyframes()[0]!.easing)
    const entries = await page.evaluate(`(${MOTION_JS})({ "op": "take" })`) as { target: string; easing: string; keyframes: { easing?: string }[] }[]
    const captured = entries.find((entry) => entry.target === "div#spring")!
    assert.ok(expected!.length > 200, "the browser-normalized easing exceeds the keyframe preview limit")
    assert.equal(captured.easing, expected, "the motion profile retains the complete sampled spring")
    assert.equal(captured.keyframes[0]!.easing?.length, 200, "keyframe previews remain bounded")
    const replay = await page.evaluate((easing) => {
      const valid = CSS.supports("animation-timing-function", easing)
      const animation = document.querySelector("#replay")!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1000, easing })
      const timing = animation.effect!.getTiming().easing
      animation.cancel()
      return { valid, timing }
    }, captured.easing)
    assert.equal(replay.valid, true, "the emitted easing is syntactically valid CSS")
    assert.equal(replay.timing, captured.easing, "a downstream consumer can replay the same spring")
  } finally {
    await browser.close()
  }
})

test("motion installed before load logs entrance staggers, and names the page's animation tech", async () => {
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    await context.addInitScript(`(${MOTION_JS})({ "op": "install" })`)
    const page = await context.newPage()
    await page.route("http://snip.test/", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><style>
        :root { --ease-spring: linear(0, 0.5 20%, 1.04 45%, 0.99 70%, 1) }
        .glyph { animation: rise 600ms cubic-bezier(0.34, 1.56, 0.64, 1) both; animation-delay: calc(var(--i) * 70ms) }
        @keyframes rise { from { opacity: 0; transform: translateY(8px) } }
        .same { animation: rise 300ms ease-out both }
      </style>
      <div>${[0, 1, 2, 3, 4].map((i) => `<span class="glyph" style="--i:${i}">g</span>`).join("")}</div>
      <div>${[0, 1, 2].map(() => `<b class="same">x</b>`).join("")}</div>
      <p id="pulse">p</p><p class="word">a</p><p class="word">b</p><p class="word">c</p><p class="word">d</p>
      <i class="late">1</i><i class="late">2</i><i class="late">3</i><i class="late">4</i><u class="loose">1</u><u class="loose">2</u><u class="loose">3</u><u class="loose">4</u>
      <canvas id="gl" width="400" height="300" style="width:400px;height:300px"></canvas><canvas id="flat" width="200" height="100" style="width:200px;height:100px"></canvas>
      <script>
        window.gsap = { version: "3.12.5" }
        document.querySelector("#gl").getContext("webgl2")
        document.querySelector("#flat").getContext("2d")
        // Control only the clock sampled by the installed logger while creating real Web Animations.
        // Busy-waiting still overshoots when a loaded runner deschedules the renderer. These exact inputs test
        // inference, not scheduling: "late" has gaps of 6, 40 and 40 ms; "loose" has no even step.
        const at = (offsets, run) => {
          const ownNow = Object.getOwnPropertyDescriptor(performance, "now")
          const t0 = performance.now()
          let now = t0
          Object.defineProperty(performance, "now", { configurable: true, value: () => now })
          try { offsets.forEach((ms, i) => { now = t0 + ms; run(i) }) }
          finally {
            if (ownNow) Object.defineProperty(performance, "now", ownNow)
            else delete performance.now
          }
        }
        addEventListener("load", () => {
          const fade = (el, duration) => el.animate([{ opacity: 0, filter: "blur(2px)" }, { opacity: 1, filter: "blur(0px)" }], { duration, easing: "cubic-bezier(.22,1,.36,1)" })
          at([0, 100, 200], () => document.querySelector("#pulse").animate([{ scale: 1 }, { scale: 1.1 }], { duration: 90 }))
          at([0, 40, 80, 120], (i) => fade(document.querySelectorAll(".word")[i], 403))
          at([0, 6, 46, 86], (i) => fade(document.querySelectorAll(".late")[i], 500))
          at([0, 40, 250, 600], (i) => fade(document.querySelectorAll(".loose")[i], 600))
        })
      </script>` }))
    await page.goto("http://snip.test/")
    await page.waitForTimeout(400)
    const motion = (arg: object) => page.evaluate(`(${MOTION_JS})(${JSON.stringify(arg)})`) as Promise<Record<string, any>[]>
    await motion({ op: "install" }) // the capture calls it again after load: a no-op
    const entries = await motion({ op: "take" })

    const glyphs = entries.find((e) => e.property === "rise" && e.target.includes("glyph"))!
    assert.equal(glyphs.count, 5)
    assert.deepEqual(glyphs.stagger, { stepMs: 70, spanMs: 280, evenGaps: 4, gaps: 4, gapRangeMs: [70, 70], from: "delays" }, "a delay-driven stagger is one entry with its step")
    assert.equal(glyphs.delayMs, 0, "the first element's delay")
    assert.equal(glyphs.easing, "cubic-bezier(0.34, 1.56, 0.64, 1)", "a CSS animation's easing is its animation-timing-function, not the effect's linear")
    const words = entries.find((e) => e.target === "body > p.word" || e.target === "p.word")!
    assert.equal(words.count, 4)
    // Start times are logged in whole ms, so each gap can read 1 ms either way.
    const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 1, `${actual} is not about ${expected}`)
    const stagger = (s: Record<string, any>, step: number, span: number, even: number, low: number) => {
      assert.deepEqual([s.evenGaps, s.gaps, s.from], [even, 3, "start times"])
      near(s.stepMs, step)
      near(s.spanMs, span)
      near(s.gapRangeMs[0], low)
    }
    stagger(words.stagger, 40, 120, 3, 40) // elements started in turn are a stagger too
    assert.equal(words.durationMs, 403)
    const pulse = entries.find((e) => e.target === "p#pulse")!
    assert.equal(pulse.count, 3)
    assert.equal(pulse.stagger, undefined, "one element animated again and again is not a stagger")
    const late = entries.find((e) => e.target.endsWith("i.late"))!
    stagger(late.stagger, 40, 86, 2, 6) // a late first timer still reads as a stagger, and says one gap didn't fit
    assert.equal(entries.find((e) => e.target.endsWith("u.loose"))!.stagger, undefined, "starts with no even step are not a stagger")
    const same = entries.find((e) => e.target.includes("same"))!
    assert.equal(same.count, 3)
    assert.equal(same.stagger, undefined, "effects that start together are not a stagger")

    const tech = await page.evaluate(`(${MOTION_JS})({ "op": "tech" })`) as Record<string, any>
    assert.ok(tech.libraries.includes("GSAP 3.12.5"))
    assert.deepEqual(tech.canvases.map((c: { context: string; width: number }) => [c.context, c.width]), [["webgl2", 400], ["2d", 200]])
    assert.equal(tech.scrollDriven, false, "the animation shorthand's default animation-timeline drives nothing")
    await page.addStyleTag({ content: ".reveal { animation: rise linear both; animation-timeline: view() }" })
    assert.equal((await page.evaluate(`(${MOTION_JS})({ "op": "tech" })`) as Record<string, any>).scrollDriven, true)
  } finally {
    await browser.close()
  }
})

test("live clips are recorded only for sections that move, cropped to the section, with fixed bars put back", async () => {
  const { recordLiveSections } = await import("../src/capture")
  const { createSheetRenderer } = await import("../src/sheet")
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.setContent(`<style>
      body { margin: 0 } section { height: 500px }
      #bar { position: fixed; top: 0; left: 0; right: 0; height: 40px; background: navy }
      #spin { width: 80px; height: 80px; background: tomato; animation: move 1s linear infinite } @keyframes move { to { transform: translateX(600px) } }
    </style><div id="bar"></div><section>still hero</section><section><div id="spin"></div></section><section>still</section>`)
    const cuts = [0, 500, 1000].map((y, i) => ({ kind: "section" as const, label: `s${i}`, y, height: 500 }))
    const sharp = (await import("sharp")).default
    const blank = await sharp({ create: { width: 800, height: 1500, channels: 3, background: "white" } }).jpeg().toBuffer()
    const inView = { shot: blank, patches: [] as { y: number; height: number; image: Buffer }[] }
    const clips = await recordLiveSections(page, cuts, { kind: "record", renderer: owner, seen: new Map() }, inView, undefined, undefined, { resizeRepair: policy.guardRequired })
    // The clip's first frame is the last patch of its band, so the screenshot shows the frame the clip starts on.
    const last = inView.patches.at(-1)!
    assert.ok(clips[1] && clips[1].kind === "new", "the moving section is recorded")
    assert.deepEqual([last.y, last.height, last.image === clips[1].still], [500, 500, true], "the clip's first frame is patched into the shot, over any in-view patch")
    const size = await sharp(last.image).metadata()
    assert.deepEqual([size.width, size.height], [800, 500])
    assert.equal(clips[0], null, "a still section is not recorded")
    assert.equal(clips[2], null)
    const clip = clips[1]
    assert.equal(clip.recording.ext, "webm")
    assert.deepEqual([clip.recording.width, clip.height], [800, 500])
    assert.ok(clip.recording.bytes.length > 1000)
    assert.ok(clip.durationMs >= 1000 && clip.durationMs <= 3100, `duration ${clip.durationMs}`)
    assert.deepEqual(await page.evaluate(() => [getComputedStyle(document.getElementById("bar")!).visibility, scrollY]), ["visible", 0], "bars restored and back at the top")
    assert.deepEqual(await recordLiveSections(page, cuts, { kind: "patch" }), [null, null, null], "no work when neither clips nor patches are requested")

    // A transparent header over a moving hero background: one clip for both, so their edges stay in step.
    await page.setContent(`<style>
      body { margin: 0 } header { height: 100px } .hero { height: 400px } .rest { height: 900px }
      .bg { position: absolute; top: 0; left: 0; width: 100%; height: 500px; background: linear-gradient(90deg, red, blue); animation: slide 1s linear infinite alternate }
      @keyframes slide { to { opacity: 0.3 } }
    </style><div class="bg"></div><header>nav</header><div class="hero">hero</div><div class="rest">still</div>`)
    const shared = await recordLiveSections(page, [
      { kind: "header", label: "h", y: 0, height: 100 }, { kind: "hero", label: "hero", y: 100, height: 400 }, { kind: "section", label: "rest", y: 500, height: 900 },
    ], { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })
    assert.ok(shared[0] && shared[0] === shared[1], "header and hero share one clip")
    assert.deepEqual([shared[0]!.y, shared[0]!.height], [0, 500])
    assert.equal(shared[2], null)
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("a section whose motion only starts a beat after it scrolls in is recorded, as long as the page keeps repainting", async () => {
  const { recordLiveSections } = await import("../src/capture")
  const { createSheetRenderer } = await import("../src/sheet")
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    // Like a product video that holds on its last frame before looping, or a demo that loads on view: nothing moves for
    // the first second after the demo scrolls in. A 4px speck keeps the compositor busy, far below the change threshold.
    await page.setContent(`<style>
      body { margin: 0 } section { height: 800px; position: relative }
      #speck { position: absolute; top: 4px; left: 4px; width: 4px; height: 4px }
      #box { position: absolute; top: 300px; left: 0; width: 120px; height: 120px; background: tomato }
      #box.go { animation: slide 1s linear infinite alternate } @keyframes slide { to { transform: translateX(600px) } }
    </style><section>hero</section><section id="demo"><div id="speck"></div><div id="box"></div></section><section>end</section>
    <script>
      let n = 0
      ;(function tick() { document.getElementById("speck").style.background = ++n % 2 ? "black" : "white"; requestAnimationFrame(tick) })()
      new IntersectionObserver((es, io) => { if (es[0].isIntersecting) { io.disconnect(); setTimeout(() => document.getElementById("box").classList.add("go"), 1000) } }).observe(document.getElementById("demo"))
    </script>`)
    const cuts = [0, 800, 1600].map((y, i) => ({ kind: "section" as const, label: `Part ${i}`, y, height: 800 }))
    const clips = await recordLiveSections(page, cuts, { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })
    assert.equal(clips[0], null)
    assert.ok(clips[1], "the demo is recorded although it was still for the first probe window")
    assert.equal(clips[2], null)
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("one-shot reveals and a focused caret don't make clips, and a section seen on an earlier page reuses its clip", async () => {
  const { recordLiveSections, liveSignature } = await import("../src/capture")
  const { createSheetRenderer } = await import("../src/sheet")
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.setContent(`<style>body { margin: 0 } section { height: 500px } .reveal { opacity: 0; transition: opacity 1.2s } .reveal.in { opacity: 1 }</style>
      <section><input id="field" style="font-size: 30px"></section>
      <section><div class="reveal" style="height: 300px; background: teal">reveals once</div></section>
      <section>still</section>
      <script>
        new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && e.target.classList.add("in"))).observe(document.querySelector(".reveal"))
        document.getElementById("field").focus()
      </script>`)
    const cuts = [0, 500, 1000].map((y, i) => ({ kind: "section" as const, label: `Block ${i}`, y, height: 500 }))
    assert.deepEqual(await recordLiveSections(page, cuts, { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired }), [null, null, null])

    const earlier = { key: "refs/r/a/p0/section-2-live.webm", height: 500, durationMs: 3000 }
    const seenCut = { ...cuts[2]!, fp: "abc" }
    const reused = await recordLiveSections(page, [cuts[0]!, cuts[1]!, seenCut], { kind: "record", renderer: owner, seen: new Map([[liveSignature(seenCut)!, earlier]]) }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })
    assert.deepEqual([reused[0], reused[1]], [null, null])
    assert.equal(reused[2]!.kind, "reused", "nothing recorded again")
    assert.deepEqual(reused[2]!.kind === "reused" ? reused[2]!.source : null, earlier)
    assert.equal(liveSignature({ kind: "section", label: "Section 4", y: 0, height: 500, fp: "abc" }), null, "generic labels are never reused")
    assert.equal(liveSignature({ kind: "section", label: "Overview", y: 0, height: 500 }), null, "nor sections without a content fingerprint")
    assert.notEqual(liveSignature({ kind: "hero", label: "Overview", y: 0, height: 500, fp: "a" }), liveSignature({ kind: "hero", label: "Overview", y: 0, height: 500, fp: "b" }), "same label and height, different content")
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("the other color scheme is captured only when the page has a theme for it, and the page is left in its own", async () => {
  const { captureOtherScheme } = await import("../src/capture")
  const browser = await launch()
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 }, colorScheme: "light" })
    await page.setContent(`<style>body { margin: 0; height: 1500px; background: #fff; color: #111 } @media (prefers-color-scheme: dark) { body { background: #111; color: #eee } }</style><h1>Themed</h1>`)
    const dark = await captureOtherScheme(page, "light")
    assert.equal(dark?.scheme, "dark")
    assert.equal(dark!.shot.height, 1500)
    assert.equal(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), false, "back in its own scheme")

    await page.setContent(`<style>body { margin: 0; background: #fff }</style><h1>One theme only</h1>`)
    assert.equal(await captureOtherScheme(page, "light"), null)
  } finally {
    await browser.close()
  }
})

test("a full-page shot doesn't send the page a resize, and paints content-visibility sections", async () => {
  const { fullPageShotForTest, HOLD_RESIZE_FOR_TEST } = await import("../src/capture")
  const sharp = (await import("sharp")).default
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } })
    await context.addInitScript(HOLD_RESIZE_FOR_TEST)
    const page = await context.newPage()
    // A real navigation, as in a capture: setContent rewrites the document in place, which drops the init script's listeners.
    const html = `<style>body { margin: 0 } .far { content-visibility: auto; contain-intrinsic-size: auto 600px; height: 600px; background: rgb(0, 160, 0) }
      .off { content-visibility: hidden; contain-intrinsic-size: 600px; height: 600px } .off div { height: 600px; background: rgb(200, 0, 0) }</style>
      <div style="height: 2400px"></div><div class="far"></div><div class="off"><div></div></div>
      <script>window.resizes = 0; addEventListener("resize", () => window.resizes++)</script>`
    await context.route("http://snip.test/", (route) => route.fulfill({ contentType: "text/html", body: html }))
    await page.goto("http://snip.test/")
    const shot = await fullPageShotForTest(page)
    assert.equal(await page.evaluate(() => (window as unknown as { resizes: number }).resizes), 0, "the site never saw the screenshot's resize")
    const { data } = await sharp(shot.buf).extract({ left: 400, top: 2700, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true })
    assert.ok(data[1]! > 120 && data[0]! < 60, `the content-visibility block is painted green, got ${[...data]}`)
    const hidden = [...(await sharp(shot.buf).extract({ left: 400, top: 3300, width: 1, height: 1 }).raw().toBuffer())]
    assert.ok(hidden[0]! > 200 && hidden[1]! > 200, `content-visibility: hidden stays unpainted, got ${hidden}`)
    assert.deepEqual(await page.evaluate(() => [document.querySelectorAll("[data-snip-cv]").length, (document.querySelector(".far") as HTMLElement).style.cssText]), [0, ""], "the override is removed afterwards")
    assert.equal(await page.evaluate(() => (window as unknown as { __snipHoldResize: boolean }).__snipHoldResize), false)
    await page.setViewportSize({ width: 700, height: 600 })
    // Waits for the event rather than a fixed delay, which a loaded runner can miss.
    await page.waitForFunction(() => (window as unknown as { resizes: number }).resizes > 0, undefined, { timeout: 5_000 }).catch(() => {})
    assert.ok(await page.evaluate(() => (window as unknown as { resizes: number }).resizes) > 0, "real resizes still reach the page")
  } finally {
    await browser.close()
  }
})

test("sections that look different scrolled into view are patched into the full-page shot, down tall sections too", async () => {
  const { recordLiveSections, patchInView, fullPageShotForTest } = await import("../src/capture")
  const { createSheetRenderer } = await import("../src/sheet")
  const sharp = (await import("sharp")).default
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    // Reveals that undo themselves out of view: a shot taken from the top shows them hidden.
    await page.setContent(`<style>body { margin: 0 } .box { height: 200px; background: rgb(0, 128, 128); opacity: 0 } .box.in { opacity: 1 }</style>
      <section style="height: 600px">top</section>
      <section style="height: 1500px; position: relative"><div class="box" style="margin-top: 50px"></div><div class="box" style="position: absolute; top: 1250px; width: 100%"></div></section>
      <section style="height: 600px">end</section>
      <script>const io = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle("in", e.isIntersecting))); document.querySelectorAll(".box").forEach((b) => io.observe(b))</script>`)
    await page.waitForTimeout(100)
    const shot = await fullPageShotForTest(page)
    const px = async (img: Buffer, x: number, y: number) => [...(await sharp(img).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())]
    assert.deepEqual((await px(shot.buf, 400, 750)).slice(0, 3), [255, 255, 255], "the shot from the top misses the reveal")

    const cuts = [{ kind: "section" as const, label: "Top", y: 0, height: 600 }, { kind: "section" as const, label: "Tall", y: 600, height: 1500 }, { kind: "section" as const, label: "End", y: 2100, height: 600 }]
    const inView = { shot: shot.buf, patches: [] as { y: number; height: number; image: Buffer }[] }
    await recordLiveSections(page, cuts, { kind: "record", renderer: owner, seen: new Map() }, inView, undefined, undefined, { resizeRepair: policy.guardRequired })
    assert.ok(inView.patches.length >= 2, `the tall section is patched in several frames, got ${inView.patches.length}`)
    assert.ok(inView.patches.every((p) => p.y >= 600 && p.y < 2100), "only the section that differs")
    const patched = await patchInView(shot.buf, inView.patches)
    const teal = (rgb: number[]) => rgb[0]! < 40 && rgb[1]! > 100 && rgb[2]! > 100
    assert.ok(teal(await px(patched, 400, 750)), "the top reveal is in")
    assert.ok(teal(await px(patched, 400, 1950)), "the reveal far down the tall section is in")
    assert.deepEqual((await px(patched, 400, 300)).slice(0, 3), (await px(shot.buf, 400, 300)).slice(0, 3), "sections that match are left alone")
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("only bars pinned to the viewport edges are hidden: fixed backgrounds and pinned section content stay", async () => {
  const { recordLiveSections } = await import("../src/capture")
  const sharp = (await import("sharp")).default
  const { createSheetRenderer } = await import("../src/sheet")
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    // The only motion on the page is a full-screen fixed background, and a header bar that blinks.
    await page.setContent(`<style>
      body { margin: 0 } section { height: 600px; position: relative }
      #bg { position: fixed; inset: 0; z-index: -1; background: linear-gradient(90deg, red, blue); animation: fade 0.8s linear infinite alternate }
      #bar { position: fixed; top: 0; left: 0; right: 0; height: 40px; background: navy; animation: blink 0.3s steps(1) infinite }
      @keyframes fade { to { opacity: 0.2 } } @keyframes blink { 50% { background: gold } }
      .col { position: sticky; top: 0; height: 400px; width: 200px; background: green }
    </style><div id="bg"></div><div id="bar"></div>
      <section>hero</section><section><div class="col"></div></section><section>end</section>`)
    const cuts = [0, 600, 1200].map((y, i) => ({ kind: "section" as const, label: `Part ${i}`, y, height: 600 }))
    // A blank shot, so every section differs and keeps its in-view frame: that frame shows what was hidden.
    const blank = await sharp({ create: { width: 800, height: 1800, channels: 3, background: "white" } }).jpeg().toBuffer()
    const inView = { shot: blank, patches: [] as { y: number; height: number; image: Buffer }[] }
    const clips = await recordLiveSections(page, cuts, { kind: "record", renderer: owner, seen: new Map() }, inView, undefined, undefined, { resizeRepair: policy.guardRequired })
    assert.ok(clips[1] && clips[2], "the fixed background is kept, so lower sections still move")
    const frame = inView.patches.find((p) => p.y === 600)!
    const px = [...(await sharp(frame.image).extract({ left: 100, top: 20, width: 1, height: 1 }).raw().toBuffer())]
    assert.ok(px[1]! > 100 && px[0]! < 80 && px[2]! < 80, `the sticky column shows where the hidden header bar would be, got ${px}`)
    await page.evaluate(() => scrollTo(0, 600))
    assert.deepEqual(await page.evaluate(() => ["#bar", "#bg", ".col"].map((s) => getComputedStyle(document.querySelector(s)!).visibility)), ["visible", "visible", "visible"], "everything is restored afterwards")
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("a fixed header and a stuck sticky sub-nav do not repeat in the stitched shot, a floating widget shows once in the first viewport, and a sticky one in its place stays", async () => {
  const { recordLiveSections, patchInView, fullPageShotAtForTest, OBSERVED_FOR_TEST, HOLD_RESIZE_FOR_TEST } = await import("../src/capture")
  const sharp = (await import("sharp")).default
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } })
    await context.addInitScript(HOLD_RESIZE_FOR_TEST)
    await context.addInitScript(OBSERVED_FOR_TEST)
    // The header is a fixed wrapper with no height; the bar overflows it, and its child sets visibility again (sites do both). Every
    // section reveals a box on scroll, so each gets an in-view frame. The sub-nav sticks to the top of the tall middle section, and it
    // transitions, as bars do. It starts the section, so it also sits at the top of the viewport when that section is shown first.
    await context.route("http://snip.test/", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Bars</title><style>
      body { margin: 0 } section { height: 600px; position: relative }
      #top { position: fixed; top: 0; left: 0; right: 0; height: 0 }
      #top nav { position: absolute; top: 0; left: 0; right: 0; height: 40px; transition: all 0.5s } #top b { display: block; height: 40px; background: rgb(255, 0, 0); visibility: visible }
      #sub { position: sticky; top: 0; height: 40px; background: rgb(0, 0, 255); transition: all 0.5s }
      #hud { position: fixed; right: 20px; bottom: 20px; width: 60px; height: 30px; background: rgb(255, 165, 0) }
      .box { position: absolute; left: 0; width: 100%; height: 100px; background: rgb(0, 128, 128); opacity: 0 } .box.in { opacity: 1 }
    </style><div id="top"><nav><b></b></nav></div><div id="hud"></div>
      <section><div class="box" style="top: 300px"></div></section>
      <section style="height: 1200px"><div id="sub"></div><div class="box" style="top: 300px"></div><div class="box" style="top: 900px"></div></section>
      <section><div class="box" style="top: 300px"></div></section>
      <script>const io = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle("in", e.isIntersecting))); document.querySelectorAll(".box").forEach((b) => io.observe(b))</script>` }))
    const page = await context.newPage()
    await page.goto("http://snip.test/")
    const shot = await fullPageShotAtForTest(page, 1)
    const cuts = [{ y: 0, height: 600 }, { y: 600, height: 1200 }, { y: 1800, height: 600 }].map((c, i) => ({ kind: "section" as const, label: `Part ${i}`, ...c }))
    const inView = { shot: shot.buf, patches: [] as { y: number; height: number; image: Buffer }[] }
    await recordLiveSections(page, cuts, { kind: "patch" }, inView)
    assert.ok(inView.patches.some((p) => p.y >= 1200), `the tall middle section is patched below its first screen, got ${inView.patches.map((p) => p.y)}`)
    const stitched = await patchInView(shot.buf, inView.patches)
    const column = async (left: number) => {
      const { data, info } = await sharp(stitched).extract({ left, top: 0, width: 1, height: shot.height }).raw().toBuffer({ resolveWithObject: true })
      return (match: (r: number, g: number, b: number) => boolean) => Array.from({ length: info.height }, (_, y) => y).filter((y) => match(data[y * info.channels]!, data[y * info.channels + 1]!, data[y * info.channels + 2]!))
    }
    const rows = await column(400)
    const red = rows((r, g, b) => r > 200 && g < 60 && b < 60)
    const blue = rows((r, g, b) => b > 200 && r < 60 && g < 60)
    // The widget is in the first viewport (rows 550-580) once: the section frame at the top shows it, the ones further down do not.
    const orange = (await column(750))((r, g, b) => r > 200 && g > 120 && g < 200 && b < 60)
    assert.ok(orange.length >= 25 && orange.every((y) => y >= 540 && y < 590), `the widget shows once, in the first viewport, got ${orange.length} rows at ${orange.at(0)}-${orange.at(-1)}`)
    assert.ok(red.length > 0 && red.every((y) => y < 40), `the header shows once, at the top, got rows ${red.at(0)}-${red.at(-1)} (${red.length} px)`)
    assert.ok(blue.length > 0 && blue.every((y) => y >= 600 && y < 640), `the sub-nav shows once, at the top of its section, got rows ${blue.at(0)}-${blue.at(-1)} (${blue.length} px)`)
    assert.equal(await page.evaluate(() => document.querySelectorAll("[data-snip-live-hidden]").length), 0, "everything is restored afterwards")
    assert.equal(await page.evaluate(() => (document.querySelector("#top nav") as HTMLElement).style.cssText + (document.querySelector("#sub") as HTMLElement).style.cssText), "", "no style is left behind")
  } finally {
    await browser.close()
  }
})

test("a floating widget stays in the first viewport when a header section is followed by a hero that starts below it", async () => {
  const { recordLiveSections, patchInView, fullPageShotAtForTest, OBSERVED_FOR_TEST, HOLD_RESIZE_FOR_TEST } = await import("../src/capture")
  const sharp = (await import("sharp")).default
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } })
    await context.addInitScript(HOLD_RESIZE_FOR_TEST)
    await context.addInitScript(OBSERVED_FOR_TEST)
    // The hero starts at y 60 and reveals a box below the first viewport, so its frame is scrolled to 60 with the bars hidden and
    // pasted over rows 60-660, which hold the widget (rows 550-580). The widget is put back from the shot, where it is.
    await context.route("http://snip.test/", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Widget</title><style>
      body { margin: 0 } section { height: 600px; position: relative } header { height: 60px; background: rgb(240, 240, 240) }
      #hud { position: fixed; right: 20px; bottom: 20px; width: 60px; height: 30px; background: rgb(255, 165, 0) }
      .box { position: absolute; left: 0; width: 100%; height: 100px; background: rgb(0, 128, 128); opacity: 0 } .box.in { opacity: 1 }
    </style><div id="hud"></div><header>Logo</header>
      <section><div class="box" style="top: 550px"></div></section>
      <section><div class="box" style="top: 300px"></div></section>
      <script>const io = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle("in", e.isIntersecting))); document.querySelectorAll(".box").forEach((b) => io.observe(b))</script>` }))
    const page = await context.newPage()
    await page.goto("http://snip.test/")
    const shot = await fullPageShotAtForTest(page, 1)
    const cuts = [{ y: 0, height: 60 }, { y: 60, height: 600 }, { y: 660, height: 600 }].map((c, i) => ({ kind: "section" as const, label: `Part ${i}`, ...c }))
    const inView = { shot: shot.buf, patches: [] as { y: number; height: number; image: Buffer; x?: number; width?: number }[] }
    await recordLiveSections(page, cuts, { kind: "patch" }, inView)
    assert.ok(inView.patches.some((p) => p.y === 60), `the hero is patched, got ${inView.patches.map((p) => p.y)}`)
    const { data, info } = await sharp(await patchInView(shot.buf, inView.patches)).extract({ left: 750, top: 0, width: 1, height: shot.height }).raw().toBuffer({ resolveWithObject: true })
    const orange = Array.from({ length: info.height }, (_, y) => y).filter((y) => data[y * info.channels]! > 200 && data[y * info.channels + 1]! > 120 && data[y * info.channels + 1]! < 200 && data[y * info.channels + 2]! < 60)
    assert.ok(orange.length >= 25 && orange.every((y) => y >= 540 && y < 590), `the widget shows once, where the shot has it, got ${orange.length} rows at ${orange.at(0)}-${orange.at(-1)}`)
  } finally {
    await browser.close()
  }
})

// A page whose reveals undo themselves out of view, so a full-page shot taken from the top shows them hidden.
// The teal box sits at document y 1000-1300, below the first viewport on desktop and mobile alike.
const REVEAL_PAGE = (title: string, link = "") => `<!doctype html><title>${title}</title><meta name="viewport" content="width=device-width">
  <style>body { margin: 0; font: 16px sans-serif } section { display: block; position: relative } .box { height: 300px; background: rgb(0, 128, 128); opacity: 0 } .box.in { opacity: 1 }</style>
  <nav>${link}</nav>
  <section style="height: 900px"><h1>${title}</h1></section>
  <section style="height: 700px"><h2>Reveals</h2><div class="box" style="position: absolute; top: 100px; width: 100%"></div></section>
  <section style="height: 900px"><h2>Still end</h2></section>
  <script>const io = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle("in", e.isIntersecting))); document.querySelectorAll(".box").forEach((b) => io.observe(b))</script>`
const teal = (rgb: number[]) => rgb[0]! < 60 && rgb[1]! > 90 && rgb[2]! > 90

test("without clips, in-view patches come from one still per section, on desktop and on a mobile viewport at its own DPR", async () => {
  const { recordLiveSections, patchInView, fullPageShotAtForTest, OBSERVED_FOR_TEST, HOLD_RESIZE_FOR_TEST } = await import("../src/capture")
  const sharp = (await import("sharp")).default
  const px = async (img: Buffer, x: number, y: number) => [...(await sharp(img).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())]
  const { browser, policy } = await launchTestBrowser()
  try {
    for (const { name, options, dpr } of [
      { name: "desktop", options: { viewport: { width: 800, height: 600 } }, dpr: 1 },
      { name: "mobile", options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true }, dpr: 1.5 },
    ]) {
      const context = await browser.newContext(options)
      await context.addInitScript(HOLD_RESIZE_FOR_TEST)
      await context.addInitScript(OBSERVED_FOR_TEST)
      await context.route("http://snip.test/", (route) => route.fulfill({ contentType: "text/html", body: REVEAL_PAGE("Patch only") }))
      const page = await context.newPage()
      await page.goto("http://snip.test/")
      const shot = await fullPageShotAtForTest(page, dpr)
      assert.equal(shot.width, Math.round((options.viewport.width) * dpr))
      assert.ok(!teal(await px(shot.buf, 100, 1150 * dpr)), `${name}: the shot from the top misses the reveal`)

      const cuts = [{ y: 0, height: 900 }, { y: 900, height: 700 }, { y: 1600, height: 900 }].map((c, i) => ({ kind: "section" as const, label: `Part ${i}`, ...c }))
      const inView = { shot: shot.buf, patches: [] as { y: number; height: number; image: Buffer }[], dpr }
      // "patch": no clips recorded, but the patches are still collected.
      assert.deepEqual(await recordLiveSections(page, cuts, { kind: "patch" }, inView, undefined, undefined, { resizeRepair: name === "desktop" && policy.guardRequired }), [null, null, null])
      assert.ok(inView.patches.length >= 1 && inView.patches.every((p) => p.y >= 900 && p.y < 1600), `${name}: only the revealing section, got ${inView.patches.map((p) => p.y)}`)
      const patched = await patchInView(shot.buf, inView.patches, dpr)
      assert.deepEqual(imageSizeOf(await sharp(patched).metadata()), [shot.width, shot.height], `${name}: same size`)
      assert.ok(teal(await px(patched, 100, 1150 * dpr)), `${name}: the reveal is in, got ${await px(patched, 100, 1150 * dpr)}`)
      assert.ok(!teal(await px(patched, 100, 950 * dpr)) && !teal(await px(patched, 100, 1350 * dpr)), `${name}: the patch lines up with the box in image px`)
      assert.equal(await page.evaluate(() => scrollY), 0, "left at the top")
      await context.close()
    }
  } finally {
    await browser.close()
  }
})

const imageSizeOf = (m: { width?: number; height?: number }) => [m.width, m.height]

test("a section that ends at the bottom of a fractional-DPR viewport is patched, not skipped for a band one pixel past the image", async () => {
  const { recordLiveSections, patchInView, fullPageShotAtForTest, OBSERVED_FOR_TEST, HOLD_RESIZE_FOR_TEST } = await import("../src/capture")
  const sharp = (await import("sharp")).default
  const browser = await launch()
  try {
    // example.com on a phone: 898px tall in an 844px viewport, so the last section (y 589, 309 tall) scrolls to viewport
    // top 535. At 1.5 image px per CSS px, rounding that top and that height separately (803 + 464) ends at row 1267 of
    // a 1266 row frame. The section's reveal sits below the first screen, so the shot from the top shows it hidden.
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true })
    await context.addInitScript(HOLD_RESIZE_FOR_TEST)
    await context.addInitScript(OBSERVED_FOR_TEST)
    await context.route("http://snip.test/", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><meta name="viewport" content="width=device-width">
      <style>body { margin: 0 } section { display: block; position: relative } .box { position: absolute; top: 260px; width: 100%; height: 40px; background: rgb(0, 128, 128); opacity: 0 } .box.in { opacity: 1 }</style>
      <section style="height: 345px">one</section><section style="height: 244px">two</section><section style="height: 309px"><div class="box"></div></section>
      <script>const io = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle("in", e.isIntersecting))); io.observe(document.querySelector(".box"))</script>` }))
    const page = await context.newPage()
    await page.goto("http://snip.test/")
    const shot = await fullPageShotAtForTest(page, 1.5)
    const cuts = [{ y: 0, height: 345 }, { y: 345, height: 244 }, { y: 589, height: 309 }].map((c, i) => ({ kind: "section" as const, label: `Part ${i}`, ...c }))
    const inView = { shot: shot.buf, patches: [] as { y: number; height: number; image: Buffer }[], dpr: 1.5 }
    await recordLiveSections(page, cuts, { kind: "patch" }, inView)
    assert.deepEqual(inView.patches.map((p) => [p.y, p.height]), [[589, 309]], "the last section's reveal is patched in")
    const patched = await patchInView(shot.buf, inView.patches, 1.5)
    const [r, g, b] = [...(await sharp(patched).extract({ left: 100, top: Math.round(870 * 1.5), width: 1, height: 1 }).raw().toBuffer())]
    assert.ok(r! < 60 && g! > 90 && b! > 90, `the reveal is in the shot, got ${[r, g, b]}`)
    await context.close()
  } finally {
    await browser.close()
  }
})

test("likelyInView reads the page under tsx instead of falling back to every section", async () => {
  // tsx wraps a named function in a __name() call that does not exist in the page. A helper declared inside the evaluated
  // callback then throws, the catch marks every section as likely, and the patch-only pass visits them all.
  const { likelyInViewForTest, OBSERVED_FOR_TEST } = await import("../src/capture")
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } })
    await context.addInitScript(OBSERVED_FOR_TEST)
    await context.route("http://snip.test/", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Likely</title><style>
      body { margin: 0 } section { display: block; position: relative; height: 600px } .box { position: absolute; top: 200px; width: 100%; height: 100px; background: teal }
      @keyframes grow { to { transform: scaleX(2) } } .scrolled { animation: grow 1s linear both; animation-timeline: scroll() }
    </style>
      <section>nothing moves</section>
      <section><div class="box" id="watched"></div></section>
      <section><div class="box scrolled"></div></section>
      <section><div class="box" style="opacity: 0.05"></div></section>
      <section>still end</section>
      <script>new IntersectionObserver(() => {}).observe(document.getElementById("watched"))</script>` }))
    const page = await context.newPage()
    await page.goto("http://snip.test/")
    const cuts = [0, 600, 1200, 1800, 2400].map((y, i) => ({ kind: "section" as const, label: `Part ${i}`, y, height: 600 }))
    assert.deepEqual(await likelyInViewForTest(page, cuts), [false, true, true, true, false], "observed, scroll-driven and faded sections only")
  } finally {
    await browser.close()
  }
})

test("a crawl page past the clip limit and the mobile shot still get in-view patches", { timeout: 180_000 }, async () => {
  const http = await import("node:http")
  const sharp = (await import("sharp")).default
  const { captureJob } = await import("../src/capture")
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" })
    res.end(req.url === "/b" ? REVEAL_PAGE("Page B") : REVEAL_PAGE("Page A", `<a href="/b">Page B</a>`))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  const browser = await launch()
  try {
    const uploads = new Map<string, Buffer>()
    const pages: { url: string; desktopKey: string; mobileKey: string | null }[] = []
    const api = {
      control: async () => null,
      progress: async () => {},
      upload: async (key: string, body: Buffer | string) => { uploads.set(key, Buffer.from(body)); return key },
      addPage: async (_id: string, page: { url: string; desktopKey: string; mobileKey: string | null }) => { pages.push(page) },
      complete: async () => {},
    }
    await captureJob(browser, api as never, {
      id: "inview", url, mode: "crawl", maxPages: 2, attempt: "a".repeat(32), resume: null, options: null,
      recordingFormats: ["gif", "webm"], features: ["sections", "live"],
    }, undefined, undefined, { liveCrawlPages: 1 })
    assert.equal(pages.length, 2)
    const px = async (key: string, x: number, y: number) => [...(await sharp(uploads.get(key)!).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())]
    for (const page of pages) {
      assert.ok(teal(await px(page.desktopKey, 100, 1150)), `${page.url}: the desktop shot shows the reveal`)
      assert.ok(teal(await px(page.mobileKey!, 100, Math.round(1150 * 1.5))), `${page.url}: the mobile shot shows the reveal`)
    }
  } finally {
    await browser.close()
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  }
})

test("a moving section taller than the viewport is recorded whole, unless growing the viewport moves the layout", { timeout: 120_000 }, async () => {
  const { recordLiveSections } = await import("../src/capture")
  const { createSheetRenderer } = await import("../src/sheet")
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    for (const [name, css, height, want] of [["fixed height", "height: 800px", 800, 800], ["viewport-sized", "height: 130vh", 780, 600]] as const) {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
      await page.setContent(`<style>
        body { margin: 0 } section { ${css} } .rest { height: 1200px }
        #spin { width: 80px; height: 80px; background: tomato; animation: move 1s linear infinite } @keyframes move { to { transform: translateX(600px) } }
      </style><section><div id="spin"></div></section><div class="rest"></div>`)
      const clips = await recordLiveSections(page, [{ kind: "hero" as const, label: "hero", y: 0, height }], { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired })
      assert.deepEqual([clips[0]?.height, clips[0]?.kind === "new" ? clips[0].recording.height : null], [want, want], name)
      assert.deepEqual(page.viewportSize(), { width: 800, height: 600 }, `${name}: the viewport is put back`)
      await page.close()
    }
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("a tall section is recorded whole only if growing the viewport leaves the page where it was cut", { timeout: 240_000 }, async (t) => {
  const { recordLiveSections } = await import("../src/capture")
  const { createSheetRenderer } = await import("../src/sheet")
  const sharp = (await import("sharp")).default
  const { browser, policy } = await launchTestBrowser()
  const owner = createSheetRenderer(browser)
  // The viewport is 600 tall and grows to 800 for the 800px section "b", cut at y=600 of a 1800px page. Every case
  // keeps the page 1800px tall at both heights, so only where the sections sit tells whether the layout moved.
  const sec = (cls: string, height: string) => `<section class="${cls}" style="height: ${height}"></section>`
  const b = `<section class="b" style="height: 800px"><div id="spin"></div></section>`
  const grow = (px: number) => `${px / 200} * (100vh - 600px)` // px taller at 800, no change at 600
  const cases: [string, string, number][] = [
    ["sections sized 100vh and calc(1400px - 100vh)", `${sec("a", "100vh")}<section class="b" style="height: calc(1400px - 100vh)"><div id="spin"></div></section>${sec("c", "400px")}`, 600],
    ["a section above grows by 3px", `${sec("a", `calc(600px + ${grow(3)})`)}${b}${sec("c", `calc(400px - ${grow(3)})`)}`, 600],
    ["the section itself grows by 100px", `${sec("a", "600px")}<section class="b" style="height: calc(800px + ${grow(100)})"><div id="spin"></div></section>${sec("c", `calc(400px - ${grow(100)})`)}`, 600],
    ["a section above grows by 1px (rounding)", `${sec("a", `calc(600px + ${grow(1)})`)}${b}${sec("c", `calc(400px - ${grow(1)})`)}`, 800],
    ["sections above trade 100px, so the section stays put", `${sec("a", `calc(300px + ${grow(100)})`)}${sec("a", `calc(300px - ${grow(100)})`)}${b}${sec("c", "400px")}`, 800],
    ["fixed and sticky bars follow the viewport", `<div style="position: fixed; inset: 0; pointer-events: none"></div><div style="position: fixed; bottom: 0; left: 0; right: 0; height: 60px; background: gray"></div>
      <header style="position: sticky; top: 0; height: 50px; background: gray"></header>${sec("a", "550px")}${b}${sec("c", "360px")}<footer style="position: sticky; bottom: 0; height: 40px; background: gray"></footer>`, 800],
  ]
  const pixel = async (jpeg: Buffer, x: number, y: number) => {
    const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true })
    const at = (y * info.width + x) * info.channels
    return [data[at]!, data[at + 1]!, data[at + 2]!]
  }
  try {
    for (const [name, html, want] of cases) await t.test(name, async () => {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
      await page.setContent(`<style>
        body { margin: 0 } .a { background: #ff2020 } .b { background: #2040ff } .c { background: #20c040 }
        #spin { width: 80px; height: 80px; background: tomato; animation: move 1s linear infinite } @keyframes move { to { transform: translateX(600px) } }
      </style>${html}`)
      const height = () => page.evaluate(() => document.documentElement.scrollHeight)
      await page.setViewportSize({ width: 800, height: 800 })
      assert.equal(await height(), 1800, `${name}: the page is as tall grown as not`)
      await page.setViewportSize({ width: 800, height: 600 })
      assert.equal(await height(), 1800)

      const blank = await sharp({ create: { width: 800, height: 1800, channels: 3, background: "white" } }).jpeg().toBuffer()
      const inView = { shot: blank, patches: [] as { y: number; height: number; image: Buffer }[] }
      const clips = await recordLiveSections(page, [{ kind: "section" as const, label: "b", y: 600, height: 800 }], { kind: "record", renderer: owner, seen: new Map() }, inView, undefined, undefined, { resizeRepair: policy.guardRequired })
      assert.deepEqual([clips[0]?.height, clips[0]?.kind === "new" ? clips[0].recording.height : null], [want, want], name)
      assert.deepEqual(page.viewportSize(), { width: 800, height: 600 }, `${name}: the viewport is put back`)
      // The clip's first frame is pasted into the screenshot at the section's place: it must show the section, not the one above it.
      const last = inView.patches.at(-1)!
      assert.deepEqual([last.y, last.height], [600, want], name)
      const [red, , blue] = await pixel(last.image, 400, 100)
      assert.ok(blue! > 200 && red! < 100, `${name}: the first frame shows section b (r ${red}, b ${blue})`)
      await page.close()
    })
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("patchInView crops overhanging patches in CSS space instead of squashing", async () => {
  const sharp = (await import("sharp")).default
  const { patchInView } = await import("../src/capture")
  const shot = await sharp({ create: { width: 1440, height: 1000, channels: 3, background: { r: 255, g: 255, b: 255 } } }).jpeg({ quality: 95 }).toBuffer()
  // Top half red, bottom half blue (total 300px tall at y=800 -> overhangs by 100px past shot height 1000).
  const patch = await sharp({
    create: { width: 1440, height: 300, channels: 3, background: { r: 255, g: 0, b: 0 } },
  }).composite([{ input: await sharp({ create: { width: 1440, height: 150, channels: 3, background: { r: 0, g: 0, b: 255 } } }).png().toBuffer(), left: 0, top: 150 }]).jpeg({ quality: 95 }).toBuffer()
  const out = await patchInView(shot, [{ y: 800, height: 300, image: patch }], 1)
  const px = async (y: number) => [...(await sharp(out).extract({ left: 100, top: y, width: 1, height: 1 }).raw().toBuffer())]
  // If squashed into 200px, row 920 would already be blue; cropped properly, 800..949 stays red and 950..999 is blue.
  const [r1, , b1] = await px(920)
  const [r2, , b2] = await px(975)
  assert.ok(r1! > 200 && b1! < 50, `expected red at y=920, got ${[r1, b1]}`)
  assert.ok(b2! > 200 && r2! < 50, `expected blue at y=975, got ${[r2, b2]}`)
})

test("desktop tall animated section with landmarks records whole twice across grow/restore and survives DPR 1.5", { timeout: 180_000 }, async () => {
  const { recordLiveSections } = await import("../src/capture")
  const { createGeometryDiagnostics } = await import("../src/frame-geometry")
  const { createSheetRenderer } = await import("../src/sheet")
  const sharp = (await import("sharp")).default
  const { browser, policy } = await (await import("./browser-launcher")).launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    for (const dpr of [1, 1.5] as const) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr })
      const page = await context.newPage()
      await page.setContent(`<style>
        body { margin: 0 }
        .top-band { height: 1200px; position: relative; background: linear-gradient(#20c040 0 120px, #2040ff 120px 1080px, #ff2020 1080px 1200px) }
        .spacer { height: 400px; background: #eee }
        .bot-band { height: 700px; position: relative; background: #9020e0 }
        .dot { position: absolute; left: 40px; top: 520px; width: 100px; height: 100px; background: #ffd000; animation: mv 1s linear infinite }
        @keyframes mv { to { transform: translateX(900px) } }
      </style>
      <section class="top-band"><div class="dot"></div></section>
      <div class="spacer"></div>
      <section class="bot-band"><div class="dot" style="top: 300px"></div></section>`)
      const diag = createGeometryDiagnostics()
      const blank = await sharp({ create: { width: Math.round(1440 * dpr), height: Math.round(2300 * dpr), channels: 3, background: "white" } }).jpeg().toBuffer()
      const inView = { shot: blank, patches: [] as { y: number; height: number; image: Buffer }[], dpr }
      const cuts = [
        { kind: "hero" as const, label: "top", y: 0, height: 1200 },
        { kind: "section" as const, label: "bottom", y: 1600, height: 700 },
      ]
      for (let run = 0; run < 2; run++) {
        const clips = await recordLiveSections(page, cuts, { kind: "record", renderer: owner, seen: new Map() }, inView, undefined, undefined, { resizeRepair: policy.guardRequired, diagnostics: diag })
        assert.ok(clips[0]?.kind === "new" && clips[1]?.kind === "new", `dpr=${dpr} run=${run} recorded new clips`)
        assert.deepEqual([clips[0].height, clips[0].recording.width, clips[0].recording.height], [1200, 1440, 1200], `dpr=${dpr} run=${run} top`)
        assert.deepEqual([clips[1].height, clips[1].recording.width, clips[1].recording.height], [700, 1440, 700], `dpr=${dpr} run=${run} bottom`)
        assert.deepEqual(page.viewportSize(), { width: 1440, height: 900 })
        // Decode the actual uploaded clip first frame and verify top/middle/bottom landmark colors.
        const player = await owner.open()
        const samples = await player.evaluate(`(async (data) => {
          const video = document.createElement("video")
          video.muted = true
          video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "video/webm" }))
          await new Promise((r) => { video.onloadeddata = r })
          const presented = new Promise((r) => { video.requestVideoFrameCallback(r); setTimeout(r, 500) })
          await new Promise((r) => { video.onseeked = r; video.currentTime = 0.01 })
          await presented
          const c = Object.assign(document.createElement("canvas"), { width: video.videoWidth, height: video.videoHeight })
          const g = c.getContext("2d")
          g.drawImage(video, 0, 0)
          return { w: video.videoWidth, h: video.videoHeight, top: [...g.getImageData(1200, 60, 1, 1).data.slice(0, 3)], mid: [...g.getImageData(1200, 600, 1, 1).data.slice(0, 3)], bot: [...g.getImageData(1200, 1140, 1, 1).data.slice(0, 3)] }
        })(${JSON.stringify(clips[0].recording.bytes.toString("base64"))})`) as { w: number; h: number; top: number[]; mid: number[]; bot: number[] }
        assert.deepEqual([samples.w, samples.h], [1440, 1200])
        assert.ok(samples.top[1]! > 150 && samples.top[0]! < 100, `top green landmark: ${samples.top}`)
        assert.ok(samples.mid[2]! > 180 && samples.mid[0]! < 100, `mid blue landmark: ${samples.mid}`)
        assert.ok(samples.bot[0]! > 180 && samples.bot[2]! < 100, `bot red landmark: ${samples.bot}`)
      }
      assert.equal(diag.invalidFrames, 0, `dpr=${dpr} unexpected invalid frames: ${JSON.stringify(diag)}`)
      assert.equal(diag.visibleSizeAttempts, 0, `dpr=${dpr} unexpected visibleSizeAttempts: ${JSON.stringify(diag)}`)
      assert.equal(diag.contentSizeFallbacks, 0, `dpr=${dpr} unexpected contentSizeFallbacks: ${JSON.stringify(diag)}`)
      assert.equal(diag.restoreFailures, 0, `dpr=${dpr} unexpected restoreFailures: ${JSON.stringify(diag)}`)
      assert.equal(diag.windowFallbacks, 0, `dpr=${dpr} unexpected windowFallbacks: ${JSON.stringify(diag)}`)
      if (policy.guardRequired) assert.ok(diag.contentSizeAttempts >= 6, `dpr=${dpr} expected initial + grow/restore contentSizeAttempts: ${JSON.stringify(diag)}`)
      await context.close()
    }
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("recordLiveSections rejects short injected screencast frames, retries once, and falls back without short crops", { timeout: 90_000 }, async () => {
  const { recordLiveSections } = await import("../src/capture")
  const { createGeometryDiagnostics } = await import("../src/frame-geometry")
  const { createSheetRenderer } = await import("../src/sheet")
  const sharp = (await import("sharp")).default
  const { browser } = await (await import("./browser-launcher")).launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`<style>body{margin:0}.s{height:1200px;background:#2040ff}#d{width:100px;height:100px;background:tomato;animation:m 1s linear infinite}@keyframes m{to{transform:translateX(800px)}}</style><section class="s"><div id="d"></div></section>`)
    const shortJpeg = (await sharp({ create: { width: 1440, height: 1113, channels: 3, background: { r: 32, g: 64, b: 255 } } }).jpeg().toBuffer()).toString("base64")
    const shortProbe = (await sharp({ create: { width: 1440, height: 813, channels: 3, background: { r: 32, g: 64, b: 255 } } }).jpeg().toBuffer()).toString("base64")
    const origNewCdp = page.context().newCDPSession.bind(page.context())
    let acks = 0
    let stops = 0
    ;(page.context() as unknown as { newCDPSession: typeof origNewCdp }).newCDPSession = async (p) => {
      const real = await origNewCdp(p)
      const listeners = new Set<(ev: unknown) => void>()
      let iv: ReturnType<typeof setInterval> | undefined
      let maxH = 900
      return {
        on: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.add(fn); else real.on(ev as never, fn as never) },
        off: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.delete(fn); else real.off(ev as never, fn as never) },
        send: async (method: string, params?: { maxHeight?: number }) => {
          if (method === "Page.screencastFrameAck") { acks++; return {} }
          if (method === "Page.startScreencast") {
            maxH = params?.maxHeight ?? 900
            const data = maxH === 1200 ? shortJpeg : shortProbe
            iv = setInterval(() => {
              for (const fn of listeners) fn({ data, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 1 })
            }, 30)
            return {}
          }
          if (method === "Page.stopScreencast") { stops++; clearInterval(iv); return {} }
          return real.send(method as never, params as never)
        },
        detach: async () => { clearInterval(iv); return real.detach() },
      } as unknown as typeof real
    }
    const diag = createGeometryDiagnostics()
    const clips = await recordLiveSections(page, [{ kind: "hero" as const, label: "s", y: 0, height: 1200 }], { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, undefined, { resizeRepair: true, diagnostics: diag })
    assert.ok(diag.invalidFrames > 0, "short frames counted as invalid")
    assert.ok(diag.windowFallbacks > 0, "persistent mismatch triggered whole-window fallback")
    assert.ok(diag.fallbackFrames > 0, "fallback captured valid viewport screenshots")
    assert.ok(acks > 0 && stops > 0, "every frame ACKed and cast stopped cleanly")
    assert.deepEqual([clips[0]?.height, clips[0]?.kind === "new" ? clips[0].recording.height : null], [1200, 1200], "fallback clip kept full 1200px height")
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("recordLiveSections propagates restore-failed even when a grown section exits via continue", { timeout: 60_000 }, async () => {
  const { recordLiveSections, GeometryError } = await import("../src/capture")
  const { createGeometryDiagnostics } = await import("../src/frame-geometry")
  const { createSheetRenderer } = await import("../src/sheet")
  const sharp = (await import("sharp")).default
  const { browser, policy } = await (await import("./browser-launcher")).launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`<style>body{margin:0}.s{height:1200px;background:#2040ff}</style><section class="s"></section>`)
    const probeA = (await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 32, g: 64, b: 255 } } }).jpeg().toBuffer()).toString("base64")
    const probeB = (await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 255, g: 80, b: 32 } } }).jpeg().toBuffer()).toString("base64")
    const origNewCdp = page.context().newCDPSession.bind(page.context())
    ;(page.context() as unknown as { newCDPSession: typeof origNewCdp }).newCDPSession = async (p) => {
      const real = await origNewCdp(p)
      const listeners = new Set<(ev: unknown) => void>()
      let timers: ReturnType<typeof setTimeout>[] = []
      return {
        on: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.add(fn); else real.on(ev as never, fn as never) },
        off: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.delete(fn); else real.off(ev as never, fn as never) },
        send: async (method: string, params?: { maxHeight?: number }) => {
          if (method === "Page.screencastFrameAck") return {}
          if (method === "Page.startScreencast") {
            if (params?.maxHeight === 900) {
              // Emit two differing probe frames so the section is marked moving.
              timers.push(setTimeout(() => { for (const fn of listeners) fn({ data: probeA, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 1 }) }, 20))
              timers.push(setTimeout(() => { for (const fn of listeners) fn({ data: probeB, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 2 }) }, 80))
            }
            // During the grown live window (maxHeight 1200), emit 0 frames so the loop exits via `continue`.
            return {}
          }
          if (method === "Page.stopScreencast") { timers.forEach(clearTimeout); timers = []; return {} }
          return real.send(method as never, params as never)
        },
        detach: async () => { timers.forEach(clearTimeout); timers = []; return real.detach() },
      } as unknown as typeof real
    }
    const origSetViewportSize = page.setViewportSize.bind(page)
    let grew = false
    page.setViewportSize = async (size) => {
      if (size.height === 1200) {
        grew = true
        return origSetViewportSize(size)
      }
      if (grew && size.height === 900) {
        throw new Error("simulated restore failure")
      }
      return origSetViewportSize(size)
    }
    const diag = createGeometryDiagnostics()
    await assert.rejects(
      recordLiveSections(page, [{ kind: "hero" as const, label: "s", y: 0, height: 1200 }], { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired, diagnostics: diag }),
      (e: unknown) => e instanceof GeometryError && e.reason === "restore-failed",
    )
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("recordLiveSections fallback rejects a clip whose motion stops before the quiet window", { timeout: 60_000 }, async () => {
  const { recordLiveSections } = await import("../src/capture")
  const { createGeometryDiagnostics } = await import("../src/frame-geometry")
  const { createSheetRenderer } = await import("../src/sheet")
  const sharp = (await import("sharp")).default
  const { browser, policy } = await (await import("./browser-launcher")).launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`<style>body{margin:0}.s{height:900px;background:#2040ff}</style><section class="s"></section>`)
    const shortProbe = (await sharp({ create: { width: 1440, height: 813, channels: 3, background: { r: 32, g: 64, b: 255 } } }).jpeg().toBuffer()).toString("base64")
    const frameA = await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 32, g: 64, b: 255 } } }).jpeg().toBuffer()
    const frameB = await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 255, g: 80, b: 32 } } }).jpeg().toBuffer()
    const origNewCdp = page.context().newCDPSession.bind(page.context())
    ;(page.context() as unknown as { newCDPSession: typeof origNewCdp }).newCDPSession = async (p) => {
      const real = await origNewCdp(p)
      const listeners = new Set<(ev: unknown) => void>()
      let iv: ReturnType<typeof setInterval> | undefined
      return {
        on: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.add(fn); else real.on(ev as never, fn as never) },
        off: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.delete(fn); else real.off(ev as never, fn as never) },
        send: async (method: string, params?: object) => {
          if (method === "Page.screencastFrameAck") return {}
          if (method === "Page.startScreencast") {
            iv = setInterval(() => {
              for (const fn of listeners) fn({ data: shortProbe, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 1 })
            }, 30)
            return {}
          }
          if (method === "Page.stopScreencast") { clearInterval(iv); return {} }
          return real.send(method as never, params as never)
        },
        detach: async () => { clearInterval(iv); return real.detach() },
      } as unknown as typeof real
    }
    const events: string[] = []
    let probeShots = 0
    let liveShots = 0
    const diag = createGeometryDiagnostics()
    page.screenshot = async () => {
      // First fallback window is probe (alternate A/B so section is marked moving); second is live (one change, then frozen tail).
      if (diag.windowFallbacks === 1) return ++probeShots % 2 === 1 ? frameA : frameB
      return ++liveShots === 1 ? frameA : frameB
    }
    const observer = {
      startSpan: () => ({ id: "s", end: () => {} }),
      onEvent: (e: { type: string; kind?: string }) => { if (e.type === "live_event" && e.kind) events.push(e.kind) },
    }
    const clips = await recordLiveSections(page, [{ kind: "hero" as const, label: "s", y: 0, height: 900 }], { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, { observer: observer as never, dispatchId: "t", ord: 0, viewport: "desktop" }, { resizeRepair: policy.guardRequired, diagnostics: diag })
    assert.ok(diag.windowFallbacks >= 2, `expected probe + live fallback windows, got ${diag.windowFallbacks}`)
    assert.ok(liveShots >= 3, `expected repeated fallback shots in live window, got ${liveShots}`)
    assert.ok(events.includes("dropped_quiet"), `expected dropped_quiet, got ${JSON.stringify(events)}`)
    assert.equal(clips[0], null, "frozen-tail fallback clip must be rejected by quiet-window check")
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("recordLiveSections restores the ordinary viewport before falling back after a failed tall growth", { timeout: 60_000 }, async () => {
  const { recordLiveSections } = await import("../src/capture")
  const { createGeometryDiagnostics } = await import("../src/frame-geometry")
  const { createSheetRenderer } = await import("../src/sheet")
  const sharp = (await import("sharp")).default
  const { browser, policy } = await (await import("./browser-launcher")).launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    // A 100vh block makes docHeight jump when the viewport grows from 900 to 1200, forcing layout-shift rejection.
    await page.setContent(`<style>body{margin:0}.s{height:1200px;background:#2040ff}.vh{height:100vh}</style><section class="s"></section><div class="vh"></div>`)
    const probeA = (await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 32, g: 64, b: 255 } } }).jpeg().toBuffer()).toString("base64")
    const probeB = (await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 255, g: 80, b: 32 } } }).jpeg().toBuffer()).toString("base64")
    const trace: string[] = []
    const origSetViewportSize = page.setViewportSize.bind(page)
    page.setViewportSize = async (size) => {
      trace.push(`viewport:${size.height}`)
      return origSetViewportSize(size)
    }
    const origNewCdp = page.context().newCDPSession.bind(page.context())
    let castCount = 0
    ;(page.context() as unknown as { newCDPSession: typeof origNewCdp }).newCDPSession = async (p) => {
      const real = await origNewCdp(p)
      const listeners = new Set<(ev: unknown) => void>()
      let timers: ReturnType<typeof setTimeout>[] = []
      return {
        on: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.add(fn); else real.on(ev as never, fn as never) },
        off: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.delete(fn); else real.off(ev as never, fn as never) },
        send: async (method: string, params?: { maxHeight?: number }) => {
          if (method === "Page.screencastFrameAck") return {}
          if (method === "Page.startScreencast") {
            const h = params?.maxHeight ?? 0
            trace.push(`cast:${h}`)
            const idx = ++castCount
            if (idx === 1 && h === 900) {
              timers.push(setTimeout(() => { for (const fn of listeners) fn({ data: probeA, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 1 }) }, 20))
              timers.push(setTimeout(() => { for (const fn of listeners) fn({ data: probeB, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 2 }) }, 80))
            }
            return {}
          }
          if (method === "Page.stopScreencast") { timers.forEach(clearTimeout); timers = []; return {} }
          return real.send(method as never, params as never)
        },
        detach: async () => { timers.forEach(clearTimeout); timers = []; return real.detach() },
      } as unknown as typeof real
    }
    const diag = createGeometryDiagnostics()
    await recordLiveSections(page, [{ kind: "hero" as const, label: "s", y: 0, height: 1200 }], { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, undefined, { resizeRepair: policy.guardRequired, diagnostics: diag })
    const growIdx = trace.indexOf("viewport:1200")
    const restoreIdx = trace.indexOf("viewport:900", growIdx + 1)
    const ordinaryCastIdx = trace.indexOf("cast:900", growIdx + 1)
    assert.ok(growIdx >= 0 && restoreIdx > growIdx && ordinaryCastIdx > restoreIdx, `expected grow -> restore -> ordinary cast, got ${JSON.stringify(trace)}`)
    assert.equal(diag.restoreFailures, 0)
    assert.ok(diag.events.some((e) => e.phase === "grow" && e.reason === "layout-shift"))
    assert.equal(await page.evaluate(() => (window as unknown as { __snipHoldResize: boolean }).__snipHoldResize), false)
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("recordLiveSections blocks screenshot fallback when post-repair layout revalidation fails", { timeout: 60_000 }, async () => {
  const { recordLiveSections } = await import("../src/capture")
  const { createGeometryDiagnostics } = await import("../src/frame-geometry")
  const { createSheetRenderer } = await import("../src/sheet")
  const sharp = (await import("sharp")).default
  const { browser } = await (await import("./browser-launcher")).launchTestBrowser()
  const owner = createSheetRenderer(browser)
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.setContent(`<style>body{margin:0}.s{height:1200px;background:#2040ff}</style><section class="s"></section>`)
    const probeA = (await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 32, g: 64, b: 255 } } }).jpeg().toBuffer()).toString("base64")
    const probeB = (await sharp({ create: { width: 1440, height: 900, channels: 3, background: { r: 255, g: 80, b: 32 } } }).jpeg().toBuffer()).toString("base64")
    const shortTall = (await sharp({ create: { width: 1440, height: 1113, channels: 3, background: { r: 32, g: 64, b: 255 } } }).jpeg().toBuffer()).toString("base64")
    const origNewCdp = page.context().newCDPSession.bind(page.context())
    ;(page.context() as unknown as { newCDPSession: typeof origNewCdp }).newCDPSession = async (p) => {
      const real = await origNewCdp(p)
      const listeners = new Set<(ev: unknown) => void>()
      let timers: ReturnType<typeof setTimeout>[] = []
      let iv: ReturnType<typeof setInterval> | undefined
      return {
        on: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.add(fn); else real.on(ev as never, fn as never) },
        off: (ev: string, fn: (e: unknown) => void) => { if (ev === "Page.screencastFrame") listeners.delete(fn); else real.off(ev as never, fn as never) },
        send: async (method: string, params?: { maxHeight?: number }) => {
          if (method === "Page.screencastFrameAck") return {}
          if (method === "Emulation.setVisibleSize") {
            // Mutate document layout when repair runs so post-repair layoutOk fails.
            await page.evaluate(() => {
              const s = document.querySelector(".s") as HTMLElement
              s.style.height = "1600px"
            })
            return {}
          }
          if (method === "Page.startScreencast") {
            if (params?.maxHeight === 900) {
              timers.push(setTimeout(() => { for (const fn of listeners) fn({ data: probeA, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 1 }) }, 20))
              timers.push(setTimeout(() => { for (const fn of listeners) fn({ data: probeB, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 2 }) }, 80))
            } else {
              iv = setInterval(() => {
                for (const fn of listeners) fn({ data: shortTall, metadata: { scrollOffsetY: 0, pageScaleFactor: 1, offsetTop: 0 }, sessionId: 3 })
              }, 30)
            }
            return {}
          }
          if (method === "Page.stopScreencast") { timers.forEach(clearTimeout); timers = []; clearInterval(iv); return {} }
          return real.send(method as never, params as never)
        },
        detach: async () => { timers.forEach(clearTimeout); timers = []; clearInterval(iv); return real.detach() },
      } as unknown as typeof real
    }
    const diag = createGeometryDiagnostics()
    const clips = await recordLiveSections(page, [{ kind: "hero" as const, label: "s", y: 0, height: 1200 }], { kind: "record", renderer: owner, seen: new Map() }, undefined, undefined, undefined, { resizeRepair: true, diagnostics: diag })
    assert.equal(clips[0], null)
    assert.ok(diag.visibleSizeAttempts >= 1, "repair was attempted")
    assert.equal(diag.windowFallbacks, 0, "screenshot fallback must be blocked when layoutOk is false")
    assert.ok(diag.events.some((e) => e.phase === "live-repair" && e.reason === "layout-shift"), `expected live-repair layout-shift event, got ${JSON.stringify(diag.events)}`)
    assert.equal(page.viewportSize()?.height, 900, "viewport restored after rejected repair")
    assert.equal(await page.evaluate(() => (window as unknown as { __snipHoldResize: boolean }).__snipHoldResize), false)
  } finally {
    await owner.dispose()
    await browser.close()
  }
})

test("fullPageShot preserves inline content-visibility !important and ignores pre-existing data-snip-cv attributes", async () => {
  const { fullPageShotForTest, HOLD_RESIZE_FOR_TEST } = await import("../src/capture")
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } })
    await context.addInitScript(HOLD_RESIZE_FOR_TEST)
    const page = await context.newPage()
    const html = `
      <style>body { margin: 0 } .sheet-auto { content-visibility: auto; contain-intrinsic-size: auto 300px; height: 300px; background: rgb(0, 160, 0) }</style>
      <div style="height: 1200px"></div>
      <div id="inline-imp" data-snip-cv="keep-auto" style="content-visibility: auto !important; contain-intrinsic-size: auto 300px; height: 300px; background: rgb(0, 160, 0)"></div>
      <div id="inline-plain" style="content-visibility: auto; contain-intrinsic-size: auto 300px; height: 300px; background: rgb(0, 160, 0)"></div>
      <div id="sheet-only" class="sheet-auto"></div>
      <div id="hidden-owned" data-snip-cv="keep-hidden" style="content-visibility: hidden !important; height: 200px"></div>
      <div id="plain-attr" data-snip-cv="keep-plain" style="color: red"></div>
    `
    await context.route("http://snip.test/", (route) => route.fulfill({ contentType: "text/html", body: html }))
    await page.goto("http://snip.test/")
    await fullPageShotForTest(page)
    const state = await page.evaluate(() =>
      Object.fromEntries(
        ["inline-imp", "inline-plain", "sheet-only", "hidden-owned", "plain-attr"].map((id) => {
          const el = document.getElementById(id) as HTMLElement
          return [id, {
            cv: el.style.getPropertyValue("content-visibility"),
            prio: el.style.getPropertyPriority("content-visibility"),
            attr: el.getAttribute("data-snip-cv"),
          }]
        }),
      ),
    )
    assert.deepEqual(state["inline-imp"], { cv: "auto", prio: "important", attr: "keep-auto" })
    assert.deepEqual(state["inline-plain"], { cv: "auto", prio: "", attr: null })
    assert.deepEqual(state["sheet-only"], { cv: "", prio: "", attr: null })
    assert.deepEqual(state["hidden-owned"], { cv: "hidden", prio: "important", attr: "keep-hidden" })
    assert.deepEqual(state["plain-attr"], { cv: "", prio: "", attr: "keep-plain" })
  } finally {
    await browser.close()
  }
})

test("captureOtherScheme separates optional capture errors from base-theme restore failures and stops downstream extraction", { timeout: 60_000 }, async () => {
  const http = await import("node:http")
  const { captureJob, captureOtherScheme } = await import("../src/capture")
  const browser = await launch()
  const prevAllow = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" })
    res.end(`<style>body { margin: 0; background: #fff; color: #111 } @media (prefers-color-scheme: dark) { body { background: #111; color: #eee } }</style><h1>Themed</h1>`)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  try {
    // 1. Optional failure to switch to alternate scheme skips cleanly without trying to restore base.
    const page1 = await browser.newPage({ viewport: { width: 800, height: 600 }, colorScheme: "light" })
    await page1.goto(origin)
    const calls1: string[] = []
    page1.emulateMedia = async (opts) => {
      calls1.push(String(opts?.colorScheme))
      throw new Error("alt switch failed")
    }
    assert.equal(await captureOtherScheme(page1, "light"), null)
    assert.deepEqual(calls1, ["dark"])
    await page1.close()

    // 2. Failure to capture alternate scheme after switching still restores base and returns null.
    const page2 = await browser.newPage({ viewport: { width: 800, height: 600 }, colorScheme: "light" })
    await page2.goto(origin)
    const origEmulate2 = page2.emulateMedia.bind(page2)
    const origShot2 = page2.screenshot.bind(page2)
    const calls2: string[] = []
    let shots2 = 0
    page2.emulateMedia = async (opts) => { calls2.push(String(opts?.colorScheme)); return origEmulate2(opts) }
    page2.screenshot = async (opts) => {
      if (++shots2 === 2) throw new Error("alt shot failed")
      return origShot2(opts)
    }
    assert.equal(await captureOtherScheme(page2, "light"), null)
    assert.deepEqual(calls2, ["dark", "light"])
    await page2.close()

    // 3. Base-theme restore rejection propagates instead of being swallowed.
    const page3 = await browser.newPage({ viewport: { width: 800, height: 600 }, colorScheme: "light" })
    await page3.goto(origin)
    const origEmulate3 = page3.emulateMedia.bind(page3)
    page3.emulateMedia = async (opts) => {
      if (opts?.colorScheme === "light") throw new Error("base restore failed")
      return origEmulate3(opts)
    }
    await assert.rejects(captureOtherScheme(page3, "light"), /base restore failed/)
    await page3.close()

    // 4. Inside captureJob, base-theme restore failure prevents desktop_styles and desktop_snapshot from running.
    const phases: string[] = []
    const origNewContext = browser.newContext.bind(browser)
    const wrappedBrowser = new Proxy(browser, {
      get(target, prop, receiver) {
        if (prop === "newContext") {
          return async (...args: Parameters<typeof origNewContext>) => {
            const ctx = await origNewContext(...args)
            const origNewPage = ctx.newPage.bind(ctx)
            ctx.newPage = async () => {
              const p = await origNewPage()
              const origEmulate = p.emulateMedia.bind(p)
              let switchedDark = false
              p.emulateMedia = async (opts) => {
                if (opts?.colorScheme === "dark") {
                  switchedDark = true
                  return origEmulate(opts)
                }
                if (switchedDark && opts?.colorScheme === "light") {
                  throw new Error("base restore failed in job")
                }
                return origEmulate(opts)
              }
              return p
            }
            return ctx
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    })
    const api = {
      upload: async (key: string) => key,
      addPage: async () => ({ kept: false }),
      complete: async () => {},
      fail: async () => {},
      heartbeat: async () => {},
      progress: async () => {},
      control: async () => null,
      pause: async () => false,
    }
    const observer = {
      startSpan: ({ phase }: { phase: string }) => {
        phases.push(phase)
        return { id: phases.length, end: () => {} }
      },
    }
    const job = { id: "scheme-restore", url: origin, mode: "single", maxPages: 1, attempt: "a".repeat(32), resume: null, options: { colorScheme: "light" }, features: ["schemes", "partial"] }
    await captureJob(wrappedBrowser, api as never, job as never, undefined, undefined, { observer: observer as never, pageStallMs: 30_000 })
    assert.ok(phases.includes("desktop_other_scheme"), `expected desktop_other_scheme in ${JSON.stringify(phases)}`)
    assert.equal(phases.includes("desktop_styles"), false, `desktop_styles must not run after base restore failure: ${JSON.stringify(phases)}`)
    assert.equal(phases.includes("desktop_snapshot"), false, `desktop_snapshot must not run after base restore failure: ${JSON.stringify(phases)}`)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (prevAllow === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = prevAllow
    await browser.close()
  }
})
