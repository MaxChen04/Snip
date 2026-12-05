// The bottom islands never touch each other or the window edge, at any width, and every control stays reachable.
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

async function open(width: number, url: string, opts: { reducedMotion?: boolean } = {}) {
  const t = await app.session({ viewport: { width, height: HEIGHT }, state: { collections: [board], boards: { board1: boardOf([websiteItem(ref, 0, 0)], [], board) } } })
  if (opts.reducedMotion) await t.page.emulateMedia({ reducedMotion: "reduce" })
  const mock = mockLibrary(lib)
  t.on("GET", /^\/api\/(references|pages|sections|animations|images|counts)/, mock)
  await t.goto(url)
  await t.page.locator("[data-bottom-bar] [data-island]").first().waitFor()
  await t.page.locator('[data-bottom-bar] [aria-label="View"]').waitFor()
  await t.page.waitForTimeout(300)
  return t
}

type Box = { name: string; x: number; y: number; w: number; h: number }
const islands = (page: Page) =>
  page.locator("[data-bottom-bar] [data-island]").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { name: el.getAttribute("aria-label") ?? el.textContent ?? "", x: r.x, y: r.y, w: r.width, h: r.height }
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
  const heights = new Set(boxes.filter((b) => !b.name.includes("saved")).map((b) => Math.round(b.h)))
  assert.equal(heights.size, 1, `${where}: islands share one height`)
}

