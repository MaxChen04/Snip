import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { image, reference, savedPage, startApp, until, type App } from "./harness.ts"
import { mockLibrary, oneSite } from "./site-library.ts"

let app: App
/** How many drawn pixels of the far view are under a box on the screen. */
const drawnUnder = (page: import("playwright").Page, box: { x: number; y: number; width: number; height: number }) => page.evaluate((b) => {
  const el = document.querySelector<HTMLCanvasElement>('[aria-roledescription="canvas"] canvas')!
  const r = el.getBoundingClientRect(), s = el.width / r.width
  const x = Math.round((b.x - r.left + 2) * s), y = Math.round((b.y - r.top + 2) * s)
  const data = el.getContext("2d")!.getImageData(x, y, Math.max(1, Math.round((b.width - 4) * s)), Math.max(1, Math.round((b.height - 4) * s))).data
  let n = 0
  for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n++
  return n
}, box)
before(async () => { app = await startApp() })
after(async () => app?.stop())

test("zoomed-out site labels frame the main cluster's disc, and F frames a selection or recenters", async () => {
  const r = reference({ domain: "atlas.example", title: "Atlas Studio", pageCount: 3 })
  const t = await app.session({
    viewport: { width: 1440, height: 900 },
    state: {
      libraryPositions: { version: 1, positions: [
        { kind: "page", id: "one", x: -232, y: -80 },
        { kind: "page", id: "two", x: 24, y: -80 },
        { kind: "page", id: "outlier", x: 1350, y: -180 },
      ] },
    },
  })
  const lib = oneSite(r, [
    savedPage({ id: "one", title: "Atlas main", path: "/", createdAt: "2026-01-03T00:00:00Z" }),
    savedPage({ id: "two", title: "Atlas catalogue", path: "/catalogue", createdAt: "2026-01-02T00:00:00Z" }),
    savedPage({ id: "outlier", title: "Atlas scratch", path: "/scratch", createdAt: "2026-01-01T00:00:00Z" }),
  ])
  t.on("GET", /^\/api\//, mockLibrary(lib))
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  const { page } = t
  const canvas = page.locator('[aria-roledescription="canvas"]')
  const tile = (id: string) => canvas.locator(`[data-gallery-tile="page:${id}"]`)
  const label = canvas.getByRole("button", { name: "Look inside Atlas Studio, 2 saves" })
  const view = () => canvas.locator(":scope > div").first().evaluate((el) => {
    const { a, e, f } = new DOMMatrix(getComputedStyle(el).transform)
    return { zoom: a, x: e, y: f }
  })
  await tile("one").waitFor()
  const initial = await view()
  assert.equal(initial.zoom, 1)
  assert.equal(await label.count(), 0)
  const zoomOut = page.getByRole("button", { name: "Zoom out" })
  for (let i = 0; i < 5; i++) await zoomOut.click()
  assert.ok((await view()).zoom >= 0.3)
  assert.equal(await label.count(), 0)
  await zoomOut.click()
  await label.waitFor()
  assert.ok((await view()).zoom < 0.3)
  assert.equal(await label.count(), 1, "a scattered site has a single label")
  assert.equal(await label.locator("svg, img, [aria-hidden=true]").count() > 0, true, "the label has a site icon")
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const beforeSpring = await label.evaluate((button) => {
    const world = button.parentElement!
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
    return new DOMMatrix(world.style.transform).a
  })
  assert.ok(beforeSpring < 0.3, "pointer framing starts a spring instead of jumping immediately")
  const disc = () => canvas.locator("canvas").evaluate((el) => (el as HTMLElement).dataset.disc ?? "")
  await until("the main cluster's disc is framed", async () => (await disc()) === "domain:atlas.example")
  await label.waitFor({ state: "detached" })
  let settledAt = 0
  await until("the camera is at rest", async () => {
    const z = (await view()).zoom
    const same = z === settledAt
    settledAt = z
    await new Promise((r) => setTimeout(r, 120))
    return same
  })
  for (const id of ["one", "two"]) {
    const box = (await tile(id).boundingBox())!
    assert.ok(box.x > 0 && box.x + box.width < 1440, `${id} is inside the framed region`)
  }
  // The outlier is a disc of its own: framing the main cluster dims it.
  if (await tile("outlier").count()) assert.ok(Number(await tile("outlier").evaluate((el) => getComputedStyle(el).opacity)) < 0.2)

  for (const key of ["Enter", "Space"]) {
    await page.emulateMedia({ reducedMotion: "reduce" })
    for (let i = 0; i < 10 && (await zoomOut.isEnabled()); i++) await zoomOut.click()
    await label.waitFor()
    await page.emulateMedia({ reducedMotion: "no-preference" })
    const from = (await view()).zoom
    await label.evaluate((button) => {
      const world = button.parentElement!
      delete document.body.dataset.zoomOnLabelActivation
      window.addEventListener("click", () => {
        document.body.dataset.zoomOnLabelActivation = String(new DOMMatrix(world.style.transform).a)
      }, { once: true })
    })
    await label.press(key)
    assert.ok(Number(await page.locator("body").getAttribute("data-zoom-on-label-activation")) > from * 1.5, `${key} frames before the next animation frame`)
  }

  await page.emulateMedia({ reducedMotion: "reduce" })
  await canvas.press("f")
  assert.deepEqual(await view(), initial)
  await tile("two").press("Shift+Space")
  assert.equal(await tile("two").getAttribute("aria-pressed"), "true")
  await tile("two").press("f")
  const fit = await view()
  assert.ok(fit.zoom > 1)
  const box = (await tile("two").boundingBox())!
  assert.ok(Math.abs(box.x + box.width / 2 - 720) < 1)
  assert.ok(Math.abs(box.y + box.height / 2 - 450) < 1)
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("overview labels have phone-sized text and hit areas at 700px", async () => {
  const ref = reference({ title: "Atlas", pageCount: 1 })
  const t = await app.session({ viewport: { width: 700, height: 820 } })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [savedPage()])))
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  const label = t.page.getByRole("button", { name: "Look inside Atlas, 1 save" })
  await t.page.locator("[data-gallery-tile]").first().waitFor()
  await t.page.getByRole("button", { name: /^Zoom options/ }).click()
  for (let i = 0; i < 6; i++) await t.page.getByRole("menuitem", { name: /^Zoom out/ }).click()
  await t.page.keyboard.press("Escape")
  await label.waitFor()
  const box = (await label.boundingBox())!
  assert.ok(box.width >= 44 && box.height >= 44, `touch target is ${box.width} × ${box.height}`)
  const paintedFontSize = await label.evaluate((el) => {
    const button = el as HTMLElement
    return Number.parseFloat(getComputedStyle(button).fontSize) * button.getBoundingClientRect().height / button.offsetHeight
  })
  assert.ok(paintedFontSize >= 15, `painted font size is ${paintedFontSize}px`)
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})

