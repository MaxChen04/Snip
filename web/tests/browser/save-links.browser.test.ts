// Several links in search are addresses to save, never words to find: the gallery is not filtered by them, the Add dialog
// counts them as links on their websites, and once saved they leave search as a single save does.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { boardOf, reference, searchField, sleep, startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const IANA = "https://www.iana.org/domains/reserved https://www.iana.org/about"

async function home() {
  const t = await app.session({ state: { boards: { board1: boardOf() } } })
  // The gallery's own reads, with the words they filter by.
  const filtered: string[] = []
  t.on("GET", /^\/api\/(counts|pages|sections|images|references|animations)$/, (req) => {
    if (req.query.get("q")) filtered.push(`${req.path}?q=${req.query.get("q")}`)
    return undefined
  })
  // The Worker saves both pages of one site into its one website: the same reference answers both.
  t.on("POST", "/api/references", (req) => {
    const host = new URL(req.body.url).hostname.replace(/^www\./, "")
    return { status: 201, json: reference({ id: `site-${host}`, url: req.body.url, domain: host, status: "queued" }) }
  })
  await t.goto("/")
  const field = searchField(t.page)
  await field.waitFor()
  return { t, field, filtered }
}

test("links in search never filter the gallery, and the dialog saves them, closes and clears search", async () => {
  const { t, field, filtered } = await home()
  await field.fill(IANA)
  await t.page.getByRole("option", { name: /Save 2 links/ }).waitFor()
  // Past the pause after which search writes its query to the URL and the gallery reads it.
  await sleep(700)
  assert.deepEqual(filtered, [], "nothing was read filtered by the links")
  assert.equal(await t.page.getByText(/No matches/).count(), 0)

  await field.press("Enter")
  const dialog = t.page.getByRole("dialog", { name: "New reference" })
  await dialog.getByText("2 links · 1 website", { exact: true }).waitFor()
  assert.equal(await dialog.getByText(/Each website becomes its own reference/).count(), 0)
  await dialog.getByRole("button", { name: "Save 2 links" }).click()
  await dialog.waitFor({ state: "detached" })
  assert.equal(t.count("POST", "/api/references"), 2)
  await t.page.getByText("Added 2 pages from 1 website").waitFor()
  await until("search clears once the links are saved", async () => (await field.inputValue()) === "")
  await sleep(400)
  assert.equal(new URL(t.page.url()).searchParams.get("q"), null)
  assert.deepEqual(filtered, [], "still nothing filtered")
  assert.equal(await t.page.getByText(/No matches/).count(), 0)
})

test("links on different websites are counted as such, and closing the dialog without saving keeps them in search", async () => {
  const { t, field } = await home()
  await field.fill("https://stripe.com/ https://linear.app/pricing https://linear.app/about")
  await t.page.getByRole("option", { name: /Save 3 links/ }).click()
  const dialog = t.page.getByRole("dialog", { name: "New reference" })
  await dialog.getByText("3 links · 2 websites", { exact: true }).waitFor()
  await dialog.getByRole("button", { name: "Close" }).click()
  await dialog.waitFor({ state: "detached" })
  assert.equal(t.count("POST", "/api/references"), 0)
  assert.equal(await field.inputValue(), "https://stripe.com/ https://linear.app/pricing https://linear.app/about")
})
