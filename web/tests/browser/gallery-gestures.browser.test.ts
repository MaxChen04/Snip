import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { createRequire } from "node:module"
import type { Page } from "playwright"
import { savedPage, sleep, startApp, until, type App } from "./harness.ts"

let app: App
before(async () => { app = await startApp() })
after(async () => { await app?.stop() })

const selector = "[aria-roledescription=canvas]"
const camera = (page: Page) => page.evaluate(
  (canvas) => {
    const world = document.querySelector<HTMLElement>(canvas + " > div")!
    const matrix = new DOMMatrix(world.style.transform)
    return { x: matrix.e, y: matrix.f, k: matrix.a }
  },
  selector,
)
const frame = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
const wheel = (page: Page, x: number, y: number, ctrl = false, clientX = 700, clientY = 240) => page.locator(selector).dispatchEvent(
  "wheel", { deltaX: x, deltaY: y, deltaMode: 0, ctrlKey: ctrl, clientX, clientY, bubbles: true, cancelable: true },
)
const tile = (page: Page) => page.locator('[data-gallery-tile="page:page1"]')
const lift = (page: Page) => tile(page).getAttribute("data-moving")
const showEvidence = async (page: Page, filename: string) => {
  if (process.env.SNIP_GESTURE_RENDERS) await page.screenshot({ path: process.env.SNIP_GESTURE_RENDERS + "/" + filename })
}

async function gallery(compact = false) {
  const t = await app.session({
    state: { libraryPositions: { version: 0, positions: [{ kind: "page", id: "page1", x: 95, y: -180 }] } },
  })
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  const item = savedPage({ title: "Gesture sample" })
  t.on("GET", "/api/pages", () => ({ json: { items: [{ ...item, reference: { id: "ref1", title: "Example", domain: "example.com", favicon: null } }], nextCursor: null } }))
  t.on("GET", "/api/counts", () => ({ json: { websites: 0, pages: 1, sections: 0, animations: 0, images: 0 } }))
  await t.goto(compact ? "/?filter=pages" : "/")
  await tile(t.page).waitFor()
  if (!compact) await until("free placement ready", () => t.page.getByRole("button", { name: "Arrow", exact: true }).getAttribute("title").then(title => title?.includes("drag")))
  await frame(t.page)
  return t
}