test("stacked sites use clear sides at overview zoom without covering tiles or another label", async () => {
  const sites = ["Forma", "Studio North", "Highland", "Outline"].map((title, i) => reference({
    id: `site${i}`, title, domain: `site${i}.example`, pageCount: 2,
  }))
  const lib = oneSite(sites[0]!, [])
  lib.references = sites
  lib.pages = sites.flatMap((site, i) => [0, 1].map((j) => savedPage({
    id: `page${i}-${j}`, title: `${site.title} ${j + 1}`, path: `/${j + 1}`, referenceId: site.id,
    createdAt: new Date(Date.UTC(2026, 0, 1) - (i * 2 + j) * 60_000).toISOString(),
  })))
  const positions = lib.pages.map((p, i) => ({
    kind: "page" as const, id: p.id, x: i >= 6 ? -632 : -120,
    y: [-510, -344, -122, 44, 266, 432, -122, 44][i]!,
  }))
  const t = await app.session({
    viewport: { width: 1440, height: 900 },
    state: { libraryPositions: { version: 1, positions } },
  })
  t.on("GET", /^\/api\//, mockLibrary(lib))
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  const canvas = t.page.locator('[aria-roledescription="canvas"]')
  const tiles = canvas.locator("[data-gallery-tile]")
  const labels = canvas.getByRole("button", { name: /^Look inside .*, \d+ saves?$/ })
  await tiles.first().waitFor()
  const zoomOut = t.page.getByRole("button", { name: "Zoom out" })
  for (let i = 0; i < 6; i++) await zoomOut.click()

  for (const zoom of [26, 25]) {
    await t.page.getByRole("button", { name: `Zoom ${zoom}%, reset to 100%` }).waitFor()
    await until("each site has a label in a clear spot", async () => (await labels.count()) === 4)
    assert.equal(await tiles.count(), 8)
    const labelBoxes = await Promise.all((await labels.all()).map((label) => label.boundingBox()))
    const overlaps = (a: NonNullable<(typeof labelBoxes)[number]>, b: NonNullable<(typeof labelBoxes)[number]>) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
    for (const [i, label] of labelBoxes.entries()) {
      assert.ok(label)
      assert.equal(await drawnUnder(t.page, label), 0, `label ${i + 1} covers no drawn save at ${zoom}%`)
      assert.ok(labelBoxes.slice(i + 1).every((other) => other && !overlaps(label, other)), `label ${i + 1} covers no other label at ${zoom}%`)
    }
    if (zoom === 26) await zoomOut.click()
  }
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})

test("a site whose save was moved in among uploaded images keeps its place: its label covers no save, and the save frames its disc", async () => {
  const r = reference({ title: "Enclosed site", pageCount: 1 })
  const lib = oneSite(r, [savedPage()])
  const surroundings = [
    [-376, -271], [-120, -271], [136, -271],
    [-376, -90], [136, -90],
    [-376, 91], [-120, 91], [136, 91],
  ]
  const images = surroundings.map((_, i) => image({ id: `wall${i}`, title: `Wall ${i}` }))
  const AWAY = 1400
  const t = await app.session({
    state: {
      libraryPositions: { version: 1, positions: [
        // Off to the side, clear of the plaza.
        { kind: "page", id: "page1", x: AWAY - 120, y: -75 },
        ...surroundings.map(([x, y], i) => ({ kind: "image" as const, id: images[i]!.id, x: AWAY + x!, y: y! })),
      ] },
    },
  })
  t.on("GET", /^\/api\//, mockLibrary(lib))
  t.on("GET", "/api/images", () => ({ json: { items: images, nextCursor: null } }))
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  const canvas = t.page.locator('[aria-roledescription="canvas"]')
  const tiles = canvas.locator("[data-gallery-tile]")
  await tiles.first().waitFor()
  const zoomOut = t.page.getByRole("button", { name: "Zoom out" })
  for (let i = 0; i < 6; i++) await zoomOut.click()
  await t.page.getByRole("button", { name: "Zoom 26%, reset to 100%" }).waitFor()
  await until("the enclosed page and its obstacles are rendered", async () => (await tiles.count()) === 9)
  // The far view draws the save where it was put, so with no clear side next to it the site has no label.
  const label = canvas.getByRole("button", { name: "Look inside Enclosed site, 1 save" })
  if (await label.count()) assert.equal(await drawnUnder(t.page, (await label.boundingBox())!), 0, "the label covers no drawn save")
  const box = (await canvas.locator('[data-gallery-tile="page:page1"]').boundingBox())!
  await t.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await until("a click on the save frames its disc", async () => (await canvas.locator("canvas").evaluate((el) => (el as HTMLElement).dataset.disc ?? "")) !== "")
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})
