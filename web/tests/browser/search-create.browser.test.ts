// Search is the one way in: a saved site opens, a new address offers the landing page, this page or a crawl.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { boardOf, reference, savedPage, searchField, sleep, startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const stripe = reference({ id: "stripe", url: "https://stripe.com/", domain: "stripe.com", title: "Stripe" })

/** Home, with stripe.com saved (one page: /pricing) and the search lookup answering like the Worker. */
async function home(o: { board?: boolean } = {}) {
  const t = await app.session({ state: { references: { stripe }, boards: { board1: boardOf() } } })
  t.on("GET", "/api/references", () => ({ json: { items: [stripe], nextCursor: null } }))
  t.on("GET", "/api/search", (req) => ({ json: searchLike(req.query.get("q") ?? "") }))
  t.on("GET", "/api/references/stripe", () => ({ json: { reference: stripe, pages: [savedPage({ id: "pricing", referenceId: "stripe", path: "/pricing", title: "Pricing" })], animations: [] } }))
  await t.goto(o.board ? "/b/board1" : "/")
  const field = searchField(t.page)
  await field.waitFor()
  return { t, page: t.page, field }
}
const pricing = savedPage({ id: "pricing", referenceId: "stripe", path: "/pricing", title: "Pricing" })
const hitMatch = { matched: ["stripe"], unmatched: [], in: ["site"] }

/** What GET /api/search answers for stripe.com saved with its pricing page: the named site, exact by name or domain. */
function searchLike(q: string) {
  const typed = q.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")
  const fixed = typed.replace("strpe", "stripe")
  const corrected = fixed !== typed ? { strpe: "stripe" } : {}
  const named = fixed.startsWith("stripe")
  return {
    query: q,
    terms: [fixed],
    corrected,
    site: named ? { reference: stripe, exact: fixed === "stripe" || fixed === "stripe.com" } : null,
    sites: named ? [{ reference: stripe, match: hitMatch, reasons: ["Stripe"], bestPage: { id: "pricing", path: "/pricing" } }] : [],
    pages: named ? [{ page: pricing, reference: { id: "stripe", title: "Stripe", domain: "stripe.com", favicon: null }, notes: null, match: hitMatch, reasons: ["Stripe", "pricing page"], section: null, excerpt: null }] : [],
  }
}

const posted = (t: Awaited<ReturnType<typeof home>>["t"]) => t.list("POST", "/api/references").map((r) => ({ url: r.body.url, mode: r.body.mode, maxPages: r.body.maxPages, collectionIds: r.body.collectionIds, allowDuplicate: r.body.allowDuplicate }))

test("the dock has no + button and the placeholder is plain words", async () => {
  const { page, field } = await home()
  assert.equal(await page.getByRole("button", { name: /^Add a site/ }).count(), 0)
  assert.equal(await field.getAttribute("placeholder"), "Search saves or paste a link")
  assert.equal(await page.locator("kbd").filter({ hasText: "/" }).count(), 0)
  await page.locator("body").press("/")
  assert.ok(await field.evaluate((el) => el === document.activeElement), "/ still focuses search")
})

test("keyboard only: a new address, Enter, arrow to Crawl, choose a page cap, Enter", async () => {
  const { t, page, field } = await home()
  await field.focus()
  await page.keyboard.type("figma.com/community")
  await page.getByRole("option", { name: /Website not found/ }).waitFor()
  await page.getByText("Do you want to add this new website?").waitFor()
  await page.keyboard.press("Enter")
  const chosen = page.getByRole("option", { selected: true })
  await until("this page is the default", async () => /Scrape this page/.test((await chosen.textContent()) ?? ""))
  await page.keyboard.press("ArrowDown")
  await until("crawl chosen", async () => /Crawl the site/.test((await chosen.textContent()) ?? ""))
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Enter")
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://figma.com/", mode: "crawl", maxPages: 50, collectionIds: undefined, allowDuplicate: false }])
  await until("search clears", async () => (await field.inputValue()) === "")
})

test("Escape steps back from the capture choices, then closes search", async () => {
  const { page, field } = await home()
  await field.fill("figma.com")
  await page.getByRole("option", { name: /Website not found/ }).click()
  await page.getByRole("option", { name: /Scrape the landing page/ }).waitFor()
  assert.equal(await page.getByRole("option", { name: /Scrape this page/ }).count(), 0, "a bare domain has no separate page to scrape")
  await field.press("Escape")
  await page.getByRole("option", { name: /Website not found/ }).waitFor()
  await field.press("Escape")
  assert.equal(await field.evaluate((el) => el === document.activeElement), false)
  assert.equal(await field.inputValue(), "figma.com")
})

