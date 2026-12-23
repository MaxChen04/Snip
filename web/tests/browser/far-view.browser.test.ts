// The home canvas's far view (see far-view.ts) in the browser.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { LENS_MIN, LENS_SIZE } from "../../src/components/canvas/fisheye.ts"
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
  let still = 0
  await until("the camera is at rest", async () => {
    const now = await worldOf(page).evaluate((el) => (el as HTMLElement).style.transform)
    still = now === last ? still + 1 : 0
    last = now
    if (still >= 2) return true
    await sleep(100)
    return false
  })
}

async function overview(opts: { lens?: boolean; width?: number; dpr?: number; files?: (page: Page) => Promise<void> } = {}) {
  const t = await app.session({ viewport: { width: opts.width ?? 1440, height: 900 }, deviceScaleFactor: opts.dpr })
  t.on("GET", /^\/api\//, mockLibrary(library()))
  await opts.files?.(t.page)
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
  const label = canvasOf(page).getByRole("button", { name: new RegExp(`^Zoom to ${title}, \\d+ saves?$`) })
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
    // Not on what stands over the canvas, such as the message drawer: the library has a capture running.
    const onCanvas = await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('[aria-roledescription="canvas"]'), [x, y])
    if (onCanvas && !(await far(page)).hover && (await cursor(page)) === "arrow") return { x, y }
  }
  throw new Error("no empty canvas at the edges")
}

test("the overview: every save is drawn in its disc, the lens is a light preview, and nothing is written", async () => {
  const t = await overview()
  const { page } = t
  assert.equal(await drawn(page), true, "below reading size the far view draws the saves")
  const floor = await zoomOf(page)
  assert.ok(floor <= 0.25 && floor * 240 >= 56 - 0.01, `the floor fits the whole library with its saves at least 56 px wide (${(floor * 100).toFixed(1)}%)`)
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "true", "the lens is on by default")
  const names = await canvasOf(page).locator("[data-gallery-tile]").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")))
  assert.ok(names.length > 20 && names.every(Boolean), "every save keeps a named button for keyboards and screen readers")
  const before = await positions(page)
  const writes = () => t.requests.filter((r) => r.method !== "GET" && r.path.startsWith("/api/library-positions")).length
  const written = writes()
  const p = await hoverSite(page, "Judgment Labs")
  await until("the lens previews the save", async () => (await far(page)).scale >= 1.2)
  const preview = await far(page)
  // The overview lens grows to LENS_SIZE.overview wide, capped in either dimension by LENS_SIZE.bound of the shorter side.
  const maxScale = Math.max(LENS_MIN, LENS_SIZE.overview / (240 * floor))
  const maxPx = LENS_SIZE.bound * 900
  assert.ok(preview.scale <= maxScale + 0.05 && preview.px <= maxPx + 1, `the overview lens stays within its bounds: ${preview.scale}x, ${preview.px} px (max ${maxScale.toFixed(2)}x, ${maxPx} px)`)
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

/** Fixture captures with text (a tall light page, a tall dark one, a wide section), served for every save. */
async function textFiles(page: Page) {
  // The functions evaluated below have inner helpers, which tsx names with a helper the page lacks.
  await page.addInitScript("globalThis.__name = (f) => f")
  const gen = await page.context().newPage()
  await gen.evaluate("globalThis.__name = (f) => f")
  const files = await gen.evaluate(async () => {
    const make = async (w: number, h: number, dark: boolean) => {
      const c = new OffscreenCanvas(w, h), x = c.getContext("2d")!
      x.fillStyle = dark ? "#111418" : "#ffffff"
      x.fillRect(0, 0, w, h)
      x.fillStyle = dark ? "#f2f2f2" : "#111111"
      x.font = "bold 96px sans-serif"
      x.fillText("Ship faster", 48, 140)
      x.font = "44px sans-serif"
      for (let y = 240; y < h; y += 64) x.fillText("Every page you save, readable at a glance.", 48, y)
      const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer())
      let s = ""
      for (const b of bytes) s += String.fromCharCode(b)
      return btoa(s)
    }
    return { light: await make(960, 2400, false), dark: await make(960, 2400, true), wide: await make(1440, 600, false) }
  })
  await gen.close()
  const png = (b64: string) => Buffer.from(b64, "base64")
  await page.route(/\/files\//, (route) => {
    const path = new URL(route.request().url()).pathname
    const body = /\/s\d\.png$/.test(path) ? files.wide : Number(path.match(/\/(\d+)\/thumb\.png$/)?.[1] ?? 0) % 2 ? files.dark : files.light
    return route.fulfill({ status: 200, contentType: "image/png", body: png(body) })
  })
}

