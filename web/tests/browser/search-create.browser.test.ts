// Search is the one way in: a saved site opens, and a new address saves that exact page with Enter, or the pages it links to.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { boardOf, pasteOnPage, searchField, sleep, startApp, until, type App } from "./harness.ts"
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

/** The search rows, as their text reads. */
const rows = async (page: Awaited<ReturnType<typeof home>>["page"]) => page.getByRole("option").allTextContents()
const selected = (page: Awaited<ReturnType<typeof home>>["page"]) => page.getByRole("option", { selected: true })

test("the dock has no + button and the placeholder is plain words", async () => {
  const { page, field } = await home()
  assert.equal(await page.getByRole("button", { name: /^Add a site/ }).count(), 0)
  assert.equal(await field.getAttribute("placeholder"), "Search saves or paste a link")
  assert.equal(await page.locator("kbd").filter({ hasText: "/" }).count(), 0)
  await page.locator("body").press("/")
  assert.ok(await field.evaluate((el) => el === document.activeElement), "/ still focuses search")
})

test("keyboard only: a new link offers Save page, ready for Enter, which saves that exact page", async () => {
  const { t, page, field } = await home()
  await field.focus()
  await page.keyboard.type("figma.com/community")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  const texts = await rows(page)
  assert.equal(texts.length, 3, texts.join(" | "))
  assert.match(texts[0]!, /^Save pagefigma\.com\/community$/)
  assert.match(texts[1]!, /^Save linked pagesUp to 25 pages, from figma\.com\/community$/)
  assert.equal(texts[2], "More optionsAnother page count, sign-in or board")
  assert.match((await selected(page).textContent()) ?? "", /^Save page/, "Save page is the default")
  await page.getByRole("option", { name: /More options/ }).waitFor()
  await page.keyboard.press("Enter")
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://figma.com/community", mode: "single", maxPages: 1, collectionIds: undefined, allowDuplicate: undefined }])
  await until("search clears", async () => (await field.inputValue()) === "")
})

test("Save linked pages crawls from the link as typed, up to 25, and has no page count to change", async () => {
  const { t, page, field } = await home()
  await field.focus()
  await page.keyboard.type("figma.com/community")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  await page.keyboard.press("ArrowDown")
  await until("Save linked pages chosen", async () => /^Save linked pages/.test((await selected(page).textContent()) ?? ""))
  for (const key of ["ArrowRight", "ArrowLeft", "ArrowRight"]) await page.keyboard.press(key)
  assert.match((await selected(page).textContent()) ?? "", /^Save linked pagesUp to 25 pages, from /, "left and right change no count")
  assert.equal(await page.getByRole("group", { name: "Pages to crawl" }).count(), 0)
  assert.equal(await page.getByText(/Crawl up to/).count(), 0)
  await page.keyboard.press("Enter")
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://figma.com/community", mode: "crawl", maxPages: 25, collectionIds: undefined, allowDuplicate: true }])
})

test("the old create step is gone: no not-found pill, no scrape or crawl choices, no header", async () => {
  const { page, field } = await home()
  await field.fill("figma.com/community")
  await page.getByRole("option", { name: /^\W*Save page/ }).click()
  await sleep(300)
  for (const gone of [/Website not found/, /Do you want to add/, /Scrape/, /Crawl the site/, /New website/, /Already saved/, /Saves to/])
    assert.equal(await page.getByText(gone).count(), 0, String(gone))
})

test("Upload images names every type the picker accepts", async () => {
  const { page, field } = await home()
  await field.focus()
  const row = page.getByRole("option", { name: /Upload images/ })
  await row.waitFor()
  const picker = page.locator('input[type="file"]')
  assert.equal(await picker.count(), 1, "one file picker on home")
  const accepted = ((await picker.getAttribute("accept")) ?? "").split(",")
  assert.ok(accepted.includes("image/avif"), accepted.join(","))
  const named = ((await row.textContent()) ?? "").replace(/^Upload images/, "").split(/, | or /)
  assert.deepEqual(named.map((n) => n.toLowerCase()), accepted.map((t) => t.replace("image/", "")))
})

