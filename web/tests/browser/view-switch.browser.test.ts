// Canvas or Grid is chosen where the saves are, not in the account menu; Grid's tile size shows only in Grid, and Grid reads left to right.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { boardOf, collection, startApp, until, type App } from "./harness.ts"
import { library, mockLibrary } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const lib = library()
const board = collection({ id: "board1", name: "Moodboard" })

async function open(url: string, width = 1280) {
  const t = await app.session({ viewport: { width, height: 800 }, state: { collections: [board], boards: { board1: boardOf([], [], board) } } })
  t.on("GET", /^\/api\/(references|pages|sections|animations|images|counts)/, mockLibrary(lib))
  await t.goto(url)
  await t.page.locator('[data-bottom-bar] [aria-label="Filter saves"]').waitFor()
  return t
}

const view = (t: Awaited<ReturnType<typeof open>>) => t.page.locator('[data-bottom-bar] [role="group"][aria-label="View"]')

test("the account menu no longer holds the view or the grid size", async () => {
  const t = await open("/")
  await t.page.getByRole("button", { name: "Account", exact: true }).click()
  const menu = t.page.getByRole("menu")
  await menu.waitFor()
  assert.equal(await menu.getByText("Gallery").count(), 0)
  assert.equal(await menu.getByText("Grid size").count(), 0)
  assert.equal(await menu.getByRole("radio", { name: /Grid|Canvas/ }).count(), 0)
  assert.deepEqual(t.consoleErrors, [])
})

test("Canvas opens first; the switch beside it moves to Grid and back, and Grid size shows only in Grid", async () => {
  const t = await open("/")
  const { page } = t
  const canvas = view(t).getByRole("button", { name: "Canvas" })
  const grid = view(t).getByRole("button", { name: "Grid" })
  assert.equal(await canvas.getAttribute("aria-pressed"), "true", "Canvas stays home")
  assert.equal(await grid.getAttribute("aria-pressed"), "false")
  assert.equal(await page.getByRole("button", { name: "Medium tiles" }).count(), 0, "no grid size on the Canvas")
  assert.ok(await page.getByRole("button", { name: "Zoom in" }).isVisible())

  await grid.click()
  await page.locator("[data-grid]").waitFor()
  assert.equal(await grid.getAttribute("aria-pressed"), "true")
  assert.equal(await page.getByRole("button", { name: "Zoom in" }).count(), 0, "Grid has no zoom")
  assert.equal(await page.getByRole("button", { name: "Arrow" }).count(), 0, "Grid has no canvas tools")
  assert.equal(await page.getByRole("button", { name: "Medium tiles" }).getAttribute("aria-pressed"), "true")
  await page.getByRole("button", { name: "Large tiles" }).click()
  assert.equal(await page.getByRole("button", { name: "Large tiles" }).getAttribute("aria-pressed"), "true")
  assert.equal(await page.evaluate(() => localStorage.getItem("rs.grid")), "l")

  await page.reload()
  await page.locator("[data-grid]").waitFor()
  assert.equal(await view(t).getByRole("button", { name: "Grid" }).getAttribute("aria-pressed"), "true", "the choice is remembered")
  await view(t).getByRole("button", { name: "Canvas" }).click()
  await until("the canvas is back", () => page.getByRole("button", { name: "Zoom in" }).isVisible())
  assert.equal(await page.locator("[data-grid]").count(), 0)
  assert.deepEqual(t.consoleErrors, [])
})

test("Grid reads newest first across the top row, and Tab follows the same order", async () => {
  const t = await open("/?filter=pages")
  const { page } = t
  await view(t).getByRole("button", { name: "Grid" }).click()
  const tiles = page.locator("[data-grid] > div")
  await until("tiles", async () => (await tiles.count()) >= 5)
  const boxes = await tiles.evaluateAll((els) => els.slice(0, 4).map((el) => el.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y })))
  // Medium at 1280px is four columns: the four newest share the top row, left to right.
  for (const [i, b] of boxes.entries()) {
    assert.ok(Math.abs(b.y - boxes[0]!.y) < 1, `save ${i + 1} is on the top row (y ${b.y} vs ${boxes[0]!.y})`)
    if (i) assert.ok(b.x > boxes[i - 1]!.x, `save ${i + 1} is right of save ${i}`)
  }
  await tiles.nth(0).locator("button").first().focus()
  await page.keyboard.press("Tab")
  assert.equal(await tiles.nth(1).locator("button").first().evaluate((el) => el === document.activeElement), true, "Tab goes to the next newest, right of the first")
  assert.ok(await page.getByText(/^\d+ pages · newest first$/).isVisible(), "Grid says its order, counting the pages it shows")
  assert.deepEqual(t.consoleErrors, [])
})

test("the view switch belongs to saves: not on a board, not on a site's Tokens", async () => {
  let t = await open("/b/board1")
  assert.equal(await view(t).count(), 0, "a board is always a canvas")
  t = await open(`/?site=${lib.references[0]!.id}`)
  await view(t).waitFor()
  t = await open(`/?site=${lib.references[0]!.id}&filter=tokens`)
  await t.page.getByRole("button", { name: /^Tokens/ }).waitFor()
  assert.equal(await view(t).count(), 0)
})

test("on the Canvas, the arrow's tip says where tiles can move", async () => {
  let t = await open("/")
  assert.match((await t.page.getByRole("button", { name: "Arrow" }).getAttribute("title"))!, /drag its edge/)
  t = await open("/?filter=pages")
  assert.match((await t.page.getByRole("button", { name: "Arrow" }).getAttribute("title"))!, /Tiles move in All saves with no search/)
})

test("in Grid at every width the view switch and the dock keep apart and inside the window", async () => {
  for (const width of [360, 480, 640, 720, 800, 1024, 1280, 1600]) {
    const t = await open("/", width)
    await t.page.evaluate(() => { localStorage.setItem("rs.view", "grid"); window.dispatchEvent(new Event("rs:view")) })
    await t.page.locator("[data-grid]").waitFor()
    await t.page.waitForTimeout(150)
    const boxes = await t.page.locator('[data-bottom-bar] :is([aria-label="View"], [aria-label="Filter saves"])').evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect()
      return { name: el.getAttribute("aria-label")!, x: r.x, y: r.y, w: r.width, h: r.height }
    }))
    assert.equal(boxes.length, 2, `${width}: both islands`)
    for (const b of boxes) assert.ok(b.x >= 12 && b.x + b.w <= width - 12 && b.y + b.h <= 800 - 12, `${width}: ${b.name} inside the window`)
    const [a, b] = boxes as [typeof boxes[0], typeof boxes[0]]
    assert.ok(a.x + a.w + 8 <= b.x || b.x + b.w + 8 <= a.x || a.y + a.h + 8 <= b.y || b.y + b.h + 8 <= a.y, `${width}: View and the dock keep a gap`)
    await t.page.context().close()
  }
})

test("an empty library offers no view switch, only the way to save", async () => {
  const t = await app.session({ viewport: { width: 1280, height: 800 } })
  await t.goto("/")
  await t.page.getByRole("heading", { name: "Start your library" }).waitFor()
  assert.equal(await view(t).count(), 0)
})