/**
 * The drawn saves against each file cropped as its DOM tile crops it, at device px. sharpness is edge energy over the
 * reference's (1 is as sharp as the file; an upscaled copy scores well under), difference the mean per-pixel difference.
 * A save the lens grows is measured at its drawn size around its tile's centre.
 */
const measure = (page: Page) => canvasOf(page).locator("canvas").evaluate(async (el) => {
  const canvas = el as HTMLCanvasElement
  const dpr = canvas.width / canvas.getBoundingClientRect().width
  const box = canvas.getBoundingClientRect()
  const ctx = canvas.getContext("2d")!
  const [lensKey, , lensPx] = (canvas.dataset.lens ?? "").split(" ")
  const energy = (d: Uint8ClampedArray, w: number, h: number) => {
    let e = 0
    const lum = (i: number) => 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
      const i = (y * w + x) * 4
      e += Math.abs(lum(i) - lum(i + 4)) + Math.abs(lum(i) - lum(i + w * 4))
    }
    return e / (w * h)
  }
  const out: { key: string; px: number; sharpness: number; difference: number }[] = []
  for (const tile of document.querySelectorAll<HTMLElement>("[data-gallery-tile]")) {
    const src = tile.querySelector("img")?.getAttribute("src")
    if (!src) continue
    const key = tile.dataset.galleryTile!
    const r = tile.getBoundingClientRect()
    let x = r.left - box.left, y = r.top - box.top, w = r.width, h = r.height
    if (key === lensKey) {
      const long = Number(lensPx), s = long / Math.max(w, h)
      x += (w - w * s) / 2
      y += (h - h * s) / 2
      w *= s
      h *= s
    } else if (lensKey) continue
    // Inside the rounded corners and the edge stroke.
    const inset = Math.max(3, w * 0.04)
    const dx = Math.round((x + inset) * dpr), dy = Math.round((y + inset) * dpr)
    const dw = Math.round((w - 2 * inset) * dpr), dh = Math.round((h - 2 * inset) * dpr)
    if (dw < 24 || dh < 16 || dx < 0 || dy < 0 || dx + dw > canvas.width || dy + dh > canvas.height) continue
    const img = new Image()
    img.src = src
    await img.decode()
    const aspect = w / h
    const sw = img.naturalWidth / img.naturalHeight > aspect ? img.naturalHeight * aspect : img.naturalWidth
    const sh = sw / aspect
    const sx = (img.naturalWidth - sw) / 2, sy = key.startsWith("image:") ? (img.naturalHeight - sh) / 2 : 0
    const fw = Math.round(w * dpr), fh = Math.round(h * dpr)
    const rc = new OffscreenCanvas(fw, fh).getContext("2d")!
    rc.imageSmoothingQuality = "high"
    rc.drawImage(img, sx, sy, sw, sh, 0, 0, fw, fh)
    const ox = dx - Math.round(x * dpr), oy = dy - Math.round(y * dpr)
    const want = rc.getImageData(ox, oy, dw, dh).data
    const got = ctx.getImageData(dx, dy, dw, dh).data
    let diff = 0
    for (let i = 0; i < got.length; i += 4) diff += (Math.abs(got[i]! - want[i]!) + Math.abs(got[i + 1]! - want[i + 1]!) + Math.abs(got[i + 2]! - want[i + 2]!)) / 3
    out.push({ key, px: Math.round(w), sharpness: energy(got, dw, dh) / Math.max(1e-6, energy(want, dw, dh)), difference: diff / (got.length / 4) })
  }
  return out
})

