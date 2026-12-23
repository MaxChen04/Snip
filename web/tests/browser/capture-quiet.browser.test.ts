// A capture whose agent has gone quiet (Reference.quietSince): no spinner, no progress, plain words, and Cancel,
// on the capture card, the website tile and the website's scope. A stop settles it, and the agent coming back clears it.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { STOPPED_EMPTY } from "../../shared/capture-errors.ts"
import { boardOf, reference, startApp, until, websiteItem, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const QUIET = "The capture agent stopped responding. Snip picks this up again automatically, or you can cancel it."
const quietSince = "2026-01-01T00:00:00.000Z"
const quiet = (o: Parameters<typeof reference>[0] = {}) => reference({ status: "capturing", progress: "Capturing 1/1: /", quietSince, ...o })

/** The home page with a running capture, whose Cancel the Worker settles straight away as it would for a dead agent. */
const home = async (r: ReturnType<typeof reference>) => {
  const t = await app.session({ state: { references: { [r.id]: r } } })
  t.on("GET", "/api/references", (req) => (req.query.get("status") === "capturing" ? { json: { items: [t.state.references[r.id]], nextCursor: null } } : undefined))
  t.on("POST", `/api/references/${r.id}/cancel`, () => {
    t.state.references[r.id] = reference({ ...r, status: "failed", error: STOPPED_EMPTY, progress: null, control: null, quietSince: null })
    return { json: t.state.references[r.id] }
  })
  await t.goto("/")
  return t
}

test("on the card, a quiet single-page capture says so, shows no spinner or bar, and can be stopped", async () => {
  const t = await home(quiet({ mode: "single" }))
  const { page } = t
  const card = page.locator("[data-capture-status]")
  await card.getByText(QUIET).waitFor()
  assert.equal(await card.getByText("Capturing example.com").count(), 0)
  assert.equal(await card.getByRole("progressbar").count(), 0)
  assert.equal(await card.locator("[style*='width']").count(), 0)
  assert.equal(await card.locator("[data-slot=spinner]").count(), 0, "something still spins")
  // Nothing on the canvas below the card spins for it either.
  assert.equal(await page.locator("main [data-slot=spinner], [aria-hidden] [data-slot=spinner], [aria-hidden] [data-slot=skeleton]").count(), 0)

  await card.getByRole("button", { name: "Cancel" }).click()
  await card.getByText("You stopped this capture before any pages were saved.").waitFor()
  assert.equal(t.count("POST", "/api/references/ref1/cancel"), 1)
  assert.equal(await card.getByText(QUIET).count(), 0)
})

test("a quiet crawl that was already told to stop still offers Cancel, and not Pause", async () => {
  const t = await home(quiet({ mode: "crawl", maxPages: 10, control: "stop", progress: "Capturing 4/10: /pricing" }))
  const card = t.page.locator("[data-capture-status]")
  await card.getByText(QUIET).waitFor()
  await card.getByRole("button", { name: "Cancel" }).waitFor()
  assert.equal(await card.getByRole("button", { name: "Pause" }).count(), 0)
  assert.equal(await card.getByText("Stopping…").count(), 0)
})

test("in the website's scope, a quiet capture says so in words, shows no spinner, and Cancel settles it", async () => {
  const r = quiet({ id: "ref1", mode: "single" })
  const t = await app.session({ state: { references: { ref1: r } }, clock: true })
  const { page } = t
  t.on("POST", "/api/references/ref1/cancel", () => {
    t.state.references.ref1 = reference({ ...r, status: "failed", error: STOPPED_EMPTY, progress: null, quietSince: null })
    return { json: t.state.references.ref1 }
  })
  await t.goto("/?site=ref1")
  await page.getByText(QUIET).waitFor()
  assert.equal(await page.getByRole("status", { name: "Loading" }).count(), 0, "a spinner is showing")
  assert.equal(await page.locator("[data-slot=skeleton]").count(), 0, "a pending tile says it is working")
  assert.equal(await page.getByRole("progressbar").count(), 0, "a progress bar says it is moving")

  await page.getByRole("button", { name: "Cancel" }).click()
  await page.getByText("You stopped this capture before any pages were saved.").waitFor()
  assert.equal(await page.getByText(QUIET).count(), 0)
})

test("when the agent comes back the quiet copy goes and the capture reads as running again", async () => {
  const t = await app.session({ state: { references: { ref1: quiet({ id: "ref1", mode: "single" }) } }, clock: true })
  const { page } = t
  const url = /^\/api\/references\/ref1$/
  await t.goto("/?site=ref1")
  await page.getByText(QUIET).waitFor()

  t.state.references.ref1 = reference({ id: "ref1", status: "capturing", progress: "Capturing 1/1: /", quietSince: null })
  const polls = t.count("GET", url)
  await page.clock.fastForward(4500)
  await until("the next poll", () => t.count("GET", url) > polls)
  await page.getByText(QUIET).waitFor({ state: "detached" })
  await page.locator("[data-slot=skeleton]").first().waitFor()
})

test("a website tile on a board says Not responding for a quiet capture", async () => {
  const r = quiet({ id: "q", domain: "quiet.example", title: "Quiet Site", coverKey: null })
  const t = await app.session({ state: { boards: { board1: boardOf([websiteItem(r, 0, 0)]) } } })
  await t.goto("/b/board1")
  assert.match(await t.page.getByRole("button", { name: "Quiet Site" }).innerText(), /Not responding/)
})

test("a quiet crawl's preview shows no tile for a page it is not capturing, which a running one's does", async () => {
  const running = await home(reference({ status: "capturing", mode: "crawl", maxPages: 10, progress: "Capturing 4/10: /pricing" }))
  await running.page.locator("[data-capture-preview] [data-slot=skeleton]").filter({ hasText: "/pricing" }).waitFor()

  const silent = await home(quiet({ mode: "crawl", maxPages: 10, progress: "Capturing 4/10: /pricing" }))
  await silent.page.locator("[data-capture-status]").getByText(QUIET).waitFor()
  assert.equal(await silent.page.locator("[data-slot=skeleton]").count(), 0)
})
