// The bottom islands never touch each other or the window edge, at any width, and every control stays one click away.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { boardOf, collection, reference, startApp, websiteItem, type App } from "./harness.ts"
import { library, mockLibrary } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const WIDTHS = [360, 480, 640, 720, 800, 1024, 1280, 1600]
const HEIGHT = 720
const GAP = 8
const EDGE = 12
const lib = library()
const site = lib.references[0]!
const ref = reference({ id: "ref-b", domain: "board.example" })
const board = collection({ id: "board1", name: "Moodboard" })
const ISLANDS = '[data-bottom-bar] :is([aria-label="Filter saves"], [aria-label="Canvas tools"], [aria-label="View"], [aria-label="Zoom"])'

async function open(width: number, url: string, opts: { reducedMotion?: boolean; touch?: boolean } = {}) {
  const t = await app.session({ viewport: { width, height: HEIGHT }, hasTouch: opts.touch, state: { collections: [board], boards: { board1: boardOf([websiteItem(ref, 0, 0)], [], board) } } })
  if (opts.reducedMotion) await t.page.emulateMedia({ reducedMotion: "reduce" })
  const mock = mockLibrary(lib)
  t.on("GET", /^\/api\/(references|pages|sections|animations|images|counts)/, mock)
  await t.goto(url)
  await t.page.locator('[data-bottom-bar] [aria-label="Filter saves"]').waitFor()
  await t.page.locator('[data-bottom-bar] [aria-label="Zoom"]').waitFor()
  await t.page.waitForTimeout(300)
  return t
}

type Box = { name: string; x: number; y: number; w: number; h: number }
const islands = (page: Page) =>
  page.locator(ISLANDS).evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { name: el.getAttribute("aria-label")!, x: r.x, y: r.y, w: r.width, h: r.height }
    }),
  )

function assertLaidOut(boxes: Box[], width: number, where: string) {
  assert.ok(boxes.length >= 2, `${where}: islands rendered`)
  for (const b of boxes) {
    assert.ok(b.x >= EDGE && b.x + b.w <= width - EDGE, `${where}: ${b.name} inside the canvas (${b.x}..${b.x + b.w} of ${width})`)
    assert.ok(b.y + b.h <= HEIGHT - EDGE, `${where}: ${b.name} clears the bottom edge`)
  }
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1)) {
      const apart = a.x + a.w + GAP <= b.x || b.x + b.w + GAP <= a.x || a.y + a.h + GAP <= b.y || b.y + b.h + GAP <= a.y
      assert.ok(apart, `${where}: ${a.name} and ${b.name} keep a gap`)
    }
}

async function assertReachable(page: Page, filters: string[], tools: string[], where: string) {
  const visible = (name: string | RegExp) => page.getByRole("button", { name }).first().isVisible()
  for (const name of [/^Boards, in /, ...tools, ...filters.map((f) => new RegExp(`^${f}\\b`)), "Zoom out", /^Zoom \d+%, reset/, "Zoom in", "Recenter"])
    assert.ok(await visible(name), `${where}: ${name} visible`)
  const named = await page.locator('[data-bottom-bar] [aria-label="Filter saves"] button').evaluateAll((els) => els.map((el) => el.textContent!.trim()).filter(Boolean))
  assert.deepEqual(named, [], `${where}: the dock has no text labels`)
}

const HOME = ["All", "Websites", "Pages", "Sections", "Animations", "Images"]
const SITE = ["All", "Pages", "Sections", "Animations", "Tokens"]

for (const width of WIDTHS) {
  test(`at ${width}px the bottom islands never touch and every control is reachable`, async () => {
    for (const [where, url, filters, tools] of [
      ["All saves", "/", HOME, ["Arrow", "Hand", "Lens"]],
      ["a filter", "/?filter=sections", HOME, ["Arrow", "Hand", "Lens"]],
      ["a site", `/?site=${site.id}`, SITE, ["Arrow", "Hand"]],
      ["a board", "/b/board1", ["All", "Websites", "Pages", "Sections", "Animations", "Images"], []],
    ] as const) {
      const t = await open(width, url)
      assertLaidOut(await islands(t.page), width, `${where} at ${width}`)
      await assertReachable(t.page, [...filters], [...tools], `${where} at ${width}`)
      const toast = await t.page.evaluate(() => parseFloat(getComputedStyle(document.body).getPropertyValue("--toast-bottom")))
      const top = Math.min(...(await islands(t.page)).map((b) => b.y))
      assert.ok(HEIGHT - toast <= top, `${where} at ${width}: toasts land above the islands`)
      assert.deepEqual(t.consoleErrors, [])
      await t.page.context().close()
    }
  })
}

test("on a 320px touch screen the bottom islands fit, and tapping Lens toggles the lens without zooming", async () => {
  for (const width of [320, 360]) {
    const t = await open(width, "/", { touch: true })
    assert.ok(await t.page.evaluate(() => matchMedia("(pointer: coarse)").matches), "a touch screen")
    assertLaidOut(await islands(t.page), width, `touch at ${width}`)
    await assertReachable(t.page, HOME, ["Arrow", "Hand", "Lens"], `touch at ${width}`)
    const lens = t.page.getByRole("button", { name: "Lens" })
    const zoom = t.page.getByRole("button", { name: /^Zoom \d+%, reset/ })
    const before = { pressed: await lens.getAttribute("aria-pressed"), zoom: await zoom.getAttribute("aria-label") }
    const box = (await lens.boundingBox())!
    await t.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await t.page.waitForTimeout(300)
    assert.notEqual(await lens.getAttribute("aria-pressed"), before.pressed, `touch at ${width}: Lens toggled`)
    assert.equal(await zoom.getAttribute("aria-label"), before.zoom, `touch at ${width}: the zoom did not change`)
    await t.page.context().close()
  }
})

