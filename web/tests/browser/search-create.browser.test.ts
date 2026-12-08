// Search is the one way in: a saved site opens, a new address offers the landing page, this page or a crawl.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { boardOf, searchField, sleep, startApp, until, type App } from "./harness.ts"
import { realLibrary } from "./real-library.ts"

let app: App
let library: Awaited<ReturnType<typeof realLibrary>>
before(async () => {
  app = await startApp()
  library = await realLibrary([
    { url: "https://stripe.com/", title: "Stripe", pages: [{ path: "/", title: "Stripe", body: "Payments for thousands of businesses." }, { path: "/pricing", title: "Pricing", body: "Stripe pricing." }] },
  ])
})
after(async () => {
  await app?.stop()
  await library?.dispose()
})

/** Home, with a real library behind search: by default stripe.com saved with its start page and /pricing. */
async function home(o: { board?: boolean; lib?: typeof library; references?: () => unknown[] } = {}) {
  const lib = o.lib ?? library
  const references = Object.fromEntries(lib.references.map((r) => [r.id, r]))
  const t = await app.session({ state: { references, boards: { board1: boardOf() } } })
  t.on("GET", "/api/references", () => ({ json: { items: o.references?.() ?? lib.references, nextCursor: null } }))
  lib.serve(t)
  await t.goto(o.board ? "/b/board1" : "/")
  const field = searchField(t.page)
  await field.waitFor()
  return { t, page: t.page, field }
}
const stripe = () => library.site("https://stripe.com/")
const pricing = () => library.page("https://stripe.com/pricing")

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
  await until("in stripe's scope", () => new URL(page.url()).searchParams.get("site") === stripe().id)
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
  await page.getByRole("option", { name: /Open saved page.*stripe\.com\/pricing/ }).click()
  await until("page open", () => new URL(page.url()).searchParams.get("open") === `page:${pricing()}`)

  await t.goto("/")
  await field.fill("stripe.com/careers")
  await page.getByRole("option", { name: /Add stripe\.com\/careers/ }).click()
  await page.getByRole("option", { name: /Scrape this page/ }).click()
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.equal(posted(t)[0]!.url, "https://stripe.com/careers")
})

test("plain words show saved sites, then pages with why they matched, and never a capture", async () => {
  const { page, field } = await home()
  await field.fill("stripe pricing")
  const options = page.getByRole("option")
  await until("site then pages", async () => (await options.count()) === 3)
  assert.match((await options.nth(0).textContent()) ?? "", /stripe\.com.*Open$/, "the stripe.com site row")
  assert.match((await options.nth(1).textContent()) ?? "", /Pricing.*pricing page · stripe\.com\/pricing/)
  assert.equal(await page.getByRole("option", { name: /Website not found/ }).count(), 0)
  await options.nth(1).click()
  await until("page open", () => new URL(page.url()).searchParams.get("open") === `page:${pricing()}`)
})

test("a corrected query says what it searched for", async () => {
  const { page, field } = await home()
  await field.fill("thousnds")
  await page.getByText("Showing results for thousand").waitFor()
  await page.getByRole("option", { name: /stripe\.com/ }).first().waitFor()
})

test("nothing saved matches: words say how to add a site", async () => {
  const { page, field } = await home()
  await field.fill("hockey")
  await page.getByText("Nothing saved matches. To save a new site, type its address, like stripe.com.").waitFor()
  assert.equal(await page.getByRole("option").count(), 0)
})

test("an address that only resembles a saved site puts the add row first, ready for Enter, above the site it resembles", async () => {
  const { page, field } = await home()
  await field.fill("stripe.dev")
  const add = page.getByRole("option", { name: /Website not found/ })
  await add.waitFor()
  const options = page.getByRole("option")
  assert.match((await options.first().textContent()) ?? "", /Website not found/)
  assert.equal(await options.first().getAttribute("aria-selected"), "true")
  assert.match((await options.nth(1).textContent()) ?? "", /stripe\.com.*Open$/, "the stripe.com site row")
  await page.getByText("In your library", { exact: true }).waitFor()
  await field.press("Enter")
  await page.getByRole("option", { name: /Scrape the landing page/ }).waitFor()
})