test("a saved site comes first and opens; a saved domain is never offered as not found", async () => {
  const { page, field } = await home()
  await field.fill("https://stripe.com")
  await page.getByRole("option", { name: /stripe\.com/ }).first().waitFor()
  assert.equal(await page.getByRole("option", { name: /Website not found/ }).count(), 0)
  await page.getByRole("option", { name: /Capture stripe\.com again/ }).waitFor()
  await field.press("Enter")
  await until("in stripe's scope", () => new URL(page.url()).searchParams.get("site") === "stripe")
})

test("capturing a saved site again sends it as a deliberate duplicate", async () => {
  const { t, page, field } = await home()
  await field.fill("stripe.com")
  await page.getByRole("option", { name: /Capture stripe\.com again/ }).click()
  await page.getByRole("option", { name: /Scrape the landing page/ }).click()
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.equal(posted(t)[0]!.allowDuplicate, true)
})

test("a saved path opens that page; an unsaved path on a saved site offers to add it", async () => {
  const { t, page, field } = await home()
  await field.fill("stripe.com/pricing")
  await page.getByRole("option", { name: /Open \/pricing/ }).click()
  await until("page open", () => new URL(page.url()).searchParams.get("open") === "page:pricing")

  await t.goto("/")
  await field.fill("stripe.com/careers")
  await page.getByRole("option", { name: /Add stripe\.com\/careers/ }).click()
  await page.getByRole("option", { name: /Scrape this page/ }).click()
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.equal(posted(t)[0]!.url, "https://stripe.com/careers")
})

test("plain words show saved sites, then pages with why they matched, and never a capture", async () => {
  const { page, field } = await home()
  await field.fill("stripe")
  const options = page.getByRole("option")
  await until("site then page", async () => (await options.count()) === 2)
  assert.match((await options.nth(0).textContent()) ?? "", /stripe\.com.*Open$/, "the stripe.com site row")
  assert.match((await options.nth(1).textContent()) ?? "", /Pricing.*Stripe · pricing page · stripe\.com\/pricing/)
  assert.equal(await page.getByRole("option", { name: /Website not found/ }).count(), 0)
  await options.nth(1).click()
  await until("page open", () => new URL(page.url()).searchParams.get("open") === "page:pricing")
})

test("a corrected query says what it searched for", async () => {
  const { page, field } = await home()
  await field.fill("strpe")
  await page.getByText("Showing results for stripe").waitFor()
  await page.getByRole("option", { name: /stripe\.com/ }).first().waitFor()
})

test("nothing saved matches: words say how to add a site", async () => {
  const { page, field } = await home()
  await field.fill("hockey")
  await page.getByText("Nothing saved matches. To save a new site, type its address, like stripe.com.").waitFor()
  assert.equal(await page.getByRole("option").count(), 0)
})

test("an address that only resembles a saved site lists it first and keeps the add row last, ready for Enter", async () => {
  const { page, field } = await home()
  await field.fill("stripe.dev")
  const add = page.getByRole("option", { name: /Website not found/ })
  await add.waitFor()
  const options = page.getByRole("option")
  assert.match((await options.first().textContent()) ?? "", /stripe\.com.*Open$/, "the stripe.com site row")
  assert.equal(await options.last().getAttribute("aria-selected"), "true")
  await field.press("Enter")
  await page.getByRole("option", { name: /Scrape the landing page/ }).waitFor()
})

test("on a board, a capture from search lands on the board", async () => {
  const { t, page, field } = await home({ board: true })
  await field.fill("figma.com")
  await page.getByRole("option", { name: /Website not found/ }).click()
  await page.getByText("Saves to Moodboard").waitFor()
  await page.getByRole("option", { name: /Scrape the landing page/ }).click()
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t)[0]!.collectionIds, ["board1"])
})

test("results share the pill's corner radius, and search grows on hover and focus without ever shrinking or showing a stroke", async () => {
  const { page, field } = await home()
  const pill = page.locator(".snip-toolbar-search > div").first()
  const width = async () => (await pill.boundingBox())!.width
  const rest = await width()
  await pill.hover()
  await sleep(600)
  assert.ok((await width()) > rest, "hover grows it")
  await field.fill("figma.com")
  await sleep(600)
  assert.ok((await width()) >= rest, "never below rest size while focused")
  const outline = await field.evaluate((el) => getComputedStyle(el.parentElement!).outlineStyle)
  assert.equal(outline, "none")
  const radii = await page.evaluate(() => {
    const field = document.querySelector("[data-search]")!.parentElement!
    const surface = field.previousElementSibling as HTMLElement
    return [getComputedStyle(field).height, getComputedStyle(surface).borderTopLeftRadius]
  })
  assert.equal(parseFloat(radii[1]!), parseFloat(radii[0]!) / 2, "the surface rounds like the pill")
})