async function sharpEverywhere(page: Page, label: string, least: number) {
  await until("the lens is at rest", async () => (await far(page)).scale === 1 || label.includes("lens"))
  let last: Awaited<ReturnType<typeof measure>> = []
  await until(`${label}: every save is drawn as sharp as the screen allows, whole at its tile's rect`, async () => {
    last = await measure(page)
    return last.length >= least && last.every((m) => m.sharpness >= 0.6 && m.difference < 30)
  }, 12000).catch((e) => { if (!process.env.FAR_LOG) throw new Error(`${e.message}: ${JSON.stringify(last.filter((m) => m.sharpness < 0.6 || m.difference >= 30).slice(0, 4))} of ${last.length}`) })
  if (process.env.FAR_LOG) {
    const q = (f: (m: (typeof last)[number]) => number) => { const v = last.map(f).sort((a, b) => a - b); return [v[0], v[v.length >> 1], v.at(-1)].map((x) => x?.toFixed(2)).join("/") }
    console.log(`FARLOG ${label}: n=${last.length} px=${q((m) => m.px)} sharpness=${q((m) => m.sharpness)} difference=${q((m) => m.difference)}`)
  }
  return last
}

test("at 2x, every save is drawn whole at its DOM tile's rect from a copy as sharp as the screen: overview, disc, lens, band", async () => {
  const t = await overview({ dpr: 2, files: textFiles })
  const { page } = t
  await page.mouse.move(-1, 450)
  await sharpEverywhere(page, "the overview", 20)
  await canvasOf(page).getByRole("button", { name: /^Zoom to Judgment Labs/ }).click()
  await until("framed", async () => (await far(page)).disc !== "")
  await settled(page)
  await page.mouse.move(-1, 450)
  await sharpEverywhere(page, "inside a disc", 20)
  await hoverFramed(page)
  await until("the lens has grown its save", async () => (await far(page)).px >= 200)
  await sleep(500)
  const lensed = await sharpEverywhere(page, "under the lens", 1)
  assert.ok(lensed[0]!.px >= 200, `the lens's save is ${lensed[0]!.px} px`)
  await page.mouse.move(-1, 450)
  await canvasOf(page).focus()
  for (let i = 0; i < 8 && !(await worldOf(page).evaluate((el) => el.hasAttribute("data-band"))); i++) {
    await page.keyboard.press("=")
    await settled(page)
  }
  assert.ok(await worldOf(page).evaluate((el) => el.hasAttribute("data-band")), "in the handover band")
  await sharpEverywhere(page, "in the handover band", 12)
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
  await canvasOf(page).getByRole("button", { name: /^Zoom to Judgment Labs/ }).click()
  await until("the label frames the disc too", async () => (await far(page)).disc.startsWith("domain:"))
  await settled(page)
  const empty = await emptyPoint(page)
  await page.mouse.move(empty.x, empty.y)
  await page.mouse.down()
  await page.mouse.up()
  await until("an empty click leaves the disc", async () => (await far(page)).disc === "")
  await settled(page)

  // Zooming out well past the framed zoom goes back.
  await canvasOf(page).getByRole("button", { name: /^Zoom to Judgment Labs/ }).click()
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
  await canvasOf(page).getByRole("button", { name: /^Zoom to Stripe/ }).click()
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
  assert.ok(await canvasOf(page).getByRole("button", { name: /^Zoom to .+, \d+ saves?$/ }).count() >= 3, "every disc's label says what it does and how many saves it holds")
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
  let grown = 0
  await until("the lens has finished growing", async () => {
    const now = (await far(page)).scale
    const same = now === grown
    grown = now
    await sleep(120)
    return same
  })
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
  assert.ok(steps.every((d) => d >= -0.11), `it shrinks without bouncing back: ${off.join(" ")}`)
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
  const label = canvasOf(page).getByRole("button", { name: /^Zoom to Stripe/ })
  const before = await zoomOf(page)
  await page.evaluate(`(() => {
    const world = document.querySelector('[aria-roledescription="canvas"] > div')
    window.__zooms = [new DOMMatrix(world.style.transform).a]
    window.__trackZoom = true
    const tick = () => {
      const z = new DOMMatrix(world.style.transform).a
      if (z !== window.__zooms[window.__zooms.length - 1]) window.__zooms.push(z)
      if (window.__trackZoom) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })()`)
  await label.click()
  // Pointer single-click defers briefly so a double-click on the tag can open delete instead.
  await until("the level changes", async () => (await zoomOf(page)) !== before)
  const at = await zoomOf(page)
  await sleep(500)
  const zooms = await page.evaluate<number[]>(`(() => { window.__trackZoom = false; return window.__zooms })()`)
  assert.deepEqual(zooms, [before, at], `reduced motion: the level changes at once (${zooms.join(" -> ")})`)
  assert.equal(await zoomOf(page), at, "reduced motion: the level stays settled")
  assert.ok((await far(page)).disc)
  assert.deepEqual(t.consoleErrors, [])
})

