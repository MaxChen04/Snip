// A new save lands visibly in place: right after a save from search or the Add dialog, nothing covers the capture card and
// its receipt. Search keeps focus so the next link can be typed straight away; its results open again only when the
// person goes back to it (typing, the arrows or a click).
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { gate, reference, searchField, sleep, startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

async function home() {
  const t = await app.session()
  // Each saved link's website, queued, so the capture card follows it.
  t.on("POST", "/api/references", (req) => {
    const host = new URL(req.body.url).hostname.replace(/^www\./, "")
    const r = reference({ id: `site-${host}`, url: req.body.url, domain: host, status: "queued", progress: null, coverKey: null })
    t.state.references[r.id] = r
    return { status: 201, json: r }
  })
  await t.goto("/")
  const field = searchField(t.page)
  await field.waitFor()
  return { ...t, field }
}

const card = (page: Page) => page.locator("[data-capture-status]")
const focused = (page: Page) => searchField(page).evaluate((el) => el === document.activeElement)

/** The capture card is on screen and the topmost thing at its middle and its corners, so nothing covers it. */
async function cardInView(page: Page) {
  await card(page).waitFor()
  return card(page).evaluate((el) => {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.bottom > innerHeight || r.right > innerWidth) return false
    const points = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 4, r.top + 4], [r.right - 4, r.top + 4], [r.left + 4, r.bottom - 4], [r.right - 4, r.bottom - 4]]
    return points.every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)))
  })
}

/** Search after a save: results shut, the field still focused, the card in view. */
async function landed(page: Page, what: string) {
  await sleep(600)
  assert.equal(await page.getByRole("listbox", { name: "Search results" }).count(), 0, `${what}: no suggestions over the card`)
  assert.equal(await searchField(page).getAttribute("aria-expanded"), "false", what)
  assert.ok(await cardInView(page), `${what}: the capture card is in view and uncovered`)
  assert.ok(await focused(page), `${what}: search keeps focus for the next link`)
  assert.equal(await searchField(page).inputValue(), "", what)
}

test("after Save N links, the capture card and the receipt are in view and the next link can be typed straight away", async () => {
  const { page, field, count } = await home()
  await field.fill("https://www.iana.org/domains/reserved https://linear.app/pricing")
  await page.getByRole("option", { name: /Save 2 links/ }).waitFor()
  await field.press("Enter")
  const dialog = page.getByRole("dialog", { name: "New reference" })
  await dialog.getByRole("button", { name: "Save 2 links" }).click()
  await dialog.waitFor({ state: "detached" })
  assert.equal(count("POST", "/api/references"), 2)
  await page.getByText("Added 2 pages from 2 websites").waitFor()
  await landed(page, "Save 2 links")
  assert.ok(await page.getByText("Added 2 pages from 2 websites").isVisible(), "the receipt is visible")

  // Typing goes on in search, and its results come back with what was typed.
  await page.keyboard.type("stripe.com")
  assert.equal(await field.inputValue(), "stripe.com")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
})

test("after one link saved with Enter, search stays focused with its results shut until the person goes back to it", async () => {
  const { page, field, count } = await home()
  await field.fill("figma.com")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  await field.press("Enter")
  await until("saved", () => count("POST", "/api/references") === 1)
  await landed(page, "Enter on one link")

  // The arrows open the results again; so does a click on the field after leaving it shut.
  await page.keyboard.press("ArrowDown")
  await page.getByRole("listbox", { name: "Search results" }).waitFor()
  await page.keyboard.press("Escape")
  assert.equal(await focused(page), false, "Escape still leaves search")
  await field.click()
  await page.getByRole("listbox", { name: "Search results" }).waitFor()
})

test("after More options saves one link from the Add dialog, nothing covers the capture card", async () => {
  const { page, field, count } = await home()
  await field.fill("rauno.me")
  await page.getByRole("option", { name: /More options/ }).click()
  const dialog = page.getByRole("dialog", { name: "New reference" })
  await dialog.getByRole("button", { name: /^Save/ }).click()
  await dialog.waitFor({ state: "detached" })
  await until("saved", () => count("POST", "/api/references") === 1)
  await landed(page, "More options")
  await page.keyboard.type("v")
  assert.equal(await field.inputValue(), "v", "a letter goes to search, not to a canvas shortcut")
})

test("search left while a save starts, or after it, opens its results again when the person comes back with / or a click", async () => {
  const t = await app.session()
  const held = gate()
  t.on("POST", "/api/references", async (req) => {
    await held.opened
    const r = reference({ id: "site-figma", url: req.body.url, domain: "figma.com", status: "queued", progress: null, coverKey: null })
    t.state.references[r.id] = r
    return { status: 201, json: r }
  })
  await t.goto("/")
  const { page } = t
  const field = searchField(page)
  await field.fill("figma.com")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  await field.press("Enter")
  // The person moves on while the save starts.
  await page.mouse.click(40, 500)
  assert.equal(await focused(page), false)
  held.open()
  await until("saved", () => t.count("POST", "/api/references") === 1)
  await card(page).waitFor()
  await sleep(300)
  await page.keyboard.press("/")
  await page.getByRole("listbox", { name: "Search results" }).waitFor()

  // Escape out of a quiet field, then back with /: the results open.
  await field.fill("rauno.me")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  await field.press("Enter")
  await until("saved", () => t.count("POST", "/api/references") === 2)
  await landed(page, "Enter on one link")
  await page.keyboard.press("Escape")
  await page.mouse.click(40, 500)
  await page.keyboard.press("/")
  await page.getByRole("listbox", { name: "Search results" }).waitFor()
})