test("the cursor follows the painted rim, not a tile's old coordinates during reflow", async () => {
  const t = await gallery()
  const { page } = t
  const target = tile(page)
  await target.evaluate((el) => { (el as HTMLElement).style.translate = "117px 0" })
  const box = (await target.boundingBox())!
  const y = box.y + box.height / 2
  const cursorAt = async (x: number) => {
    await page.mouse.move(x, y)
    return target.evaluate((el) => getComputedStyle(el).cursor)
  }
  assert.equal(await cursorAt(box.x + box.width / 2), "default", "the painted interior is not a grab surface")
  assert.equal(await cursorAt(box.x + 4), "grab")
  assert.equal(await cursorAt(box.x + 9), "grab", "the rim has 3px of exit hysteresis")
  assert.equal(await cursorAt(box.x + 12), "default")
  assert.equal(await cursorAt(box.x + 9), "default", "the entry band is only 7px")
  await target.click()
  await until("the displayed tile opens on a single click", () => new URL(page.url()).searchParams.has("open"))
  assert.equal(await target.getAttribute("aria-pressed"), "false")
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

for (const mac of [false, true]) {
  test(`Arrow keeps the center of large and shallow tiles out of the rim with ${mac ? "Mac window" : "web"} styles`, async () => {
    const t = await gallery()
    const { page } = t
    if (mac) {
      const { installWindowChrome } = createRequire(import.meta.url)("../../../desktop/window-chrome.cjs")
      let css = ""
      installWindowChrome({
        webContents: {
          on: (_event: string, run: () => void) => run(),
          insertCSS: async (style: string) => { css = style },
        },
      }, "darwin")
      await page.addStyleTag({ content: css })
    }
    await page.emulateMedia({ colorScheme: mac ? "dark" : "light", reducedMotion: "reduce" })
    const target = tile(page)
    // Tiles move only at reading size (80% here, after one step out); further out the far view draws them.
    for (const [height, resize] of [[150, "0"], [60, "-"], [60, "="], [60, "-"]] as const) {
      await target.evaluate((node, h) => { (node as HTMLElement).style.height = h + "px" }, height)
      await page.locator(selector).press(resize)
      await frame(page)
      const r = (await target.boundingBox())!
      for (const [depth, cursor] of [[r.height / 2, "default"], [2, "grab"], [r.height / 2, "default"]] as const) {
        await page.mouse.move(r.x + r.width / 2, r.y + depth)
        assert.equal(await target.evaluate((node) => getComputedStyle(node).cursor), cursor)
      }
    }
    await page.context().close()
  })
}

test("Arrow modifiers select, Space temporarily pans, and one interior click opens without changing selection", { timeout: 30_000 }, async () => {
  const t = await gallery()
  const { page } = t
  const target = tile(page)
  await target.click({ modifiers: ["Shift"] })
  assert.equal(await target.getAttribute("aria-pressed"), "true")
  assert.equal(await target.evaluate((button) => button === document.activeElement && !button.matches(":focus-visible")), true)
  assert.equal(new URL(page.url()).searchParams.has("open"), false)
  const before = await camera(page)
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 18, y + 8)
  await page.mouse.up()
  assert.deepEqual(await camera(page), before, "an interior drag leaves the camera and tile in place")
  assert.equal(new URL(page.url()).searchParams.has("open"), false)
  assert.equal(await lift(page), null)
  assert.equal(t.count("PUT", "/api/library-positions"), 0)
  await page.keyboard.press("h")
  await target.click()
  assert.equal(new URL(page.url()).searchParams.has("open"), false, "Hand click does nothing")
  await page.keyboard.press("v")
  await page.mouse.move(x, y)
  await page.keyboard.down("Space")
  assert.equal(await page.locator(selector).getAttribute("data-gallery-cursor"), "grab")
  await page.mouse.down()
  await page.keyboard.up("Space")
  await page.mouse.move(x + 36, y + 12)
  await frame(page)
  assert.notDeepEqual(await camera(page), before)
  await page.keyboard.press("Escape")
  assert.deepEqual(await camera(page), before)
  await page.mouse.up()
  assert.equal(await target.getAttribute("aria-pressed"), "true")
  await target.click()
  await until("one click opens the inspector", () => new URL(page.url()).searchParams.has("open"))
  assert.equal(await target.getAttribute("aria-pressed"), "true", "opening preserves an existing explicit selection")
  assert.notEqual(await target.evaluate((el) => getComputedStyle(el).cursor), "grab", "an open inspector cannot leave a grab cursor across the whole gallery")
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("a second finger cancels a primed tile and drains after pinch", { timeout: 30_000 }, async () => {
  const t = await gallery()
  const { page } = t
  const target = tile(page)
  const box = (await target.boundingBox())!
  const first = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }
  const second = { x: first.x + 110, y: first.y, id: 2 }
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: "touchStart" | "touchEnd" | "touchMove", ...touchPoints: Array<typeof first>) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints })
  await touch("touchStart", first)
  await until("long press primes the tile", () => lift(page))
  await touch("touchStart", first, second)
  assert.equal(await lift(page), null)
  const start = await camera(page)
  await touch("touchMove", first, { ...second, x: second.x + 60 })
  await frame(page)
  const pinched = await camera(page)
  assert.ok(pinched.k > start.k)
  await touch("touchEnd", first)
  const settled = await camera(page)
  await touch("touchMove", { ...first, x: first.x + 80 })
  await touch("touchEnd")
  await frame(page)
  assert.deepEqual(await camera(page), settled)
  assert.equal(await target.getAttribute("aria-pressed"), "false")
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("Hand pans even when a touch has held a tile past the Arrow hold threshold", async () => {
  const t = await gallery()
  const { page } = t
  await page.getByRole("button", { name: "Hand", exact: true }).click()
  const box = (await tile(page).boundingBox())!
  const first = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] })
  await sleep(390)
  assert.equal(await lift(page), null, "holding in Hand never arms a tile move")
  const before = await camera(page)
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...first, x: first.x + 35 }] })
  await frame(page)
  assert.notDeepEqual(await camera(page), before, "the touch drags the camera")
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  assert.equal(t.count("PUT", "/api/library-positions"), 0)
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("keyboard focus uses the shared token while pointer selection keeps only its white stroke", async () => {
  const t = await gallery()
  const target = tile(t.page)
  await target.click({ modifiers: ["Shift"] })
  assert.equal(await target.getAttribute("aria-pressed"), "true")
  assert.equal(await target.evaluate((el) => el.matches(":focus-visible")), false)
  assert.equal(await target.evaluate((el) => getComputedStyle(el).outlineStyle), "none")

  await target.press("Tab")
  await t.page.keyboard.press("Shift+Tab")
  assert.equal(await target.evaluate((el) => el.matches(":focus-visible")), true)
  const focus = await target.evaluate((el) => {
    const styles = getComputedStyle(el)
    const reference = document.createElement("span")
    reference.style.color = "var(--focus-ring)"
    el.append(reference)
    const token = getComputedStyle(reference).color
    reference.remove()
    return { width: styles.outlineWidth, color: styles.outlineColor, token }
  })
  assert.deepEqual(focus, { width: "2px", color: focus.token, token: focus.token })
  assert.equal(await target.getAttribute("aria-pressed"), "true")
  assert.match(await target.locator("[data-gallery-selection]").evaluate((el) => getComputedStyle(el).boxShadow), /rgb\(255, 255, 255\)/)
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})

