// The home canvas's far view in the browser (see far-view.ts): the overview with every disc and a light lens, a disc
// framed by a click on a save or a label, the full lens inside it and a click that opens, every way back, the handover to
// the DOM tiles at reading size, the lens off in both levels, the keyboard, reduced motion, and no position written.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { sleep, startApp, until, type App } from "./harness.ts"
import { library, mockLibrary } from "./site-library.ts"

let app: App
before(async () => { app = await startApp() })
after(async () => app?.stop())

const canvasOf = (page: Page) => page.locator('[aria-roledescription="canvas"]')
const worldOf = (page: Page) => canvasOf(page).locator(":scope > div").first()
const zoomOf = (page: Page) => worldOf(page).evaluate((el) => new DOMMatrix((el as HTMLElement).style.transform).a)
/** What the far view says it shows: the save a click takes, the lens's save, its scale and its size on screen, the framed disc. */
const far = (page: Page) => canvasOf(page).locator("canvas").evaluate((el) => {
  const d = (el as HTMLElement).dataset
  const [lens, scale, px] = (d.lens ?? "").split(" ")
  return { hover: d.hover ?? "", lens: lens ?? "", scale: scale ? Number(scale) : 1, px: px ? Number(px) : 0, disc: d.disc ?? "" }
})
const drawn = (page: Page) => worldOf(page).evaluate((el) => el.hasAttribute("data-drawn"))
const positions = (page: Page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>("[data-gallery-tile]")].map((el) => [el.dataset.galleryTile, `${el.style.left},${el.style.top}`])))
const lensButton = (page: Page) => page.getByRole("button", { name: "Lens", exact: true })
const open = (page: Page) => new URL(page.url()).searchParams.get("open")
const cursor = (page: Page) => canvasOf(page).getAttribute("data-gallery-cursor")

async function settled(page: Page) {
  let last = ""
  await until("the camera is at rest", async () => {
    const now = await worldOf(page).evaluate((el) => (el as HTMLElement).style.transform)
    const same = now === last
    last = now
    await sleep(120)
    return same
  })
}

async function overview(opts: { lens?: boolean; width?: number } = {}) {
  const t = await app.session({ viewport: { width: opts.width ?? 1440, height: 900 } })
  t.on("GET", /^\/api\//, mockLibrary(library()))
  await t.page.addInitScript((on) => { if (on !== undefined && !sessionStorage.getItem("seeded")) { localStorage.setItem("rs.lens", on ? "on" : "off"); sessionStorage.setItem("seeded", "1") } }, opts.lens)
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  const { page } = t
  await canvasOf(page).locator("[data-gallery-tile]").first().waitFor()
  const out = page.getByRole("button", { name: "Zoom out" })
  for (let i = 0; i < 24 && (await out.isEnabled()); i++) await out.click()
  await until("at the overview's floor", async () => !(await out.isEnabled()))
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await sleep(400)
  // Arriving on the floor, the camera centres the library.
  await settled(page)
  return t
}

/** Hover a save of a site, starting just under its label, and return where the pointer is. */
async function hoverSite(page: Page, title: string) {
  const label = canvasOf(page).getByRole("button", { name: new RegExp(`^Look inside ${title}, \\d+ saves?$`) })
  await label.waitFor()
  const box = (await label.boundingBox())!
  for (const dy of [14, 24, 36, 50, 70]) {
    for (const dx of [0, -20, 20]) {
      const p = { x: box.x + box.width / 2 + dx, y: box.y + box.height + dy }
      await page.mouse.move(p.x, p.y, { steps: 3 })
      await sleep(60)
      if ((await far(page)).hover) return p
    }
  }
  throw new Error(`no save of ${title} under its label`)
}

/** In a framed disc, a point on one of its saves near the middle of the screen. */
async function hoverFramed(page: Page) {
  for (let r = 0; r < 260; r += 26) {
    for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) {
      await page.mouse.move(720 + dx, 470 + dy, { steps: 2 })
      await sleep(60)
      if ((await cursor(page)) === "pointer") return { x: 720 + dx, y: 470 + dy }
    }
  }
  throw new Error("no save of the framed disc near the middle")
}