test("a new exact URL whose word is only in a saved page's text: Add comes first, and the hit is listed under it", async () => {
  const lib = await realLibrary([{ url: "https://stripe.com/", title: "Stripe", pages: [{ path: "/", title: "Stripe", body: "An example of payments for thousands of businesses." }] }])
  try {
    const { page, field } = await home({ lib })
    await field.fill("https://example.org")
    await page.getByRole("option", { name: /Website not found/ }).waitFor()
    const options = page.getByRole("option")
    await until("the add row and the mentions", async () => (await options.count()) >= 2)
    const texts = await options.allTextContents()
    assert.match(texts[0]!, /Website not found/, "Add is the first row")
    assert.ok(texts.slice(1).some((x) => /stripe/i.test(x)), "the page mentioning the word is still listed, below")
    const label = page.getByText("In your library", { exact: true })
    assert.ok((await label.boundingBox())!.y > (await options.first().boundingBox())!.y, "the mentions sit under the add row")
    assert.equal(await options.first().getAttribute("aria-selected"), "true")
  } finally {
    await lib.dispose()
  }
})

test("an unsaved path on a saved site offers Add first and Enter picks it", async () => {
  const { page, field } = await home()
  await field.fill("stripe.com/careers")
  const options = page.getByRole("option")
  await page.getByRole("option", { name: /Add stripe\.com\/careers/ }).waitFor()
  assert.match((await options.first().textContent()) ?? "", /Add stripe\.com\/careers/)
  assert.match((await options.nth(1).textContent()) ?? "", /stripe\.com.*Open$/)
  await field.press("Enter")
  await page.getByRole("option", { name: /Scrape this page/ }).waitFor()
})

test("when nothing matches a new URL, the pill and the filtered canvas both say so and point at adding it", async () => {
  const { t, page, field } = await home()
  await t.goto(`/?q=${encodeURIComponent("https://example.org")}`)
  await page.getByText("No matches for “https://example.org”").waitFor()
  await page.getByText(/It isn't saved yet\. Add it from the search above/).waitFor()
  await field.click()
  await page.getByRole("option", { name: /Website not found/ }).waitFor()
  assert.equal(await page.getByRole("option").count(), 1, "the pill lists nothing else either")
  assert.equal(await page.getByText("In your library", { exact: true }).count(), 0)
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

test("when the library search fails, an address can still be added, but not by Enter alone", async () => {
  const { t, page, field } = await home()
  t.on("GET", "/api/search", () => ({ status: 500, json: { error: "down" } }))
  await field.fill("figma.com")
  await page.getByText("Couldn't check your library").waitFor()
  assert.equal(await page.getByRole("option", { name: /Website not found/ }).count(), 0)
  await field.press("Enter")
  await sleep(300)
  assert.equal(await page.getByRole("option", { name: /Scrape the landing page/ }).count(), 0, "Enter does not start adding")
  await page.getByRole("option", { name: /Add figma\.com/ }).click()
  await page.getByRole("option", { name: /Scrape the landing page/ }).waitFor()
})

test("a site with a second copy still capturing shows once, capturing, with no third capture offered", async () => {
  const lib = await realLibrary([
    { url: "https://stripe.com/", title: "Stripe", pages: [{ path: "/", title: "Stripe" }] },
    { url: "https://www.stripe.com/", title: "Stripe", status: "capturing" },
  ])
  try {
    const { page, field } = await home({ lib })
    for (const q of ["stripe.com", "https://www.stripe.com/"]) {
      await field.fill(q)
      await page.getByRole("option", { name: /stripe\.com.*Capturing/ }).waitFor()
      assert.equal(await page.getByRole("option", { name: /^\W*stripe\.com(?!\/)/ }).count(), 1, `${q}: one row for stripe.com`)
      assert.equal(await page.getByRole("option", { name: /again/ }).count(), 0, q)
    }
  } finally {
    await lib.dispose()
  }
})

test("a saved site is never 'not found': one-letter names, a path on a queued site, local addresses", async () => {
  const lib = await realLibrary([
    { url: "https://acme.test/", title: "Acme", pages: [{ path: "/pricing", title: "Linear app pricing plans" }] },
    { url: "https://x.com/", title: "X", pages: [{ path: "/", title: "X" }] },
    { url: "http://localhost:3000/", title: "Local", pages: [{ path: "/", title: "Local" }] },
    { url: "https://linear.app/", title: "Linear", status: "queued" },
  ])
  try {
    const { page, field } = await home({ lib })
    for (const [q, domain] of [["x.com", "x.com"], ["https://x.com/home", "x.com"], ["localhost:3000", "localhost"], ["linear.app/pricing", "linear.app"]]) {
      await field.fill(q)
      await page.getByRole("option", { name: new RegExp(domain.replace(".", "\\.")) }).first().waitFor()
      await until(`${q} answered`, async () => !(await page.getByText("Checking your library").count()))
      assert.equal(await page.getByRole("option", { name: /Website not found/ }).count(), 0, q)
    }
  } finally {
    await lib.dispose()
  }
})

test("Enter pressed before the lookup answers runs the row it was going to choose", async () => {
  const { t, page, field } = await home()
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  t.on("GET", "/api/search", async (req) => (req.query.get("q") === "figma.com" ? (await gate, undefined) : undefined))
  await field.fill("figma.com")
  await page.getByText("Checking your library").waitFor()
  await field.press("Enter")
  release()
  await page.getByRole("option", { name: /Scrape the landing page/ }).waitFor()
})

test("an Enter pressed while checking is dropped once the query changes", async () => {
  const { t, page, field } = await home()
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  t.on("GET", "/api/search", async (req) => (req.query.get("q") === "figma.com" ? (await gate, undefined) : undefined))
  await field.fill("figma.com")
  await page.getByText("Checking your library").waitFor()
  await field.press("Enter")
  await field.fill("")
  release()
  await field.fill("figma.com")
  await page.getByRole("option", { name: /Website not found/ }).waitFor()
  await sleep(300)
  assert.equal(await page.getByRole("option", { name: /Scrape the landing page/ }).count(), 0)
})

test("keys that pick an input-method candidate don't run a search result", async () => {
  const { page, field } = await home()
  await field.fill("stripe")
  await page.getByRole("option", { name: /stripe\.com/ }).first().waitFor()
  for (const key of ["ArrowDown", "Enter"])
    await field.evaluate((el, key) => el.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode: 229, isComposing: true, bubbles: true, cancelable: true })), key)
  await sleep(150)
  assert.equal(new URL(page.url()).searchParams.get("site"), null, "Enter while composing commits the text, it doesn't open a site")
  assert.equal(await page.getByRole("option", { selected: true }).count(), 0, "arrows while composing move the candidate, not the results")
})

