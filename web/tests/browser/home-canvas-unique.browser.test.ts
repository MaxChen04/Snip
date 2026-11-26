// The home canvas draws each item once: however far it pans, no item shows twice, and the content never leaves the screen.
//   node --import tsx --test web/tests/browser/home-canvas-unique.browser.test.ts
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { reference, savedPage, sleep, startApp, until, type App, type Req } from "./harness.ts"
import { mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => {
  app = await startApp()
})
after(async () => app?.stop())

const VIEW = { width: 1280, height: 800 }

/** A signed-in home page whose library is `n` captured pages, served in pages of the feed like the real API. */
async function home(n: number) {
  const pages = Array.from({ length: n }, (_, i) => ({
    ...savedPage({ id: `p${i}`, title: `Page ${i}`, path: `/p${i}`, desktopHeight: [900, 1400, 700][i % 3]!, createdAt: new Date(Date.UTC(2026, 0, 1) - i * 60_000).toISOString() }),
    reference: { id: "ref1", title: "Example", domain: "example.com", favicon: null },
  }))
  const t = await app.session({ viewport: VIEW })
  t.on("GET", "/api/pages", ({ query }: Req) => {
    const from = Number(query.get("cursor") ?? 0)
    const limit = Number(query.get("limit") ?? 30)
    return { json: { items: pages.slice(from, from + limit), nextCursor: from + limit < pages.length ? String(from + limit) : null } }
  })
  t.on("GET", "/api/counts", () => ({ json: { websites: 0, pages: n, sections: 0, animations: 0, images: 0 } }))
  await t.goto("/")
  await t.page.getByRole("button", { name: "Page 0", exact: true }).waitFor()
  await sleep(300)
  return Object.assign(t, { pages })
}

/** The labels of the tiles mounted on the canvas, and how many of them are on the screen. */
const tiles = (page: Page) =>
  page.evaluate<{ labels: string[]; onScreen: number }>(`(() => {
    const els = [...document.querySelectorAll("[aria-roledescription=canvas] button[aria-label^='Page ']")]
    const onScreen = els.filter((el) => {
      const r = el.getBoundingClientRect()
      return r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight
    }).length
    return { labels: els.map((el) => el.getAttribute("aria-label")), onScreen }
  })()`)

/** Wheel-pan the canvas by (dx, dy) screen px in steps, as a trackpad does. */
async function wheelPan(page: Page, dx: number, dy: number, steps: number) {
  await page.evaluate(`(async () => {
    const el = document.querySelector("[aria-roledescription=canvas]")
    for (let i = 0; i < ${steps}; i++) {
      el.dispatchEvent(new WheelEvent("wheel", { deltaX: ${dx / steps}, deltaY: ${dy / steps}, bubbles: true, cancelable: true }))
      await new Promise((r) => requestAnimationFrame(r))
    }
  })()`)
  await sleep(100)
}

for (const n of [3, 40, 400, 1000]) {
  test(`${n} items: panning far in every direction shows each item once, and the content stays on screen`, { timeout: 120_000 }, async () => {
    const t = await home(n)
    const { page } = t
    const seen = new Set<string>()
    const check = async (where: string) => {
      const { labels, onScreen } = await tiles(page)
      assert.equal(new Set(labels).size, labels.length, `${where}: an item is drawn twice`)
      assert.ok(onScreen > 0, `${where}: no tile on the screen`)
      for (const l of labels) seen.add(l)
    }
    await check("at the start")
    // Out to the edge and well past it in each direction, then out at the smallest zoom.
    const far = 60_000
    for (const [dx, dy, name] of [[far, 0, "right"], [-2 * far, 0, "left"], [far, far, "down"], [0, -2 * far, "up"]] as const) {
      for (let i = 0; i < 6; i++) {
        await wheelPan(page, dx / 6, dy / 6, 10)
        await check(`panning ${name}`)
      }
      // Pulled past the edge, the view springs back inside once the wheel stops.
      await sleep(800)
      await check(`after panning ${name}`)
    }
    // Each click springs; on a busy machine a spring can finish between clicks, so the button may stop at the floor sooner.
    // The floor fits the whole library, so a big one is a dozen clicks out.
    const zoomOut = page.getByRole("button", { name: "Zoom out" })
    // The button can also turn disabled between the check and the click, so a click that finds it disabled ends the loop.
    for (let i = 0; i < 24 && (await zoomOut.isEnabled()); i++) if (!(await zoomOut.click({ timeout: 2000 }).then(() => true, () => false))) break
    await until("at the smallest zoom", async () => !(await zoomOut.isEnabled()))
    await sleep(600)
    await check("zoomed out")
    assert.ok(seen.size <= n)
    if (n <= 40) assert.equal(seen.size, n, "every item was reached")

    // The way back: Recenter makes the newest tile reachable.
    await page.getByRole("button", { name: "Recenter" }).click()
    await until("the newest item is back on the screen", async () => {
      const b = await page.getByRole("button", { name: "Page 0", exact: true }).boundingBox()
      return !!b && b.x > 0 && b.x + b.width < VIEW.width && b.y > 0 && b.y + b.height < VIEW.height
    })
    assert.deepEqual(t.consoleErrors, [])
    await page.context().close()
  })
}