test("Escape closes search straight away, with the address kept", async () => {
  const { page, field } = await home()
  await field.fill("figma.com")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  assert.match((await rows(page))[0]!, /^Save pagefigma\.com$/, "a bare domain saves its start page")
  await field.press("Escape")
  assert.equal(await field.evaluate((el) => el === document.activeElement), false)
  assert.equal(await page.getByRole("option").count(), 0)
  assert.equal(await field.inputValue(), "figma.com")
})

test("a link pasted outside any field goes into search with its rows, not into a dialog", async () => {
  const { t, page, field } = await home()
  await pasteOnPage(page, "have a look at https://figma.com/community before the meeting")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  assert.equal(await field.inputValue(), "https://figma.com/community")
  assert.ok(await field.evaluate((el) => el === document.activeElement), "search takes focus")
  assert.equal(await page.getByRole("dialog").count(), 0)
  await field.press("Enter")
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://figma.com/community", mode: "single", maxPages: 1, collectionIds: undefined, allowDuplicate: undefined }])
})

test("a saved site comes first and opens, with Save linked pages, More options and Re-capture below it", async () => {
  const { page, field } = await home()
  await field.fill("https://stripe.com")
  await page.getByRole("option", { name: /Re-capture stripe\.com/ }).waitFor()
  const texts = await rows(page)
  assert.match(texts[0]!, /stripe\.com.*Open$/, "the stripe.com site row")
  assert.match(texts[1]!, /^Save linked pagesUp to 25 pages, from stripe\.com$/)
  assert.equal(texts[2], "More optionsAnother page count, sign-in or board")
  assert.match(texts[3]!, /^Re-capture stripe\.comCaptures the whole website again$/)
  assert.ok(!texts.some((x) => /^Save page/.test(x)), "a saved site is not offered as a new page")
  await field.press("Enter")
  await until("in stripe's scope", () => new URL(page.url()).searchParams.get("site") === stripe().id)
})

test("Re-capture asks first, as everywhere else, then recaptures the saved site", async () => {
  const { t, page, field } = await home()
  await field.fill("stripe.com")
  await page.getByRole("option", { name: /Re-capture stripe\.com/ }).click()
  const dialog = page.getByRole("dialog", { name: "Re-capture stripe.com?" })
  await dialog.waitFor()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await dialog.waitFor({ state: "detached" })
  assert.equal(t.count("POST", `/api/references/${stripe().id}/recapture`), 0, "Cancel recaptures nothing")

  await field.fill("stripe.com")
  await page.getByRole("option", { name: /Re-capture stripe\.com/ }).click()
  await dialog.getByRole("button", { name: "Re-capture" }).click()
  await until("recapture sent", () => t.count("POST", `/api/references/${stripe().id}/recapture`) === 1)
  await page.getByText("Re-capture queued").waitFor()
  await until("search clears", async () => (await field.inputValue()) === "")
  assert.equal(t.count("POST", "/api/references"), 0, "no new reference, so no duplicate")
})

test("a saved path opens that page, and offers Save linked pages from it", async () => {
  const { t, page, field } = await home()
  await field.fill("stripe.com/pricing")
  await page.getByRole("option", { name: /Open saved page/ }).waitFor()
  const texts = await rows(page)
  assert.match(texts[0]!, /^Open saved page.*stripe\.com\/pricing/)
  assert.match(texts[1]!, /^Save linked pagesUp to 25 pages, from stripe\.com\/pricing$/)
  assert.equal(texts[2], "More optionsAnother page count, sign-in or board")
  assert.match(texts[3]!, /stripe\.com.*Open$/)
  assert.ok(!texts.some((x) => /^Save page/.test(x)), "a saved page is not offered again")
  await page.getByRole("option", { name: /^\W*Save linked pages/ }).click()
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://stripe.com/pricing", mode: "crawl", maxPages: 25, collectionIds: undefined, allowDuplicate: true }])
  await until("search clears once the save has started", async () => (await field.inputValue()) === "")

  await field.fill("stripe.com/pricing")
  await page.getByRole("option", { name: /Open saved page.*stripe\.com\/pricing/ }).click()
  await until("page open", () => new URL(page.url()).searchParams.get("open") === `page:${pricing()}`)
})