test("L says what it did and the button shows it; typing on after Escape in search goes back to search, not to L", async () => {
  const t = await overview()
  const { page } = t
  const toast = (text: string) => page.getByText(text, { exact: true })
  const search = page.getByRole("combobox", { name: /^Search your saves/ })
  await search.click()
  await page.keyboard.type("alpha")
  await search.press("Escape")
  assert.equal(await search.evaluate((el) => el === document.activeElement), false, "Escape leaves search")
  await page.keyboard.type("lol")
  assert.equal(await search.inputValue(), "alphalol", "the letters typed after Escape land in search")
  assert.equal(await search.evaluate((el) => el === document.activeElement), true)
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "true", "and never reach the lens's L")
  assert.equal(await page.evaluate(() => localStorage.getItem("rs.lens")), null)

  await search.press("Escape")
  const empty = await emptyPoint(page)
  await page.mouse.click(empty.x, empty.y)
  await page.keyboard.press("l")
  await toast("Lens off · L to turn on").waitFor()
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "false")
  await page.keyboard.press("l")
  await toast("Lens on · L to turn off").waitFor()
  assert.equal(await toast("Lens off · L to turn on").count(), 0, "the latest toggle replaces the last toast")
  assert.equal(await lensButton(page).getAttribute("aria-pressed"), "true")

  const hairline = () => lensButton(page).evaluate((el) => getComputedStyle(el).boxShadow.includes("1px inset"))
  await until("on carries a hairline", hairline)
  await lensButton(page).click()
  await until("the button turns off", async () => (await lensButton(page).getAttribute("aria-pressed")) === "false")
  await page.mouse.move(empty.x, empty.y)
  await until("off has no hairline", async () => !(await hairline()))
  await lensButton(page).hover()
  await sleep(400)
  assert.equal(await hairline(), false, "nor does a hover over off")
  assert.equal(await toast("Lens off · L to turn on").count(), 0, "a click shows its state on the button, not in a toast")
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

for (const input of ["key", "wheel"] as const) test(`another zoom out (${input}) while the camera centres the library on the floor leaves it to finish without a pause`, async () => {
  const t = await overview()
  const { page } = t
  const offset = () => worldOf(page).evaluate((el) => { const m = new DOMMatrix((el as HTMLElement).style.transform); return { x: m.e, y: m.f } })
  const home = await offset()
  await canvasOf(page).focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press("=")
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowLeft")
  while (await page.getByRole("button", { name: "Zoom out" }).isEnabled()) await page.keyboard.press("-")
  // On the floor (keyboard zoom is instant) the library is off centre. In the first frame the camera moves to centre it,
  // one more zoom out lands (a key, or a pinch's ctrl-wheel), and from then on every frame counts how long it stands still.
  assert.ok(Math.abs((await offset()).x - home.x) > 20, "the library is off centre on arriving at the floor")
  // The function below has inner helpers, which tsx names with a helper the page lacks.
  await page.evaluate("globalThis.__name = (f) => f")
  await page.evaluate(({ input, home }) => {
    const el = document.querySelector('[aria-roledescription="canvas"]') as HTMLElement
    const world = el.querySelector(":scope > div") as HTMLElement
    const parked = world.style.transform
    let last = parked, still = 0, stillest = 0
    const count = () => {
      const now = world.style.transform
      const m = new DOMMatrix(now)
      if (Math.abs(m.e - home.x) < 2 && Math.abs(m.f - home.y) < 2) return
      still = now === last ? still + 1 : 0
      stillest = Math.max(stillest, still)
      last = now
      el.dataset.stillest = String(stillest)
      requestAnimationFrame(count)
    }
    const watch = () => {
      if (world.style.transform === parked) return requestAnimationFrame(watch)
      if (input === "key") el.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true }))
      else el.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, ctrlKey: true, clientX: 720, clientY: 450, bubbles: true, cancelable: true }))
      el.dataset.pressedMidway = "1"
      last = world.style.transform
      requestAnimationFrame(count)
    }
    requestAnimationFrame(watch)
  }, { input, home })
  await until("one more zoom out lands while the camera centres", async () => (await canvasOf(page).getAttribute("data-pressed-midway")) === "1")
  await until("the camera still centres the library", async () => {
    const now = await offset()
    return Math.abs(now.x - home.x) < 2 && Math.abs(now.y - home.y) < 2
  })
  if (input === "key") {
    const before = Number(await canvasOf(page).getAttribute("data-stillest"))
    assert.ok(before < 4, `the centring never pauses on its way: ${before} frames standing still`)
  }
  assert.deepEqual(t.consoleErrors, [])
})