/** A point on empty canvas (no save, no disc) along the screen's edges. */
async function emptyPoint(page: Page) {
  for (const y of [140, 300, 460, 620, 760]) for (const x of [24, 1416]) {
    await page.mouse.move(x, y, { steps: 2 })
    await sleep(40)
    if (!(await far(page)).hover && (await cursor(page)) === "arrow") return { x, y }
  }
  throw new Error("no empty canvas at the edges")
}

test("the overview: every save is drawn in its disc, the lens is a light preview, and nothing is written", async () => {
  const t = await overview()
  const { page } = t
  assert.equal(await drawn(page), true, "below reading size the far view draws the saves")
  assert.ok((await zoomOf(page)) < 0.25, "the floor fits the whole library")
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "true", "the lens is on by default")
  const names = await canvasOf(page).locator("[data-gallery-tile]").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")))
  assert.ok(names.length > 20 && names.every(Boolean), "every save keeps a named button for keyboards and screen readers")
  const before = await positions(page)
  const writes = () => t.requests.filter((r) => r.method !== "GET" && r.path.startsWith("/api/library-positions")).length
  const written = writes()
  const p = await hoverSite(page, "Judgment Labs")
  await until("the lens previews the save", async () => (await far(page)).scale >= 1.2)
  const preview = await far(page)
  assert.ok(preview.scale <= 2.45, `the overview lens is light: ${preview.scale}x`)
  assert.equal(preview.lens, preview.hover, "the save that grows is the save a click takes")
  assert.equal(preview.disc, "", "no disc is framed yet")
  for (let i = 0; i < 20; i++) await page.mouse.move(p.x + (i % 5) * 6 - 12, p.y + (i % 4) * 5, { steps: 2 })
  assert.deepEqual(await positions(page), before, "every tile keeps its saved position")
  assert.equal(writes(), written, "the far view writes no position")
  await page.mouse.move(720, 2)
  await page.mouse.move(-1, 450)
  await until("the lens lets go when the pointer leaves", async () => (await far(page)).scale === 1)
  assert.deepEqual(t.consoleErrors, [])
})

test("a click frames the disc, the lens is full inside it, a click opens, and every way back returns to the overview", async () => {
  const t = await overview()
  const { page } = t
  const floor = await zoomOf(page)
  const preview = await (async () => { await hoverSite(page, "Judgment Labs"); await until("previewed", async () => (await far(page)).scale >= 1.2); return (await far(page)).px })()
  assert.equal(await cursor(page), "zoom-in", "a save in a disc that is not framed zooms in")
  await page.mouse.down()
  await page.mouse.up()
  await until("the disc is framed", async () => (await far(page)).disc.startsWith("domain:"))
  await settled(page)
  assert.equal(open(page), null, "the first click does not open")
  assert.ok((await zoomOf(page)) > floor * 1.3, "the camera moved in")
  const p = await hoverFramed(page)
  await until("the lens is full inside the disc: the save grows larger on screen than the overview's preview", async () => (await far(page)).px > preview * 1.3)
  const key = (await far(page)).hover
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.up()
  await until("a click on the save inside opens it", async () => open(page) === key)
  await page.getByRole("dialog").waitFor()
  await sleep(300)
  await page.keyboard.press("Escape")
  await until("closed", async () => open(page) === null)

  // Escape goes back to the overview.
  await canvasOf(page).focus()
  await page.keyboard.press("Escape")
  await until("Escape leaves the disc", async () => (await far(page)).disc === "")
  await settled(page)
  assert.ok(Math.abs((await zoomOf(page)) - floor) < 0.002, "and shows the whole library again")

  // A click on empty canvas goes back.
  await canvasOf(page).getByRole("button", { name: /^Look inside Judgment Labs/ }).click()
  await until("the label frames the disc too", async () => (await far(page)).disc.startsWith("domain:"))
  await settled(page)
  const empty = await emptyPoint(page)
  await page.mouse.move(empty.x, empty.y)
  await page.mouse.down()
  await page.mouse.up()
  await until("an empty click leaves the disc", async () => (await far(page)).disc === "")
  await settled(page)

  // Zooming out well past the framed zoom goes back.
  await canvasOf(page).getByRole("button", { name: /^Look inside Judgment Labs/ }).click()
  await until("framed", async () => (await far(page)).disc !== "")
  await settled(page)
  const framed = await zoomOf(page)
  await canvasOf(page).focus()
  await page.keyboard.press("-")
  await sleep(100)
  assert.ok((await far(page)).disc, "one step out stays in the disc")
  await page.keyboard.press("-")
  await until("zooming out leaves the disc", async () => (await far(page)).disc === "")
  assert.ok((await zoomOf(page)) < framed * 0.7 + 0.01)
  assert.deepEqual(t.consoleErrors, [])
})

