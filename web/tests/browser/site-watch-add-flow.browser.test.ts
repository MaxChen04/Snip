// The public site's Watch demo plays the app's own add flow: the rows it shows under search for a new link are the rows
// the app's search shows, Save page is Enter's pick, and choosing Save linked pages starts the crawl.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { searchField, startApp, until, type App } from "./harness.ts"
import { realLibrary } from "./real-library.ts"

let app: App
let library: Awaited<ReturnType<typeof realLibrary>>
before(async () => {
  app = await startApp()
  library = await realLibrary([{ url: "https://stripe.com/", title: "Stripe", pages: [{ path: "/", title: "Stripe", body: "Payments for thousands of businesses." }] }])
})
after(async () => {
  await app?.stop()
  await library?.dispose()
})

const LINK = "linear.app"

/** The rows the app's search offers for a link that isn't saved, and the one Enter would pick. */
async function appRows() {
  const t = await app.session({ state: { references: Object.fromEntries(library.references.map((r) => [r.id, r])) } })
  t.on("GET", "/api/references", () => ({ json: { items: library.references, nextCursor: null } }))
  library.serve(t)
  await t.goto("/")
  const field = searchField(t.page)
  await field.waitFor()
  await field.fill(LINK)
  await t.page.getByRole("option", { name: /More options/ }).waitFor()
  const rows = await t.page.getByRole("option").allTextContents()
  const picked = (await t.page.getByRole("option", { selected: true }).textContent()) ?? ""
  await t.page.close()
  return { rows, picked }
}

async function siteHome(o: { poster?: boolean } = {}) {
  const t = await app.session({ viewport: { width: 1440, height: 1000 } })
  if (o.poster) await t.page.route(/watch-snip-work/, (route) => route.abort())
  await t.goto("/site/home.html")
  await t.page.getByRole("heading", { name: "Watch Snip work." }).scrollIntoViewIfNeeded()
  return t.page
}

const demoRows = (page: Page) => page.locator('[data-cursor="save-page"], [data-cursor="save-linked"], [data-cursor="more"]')

test("the Watch demo shows the app's rows for a new link, with Save page first and picked", async () => {
  const inApp = await appRows()
  const page = await siteHome()
  await page.locator('[data-cursor="save-page"]').waitFor({ timeout: 15_000 })
  assert.deepEqual(await demoRows(page).allTextContents(), inApp.rows)
  assert.equal(await page.locator('[data-cursor="save-page"]').getAttribute("data-on"), "true", "Save page is highlighted, as Enter's pick")
  assert.match(inApp.picked, /^Save page/)
  for (const gone of [/Website not found/, /scrape it here/, /Scrape the landing page/, /Crawl the site/, /Crawl up to/, /New website/])
    assert.equal(await page.getByText(gone).count(), 0, String(gone))
  await page.close()
})

test("the Watch demo chooses Save linked pages and the crawl starts from the link", async () => {
  const page = await siteHome()
  await until("Save linked pages chosen", async () => (await page.locator('[data-cursor="save-linked"]').getAttribute("data-on").catch(() => null)) === "true", 15_000)
  assert.equal(await page.locator('[data-cursor="save-page"]').getAttribute("data-on"), "false")
  await page.locator('[data-cursor="save-page"]').locator("xpath=..").getByText("Starting…").waitFor({ timeout: 5_000 })
  assert.equal(await demoRows(page).count(), 3, "Starting… shows under the rows, before search closes")
  await page.getByText(`Crawling ${LINK}`).waitFor({ timeout: 5_000 })
  assert.equal(await demoRows(page).count(), 0, "search closes once the crawl starts")
  await page.close()
})

test("the poster describes the add flow in the same words as the live demo", async () => {
  const poster = await siteHome({ poster: true })
  const posterText = await poster.getByText(/^Paste a link in search\./).first().textContent()
  assert.ok(await poster.locator('img[src="/site/watch-poster.webp"]').count(), "the poster shows the add flow frame")
  await poster.close()
  const live = await siteHome()
  await live.locator('[data-cursor="search"]').waitFor({ timeout: 15_000 })
  assert.equal(await live.getByText(/^Paste a link in search\./).first().textContent(), posterText)
  await live.close()
})
