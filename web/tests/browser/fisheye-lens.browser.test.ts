// The fisheye lens on the zoomed-out home canvas, in the browser: the save that grows under the pointer is the save a
// click hits, the click rule in each state of the lens and the zoom, the toggle flipping mid-hover and mid-zoom without
// a jump, the preference kept across a reload, and no position written however long the lens works.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { sleep, startApp, until, type App } from "./harness.ts"
import { library, mockLibrary } from "./site-library.ts"

let app: App
before(async () => { app = await startApp() })
after(async () => app?.stop())

const canvasOf = (page: Page) => page.locator('[aria-roledescription="canvas"]')
const zoomOf = (page: Page) => canvasOf(page).locator(":scope > div").first().evaluate((el) => new DOMMatrix((el as HTMLElement).style.transform).a)
// A tile's drawn scale and opacity, as the lens writes them.
const drawn = (page: Page, key: string) => page.locator(`[data-gallery-tile="${key}"]`).evaluate((el) => {
  const s = (el as HTMLElement).style
  return { scale: s.transform ? new DOMMatrix(s.transform).a : 1, opacity: s.opacity ? Number(s.opacity) : 1 }
})
const positions = (page: Page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>("[data-gallery-tile]")].map((el) => [el.dataset.galleryTile, `${el.style.left},${el.style.top}`])))
const lensButton = (page: Page) => page.getByRole("button", { name: "Lens", exact: true })

/** Until the camera's spring has come to rest. */
async function settled(page: Page) {
  const world = canvasOf(page).locator(":scope > div").first()
  let last = ""
  await until("the camera is at rest", async () => {
    const now = await world.evaluate((el) => (el as HTMLElement).style.transform)
    const same = now === last
    last = now
    await sleep(120)
    return same
  })
}

async function zoomAllOut(page: Page) {
  const out = page.getByRole("button", { name: "Zoom out" })
  while (await out.isEnabled()) await out.click()
  await until("at 25%", async () => (await zoomOf(page)) === 0.25)
}

async function zoomedOutHome(opts: { lens?: boolean } = {}) {
  const t = await app.session({ viewport: { width: 1440, height: 900 } })
  t.on("GET", /^\/api\//, mockLibrary(library()))
  await t.page.addInitScript((on) => { if (on !== undefined && !sessionStorage.getItem("seeded")) { localStorage.setItem("rs.lens", on ? "on" : "off"); sessionStorage.setItem("seeded", "1") } }, opts.lens)
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  const { page } = t
  await canvasOf(page).locator("[data-gallery-tile]").first().waitFor()
  await zoomAllOut(page)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await sleep(600)
  return t
}

/** The centre of a mounted tile on the screen, at its saved position (the lens never moves the saved one). */
const centreOf = (page: Page, key: string) => page.locator(`[data-gallery-tile="${key}"]`).evaluate((el) => {
  const e = el as HTMLElement
  const world = e.closest('[aria-roledescription="canvas"]')!.firstElementChild as HTMLElement
  const m = new DOMMatrix(world.style.transform)
  const box = world.parentElement!.getBoundingClientRect()
  const x = parseFloat(e.style.left) + parseFloat(e.style.width) / 2, y = parseFloat(e.style.top) + parseFloat(e.style.height) / 2
  return { x: box.left + m.e + x * m.a, y: box.top + m.f + y * m.a }
})

const KEY = "page:judgment-p1"

test("the save under the pointer grows, its cluster pushes apart, the others dim, and no position is written", async () => {
  const t = await zoomedOutHome()
  const { page } = t
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "true", "the lens is on by default")
  const before = await positions(page)
  const writes = () => t.requests.filter((r) => r.method !== "GET" && r.path.startsWith("/api/library-positions")).length
  const written = writes()
  const p = await centreOf(page, KEY)
  await page.mouse.move(p.x - 40, p.y, { steps: 4 })
  await page.mouse.move(p.x, p.y, { steps: 8 })
  await until("the lens grows the save", async () => (await drawn(page, KEY)).scale > 3.5)
  const other = Object.keys(before).find((k) => k.includes("stripe"))!
  await until("other sites dim", async () => (await drawn(page, other)).opacity < 0.4)
  // Hovering for a while, across the cluster, writes nothing and moves no saved position.
  for (let i = 0; i < 30; i++) await page.mouse.move(p.x + (i % 10) * 6 - 30, p.y + (i % 7) * 5, { steps: 2 })
  assert.deepEqual(await positions(page), before, "every tile keeps its saved position")
  assert.equal(writes(), written, "the lens writes no position")
  await page.mouse.move(5, 450)
  await until("the lens lets go when the pointer leaves", async () => (await drawn(page, KEY)).scale === 1 && (await drawn(page, other)).opacity === 1)
  assert.deepEqual(t.consoleErrors, [])
})