test("zooming in and straight back out while the camera centres the library on the floor still centres it", async () => {
  const t = await overview()
  const { page } = t
  const offset = () => worldOf(page).evaluate((el) => { const m = new DOMMatrix((el as HTMLElement).style.transform); return { x: m.e, y: m.f } })
  const home = await offset()
  await canvasOf(page).focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press("=")
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowLeft")
  while (await page.getByRole("button", { name: "Zoom out" }).isEnabled()) await page.keyboard.press("-")
  assert.ok(Math.abs((await offset()).x - home.x) > 20, "the library is off centre on arriving at the floor")
  await page.evaluate("globalThis.__name = (f) => f")
  // In the first frame the camera moves to centre the library, a zoom in takes the camera and a zoom out returns.
  await canvasOf(page).evaluate((el) => {
    const world = el.querySelector(":scope > div") as HTMLElement
    const parked = world.style.transform
    const watch = () => {
      if (world.style.transform === parked) return requestAnimationFrame(watch)
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "=", bubbles: true }))
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true }))
      el.dataset.pressedMidway = "1"
    }
    requestAnimationFrame(watch)
  })
  await until("in and out land while the camera centres", async () => (await canvasOf(page).getAttribute("data-pressed-midway")) === "1")
  await until("the camera centres the library again", async () => {
    const now = await offset()
    return Math.abs(now.x - home.x) < 2 && Math.abs(now.y - home.y) < 2
  })
  assert.deepEqual(t.consoleErrors, [])
})

test("a site's label says it zooms, and a framed disc has the same Back to All saves as a website", async () => {
  const t = await overview()
  const { page } = t
  const floor = await zoomOf(page)
  const label = canvasOf(page).getByRole("button", { name: /^Zoom to Judgment Labs, \d+ saves?$/ })
  assert.match((await label.getAttribute("title"))!, /^Zoom to /)
  assert.ok(await label.locator("svg").count() >= 1, "the magnifier")
  const back = page.getByRole("button", { name: "Back to All saves" })
  assert.equal(await back.count(), 0, "the overview is All saves already")
  await label.click()
  await until("framed", async () => (await far(page)).disc.startsWith("domain:"))
  await settled(page)
  assert.equal(new URL(page.url()).searchParams.get("site"), null, "a camera move, not a website")
  await back.click()
  await until("Back leaves the disc", async () => (await far(page)).disc === "")
  await settled(page)
  assert.ok(Math.abs((await zoomOf(page)) - floor) < 0.002, "and shows the whole library again")
  await label.click()
  await until("framed again", async () => (await far(page)).disc.startsWith("domain:"))
  await settled(page)
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click()
  await settled(page)
  if ((await zoomOf(page)) < 0.75) {
    await page.getByRole("button", { name: "Zoom in" }).click()
    await settled(page)
  }
  assert.equal(await drawn(page), false, "at reading size")
  await back.click()
  await until("Back from reading size leaves the disc", async () => (await back.count()) === 0)
  await settled(page)
  assert.ok(Math.abs((await zoomOf(page)) - floor) < 0.002, "Back from reading size also shows the whole library")
  assert.deepEqual(t.consoleErrors, [])
})