async function assertReachable(page: Page, filters: string[], tools: string[], where: string) {
  const visible = (name: string | RegExp) => page.getByRole("button", { name }).first().isVisible()
  const listed = (role: "menuitem" | "menuitemradio", name: RegExp) => page.getByRole(role, { name }).waitFor().then(() => true, () => false)
  for (const name of [/^Boards, in /, ...tools]) assert.ok(await visible(name), `${where}: ${name} visible`)
  if (await visible(/^Showing /)) {
    await page.getByRole("button", { name: /^Showing / }).click()
    for (const f of filters) assert.ok(await listed("menuitemradio", new RegExp(`^${f}\\b`)), `${where}: ${f} in the filter menu`)
    await page.keyboard.press("Escape")
    await page.getByRole("menu").waitFor({ state: "hidden" })
  } else for (const f of filters) assert.ok(await visible(new RegExp(`^${f}\\b`)), `${where}: ${f} visible`)
  if (await visible(/^Zoom options/)) {
    await page.getByRole("button", { name: /^Zoom options/ }).click()
    for (const z of ["Zoom in", "Zoom out", "Zoom to 100%", "Recenter"]) assert.ok(await listed("menuitem", new RegExp(`^${z}`)), `${where}: ${z} in the zoom menu`)
    await page.keyboard.press("Escape")
    await page.getByRole("menu").waitFor({ state: "hidden" })
  } else for (const z of ["Zoom in", "Zoom out", /^Zoom \d+%, reset/, "Recenter"]) assert.ok(await visible(z), `${where}: ${z} visible`)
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

test("with search, the islands still keep their gaps at every width", async () => {
  const t = await open(1280, "/")
  const searched = t.page.waitForResponse((r) => new URL(r.url()).searchParams.get("q") === "orbit")
  await t.page.getByRole("combobox", { name: /^Search your saves/ }).fill("orbit")
  await searched
  const view = t.page.locator('[data-bottom-bar] [aria-label="View"]')
  for (const width of WIDTHS) {
    await t.page.setViewportSize({ width, height: HEIGHT })
    await view.waitFor()
    await t.page.waitForTimeout(150)
    assertLaidOut(await islands(t.page), width, `search at ${width}`)
  }
})

test("resizing steps through the layouts in order and back", async () => {
  const t = await open(1600, "/")
  const fit = () => t.page.locator("[data-bottom-bar]").getAttribute("data-fit").then(Number)
  const down: number[] = []
  for (let width = 1600; width >= 360; width -= 40) {
    await t.page.setViewportSize({ width, height: HEIGHT })
    await t.page.waitForTimeout(60)
    down.push(await fit())
    const boxes = await islands(t.page)
    assertLaidOut(boxes, width, `shrinking at ${width}`)
    if (new Set(boxes.map((b) => Math.round(b.y + b.h))).size > 1)
      assert.ok(await t.page.getByRole("button", { name: /^Zoom options/ }).isVisible(), `zoom folds before a second row at ${width}`)
  }
  assert.deepEqual(down, [...down].sort((a, b) => a - b), "each step only gets more compact while shrinking")
  assert.equal(down[0], 0)
  assert.ok(down.at(-1)! >= 3)
  for (let width = 360; width <= 1600; width += 40) {
    await t.page.setViewportSize({ width, height: HEIGHT })
    await t.page.waitForTimeout(60)
    assertLaidOut(await islands(t.page), width, `growing at ${width}`)
  }
  assert.equal(await fit(), 0, "full labels again when there is room")
})

test("the open inspector covers the islands instead of sharing the bottom with them", async () => {
  for (const width of [360, 800, 1280]) {
    const t = await open(width, `/?open=page:${lib.pages[0]!.id}`)
    await t.page.getByRole("dialog").waitFor()
    const hits = await t.page.locator("[data-bottom-bar] [data-island]").evaluateAll((els) =>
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

test("the filter menu changes the filter in one pick", async () => {
  const t = await open(360, "/")
  await t.page.getByRole("button", { name: /^Showing All/ }).click()
  await t.page.getByRole("menuitemradio", { name: /^Sections\b/ }).click()
  await t.page.waitForURL(/filter=sections/)
  assert.ok(await t.page.getByRole("button", { name: /^Showing Sections/ }).isVisible())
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

test("switching filters and back returns the layout a fresh load gets", async () => {
  for (const width of [800, 720, 640, 560, 480, 420, 360]) {
    const t = await open(width, "/b/board1")
    const fit = () => t.page.locator("[data-bottom-bar]").getAttribute("data-fit").then(Number)
    const pick = async (name: string) => {
      const menu = t.page.getByRole("button", { name: /^Showing / })
      if (await menu.isVisible()) {
        await menu.click()
        await t.page.getByRole("menuitemradio", { name: new RegExp(`^${name}\\b`) }).click()
      } else await t.page.getByRole("button", { name: new RegExp(`^${name}\\b`) }).click()
      await t.page.waitForTimeout(150)
    }
    const fresh = await fit()
    await pick("Animations")
    await pick("All")
    assert.equal(await fit(), fresh, `back to the fresh step at ${width}`)
    await t.page.context().close()
  }
})

test("a resize leaves focus in search alone", async () => {
  const t = await open(1280, "/")
  const field = t.page.getByRole("combobox", { name: /^Search your saves/ })
  await field.click()
  await field.pressSequentially("orbit.example")
  await t.page.getByRole("option", { name: /Website not found/ }).click()
  await t.page.setViewportSize({ width: 900, height: HEIGHT })
  await t.page.waitForTimeout(200)
  assert.ok(await field.evaluate((el) => el === document.activeElement), "search keeps focus")
  assert.ok(await t.page.getByRole("option", { name: /Scrape the landing page/ }).isVisible(), "the capture choices stay open")
})

test("zooming from the zoom menu keeps it open", async () => {
  const t = await open(360, "/")
  await t.page.getByRole("button", { name: /^Zoom options/ }).click()
  for (let i = 0; i < 3; i++) await t.page.getByRole("menuitem", { name: /^Zoom out/ }).click()
  assert.ok(await t.page.getByRole("menuitem", { name: /^Zoom in/ }).isVisible(), "still open after three zoom steps")
})

test("keyboard focus follows the filters into the menu and back", async () => {
  const t = await open(1280, "/")
  await t.page.getByRole("button", { name: /^All\b/ }).focus()
  await t.page.setViewportSize({ width: 360, height: HEIGHT })
  await t.page.getByRole("button", { name: /^Showing All/ }).waitFor()
  assert.ok(await t.page.getByRole("button", { name: /^Showing All/ }).evaluate((el) => el === document.activeElement), "the menu trigger has focus")
  await t.page.setViewportSize({ width: 1280, height: HEIGHT })
  await t.page.getByRole("button", { name: /^All\b/ }).waitFor()
  assert.ok(await t.page.getByRole("button", { name: /^All\b/ }).evaluate((el) => el === document.activeElement), "the chosen filter has focus again")
  await t.page.keyboard.press("ArrowRight")
  assert.ok(await t.page.getByRole("button", { name: /^Websites\b/ }).evaluate((el) => el === document.activeElement), "arrow keys still move along the dock")
})

test("at the Mac window's minimum width All saves keeps one row: zoom folds and the saved count moves into the chosen filter", async () => {
  for (const theme of ["light", "dark"]) {
    const t = await open(720, "/")
    await t.page.evaluate((x) => localStorage.setItem("theme", x), theme)
    await t.page.reload()
    await t.page.locator('[data-bottom-bar] [aria-label="View"]').waitFor()
    const boxes = await islands(t.page)
    assertLaidOut(boxes, 720, `720 ${theme}`)
    assert.equal(new Set(boxes.map((b) => Math.round(b.y))).size, 1, "one row")
    assert.ok(await t.page.getByRole("button", { name: /^Zoom options, \d+%/ }).isVisible(), "zoom is one control")
    for (const name of ["Arrow", "Hand", "Lens"]) assert.ok(await t.page.getByRole("button", { name }).isVisible(), `${name} stays a button`)
    assert.equal(await t.page.getByText(/^\d+ saved$/).count(), 0, "the saved pill folded")
    const all = t.page.getByRole("button", { name: /^All, \d+$/ })
    const n = (await all.getAttribute("aria-label"))!.split(", ")[1]!
    assert.match((await all.innerText()).replace(/\s+/g, " "), new RegExp(`All ${n}`), "the chosen filter names the count")
    await t.page.context().close()
  }
})

test("at 900px the saved pill, the dock and the full zoom controls share one row", async () => {
  const t = await open(900, "/")
  const boxes = await islands(t.page)
  assertLaidOut(boxes, 900, "900")
  assert.equal(new Set(boxes.map((b) => Math.round(b.y))).size, 1, "one row")
  assert.ok(await t.page.getByText(/^\d+ saved$/).isVisible(), "the saved pill shows")
  for (const name of ["Zoom out", /^Zoom \d+%, reset/, "Zoom in", "Recenter"]) assert.ok(await t.page.getByRole("button", { name }).isVisible(), `${name} is its own button`)
})