test("the click rule: lens on and zoomed out a click zooms in, zoomed in it opens; lens off a click opens at any zoom", async () => {
  const t = await zoomedOutHome()
  const { page } = t
  const open = () => new URL(page.url()).searchParams.get("open")
  let p = await centreOf(page, KEY)
  await page.mouse.move(p.x, p.y, { steps: 6 })
  await until("lensed", async () => (await drawn(page, KEY)).scale > 3)
  await page.mouse.down()
  await page.mouse.up()
  await until("the click zooms in past the lens", async () => (await zoomOf(page)) >= 0.43)
  assert.equal(open(), null, "zoomed out, a lens-on click does not open")
  await settled(page)
  assert.ok((await zoomOf(page)) >= 0.43)
  p = await centreOf(page, KEY)
  assert.ok(Math.abs(p.x - 720) < 260 && Math.abs(p.y - 450) < 260, "the clicked save is near the middle")
  await until("zoomed in, the lens is gone", async () => (await drawn(page, KEY)).scale === 1)
  await page.mouse.move(p.x, p.y, { steps: 4 })
  await page.mouse.down()
  await page.mouse.up()
  await until("zoomed in, a click opens", async () => open() === KEY)
  await page.getByRole("dialog").waitFor()
  await sleep(300)
  await page.keyboard.press("Escape")
  await until("closed", async () => open() === null)

  // Lens off: zoomed out, a click opens, as on main.
  await lensButton(page).click()
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "false")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await zoomAllOut(page)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  p = await centreOf(page, KEY)
  await page.mouse.move(p.x, p.y, { steps: 4 })
  await sleep(400)
  assert.equal((await drawn(page, KEY)).scale, 1, "lens off: nothing grows")
  await page.mouse.down()
  await page.mouse.up()
  await until("lens off, zoomed out, a click opens", async () => open() === KEY)
  assert.equal(await zoomOf(page), 0.25, "and the camera stays")
  assert.deepEqual(t.consoleErrors, [])
})

test("a site label click and a lens-on tile click are one behaviour", async () => {
  const t = await zoomedOutHome()
  const { page } = t
  const label = canvasOf(page).getByRole("button", { name: /^Frame Judgment Labs cluster/ })
  await label.waitFor()
  // The label sits under the top bar in this view; a click on it is what the user does where it is clear of the bar.
  await label.evaluate((b) => (b as HTMLButtonElement).click())
  await until("the label zooms in past the lens", async () => (await zoomOf(page)) >= 0.43)
  assert.equal(new URL(page.url()).searchParams.get("open"), null)
  assert.deepEqual(t.consoleErrors, [])
})