test("with search, the islands still keep their gaps at every width", async () => {
  const t = await open(1280, "/")
  const searched = t.page.waitForResponse((r) => new URL(r.url()).searchParams.get("q") === "orbit")
  await t.page.getByRole("combobox", { name: /^Search your saves/ }).fill("orbit")
  await searched
  const view = t.page.locator('[data-bottom-bar] [aria-label="Zoom"]')
  for (const width of WIDTHS) {
    await t.page.setViewportSize({ width, height: HEIGHT })
    await view.waitFor()
    await t.page.waitForTimeout(150)
    assertLaidOut(await islands(t.page), width, `search at ${width}`)
  }
})

test("the open inspector covers the islands instead of sharing the bottom with them", async () => {
  for (const width of [360, 800, 1280]) {
    const t = await open(width, `/?open=page:${lib.pages[0]!.id}`)
    await t.page.getByRole("dialog").waitFor()
    const hits = await t.page.locator(ISLANDS).evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }),
    )
    assert.deepEqual(hits, hits.map(() => false), `at ${width} no island pokes through the inspector`)
    await t.page.keyboard.press("Escape")
    await t.page.getByRole("dialog").waitFor({ state: "hidden" })
    assertLaidOut(await islands(t.page), width, `after closing the inspector at ${width}`)
    await t.page.context().close()
  }
})

test("under reduced motion the lens stays in place, disabled", async () => {
  const t = await open(1280, "/", { reducedMotion: true })
  const lens = t.page.getByRole("button", { name: "Lens" })
  assert.ok(await lens.isVisible())
  assert.ok(await lens.isDisabled())
  assertLaidOut(await islands(t.page), 1280, "reduced motion")
})

test("selecting for a prompt stacks the selection bar above the islands", async () => {
  for (const width of [360, 720, 1280]) {
    const t = await open(width, `/?site=${site.id}`)
    await t.page.getByRole("button", { name: /^Select/ }).click()
    const bar = (await t.page.locator("[data-selection-bar]").boundingBox())!
    const boxes = await islands(t.page)
    assertLaidOut(boxes, width, `selecting at ${width}`)
    assert.ok(bar.x >= 0 && bar.x + bar.width <= width, `selection bar inside the canvas at ${width}`)
    assert.ok(bar.y + bar.height + GAP <= Math.min(...boxes.map((b) => b.y)), `selection bar above the islands at ${width}`)
    await t.page.context().close()
  }
})

test("a resize leaves focus in search alone", async () => {
  const t = await open(1280, "/")
  const field = t.page.getByRole("combobox", { name: /^Search your saves/ })
  await field.click()
  await field.pressSequentially("orbit.example")
  await t.page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  await t.page.setViewportSize({ width: 900, height: HEIGHT })
  await t.page.waitForTimeout(200)
  assert.ok(await field.evaluate((el) => el === document.activeElement), "search keeps focus")
  assert.ok(await t.page.getByRole("option", { name: /^\W*Save page/ }).isVisible(), "the save rows stay open")
})

test("each filter's tooltip names it and its count", async () => {
  const t = await open(1280, "/")
  const all = t.page.getByRole("button", { name: /^All, \d+$/ })
  const n = (await all.getAttribute("aria-label"))!.split(", ")[1]!
  await all.hover()
  await t.page.locator('[data-slot="tooltip-content"]').filter({ hasText: `All${n}` }).waitFor()
  await t.page.getByRole("button", { name: /^Sections\b/ }).click()
  await t.page.waitForURL(/filter=sections/)
  assert.equal(await t.page.getByRole("button", { name: /^Sections\b/ }).getAttribute("aria-pressed"), "true")
})

test("at the Mac window's minimum width the canvas corners share the top row and the dock sits below; a board keeps one row", async () => {
  for (const theme of ["light", "dark"]) {
    const t = await open(720, "/")
    await t.page.evaluate((x) => localStorage.setItem("theme", x), theme)
    await t.page.reload()
    await t.page.locator('[data-bottom-bar] [aria-label="Zoom"]').waitFor()
    const boxes = await islands(t.page)
    assertLaidOut(boxes, 720, `720 ${theme}`)
    assert.deepEqual(boxes.map((b) => b.name), ["View", "Canvas tools", "Filter saves", "Zoom"])
    const bottom = (name: string) => Math.round(boxes.find((b) => b.name === name)!.y + boxes.find((b) => b.name === name)!.h)
    assert.equal(new Set(["View", "Canvas tools", "Zoom"].map(bottom)).size, 1, "the corners share a row")
    assert.ok(boxes.find((b) => b.name === "Filter saves")!.y >= bottom("Zoom"), "the dock is below them")
    await t.page.context().close()
  }
  const t = await open(720, "/b/board1")
  const boxes = await islands(t.page)
  assertLaidOut(boxes, 720, "board at 720")
  assert.equal(new Set(boxes.map((b) => Math.round(b.y + b.h))).size, 1, "a board's islands share one row")
})