test("an open lookup row follows the library: a capture that finishes and is renamed stops saying Capturing without typing", async () => {
  const lib = await realLibrary([{ url: "https://northstar.test/", title: "Northstar", status: "capturing", pages: [{ path: "/", title: "Northstar" }] }])
  try {
    const { page, field } = await home({ lib })
    await field.fill("northstar.test")
    const row = page.getByRole("option", { name: /northstar\.test/ }).first()
    await page.getByRole("option", { name: /northstar\.test.*Capturing/ }).waitFor()
    // Choose the page row under the site; the rows reorder when the capture finishes.
    await page.keyboard.press("ArrowDown")
    const chosen = page.getByRole("option", { selected: true })
    assert.doesNotMatch((await chosen.textContent()) ?? "", /Capturing|again/, "the page row is chosen")
    await lib.finish("https://northstar.test/", "Northstar Ledger")
    await until("the row says the capture is done", async () => /Open$/.test((await row.textContent()) ?? ""), 8000)
    await until("the row shows the new name", async () => /Northstar Ledger/.test((await row.textContent()) ?? ""), 8000)
    assert.equal(await field.inputValue(), "northstar.test", "the query is untouched")
    assert.ok(await field.evaluate((el) => el === document.activeElement), "focus stays in search")
    assert.doesNotMatch((await chosen.textContent()) ?? "", /Open$|again/, "the same page row stays chosen, not whatever row took its place")
  } finally {
    await lib.dispose()
  }
})

test("a capture nothing else on screen follows (started elsewhere) still stops saying Capturing in an open lookup", async () => {
  const lib = await realLibrary([{ url: "https://northstar.test/", title: "Northstar", status: "capturing", pages: [{ path: "/", title: "Northstar" }] }])
  try {
    // The capture card never adopts it, so no library reload comes from there: only the open row's own rereads.
    const { page, field } = await home({ lib, references: () => [] })
    await field.fill("northstar.test")
    const row = page.getByRole("option", { name: /northstar\.test/ }).first()
    await page.getByRole("option", { name: /northstar\.test.*Capturing/ }).waitFor()
    await lib.finish("https://northstar.test/", "Northstar Ledger")
    await until("the row says the capture is done", async () => /Northstar Ledger.*Open$/.test((await row.textContent()) ?? ""), 10000)
  } finally {
    await lib.dispose()
  }
})