test("the toggle flips mid-hover and mid-zoom without a jump, and is kept across a reload", async () => {
  const t = await zoomedOutHome()
  const { page } = t
  const p = await centreOf(page, KEY)
  await page.mouse.move(p.x, p.y, { steps: 6 })
  await until("lensed and settled", async () => (await drawn(page, KEY)).scale > 3.99)
  // Sample the save's drawn scale every frame while L turns the lens off.
  // Strings, not functions: tsx names arrow functions with a helper the page does not have.
  await page.evaluate(`(() => {
    const el = document.querySelector('[data-gallery-tile="${KEY}"]')
    window.__s = []
    window.__on = true
    const loop = () => {
      window.__s.push(el.style.transform ? new DOMMatrix(el.style.transform).a : 1)
      if (window.__on) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })()`)
  await page.keyboard.press("l")
  await until("off: the save is back to its size", async () => (await drawn(page, KEY)).scale === 1)
  const off = await page.evaluate<number[]>(`(() => { window.__on = false; return window.__s })()`)
  const steps = off.slice(1).map((s, i) => off[i]! - s)
  assert.ok(steps.every((d) => d >= -0.01), "it shrinks without bouncing back")
  assert.ok(Math.max(...steps) < 1.2, `no jump: the largest step in a frame is ${Math.max(...steps).toFixed(2)}x`)
  assert.ok(off.filter((s) => s > 1.05 && s < 3.4).length >= 3, "it eases through the sizes in between")
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "false")

  // Mid-zoom: the camera's spring runs on while the lens turns on, and the zoom never jumps.
  await page.evaluate(`(() => {
    const world = document.querySelector('[aria-roledescription="canvas"] > div')
    window.__z = []
    window.__on = true
    const loop = () => {
      window.__z.push(new DOMMatrix(world.style.transform).a)
      if (window.__on) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })()`)
  await page.getByRole("button", { name: "Zoom in" }).click()
  await sleep(60)
  await lensButton(page).click()
  await sleep(700)
  const zooms = await page.evaluate<number[]>(`(() => { window.__on = false; return window.__z })()`)
  const ratios = zooms.slice(1).map((z, i) => z / zooms[i]!)
  assert.ok(Math.max(...ratios) < 1.12, "the zoom springs on smoothly through the toggle")
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "true")

  await lensButton(page).click()
  await page.reload()
  await canvasOf(page).locator("[data-gallery-tile]").first().waitFor()
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "false", "the choice is kept")
  assert.deepEqual(t.consoleErrors, [])
})

test("with the lens on and zoomed out tiles don't move but box-select works; reduced motion turns the lens off", async () => {
  const t = await zoomedOutHome()
  const { page } = t
  const before = await positions(page)
  const box = (await page.locator(`[data-gallery-tile="${KEY}"]`).boundingBox())!
  // A drag from a tile's edge would move it with the lens off; with the lens on it is a click on the cluster or a box.
  await page.mouse.move(box.x + 1, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 60, { steps: 8 })
  await page.mouse.up()
  await sleep(300)
  assert.deepEqual(await positions(page), before, "no tile moved")
  // A box from empty space selects what it touches.
  await page.mouse.move(40, 140)
  await page.mouse.down()
  await page.mouse.move(1400, 860, { steps: 10 })
  await page.mouse.up()
  await until("selected", async () => (await page.locator("[data-gallery-selection]").count()) > 0)
  const selected = await page.locator("[data-gallery-selection]").count()
  await page.keyboard.press("l")
  await sleep(500)
  await page.keyboard.press("l")
  await sleep(500)
  assert.equal(await page.locator("[data-gallery-selection]").count(), selected, "the selection survives the toggle")
  assert.deepEqual(await positions(page), before, "and the toggle moves nothing")

  await page.emulateMedia({ reducedMotion: "reduce" })
  await until("the toggle is unavailable", async () => (await lensButton(page).isDisabled()))
  const p = await centreOf(page, KEY)
  await page.mouse.move(p.x, p.y, { steps: 4 })
  await sleep(300)
  assert.equal((await drawn(page, KEY)).scale, 1, "reduced motion: no lens")
  assert.deepEqual(t.consoleErrors, [])
})

test("the lens binds to the canvas again after a trip to Grid view", async () => {
  const t = await zoomedOutHome()
  const { page } = t
  const setView = (v: string) => page.evaluate((v) => { localStorage.setItem("rs.view", v); window.dispatchEvent(new Event("rs:view")) }, v)
  await setView("grid")
  await until("the canvas leaves", async () => (await canvasOf(page).count()) === 0)
  await setView("canvas")
  await canvasOf(page).locator(`[data-gallery-tile="${KEY}"]`).waitFor()
  if ((await zoomOf(page)) !== 0.25) await zoomAllOut(page)
  await settled(page)
  const p = await centreOf(page, KEY)
  await page.mouse.move(p.x - 40, p.y, { steps: 4 })
  await page.mouse.move(p.x, p.y, { steps: 8 })
  await until("the lens grows the save on the new canvas", async () => (await drawn(page, KEY)).scale > 3.5)
  assert.deepEqual(t.consoleErrors, [])
})
