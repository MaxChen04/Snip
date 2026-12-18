// A page the capture agent flagged ("blank" or "truncated") says so: on the capture card's result, on the page's tile in
// its site, in its inspector and in the page viewer.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { reference, savedPage, startApp, type App } from "./harness.ts"
import { mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const BLANK = "It looks blank: the site may not have loaded."
const TRUNCATED = "The page was taller than Snip captures and was cut off."

test("an incomplete page can be captured again without crawling its site", async () => {
  const url = "https://example.com/jp/index.html?lang=ja"
  const t = await website([savedPage({ id: "a" }), savedPage({ id: "b", url, path: "/jp/index.html?lang=ja", title: "Nintendo", warnings: ["incomplete"] })])
  t.on("POST", "/api/references", () => ({ json: { ...t.state.references.ref1, run: 2, pageUrl: url } }))
  await t.goto("/?site=ref1&open=page:b")
  const inspector = t.page.getByRole("dialog")
  await inspector.getByText("Nintendo").first().waitFor()
  await inspector.getByText("Part of the page looks blank. An image may not have loaded.").waitFor()
  await inspector.getByRole("button", { name: "Re-capture page" }).click()
  await inspector.waitFor({ state: "hidden" })
  assert.deepEqual(t.requests.filter((r) => r.method === "POST" && r.path === "/api/references").map((r) => r.body), [{ url, mode: "single", allowDuplicate: true, options: null }])
})

test("a page saved without its late stages says so, and can be captured again the same way", async () => {
  const url = "https://example.com/slow"
  const t = await website([savedPage({ id: "a" }), savedPage({ id: "b", url, path: "/slow", title: "Slow page", warnings: ["partial"] })])
  t.on("POST", "/api/references", () => ({ json: { ...t.state.references.ref1, run: 2, pageUrl: url } }))
  await t.goto("/?site=ref1&open=page:b")
  const inspector = t.page.getByRole("dialog")
  await inspector.getByText("Snip couldn't finish capturing this page. Its screenshots are saved, but some details may be missing.").waitFor()
  assert.equal(await inspector.getByText("Part of the page looks blank. An image may not have loaded.").count(), 0, "a partial page is not called blank")
  await inspector.getByRole("button", { name: "Re-capture page" }).click()
  await inspector.waitFor({ state: "hidden" })
  assert.deepEqual(t.requests.filter((r) => r.method === "POST" && r.path === "/api/references").map((r) => r.body), [{ url, mode: "single", allowDuplicate: true, options: null }])
})

/** A website, with the pages the Worker returns for it. */
const website = async (pages: ReturnType<typeof savedPage>[]) => {
  const r = reference({ id: "ref1", pageCount: pages.length })
  const t = await app.session({ state: { references: { ref1: r } } })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(r, pages)))
  return t
}

/** The home page just after a capture finished: it is adopted as a running one and the first poll reads it as ready. */
const card = async (pages: ReturnType<typeof savedPage>[]) => {
  const t = await website(pages)
  t.on("GET", "/api/references", (req) => (req.query.get("status") === "queued" ? { json: { items: [{ ...t.state.references.ref1, status: "queued" }], nextCursor: null } } : undefined))
  await t.goto("/")
  return t.page.locator("[data-capture-status]")
}

test("the capture card says a saved page looks blank", async () => {
  const c = await card([savedPage({ warnings: ["blank"] })])
  await c.getByText(`Saved 1 page. ${BLANK}`).waitFor()
})

test("the capture card says a saved page was cut off, and both when it is both", async () => {
  const cut = await card([savedPage({ warnings: ["truncated"] })])
  await cut.getByText(`Saved 1 page. ${TRUNCATED}`).waitFor()
  const both = await card([savedPage({ warnings: ["blank", "truncated"] })])
  await both.getByText(`Saved 1 page. ${BLANK} ${TRUNCATED}`).waitFor()
})

test("a crawl with several flagged pages points at the website, and a clean one says nothing", async () => {
  const flagged = await card([savedPage({ id: "a", warnings: ["blank"] }), savedPage({ id: "b", path: "/b", warnings: ["truncated"] }), savedPage({ id: "c", path: "/c" })])
  await flagged.getByText("Saved 3 pages. 2 of 3 pages have a warning. Open the website to see which.").waitFor()

  const clean = await card([savedPage()])
  await clean.getByText("Saved 1 page from example.com").waitFor()
  assert.equal(await clean.getByText("blank").count(), 0)
})