test("an exact saved page URL opens that page first, even when another record of the site was saved first; Add is never offered for it", async () => {
  const lib = await realLibrary([
    { url: "https://www.w3.org/", title: "W3C", pages: [{ path: "/", title: "W3C" }] },
    { url: "https://www.w3.org/standards", title: "W3C", pages: [{ path: "/standards", title: "Standards" }] },
  ])
  try {
    const { t, page, field } = await home({ lib })
    for (const q of ["https://www.w3.org/standards", "w3.org/standards/"]) {
      await field.fill(q)
      const options = page.getByRole("option")
      await options.first().waitFor()
      await until(`${q} answered`, async () => !(await page.getByText("Checking your library").count()))
      const texts = await options.allTextContents()
      assert.match(texts[0]!, /Open saved page/, `${q}: the saved page is the first row`)
      assert.ok(!texts.some((x) => /Not saved yet|^Add /.test(x)), `${q}: no add row for a saved page: ${texts.join(" | ")}`)
    }
    await field.press("Enter")
    await until("page open", () => new URL(page.url()).searchParams.get("open") === `page:${lib.page("https://www.w3.org/standards")}`)
    assert.equal(t.count("POST", "/api/references"), 0)
  } finally {
    await lib.dispose()
  }
})

test("a page a crawl saved counts as saved: its URL opens it, and an unsaved path on the site still offers Add first", async () => {
  const lib = await realLibrary([{ url: "https://acme.test/", title: "Acme", pages: [{ path: "/", title: "Acme" }, { path: "/pricing", title: "Pricing" }] }])
  try {
    const { page, field } = await home({ lib })
    await field.fill("acme.test/pricing")
    await page.getByRole("option", { name: /Open saved page/ }).waitFor()
    assert.match((await page.getByRole("option").first().textContent()) ?? "", /Open saved page/)
    await field.fill("acme.test/careers")
    const add = page.getByRole("option", { name: /Add acme\.test\/careers/ })
    await add.waitFor()
    assert.equal(await page.getByRole("option").first().getAttribute("aria-selected"), "true")
    assert.match((await page.getByRole("option").first().textContent()) ?? "", /Add acme\.test\/careers/)
    assert.equal(await page.getByRole("option", { name: /Open saved page/ }).count(), 0)
  } finally {
    await lib.dispose()
  }
})

test("an open lookup reads the library again when it changes, and on coming back to search after a change while closed", async () => {
  const lib = await realLibrary([{ url: "https://northstar.test/", title: "Northstar", pages: [{ path: "/", title: "Northstar" }] }])
  try {
    const { page, field } = await home({ lib })
    await field.fill("northstar.test")
    const row = page.getByRole("option", { name: /northstar\.test/ }).first()
    await row.waitFor()
    await lib.rename("https://northstar.test/", "Northstar Ledger")
    await page.evaluate(() => window.dispatchEvent(new Event("rs:reload")))
    await until("the open row shows the new name", async () => /Northstar Ledger/.test((await row.textContent()) ?? ""), 5000)
    await field.blur()
    await lib.rename("https://northstar.test/", "Northstar Atlas")
    await page.evaluate(() => window.dispatchEvent(new Event("rs:reload")))
    await field.focus()
    await until("the rows are read again on focus", async () => /Northstar Atlas/.test((await row.textContent()) ?? ""), 5000)
  } finally {
    await lib.dispose()
  }
})

test("a reread that fails keeps the rows on screen, and the highlighted row stays the one Enter runs", async () => {
  const lib = await realLibrary([{ url: "https://northstar.test/", title: "Northstar", status: "capturing", pages: [{ path: "/", title: "Northstar" }] }])
  try {
    const { t, page, field } = await home({ lib, references: () => [] })
    let failing = false
    t.on("GET", "/api/search", async () => (failing ? { status: 500, json: { error: "down" } } : undefined))
    await field.fill("northstar.test/missing")
    await page.getByRole("option", { name: /northstar\.test.*Capturing/ }).waitFor()
    const chosen = page.getByRole("option", { selected: true })
    const before = (await chosen.textContent()) ?? ""
    failing = true
    const searches = t.count("GET", "/api/search")
    await until("a reread was tried", () => t.count("GET", "/api/search") > searches, 8000)
    assert.equal(await page.getByText(/Couldn.t check your library/).count(), 0, "a failed reread is not shown as a failed lookup")
    assert.equal((await chosen.textContent()) ?? "", before, "the rows stay as they were")
    failing = false
    await lib.finish("https://northstar.test/", "Northstar Ledger")
    await until("the row says the capture is done", async () => !/Capturing/.test((await page.getByRole("option", { name: /northstar\.test/ }).first().textContent()) ?? ""), 10000)
    assert.match((await chosen.textContent()) ?? "", /northstar\.test/, "the highlighted site row stays highlighted")
    assert.doesNotMatch((await chosen.textContent()) ?? "", /^Add /, "not the add row that moved into its place")
  } finally {
    await lib.dispose()
  }
})
