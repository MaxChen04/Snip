// The scope the gallery is in (a board, a type filter) is the scope of the search field's word results too.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { boardOf, collection, searchField, startApp, until, type App } from "./harness.ts"
import { realLibrary } from "./real-library.ts"

let app: App
let library: Awaited<ReturnType<typeof realLibrary>>
before(async () => {
  app = await startApp()
  library = await realLibrary([
    { url: "https://crumb.test/", title: "Crumb Bakery", pages: [{ path: "/", title: "Crumb Bakery", body: "Sourdough baked daily." }, { path: "/blog", title: "Bakery blog", body: "How we bake." }] },
    { url: "https://loaf.test/", title: "Loaf Bakery", pages: [{ path: "/", title: "Loaf Bakery", body: "Rye and sourdough." }] },
  ])
  await library.pin("board1", "https://crumb.test/")
})
after(async () => {
  await app?.stop()
  await library?.dispose()
})

async function open(path: string) {
  const t = await app.session({ state: { references: Object.fromEntries(library.references.map((r) => [r.id, r])), collections: [collection({ id: "board1", name: "Bakeries" })], boards: { board1: boardOf([], [], collection({ id: "board1", name: "Bakeries" })) } } })
  t.on("GET", "/api/references", () => ({ json: { items: library.references, nextCursor: null } }))
  library.serve(t)
  await t.goto(path)
  const field = searchField(t.page)
  await field.waitFor()
  return { t, page: t.page, field }
}
const rows = async (page: import("playwright").Page) => (await page.getByRole("option").allTextContents()).join(" | ")

test("on a board, words search that board: its website and pages, under the board's name", async () => {
  const { t, page, field } = await open("/b/board1")
  const asked: (string | null)[] = []
  t.on("GET", "/api/search", async (req) => void asked.push(req.query.get("board")))
  await field.fill("bakery")
  await page.getByText("On Bakeries").waitFor()
  const shown = await rows(page)
  assert.match(shown, /crumb\.test/)
  assert.doesNotMatch(shown, /loaf\.test|Loaf/, "a bakery that isn't on the board is not offered")
  assert.equal(asked.at(-1), "board1")
  // A change to the library reads the rows again on the same board.
  const before = asked.length
  await page.evaluate(() => window.dispatchEvent(new Event("rs:reload")))
  await until("the rows are read again", async () => asked.length > before)
  assert.equal(asked.at(-1), "board1")
  assert.doesNotMatch(await rows(page), /loaf\.test|Loaf/, "a reread stays on the board")
  // A link still asks the whole library whether it is saved.
  await field.fill("loaf.test")
  await page.getByRole("option", { name: /loaf\.test/ }).first().waitFor()
  assert.equal(asked.at(-1), null)

  // The board's own type filter narrows them too, and the header says both.
  const filtered = await open("/b/board1?filter=pages")
  await filtered.field.fill("bakery")
  await filtered.page.getByText("Pages on Bakeries", { exact: true }).waitFor()
  await filtered.page.getByRole("option", { name: /Crumb/ }).first().waitFor()
  assert.equal(await filtered.page.getByRole("option", { name: /Open$/ }).count(), 0, "Pages on a board lists no websites")
})

test("the gallery's type filter narrows word results the same way, and Images points to the gallery with one way back to all", async () => {
  const { page, field } = await open("/?filter=websites")
  await field.fill("bakery")
  await page.getByText("Websites", { exact: true }).waitFor()
  assert.equal(await page.getByRole("option", { name: /blog/i }).count(), 0, "Websites lists no pages")
  assert.ok((await page.getByRole("option").count()) >= 2)

  const pages = await open("/?filter=pages")
  await pages.field.fill("bakery")
  await pages.page.getByText("Pages", { exact: true }).waitFor()
  await pages.page.getByRole("option", { name: /Bakery blog/ }).waitFor()
  assert.equal(await pages.page.getByRole("option", { name: /Open$/ }).count(), 0, "Pages lists no websites")

  const images = await open("/?filter=images")
  await images.field.fill("bakery")
  await images.page.getByText("Matching images are in the gallery.").waitFor()
  assert.deepEqual(await images.page.getByRole("option").allTextContents(), ["Search websites and pages"], "one way out, and no word results")
  await images.page.getByRole("option", { name: "Search websites and pages" }).click()
  await until("the filter is cleared", async () => !new URL(images.page.url()).searchParams.has("filter"))
  await images.page.getByRole("option", { name: /crumb\.test/ }).first().waitFor()
})