test("in the site, a flagged page's tile carries its notice, and only that page's", async () => {
  const t = await website([
    savedPage({ id: "a", path: "/", title: "Home", warnings: ["blank"] }),
    savedPage({ id: "b", path: "/pricing", title: "Pricing" }),
    savedPage({ id: "c", path: "/long", title: "Long read", warnings: ["truncated"] }),
  ])
  await t.goto("/?site=ref1")
  const tile = (name: RegExp) => t.page.getByRole("button", { name })
  await tile(/^Home/).waitFor()
  assert.equal(await tile(/^Home/).getAttribute("aria-description"), BLANK)
  assert.equal(await tile(/^Long read/).getAttribute("aria-description"), TRUNCATED)
  assert.equal(await tile(/^Pricing/).getAttribute("aria-description"), null)
  assert.equal(await t.page.locator(`[title="${BLANK}"]`).count(), 1, "one badge for the blank page")

  await tile(/^Home/).click()
  await t.page.getByRole("dialog").getByText(BLANK).waitFor()
})

test("the page viewer carries the same notice for the page it shows, and nothing for a clean one", async () => {
  const t = await website([
    savedPage({ id: "a", path: "/", title: "Home", warnings: ["blank", "truncated"] }),
    savedPage({ id: "b", path: "/pricing", title: "Pricing" }),
  ])
  const viewer = t.page.getByRole("dialog")
  await t.goto("/?site=ref1&open=page:a")
  await t.page.getByRole("button", { name: "Full screen" }).click()
  await viewer.getByText(`${BLANK} ${TRUNCATED}`).waitFor()

  await t.goto("/?site=ref1&open=page:b")
  await t.page.getByRole("button", { name: "Full screen" }).click()
  await viewer.getByText("Pricing").first().waitFor()
  assert.equal(await viewer.getByText(BLANK).count(), 0)
  assert.equal(await viewer.getByText(TRUNCATED).count(), 0)
})

test("a search result for a page that ended at a sign-in wall says so, as the inspector does, instead of 'start page'", async () => {
  const r = reference({ id: "ref1", url: "https://github.com/settings/profile", domain: "github.com", title: "Sign in to GitHub", pageCount: 1 })
  const walled = savedPage({ id: "page1", url: "https://github.com/settings/profile", path: "/settings/profile", title: "Sign in to GitHub · GitHub", landing: "sign-in" })
  const clean = savedPage({ id: "page2", url: "https://github.com/", path: "/", title: "GitHub", ord: 1 })
  const t = await website([walled, clean])
  const hit = (page: typeof walled) => ({ page, reference: { id: r.id, title: r.title, domain: r.domain, favicon: null }, notes: null, match: { matched: ["github"], unmatched: [], in: ["site"] }, reasons: ["github.com", "start page"], section: null, excerpt: null })
  t.on("GET", "/api/search", (req) => ({ json: { query: req.query.get("q"), terms: ["github"], corrected: {}, site: null, sites: [], pages: [hit(walled), hit(clean)] } }))
  await t.goto("/")
  await t.page.getByRole("combobox", { name: /^Search your saves/ }).fill("github")
  const walledRow = t.page.getByRole("option").filter({ hasText: "/settings/profile" })
  await walledRow.waitFor()
  assert.match((await walledRow.textContent())!, /The site showed a sign-in page instead of this page\. · github\.com\/settings\/profile/)
  assert.doesNotMatch((await walledRow.textContent())!, /start page/, "a sign-in wall is never called the start page")
  const cleanRow = t.page.getByRole("option").filter({ hasText: /start page · github\.com$/ })
  assert.equal(await cleanRow.count(), 1, "a page without a warning keeps why it matched")

  // The inspector it opens says the same.
  await walledRow.click()
  await t.page.getByRole("dialog").getByText("The site showed a sign-in page instead of this page.").first().waitFor()
  assert.deepEqual(t.consoleErrors, [])
})

test("the exact-path Open row for a page behind a sign-in wall says so too", async () => {
  const r = reference({ id: "ref1", url: "https://github.com/settings/profile", domain: "github.com", title: "Sign in to GitHub", pageCount: 1 })
  const walled = savedPage({ id: "page1", url: "https://github.com/settings/profile", path: "/settings/profile", title: "Sign in to GitHub · GitHub", landing: "sign-in" })
  const t = await website([walled])
  t.on("GET", "/api/search", (req) => ({ json: { query: req.query.get("q"), terms: [], corrected: {}, site: { reference: r, exact: true }, sites: [], pages: [], saved: { reference: r, page: walled } } }))
  await t.goto("/")
  await t.page.getByRole("combobox", { name: /^Search your saves/ }).fill("github.com/settings/profile")
  const open = t.page.getByRole("option", { name: /Open saved page/ })
  await open.waitFor()
  assert.match((await open.textContent())!, /The site showed a sign-in page instead of this page\./)
  assert.equal(await open.locator("svg").count(), 2, "its file icon and the warning icon")
  assert.deepEqual(t.consoleErrors, [])
})
