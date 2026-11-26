import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { gate, image, reference, revealTile, savedPage, startApp, until, type App } from "./harness.ts"
import { crawlStep, library, mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

for (const via of ["inspector", "hover chip", "Pages dock"] as const) {
  test(`${via} keeps the gallery and its shared thumbnail through the Pages handoff`, async (t) => {
    const session = await app.session({ viewport: { width: 1440, height: 900 } })
    const { page } = session
    t.after(() => page.context().close())
    const lib = library()
    crawlStep(lib, "stop")
    const mock = mockLibrary(lib)
    let detail = gate(), feed = gate()
    let waitingForDetail = 0, waitingForFeed = 0
    const dock = via === "Pages dock"
    session.on("GET", /^\/api\//, mock)
    session.on("GET", "/api/references/ando", async (req) => {
      if (!dock && new URL(page.url()).searchParams.has("site")) {
        waitingForDetail++
        await detail.opened
      }
      return mock(req)
    })
    session.on("GET", "/api/pages", async (req) => {
      if (req.query.get("reference") === "ando" && (!dock || new URL(page.url()).searchParams.get("filter") !== "all")) {
        waitingForFeed++
        await feed.opened
      }
      return mock(req)
    })
    const tile = page.locator('[data-gallery-tile="page:ando-p3"]')
    const viewport = page.locator('[aria-roledescription="canvas"]')
    await session.goto(dock ? "/?site=ando&filter=all" : "/")
    if (!dock) await revealTile(page, tile)
    await tile.waitFor()
    await until("the shared thumbnail is decoded", () => tile.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
    const action = via === "inspector" ? page.getByRole("dialog").getByRole("link", { name: /ando\.so/ })
      : via === "hover chip" ? page.getByRole("link", { name: "Show everything from ando.so" })
      : page.getByRole("toolbar", { name: "Filter saves" }).getByRole("button", { name: /^Pages/ })
    if (via === "inspector") {
      await tile.click()
    } else if (via === "hover chip") {
      await tile.hover()
    }
    await action.waitFor()

    const sample = await tile.locator("img").evaluateHandle((image: HTMLImageElement) => {
      const canvas = image.closest('[aria-roledescription="canvas"]')!
      const frames: { canvas: boolean; sameImage: boolean; skeleton: boolean; opacity: number }[] = []
      let id: number
      const loop = {
        frame() {
          const stage = image.closest("[data-gallery-stage]")
          frames.push({
            canvas: canvas.isConnected,
            sameImage: image.isConnected && image.complete && image.naturalWidth > 0,
            skeleton: !!document.querySelector('[aria-roledescription="canvas"] [data-slot="skeleton"]'),
            opacity: stage ? Number(getComputedStyle(stage).opacity) : 1,
          })
          id = requestAnimationFrame(loop.frame)
        },
      }
      loop.frame()
      return () => {
        cancelAnimationFrame(id)
        return frames
      }
    })
    await action.click()
    await until("Pages feed is in flight", () => waitingForFeed > 0)
    if (!dock) {
      await until("site detail is in flight", () => waitingForDetail > 0)
      assert.equal(await viewport.count(), 1, "the gallery must stay mounted waiting for site details")
      detail.open()
      await page.getByRole("button", { name: "Site details: Ando" }).waitFor()
    }
    assert.equal(await viewport.locator('[data-slot="skeleton"]').count(), 0, "a pending feed must not replace a painted gallery")
    assert.equal(await tile.count(), 1)
    feed.open()
    await page.getByRole("button", { name: "Ando · journal", exact: true }).waitFor()
    await until("the destination only shows pages", () => page.evaluate(() =>
      !document.querySelector('[data-gallery-tile]:not([data-gallery-tile^="page:ando-"])')
    ))
    await page.waitForFunction(() => !document.querySelector("[data-reflowing]"))
    const frames = await sample.evaluate((finish) => finish())
    assert.ok(frames.length > 2)
    assert.ok(frames.every((f) => f.canvas && f.sameImage && !f.skeleton && f.opacity === 1), "the recorded frames keep the same decoded image and never fade the whole stage")

    if (via === "inspector") {
      detail = gate()
      feed = gate()
      const feeds = waitingForFeed
      await page.goBack()
      await action.waitFor()
      await action.click()
      await until("the cached Pages feed is revalidating", () => waitingForFeed > feeds)
      assert.equal(await viewport.count(), 1)
      assert.equal(await viewport.locator('[data-slot="skeleton"]').count(), 0, "the cached scope never repaints a skeleton")
      detail.open()
      await page.getByRole("button", { name: "Ando · journal", exact: true }).waitFor()
      assert.equal(await viewport.locator('[data-slot="skeleton"]').count(), 0)
      feed.open()
    }
    assert.deepEqual(session.consoleErrors, [])
  })
}

test("leaving a directly loaded site finishes laying out All saves and enables the gallery", async (t) => {
  const session = await app.session()
  const { page } = session
  t.after(() => page.context().close())
  const lib = library()
  crawlStep(lib, "stop")
  session.on("GET", /^\/api\//, mockLibrary(lib))

  await session.goto("/?site=ando")
  await page.getByRole("button", { name: "Ando · journal", exact: true }).waitFor()
  assert.equal(session.count("GET", "/api/library-positions"), 0)
  await page.getByRole("button", { name: "Back to All saves" }).click()
  await page.waitForURL((url) => !url.search)
  await page.getByRole("region", { name: /^All saves\. Drag/ }).waitFor({ timeout: 3000 })
  await page.getByRole("button", { name: "Moodboard 1", exact: true }).waitFor({ timeout: 5000 })
  await until("library positions seed after the plaza is measured", () => session.count("POST", "/api/library-positions/seed") > 0)
  assert.deepEqual(session.consoleErrors, [])
})

test("the departure fade uses the tiles that the camera just panned into view", async (t) => {
  const near = savedPage()
  const middle = image({ id: "middle", createdAt: "2025-12-30T00:00:00.000Z" })
  const far = image({ id: "far", thumbKey: "uploads/far/thumb.png", createdAt: "2025-12-30T00:00:00.000Z" })
  const lib = oneSite(reference({ pageCount: 1 }), [near])
  lib.images.push(middle, far)
  const session = await app.session({
    viewport: { width: 960, height: 720 },
    state: { libraryPositions: { version: 1, positions: [
      { kind: "page", id: near.id, x: 0, y: -420 },
      { kind: "image", id: middle.id, x: 660, y: -220 },
      { kind: "image", id: far.id, x: 1320, y: -160 },
    ] } },
  })
  const { page } = session
  t.after(() => page.context().close())
  session.on("GET", /^\/api\//, mockLibrary(lib))
  await session.goto("/")
  await page.locator('[data-gallery-tile="page:page1"]').waitFor()
  const tile = page.locator('[data-gallery-tile="image:far"]')
  assert.equal(await tile.count(), 0, "the virtualized tile is not in the initial snapshot")
  await page.getByRole("region", { name: /^All saves\. Drag/ }).focus()
  for (let i = 0; i < 22; i++) await page.keyboard.press("ArrowRight")
  await tile.waitFor()
  await until("the panned-in image is decoded", () => tile.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))

  const capture = await tile.locator("img").evaluateHandle((img: HTMLImageElement) => {
    const parent = img.closest("[data-gallery-stage]")!.parentElement!
    let copied = false
    const observer = new MutationObserver(() => {
      copied ||= Array.from(parent.querySelectorAll<HTMLImageElement>(":scope > [inert] img")).some((copy) => copy.src === img.src)
    })
    observer.observe(parent, { childList: true })
    return () => {
      observer.disconnect()
      return copied
    }
  })
  await page.getByRole("toolbar", { name: "Filter saves" }).getByRole("button", { name: /^Pages/ }).click()
  await tile.waitFor({ state: "detached" })
  assert.ok(await capture.evaluate((finish) => finish()), "the panned-in thumbnail should fade out in place")
})