test("at reading size the DOM tiles take over, the framed disc's neighbours stay dim, and tiles move only there", async () => {
  const t = await overview()
  const { page } = t
  const before = await positions(page)
  // Far out, a drag from a save is a box, never a move.
  const p = await hoverSite(page, "Judgment Labs")
  await page.mouse.down()
  await page.mouse.move(p.x + 60, p.y + 40, { steps: 6 })
  await page.mouse.up()
  await sleep(200)
  assert.deepEqual(await positions(page), before, "no tile moved far out")
  await canvasOf(page).getByRole("button", { name: /^Look inside Stripe/ }).click()
  await until("framed", async () => (await far(page)).disc !== "")
  await settled(page)
  const disc = (await far(page)).disc
  await page.getByRole("button", { name: "Zoom in" }).click()
  await page.getByRole("button", { name: "Zoom in" }).click()
  await page.getByRole("button", { name: "Zoom in" }).click()
  await settled(page)
  if ((await zoomOf(page)) < 0.75) {
    await page.getByRole("button", { name: "Zoom in" }).click()
    await settled(page)
  }
  assert.equal(await drawn(page), false, "at reading size the DOM tiles show the field")
  assert.equal((await far(page)).disc, disc, "the disc stays framed")
  const opacities = await canvasOf(page).locator("[data-gallery-tile]").evaluateAll((els) => els.map((el) => ({ key: (el as HTMLElement).dataset.galleryTile!, opacity: Number(getComputedStyle(el).opacity) })))
  assert.ok(opacities.some((o) => o.key.includes("stripe") && o.opacity === 1), "the framed disc's saves are fully visible")
  assert.ok(opacities.some((o) => !o.key.includes("stripe") && o.opacity < 0.2), "its neighbours stay dimmed")
  await page.getByRole("button", { name: "Zoom out" }).click()
  await page.getByRole("button", { name: "Zoom out" }).click()
  await settled(page)
  assert.equal(await drawn(page), true, "back under reading size the far view draws again")
  assert.deepEqual(t.consoleErrors, [])
})

test("lens off: nothing grows, the save a click takes is outlined, a click frames and a click inside opens", async () => {
  const t = await overview({ lens: false })
  const { page } = t
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "false")
  await hoverSite(page, "Linear")
  await sleep(400)
  const state = await far(page)
  assert.equal(state.scale, 1, "lens off: nothing grows")
  assert.ok(state.hover, "the save under the pointer is still picked, with a generous target")
  await page.mouse.down()
  await page.mouse.up()
  await until("the click frames the disc", async () => (await far(page)).disc !== "")
  await settled(page)
  await hoverFramed(page)
  const key = (await far(page)).hover
  assert.equal((await far(page)).scale, 1)
  await page.mouse.down()
  await page.mouse.up()
  await until("a click inside opens", async () => open(page) === key)
  assert.deepEqual(t.consoleErrors, [])
})

test("keyboard: saves and discs are named, the arrows move between drawn saves, Enter frames at once and then opens", async () => {
  const t = await overview()
  const { page } = t
  assert.ok(await canvasOf(page).getByRole("button", { name: /^Look inside .+, \d+ saves?$/ }).count() >= 3, "every disc's label says what it does and how many saves it holds")
  let focused = ""
  for (let i = 0; i < 40 && !focused; i++) {
    await page.keyboard.press("Tab")
    focused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.galleryTile ?? "")
  }
  assert.ok(focused, "Tab reaches the saves in the far view")
  await page.keyboard.press("ArrowRight")
  const next = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.galleryTile ?? "")
  assert.ok(next && next !== focused, "an arrow moves the focus to the next drawn save")
  const zoom = await zoomOf(page)
  await page.keyboard.press("Enter")
  await until("Enter frames the save's disc", async () => (await far(page)).disc !== "")
  assert.notEqual(await zoomOf(page), zoom, "at once: keyboard camera moves are instant")
  assert.equal(open(page), null)
  await page.keyboard.press("Enter")
  await until("Enter again opens the save", async () => open(page) === next)
  assert.deepEqual(t.consoleErrors, [])
})

