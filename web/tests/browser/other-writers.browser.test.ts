// A person and an agent on the same library: what another writer changes shows up without a reload, and a note saved
// from the app never silently replaces a newer one.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { collection, reference, savedPage, startApp, until, type App } from "./harness.ts"
import { mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const AGENT = "Agent: approved blue palette"
const DESIGNER = "Designer: borrow the heading"

test("a note an agent saved while the person typed is kept: the field shows it and keeps the person's text to use", async () => {
  const r = reference({ id: "ref1", pageCount: 1, notes: null })
  const t = await app.session({ state: { references: { ref1: r } } })
  const patches: Record<string, unknown>[] = []
  let stored: string | null = null
  t.on("PATCH", "/api/references/ref1", async (req) => {
    patches.push(req.body)
    // The agent's note landed first; a save on top of the old one is refused with it.
    if (stored === null) r.notes = stored = AGENT
    if ((req.body.notesBase ?? null) !== stored && !(req.body.notesBase === "" && stored === null)) return { status: 409, json: { error: "This note changed since you opened it", notes: stored } }
    stored = req.body.notes as string
    r.notes = stored
    return { json: { ok: true } }
  })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(r, [savedPage({ id: "a", path: "/", title: "Home" })])))
  await t.goto("/?site=ref1&open=page:a")
  const field = t.page.getByPlaceholder("What to borrow from it")
  await field.fill(DESIGNER)
  await field.press("Tab")
  await until("the save was sent", () => patches.length === 1)
  assert.equal(patches[0]!.notesBase, "", "the save names the note it was written on")
  await until("the field shows the agent's note", async () => (await field.inputValue()) === AGENT)
  const kept = t.page.getByRole("status").filter({ hasText: "changed elsewhere" })
  await kept.getByText(DESIGNER).waitFor()
  await kept.getByRole("button", { name: "Use mine" }).click()
  await until("the person's text is saved over the agent's, knowingly", () => patches.length === 2)
  assert.deepEqual(patches[1], { notes: DESIGNER, notesBase: AGENT })
  await until("the field shows the person's text", async () => (await field.inputValue()) === DESIGNER)
  assert.equal(await kept.count(), 0)
})

/** Closes the open Boards list. */
const closeBoards = async (t: { page: import("playwright").Page }) => {
  const trigger = t.page.getByRole("button", { name: /^Boards, in / })
  await trigger.click()
  await until("Boards closed", async () => (await trigger.getAttribute("data-popup-open")) === null)
}

test("a board an agent made appears in the open app without a reload: on coming back to the app, and when Boards opens", async () => {
  const t = await app.session({ state: { collections: [] } })
  let revision = "r1"
  t.on("GET", "/api/library/revision", () => ({ json: { revision } }))
  await t.goto("/")
  const boards = t.page.getByRole("button", { name: /^Boards, in / })
  await boards.click()
  await t.page.getByText("No boards yet", { exact: false }).waitFor()
  await closeBoards(t)
  // The agent makes a board through MCP.
  t.state.collections = [collection({ id: "agentboard", name: "Pricing inspiration" })]
  revision = "r2"
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await boards.click()
  await t.page.getByText("Pricing inspiration").waitFor()
  await closeBoards(t)
  // Even with no revision change noticed, opening Boards reads them again.
  t.state.collections = [...t.state.collections, collection({ id: "second", name: "Second board" })]
  await boards.click()
  await t.page.getByText("Second board").waitFor()
})

test("a capture an agent queued joins the capture card when the person comes back to the app", async () => {
  const t = await app.session({ state: { references: {} } })
  let revision = "r1"
  t.on("GET", "/api/library/revision", () => ({ json: { revision } }))
  const job = reference({ id: "agentjob", domain: "iana.org", url: "https://www.iana.org/", title: null, status: "capturing", progress: "Capturing 1/2: /" })
  let queued = false
  t.on("GET", "/api/references", (req) => (req.query.get("status") === "capturing" ? { json: { items: queued ? [job] : [], nextCursor: null } } : undefined))
  await t.goto("/")
  await t.page.getByRole("button", { name: /^Boards, in / }).waitFor()
  queued = true
  t.state.references.agentjob = job
  revision = "r2"
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await t.page.getByText("iana.org").first().waitFor()
})
