// A finished capture's page can be seen where it landed, on the Canvas and in Grid, without taking the person away from what they were doing.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Reference } from "../../shared/types.ts"
import { reference, savedPage, sleep, startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const viewport = { width: 1280, height: 800 }
const ref = (o: Partial<Reference>) => ({ ...reference({ id: "ref1", domain: "fresh.example", url: "https://fresh.example/", status: "capturing", mode: "single", progress: "Capturing 1/1: /", pageCount: 0 }), ...o })
const summary = { id: "ref1", title: "Fresh", domain: "fresh.example", favicon: null }
const old = Array.from({ length: 40 }, (_, i) => ({
  ...savedPage({ id: `p${i}`, referenceId: "saved", title: `Page ${i}`, path: `/p${i}`, createdAt: new Date(Date.UTC(2026, 0, 1) - i * 60_000).toISOString() }),
  reference: { id: "saved", title: "Saved", domain: "saved.example", favicon: null },
}))
const freshPage = (id = "fresh", title = "Fresh page") => savedPage({ id, referenceId: "ref1", title, path: `/${id}`, url: `https://fresh.example/${id}`, createdAt: new Date(Date.UTC(2026, 0, 2)).toISOString() })

/** Home with one capture of fresh.example running; `finish()` lands its page and marks the capture ready. */
async function open(url: string, opts: { view?: "grid"; had?: ReturnType<typeof freshPage>[]; clock?: boolean } = {}) {
  let cur = ref(opts.had ? { status: "queued", progress: null } : {})
  let pages = opts.had ?? []
  const t = await app.session({ state: { references: { ref1: cur } }, viewport, clock: opts.clock })
  t.on("GET", "/api/references", (req) => (["capturing", "queued"].includes(req.query.get("status")!) && cur.status === req.query.get("status") ? { json: { items: [cur], nextCursor: null } } : undefined))
  t.on("GET", "/api/references/ref1", () => ({ json: { reference: cur, pages, animations: [] } }))
  t.on("GET", "/api/pages", () => ({ json: { items: [...pages.map((p) => ({ ...p, reference: summary })).reverse(), ...old], nextCursor: null } }))
  t.on("GET", "/api/counts", () => ({ json: { websites: 2, pages: old.length + pages.length, sections: 0, animations: 0, images: 0 } }))
  if (opts.view) await t.page.addInitScript((v) => localStorage.setItem("rs.view", v), opts.view)
  await t.goto(url)
  await t.page.locator("[data-capture-status]").waitFor()
  const finish = (landed = [freshPage()]) => {
    pages = [...pages, ...landed]
    cur = ref({ status: "ready", progress: null, pageCount: pages.length })
  }
  const start = () => { cur = ref({ pageCount: pages.length }) }
  return { ...t, finish, start }
}

const card = (t: { page: import("playwright").Page }) => t.page.locator("[data-capture-status]")
const onScreen = async (t: { page: import("playwright").Page }, name: string) => {
  const tile = t.page.getByRole("button", { name, exact: true })
  if (!(await tile.count())) return false
  const b = await tile.boundingBox()
  return !!b && b.x + b.width > 0 && b.y + b.height > 0 && b.x < viewport.width && b.y < viewport.height
}
const fresh = (t: { page: import("playwright").Page }) => t.page.getByRole("button", { name: "Fresh page", exact: true })

test("on the Canvas, a page that lands out of view keeps its receipt, and Show page brings it into view with a New chip", async () => {
  const t = await open("/", { clock: true })
  const { page } = t
  await page.getByRole("button", { name: "Page 0", exact: true }).waitFor()
  await page.getByRole("region", { name: /^All saves/ }).focus()
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowDown")
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight")
  await sleep(400)
  t.finish()
  await card(t).getByText("Saved 1 page from fresh.example").waitFor()
  await page.clock.fastForward(7000)
  assert.equal(await onScreen(t, "Fresh page"), false, "the camera stayed where the person left it")
  const show = card(t).getByRole("button", { name: "Show page" })
  assert.ok(await show.isVisible(), "the receipt waits while its page is out of view")
  await show.click()
  await until("the new page is on screen", () => onScreen(t, "Fresh page"))
  assert.equal(await fresh(t).locator("[data-new-save]").count(), 1, "it says New")
  assert.equal(await card(t).count(), 0, "the receipt has done its job")
  assert.deepEqual(t.consoleErrors, [])
})

test("in Grid, a page that lands in view lets the receipt go by itself; opening it clears New", async () => {
  const t = await open("/", { view: "grid", clock: true })
  const { page } = t
  await page.getByRole("button", { name: "Page 0", exact: true }).waitFor()
  t.finish()
  await card(t).getByText("Saved 1 page from fresh.example").waitFor()
  await until("the new page is on screen", () => onScreen(t, "Fresh page"))
  assert.equal(await fresh(t).locator("[data-new-save]").count(), 1)
  await page.clock.fastForward(7000)
  await until("the receipt leaves", async () => (await card(t).count()) === 0, 10_000)
  await fresh(t).click()
  await page.getByRole("dialog").waitFor()
  await page.keyboard.press("Escape")
  await until("closed", async () => (await page.getByRole("dialog").count()) === 0)
  assert.equal(await fresh(t).locator("[data-new-save]").count(), 0, "seen, so no longer New")
  assert.deepEqual(t.consoleErrors, [])
})

test("in a scrolled Grid, Show page scrolls back to the new page", async () => {
  const t = await open("/", { view: "grid", clock: true })
  const { page } = t
  await page.getByRole("button", { name: "Page 39", exact: true }).scrollIntoViewIfNeeded()
  await sleep(200)
  t.finish()
  await card(t).getByText("Saved 1 page from fresh.example").waitFor()
  await page.clock.fastForward(2500)
  assert.equal(await onScreen(t, "Fresh page"), false, "Grid did not scroll by itself")
  await card(t).getByRole("button", { name: "Show page" }).click()
  await until("the new page is on screen", () => onScreen(t, "Fresh page"))
  assert.equal(await fresh(t).locator("[data-new-save]").count(), 1)
  assert.deepEqual(t.consoleErrors, [])
})

test("from a filter that doesn't hold it, Show page goes back to All saves and shows the page there", async () => {
  const t = await open("/?filter=images")
  t.finish()
  await card(t).getByRole("button", { name: "Show page" }).click()
  await until("back to All saves", () => !new URL(t.page.url()).searchParams.get("filter"))
  await until("the new page is on screen", () => onScreen(t, "Fresh page"))
  assert.deepEqual(t.consoleErrors, [])
})

test("adding a page to a website it already had: only the page this capture saved says New", async () => {
  const t = await open("/", { had: [freshPage("kept", "Kept page")] })
  await t.page.getByRole("button", { name: "Kept page", exact: true }).waitFor()
  t.start()
  await sleep(300)
  t.finish([freshPage()])
  await until("the new page is on screen", () => onScreen(t, "Fresh page"))
  assert.equal(await fresh(t).locator("[data-new-save]").count(), 1)
  assert.equal(await t.page.getByRole("button", { name: "Kept page", exact: true }).locator("[data-new-save]").count(), 0, "the page it already had is not new")
  assert.deepEqual(t.consoleErrors, [])
})