test("the toggle eases both ways mid-hover, is kept across a reload; reduced motion turns it off and changes levels at once", async () => {
  const t = await overview()
  const { page } = t
  await hoverSite(page, "Judgment Labs")
  await until("lensed", async () => (await far(page)).scale >= 1.2)
  await page.evaluate(`(() => {
    const el = document.querySelector('[aria-roledescription="canvas"] canvas')
    window.__s = []
    window.__on = true
    const loop = () => {
      const l = el.dataset.lens
      window.__s.push(l ? Number(l.split(" ")[1]) : 1)
      if (window.__on) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })()`)
  await page.keyboard.press("l")
  await until("off: the save is back to its size", async () => (await far(page)).scale === 1)
  const off = await page.evaluate<number[]>(`(() => { window.__on = false; return window.__s })()`)
  const steps = off.slice(1).map((s, i) => off[i]! - s)
  assert.ok(steps.every((d) => d >= -0.11), "it shrinks without bouncing back")
  assert.ok(off.filter((s) => s > 1.1 && s < 2.2).length >= 3, "it eases through the sizes in between")
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "false")
  await page.keyboard.press("l")
  await until("on again", async () => (await far(page)).scale >= 1.2)

  // A trip to Grid view and back: the far view binds to the new canvas.
  const setView = (v: string) => page.evaluate((v) => { localStorage.setItem("rs.view", v); window.dispatchEvent(new Event("rs:view")) }, v)
  await setView("grid")
  await until("the canvas leaves", async () => (await canvasOf(page).count()) === 0)
  await setView("canvas")
  await canvasOf(page).locator("[data-gallery-tile]").first().waitFor()
  await lensButton(page).click()
  await page.reload()
  await canvasOf(page).locator("[data-gallery-tile]").first().waitFor()
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "false", "the choice is kept")

  await page.emulateMedia({ reducedMotion: "reduce" })
  await until("the toggle is unavailable", async () => (await lensButton(page).isDisabled()))
  const out = page.getByRole("button", { name: "Zoom out" })
  for (let i = 0; i < 24 && (await out.isEnabled()); i++) await out.click()
  const label = canvasOf(page).getByRole("button", { name: /^Look inside Stripe/ })
  await label.click()
  const at = await zoomOf(page)
  await sleep(500)
  assert.equal(await zoomOf(page), at, "reduced motion: the level changes at once")
  assert.ok((await far(page)).disc)
  assert.deepEqual(t.consoleErrors, [])
})

test("box-select in the far view takes the drawn saves it touches, and the selection survives the toggle", async () => {
  const t = await overview()
  const { page } = t
  const empty = await emptyPoint(page)
  await page.mouse.move(empty.x, empty.y)
  await page.mouse.down()
  await page.mouse.move(720, 450, { steps: 10 })
  await page.mouse.up()
  const pressed = () => canvasOf(page).locator('[data-gallery-tile][aria-pressed="true"]').count()
  await until("selected", async () => (await pressed()) > 0)
  const selected = await pressed()
  await page.keyboard.press("l")
  await sleep(400)
  await page.keyboard.press("l")
  await sleep(400)
  assert.equal(await pressed(), selected, "the selection survives the toggle")
  assert.deepEqual(t.consoleErrors, [])
})

test("zooming out onto the floor from anywhere ends with the whole library centred", async () => {
  const t = await overview()
  const { page } = t
  const floor = await zoomOf(page)
  const offset = () => worldOf(page).evaluate((el) => { const m = new DOMMatrix((el as HTMLElement).style.transform); return { x: m.e, y: m.f } })
  const home = await offset()
  await canvasOf(page).focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press("=")
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowLeft")
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowUp")
  assert.notDeepEqual(await offset(), home, "the view moved off the overview")
  while (await page.getByRole("button", { name: "Zoom out" }).isEnabled()) await page.keyboard.press("-")
  await until("back on the floor", async () => Math.abs((await zoomOf(page)) / floor - 1) < 0.01)
  await until("the camera centres the library", async () => {
    const now = await offset()
    return Math.abs(now.x - home.x) < 2 && Math.abs(now.y - home.y) < 2
  })
  assert.deepEqual(t.consoleErrors, [])
})