test("plain words show saved sites, then pages with why they matched, and never a capture", async () => {
  const { page, field } = await home()
  await field.fill("stripe pricing")
  const options = page.getByRole("option")
  await until("site then pages", async () => (await options.count()) === 3)
  assert.match((await options.nth(0).textContent()) ?? "", /stripe\.com.*Open$/, "the stripe.com site row")
  assert.match((await options.nth(1).textContent()) ?? "", /Pricing.*pricing page · stripe\.com\/pricing/)
  assert.equal(await page.getByRole("option", { name: /Save page|Save linked pages/ }).count(), 0)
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

test("an address that only resembles a saved site puts Save page first, ready for Enter, above the site it resembles", async () => {
  const { t, page, field } = await home()
  await field.fill("stripe.dev")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  const options = page.getByRole("option")
  await until("the save rows and the mention", async () => (await options.count()) >= 4)
  assert.match((await options.nth(0).textContent()) ?? "", /^Save pagestripe\.dev$/)
  assert.equal(await options.first().getAttribute("aria-selected"), "true")
  assert.match((await options.nth(1).textContent()) ?? "", /^Save linked pages/)
  assert.match((await options.nth(2).textContent()) ?? "", /^More options/)
  assert.match((await options.nth(3).textContent()) ?? "", /stripe\.com.*Open$/, "the stripe.com site row")
  await page.getByText("In your library", { exact: true }).waitFor()
  await field.press("Enter")
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://stripe.dev/", mode: "single", maxPages: 1, collectionIds: undefined, allowDuplicate: undefined }])
})

test("a new exact URL whose word is only in a saved page's text: Save page comes first, and the hit is listed under the save rows", async () => {
  const lib = await realLibrary([{ url: "https://stripe.com/", title: "Stripe", pages: [{ path: "/", title: "Stripe", body: "An example of payments for thousands of businesses." }] }])
  try {
    const { page, field } = await home({ lib })
    await field.fill("https://example.org")
    await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
    const options = page.getByRole("option")
    await until("the save rows and the mentions", async () => (await options.count()) >= 3)
    const texts = await options.allTextContents()
    assert.match(texts[0]!, /^Save page/, "Save page is the first row")
    assert.match(texts[1]!, /^Save linked pages/)
    assert.ok(texts.slice(2).some((x) => /stripe/i.test(x)), "the page mentioning the word is still listed, below")
    const label = page.getByText("In your library", { exact: true })
    assert.ok((await label.boundingBox())!.y > (await options.nth(1).boundingBox())!.y, "the mentions sit under the save rows")
    assert.equal(await options.first().getAttribute("aria-selected"), "true")
  } finally {
    await lib.dispose()
  }
})

test("an unsaved path on a saved site offers Save page first, then Save linked pages and the site, and Enter saves that page", async () => {
  const { t, page, field } = await home()
  await field.fill("stripe.com/careers")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  const texts = await rows(page)
  assert.match(texts[0]!, /^Save pagestripe\.com\/careers$/)
  assert.match(texts[1]!, /^Save linked pagesUp to 25 pages, from stripe\.com\/careers$/)
  assert.equal(texts[2], "More optionsAnother page count, sign-in or board")
  assert.match(texts[3]!, /stripe\.com.*Open$/)
  assert.ok(!texts.some((x) => /again/.test(x)), "Capture again is for the site's own address")
  assert.match((await selected(page).textContent()) ?? "", /^Save page/)
  await field.press("Enter")
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://stripe.com/careers", mode: "single", maxPages: 1, collectionIds: undefined, allowDuplicate: undefined }])
})

test("when nothing matches a new URL, the pill and the filtered canvas both say so and point at adding it", async () => {
  const { t, page, field } = await home()
  await t.goto(`/?q=${encodeURIComponent("https://example.org")}`)
  await page.getByText("No matches for “https://example.org”").waitFor()
  await page.getByText(/It isn't saved yet\. Add it from the search above/).waitFor()
  await field.click()
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  assert.deepEqual(await rows(page), ["Save pageexample.org", "Save linked pagesUp to 25 pages, from example.org", "More optionsAnother page count, sign-in or board"], "the pill lists nothing else either")
  assert.equal(await page.getByText("In your library", { exact: true }).count(), 0)
})

test("on a board, both save rows say To <board> and what they save lands on the board", async () => {
  const { t, page, field } = await home({ board: true })
  await field.fill("figma.com")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  assert.deepEqual(await rows(page), ["Save pagefigma.comTo Moodboard", "Save linked pagesUp to 25 pages, from figma.comTo Moodboard", "More optionsAnother page count, sign-in or board"])
  await field.press("Enter")
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://figma.com/", mode: "single", maxPages: 1, collectionIds: ["board1"], allowDuplicate: undefined }])
  await until("search clears once the save has started", async () => (await field.inputValue()) === "")

  await field.fill("figma.com/community")
  await page.getByRole("option", { name: /^\W*Save linked pages/ }).click()
  await until("second POST sent", () => t.count("POST", "/api/references") === 2)
  assert.deepEqual(posted(t)[1], { url: "https://figma.com/community", mode: "crawl", maxPages: 25, collectionIds: ["board1"], allowDuplicate: true })
})

test("off a board the save rows name no board", async () => {
  const { page, field } = await home()
  await field.fill("figma.com")
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  assert.equal(await page.getByText(/^To /).count(), 0)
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

test("when the library search fails, an address can still be saved, but not by Enter alone", async () => {
  const { t, page, field } = await home()
  t.on("GET", "/api/search", () => ({ status: 500, json: { error: "down" } }))
  await field.fill("figma.com")
  await page.getByText("Couldn't check your library, so this page may already be saved.", { exact: true }).waitFor()
  assert.deepEqual(await rows(page), ["Save pagefigma.com", "Save linked pagesUp to 25 pages, from figma.com", "More optionsAnother page count, sign-in or board"])
  assert.equal(await page.getByRole("option", { selected: true }).count(), 0, "nothing is preselected")
  await field.press("Enter")
  await sleep(300)
  assert.equal(t.count("POST", "/api/references"), 0, "Enter does not start saving")
  await page.getByRole("option", { name: /^\W*Save page/ }).click()
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://figma.com/", mode: "single", maxPages: 1, collectionIds: undefined, allowDuplicate: undefined }])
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
      assert.equal(await page.getByRole("option", { name: /Re-capture|again/ }).count(), 0, q)
    }
  } finally {
    await lib.dispose()
  }
})

test("a new page of a site that is queued or capturing: Enter saves that page, and the running site is the row below", async () => {
  const lib = await realLibrary([
    { url: "https://react.dev/", title: "React", status: "queued" },
    { url: "https://vuejs.org/", title: "Vue", status: "capturing", pages: [{ path: "/", title: "Vue" }] },
  ])
  try {
    const { t, page, field } = await home({ lib })
    for (const [q, domain] of [["https://react.dev/learn", "react.dev"], ["vuejs.org/guide", "vuejs.org"]] as const) {
      await field.fill(q)
      await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
      await until(`${q} answered`, async () => !(await page.getByText("Checking your library").count()))
      const texts = await rows(page)
      assert.match(texts[0]!, new RegExp(`^Save page${domain.replace(".", "\\.")}/`), `${q}: ${texts.join(" | ")}`)
      assert.match((await selected(page).textContent()) ?? "", /^Save page/, `${q}: Save page is the row Enter runs`)
      assert.ok(texts.slice(1).some((x) => x.includes(domain) && !/^Save/.test(x)), `${q}: the running site is still listed below`)
    }
    await field.fill("https://react.dev/learn")
    await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
    await until("answered", async () => /^Save page/.test((await selected(page).textContent()) ?? ""))
    await field.press("Enter")
    await until("POST sent", () => t.count("POST", "/api/references") === 1)
    assert.deepEqual(posted(t), [{ url: "https://react.dev/learn", mode: "single", maxPages: 1, collectionIds: undefined, allowDuplicate: undefined }])
    assert.equal(new URL(page.url()).searchParams.get("site"), null, "Enter did not open the running site")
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
      // An unknown site's rows list the library under "In your library"; a saved site's own row needs no such heading.
      assert.equal(await page.getByText("In your library", { exact: true }).count(), 0, q)
      assert.ok(await page.getByRole("option", { name: new RegExp(`^\\W*${domain.replace(".", "\\.")}(?!\\/)`) }).count(), `${q}: the saved site's own row`)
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
  await until("POST sent", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://figma.com/", mode: "single", maxPages: 1, collectionIds: undefined, allowDuplicate: undefined }])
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
  await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  await sleep(300)
  assert.equal(t.count("POST", "/api/references"), 0)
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
      assert.ok(!texts.some((x) => /^Save page/.test(x)), `${q}: no Save page row for a saved page: ${texts.join(" | ")}`)
    }
    await field.press("Enter")
    await until("page open", () => new URL(page.url()).searchParams.get("open") === `page:${lib.page("https://www.w3.org/standards")}`)
    assert.equal(t.count("POST", "/api/references"), 0)
  } finally {
    await lib.dispose()
  }
})

test("a page a crawl saved counts as saved: its URL opens it, and an unsaved path on the site still offers Save page first", async () => {
  const lib = await realLibrary([{ url: "https://acme.test/", title: "Acme", pages: [{ path: "/", title: "Acme" }, { path: "/pricing", title: "Pricing" }] }])
  try {
    const { page, field } = await home({ lib })
    await field.fill("acme.test/pricing")
    await page.getByRole("option", { name: /Open saved page/ }).waitFor()
    assert.match((await page.getByRole("option").first().textContent()) ?? "", /Open saved page/)
    await field.fill("acme.test/careers")
    await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
    assert.equal(await page.getByRole("option").first().getAttribute("aria-selected"), "true")
    assert.match((await page.getByRole("option").first().textContent()) ?? "", /^Save pageacme\.test\/careers$/)
    assert.equal(await page.getByRole("option", { name: /Open saved page/ }).count(), 0)
  } finally {
    await lib.dispose()
  }
})

test("an address typed while a save is starting stays in search when that save returns", async () => {
  const { t, page, field } = await home()
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  t.on("POST", "/api/references", async () => (await gate, undefined))
  await field.fill("figma.com/community")
  await page.getByRole("option", { name: /Save page/ }).waitFor()
  await field.press("Enter")
  await page.getByText("Starting…").waitFor()
  await field.fill("linear.app/pricing")
  release()
  await until("POST answered", () => t.count("POST", "/api/references") === 1)
  await sleep(300)
  assert.equal(await field.inputValue(), "linear.app/pricing")
  assert.ok(await field.evaluate((el) => el === document.activeElement), "search keeps focus")
})

test("a page already on its way isn't offered to save again; a site first saved from a page offers its own address", async () => {
  const lib = await realLibrary([
    { url: "https://linear.app/pricing", title: "Linear", status: "queued" },
    { url: "https://acme.test/pricing", title: "Acme", pages: [{ path: "/pricing", title: "Acme pricing" }] },
  ])
  try {
    const { t, page, field } = await home({ lib })
    await field.fill("linear.app/pricing")
    await page.getByRole("option", { name: /linear\.app.*(Capturing|Waiting)/ }).waitFor()
    let texts = await rows(page)
    assert.ok(!texts.some((x) => /^Save page/.test(x)), texts.join(" | "))
    assert.ok(texts.some((x) => /^Save linked pages/.test(x)), "its linked pages can still be saved")

    await field.fill("acme.test")
    await page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
    texts = await rows(page)
    assert.match(texts[0]!, /acme\.test.*Open$/, "the site row first")
    assert.equal(texts[1], "Save pageacme.test")
    await page.getByRole("option", { name: /^\W*Save page/ }).click()
    await until("POST sent", () => t.count("POST", "/api/references") === 1)
    assert.deepEqual(posted(t), [{ url: "https://acme.test/", mode: "single", maxPages: 1, collectionIds: undefined, allowDuplicate: undefined }])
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
    // A new address on a capturing site has Save page first (it is what Enter runs), before and after the capture finishes.
    assert.match(before, /^Save page/)
    assert.equal((await chosen.textContent()) ?? "", before, "the highlighted row stays the one Enter runs")
  } finally {
    await lib.dispose()
  }
})