test("a saved view outside the content (from before each item was drawn once) lands at its edge", { timeout: 60_000 }, async () => {
  const t = await home(40)
  const { page } = t
  // An entry saved far out (a block copy many periods away), then another place on top of it.
  await page.evaluate(`history.replaceState({ ...history.state, view: { x: 90000, y: -70000, zoom: 1 } }, ""); history.pushState({}, "", "/?filter=pages")`)
  await until("the Pages filter is on", async () => new URL(page.url()).searchParams.get("filter") === "pages")
  await page.goBack()
  await until("Back to All saves", async () => !new URL(page.url()).searchParams.get("filter"))
  await sleep(500)
  const { labels, onScreen } = await tiles(page)
  assert.ok(onScreen > 0, "tiles are on the screen")
  assert.equal(new Set(labels).size, labels.length)
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("a save that arrives on a refresh is on the screen after Recenter", { timeout: 60_000 }, async () => {
  const t = await home(100)
  const { page } = t
  t.pages.unshift({ ...t.pages[0]!, id: "fresh", title: "Fresh save", path: "/fresh", createdAt: new Date(Date.UTC(2026, 0, 2)).toISOString() })
  await page.evaluate(`window.dispatchEvent(new Event("rs:reload"))`)
  const fresh = page.getByRole("button", { name: "Fresh save", exact: true })
  await page.getByRole("button", { name: "Recenter" }).click()
  await until("the new save is on the screen", async () => {
    const b = (await fresh.count()) ? await fresh.boundingBox() : null
    return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= VIEW.width && b.y + b.height <= VIEW.height
  })
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("the canvas groups two references from the same domain without broadening the site scope", async () => {
  const root = reference({ id: "root", domain: "alpha.example", title: "Alpha", pageCount: 1 })
  const docs = reference({ id: "docs", domain: root.domain, title: "Alpha Docs", pageCount: 1 })
  const beta = reference({ id: "beta", domain: "beta.example", title: "Beta", pageCount: 1 })
  const lib = oneSite(root, [savedPage({ id: "root-page", title: "Alpha Home", createdAt: "2026-01-03T00:00:00Z" })])
  lib.references.push(docs, beta)
  lib.pages.push(
    savedPage({ id: "beta-page", referenceId: beta.id, title: "Beta Home", createdAt: "2026-01-02T00:00:00Z" }),
    savedPage({ id: "docs-page", referenceId: docs.id, title: "Alpha Docs", createdAt: "2026-01-01T00:00:00Z" }),
  )
  const t = await app.session({ viewport: VIEW })
  t.on("GET", /^\/api\//, mockLibrary(lib))
  await t.goto("/?filter=pages")
  const { page } = t
  const canvas = page.locator("[aria-roledescription=canvas]")
  const tile = (name: string) => canvas.getByRole("button", { name, exact: true })
  const at = (name: string) => tile(name).evaluate((el) => {
    const s = (el as HTMLElement).style
    return [parseFloat(s.left), parseFloat(s.top)] as const
  })
  const [a, b, c] = await Promise.all(["Alpha Home", "Alpha Docs", "Beta Home"].map(at))
  const distance = (p: readonly [number, number], q: readonly [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1])
  assert.ok(distance(a!, b!) < distance(a!, c!), "same-domain references are closer than different sites")
  await tile("Alpha Docs").focus()
  await canvas.getByRole("link", { name: "Show everything from alpha.example" }).click()
  await until("opens the individual reference scope", () => new URL(page.url()).searchParams.get("site") === "docs")
  // Until the scope's own feed arrives, the canvas holds the previous scene (with its Alpha Docs tile) on screen.
  await until("the scope's saves have loaded", async () => (await page.getByRole("status", { name: "Loading" }).count()) === 0)
  await tile("Alpha Docs").waitFor()
  assert.equal(await tile("Alpha Home").count(), 0)
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})

test("with nothing saved, the welcome stays reachable however far the canvas is pulled", { timeout: 60_000 }, async () => {
  const t = await app.session({ viewport: VIEW })
  const { page } = t
  await t.goto("/")
  await page.locator("[aria-roledescription=canvas]").getByRole("button", { name: "stripe.com" }).waitFor()
  await sleep(300)
  // The plaza holding the welcome card is the world's first child.
  const shown = () =>
    page.evaluate<number>(`(() => {
      const r = document.querySelector("[aria-roledescription=canvas] > div").firstElementChild.getBoundingClientRect()
      return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0))
    })()`)
  for (const [dx, dy] of [[60_000, 0], [-120_000, 40_000], [60_000, -80_000]] as const) {
    await wheelPan(page, dx, dy, 30)
    await sleep(300)
    assert.ok((await shown()) > 100 * 100, `the welcome is on the screen after a pan of ${dx}, ${dy}`)
  }
  assert.deepEqual(t.consoleErrors, [])
  await page.context().close()
})