test("F changes the camera immediately, with and without a selection", async () => {
  const t = await gallery()
  const { page } = t
  await page.emulateMedia({ reducedMotion: "no-preference" })
  const target = tile(page)
  const initial = await camera(page)
  const frameWithKey = () => page.locator(selector).evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true }))
    const matrix = new DOMMatrix((el.firstElementChild as HTMLElement).style.transform)
    return { x: matrix.e, y: matrix.f, k: matrix.a }
  })
  await target.click({ modifiers: ["Shift"] })
  assert.equal((await frameWithKey()).k, 2, "selected tile is framed before the next animation frame")
  await page.keyboard.press("Escape")
  assert.deepEqual(await frameWithKey(), initial, "no selection restores the same camera as Recenter immediately")
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

for (const compact of [false, true]) {
  test(`a single touch tap opens the inspector in ${compact ? "compact Pages" : "All saves"}`, async () => {
    const t = await gallery(compact)
    const { page } = t
    const target = tile(page)
    const box = (await target.boundingBox())!
    const finger = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger] })
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await until("the inspector opens without a keyboard", () => new URL(page.url()).searchParams.has("open"))
    assert.equal(await target.getAttribute("aria-pressed"), "false")
    assert.deepEqual(t.consoleErrors, [])
    await page.context().close()
  })
}

test("wheel locks to pan or Ctrl pinch; either moves the camera while an edge carries a tile", { timeout: 30_000 }, async () => {
  const t = await gallery()
  const { page } = t
  const target = tile(page)
  const box = (await target.boundingBox())!
  const x = box.x + 3
  const y = box.y + box.height / 2
  await showEvidence(page, "gallery-carry-before.png")
  await page.mouse.move(x, y)
  assert.equal(await page.locator(selector).getAttribute("data-gallery-cursor"), "grab")
  await page.mouse.down()
  await page.mouse.move(x + 6, y)
  await until("tile lifts", () => lift(page))
  const down = await camera(page)
  await wheel(page, 18, -14)
  await wheel(page, 0, -60, true)
  await frame(page)
  const panned = await camera(page)
  assert.equal(panned.k, down.k)
  assert.equal(panned.x, down.x - 18)
  assert.equal(panned.y, down.y + 14)
  const carried = (await target.boundingBox())!
  assert.ok(Math.abs(carried.x - box.x - 6) < 1, `the grabbed point stays under the stationary pointer during pan: ${carried.x - box.x}px delta`)
  await sleep(180)
  await wheel(page, 0, -30, true, x + 6, y)
  await frame(page)
  const zoomed = await camera(page)
  assert.ok(zoomed.k > panned.k)
  assert.ok(Math.abs((await target.boundingBox())!.x + (x - box.x) * zoomed.k / down.k - (x + 6)) < 1, "pinch also preserves the grabbed point")
  await showEvidence(page, "gallery-carry.png")
  await page.mouse.move(1270, y)
  const edgeStart = (await camera(page)).x
  await until("edge auto-pans while pointer is stationary", async () => (await camera(page)).x < edgeStart - 20)
  const atEdge = (await target.boundingBox())!
  assert.ok(Math.abs(atEdge.x + (x - box.x) * zoomed.k / down.k - 1270) < 1)
  await page.keyboard.press("Escape")
  await page.mouse.up()
  assert.deepEqual(await camera(page), down)
  assert.equal(await lift(page), null)
  assert.equal(t.requests.filter((r) => r.method === "PUT" && r.path === "/api/library-positions").length, 0)
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("a continuous pinch reverses immediately at the gallery's zoom limit", async () => {
  const t = await gallery()
  const { page } = t
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.locator(selector).evaluate((el) => {
    for (const deltaY of [...Array(20).fill(80), -40]) {
      el.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY, clientX: 640, clientY: 400, cancelable: true }))
    }
  })
  await frame(page)
  const { k } = await camera(page)
  assert.ok(k > 0.29 && k < 0.32, `reverse pinch increased zoom right away (got ${k})`)
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("compact Arrow selects with a marquee but its tile edges cannot lift or move", { timeout: 30_000 }, async () => {
  const t = await gallery(true)
  const { page } = t
  const target = tile(page)
  const box = (await target.boundingBox())!
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + 3, y)
  assert.equal(await page.locator(selector).getAttribute("data-gallery-cursor"), "arrow")
  await page.mouse.down()
  await page.mouse.move(box.x + 20, y)
  assert.equal(await lift(page), null)
  await page.mouse.up()
  assert.equal(await target.getAttribute("aria-pressed"), "false")
  await page.mouse.move(box.x + box.width + 14, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 14, y + 22)
  assert.equal(await page.locator(selector + " > [aria-hidden]:not([hidden])").count(), 1)
  await showEvidence(page, "gallery-compact-marquee.png")
  await page.mouse.up()
  assert.equal(await target.getAttribute("aria-pressed"), "true")
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})
