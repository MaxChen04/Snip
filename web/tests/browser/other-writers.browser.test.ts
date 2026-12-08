// A person and an agent on the same library: what another writer changes shows up without a reload, and a note saved
// from the app never silently replaces a newer one.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { collection, gate, reference, savedPage, startApp, until, type App } from "./harness.ts"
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

/** The tab shown again: only the library watch listens for this (the gallery's own refresh is on window focus). */
const shown = (t: { page: import("playwright").Page }) => t.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))

test("coming back to the app after another writer changed the library reloads what is on screen, without a click", async () => {
  const r = reference({ id: "ref1", title: "Agent pick", pageCount: 1 })
  const t = await app.session({ state: { references: {} } })
  let revision = "r1"
  let saved = false
  t.on("GET", "/api/library/revision", () => ({ json: { revision } }))
  t.on("GET", /^\/api\//, (req) => (saved ? mockLibrary(oneSite(r, [savedPage({ id: "a", path: "/", title: "Agent pick" })]))(req) : undefined))
  // Nothing is capturing, so the capture card has nothing to reload for.
  t.on("GET", "/api/references", (req) => (["capturing", "queued"].includes(req.query.get("status") ?? "") ? { json: { items: [], nextCursor: null } } : undefined))
  await t.goto("/")
  await t.page.getByRole("button", { name: /^Boards, in / }).waitFor()
  await until("the revision was read", () => t.count("GET", "/api/library/revision") > 0)
  await t.page.evaluate(() => window.addEventListener("rs:reload", () => ((window as unknown as { reloads: number }).reloads = ((window as unknown as { reloads?: number }).reloads ?? 0) + 1)))
  const before = { collections: t.count("GET", "/api/collections"), counts: t.count("GET", "/api/counts") }
  // An agent saves a page and makes a board while the person is in another window.
  saved = true
  t.state.collections = [collection({ id: "agentboard", name: "Pricing inspiration" })]
  revision = "r2"
  await shown(t)
  await until("the boards are read again", () => t.count("GET", "/api/collections") > before.collections)
  await until("the counts are read again", () => t.count("GET", "/api/counts") > before.counts)
  await until("everything that shows the library reloaded", async () => (await t.page.evaluate(() => (window as unknown as { reloads?: number }).reloads ?? 0)) === 1)
})

test("the app's own edits never make coming back to it reload everything", async () => {
  const r = reference({ id: "ref1", pageCount: 1, notes: null })
  const t = await app.session({ state: { references: { ref1: r } } })
  let revision = "r1"
  t.on("GET", "/api/library/revision", () => ({ json: { revision } }))
  t.on("PATCH", "/api/references/ref1", async (req) => {
    r.notes = req.body.notes as string
    revision = "r2" // the app's own write moves the revision too
    return { json: { ok: true } }
  })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(r, [savedPage({ id: "a", path: "/", title: "Home" })])))
  await t.goto("/?site=ref1&open=page:a")
  await until("the revision was read", () => t.count("GET", "/api/library/revision") > 0)
  const field = t.page.getByPlaceholder("What to borrow from it")
  await field.fill(DESIGNER)
  await field.press("Tab")
  await t.page.getByText("Saved").first().waitFor()
  // The app takes note of the revision its own reload leaves.
  const asked = t.count("GET", "/api/library/revision")
  await until("the app noted the revision after its own reload", () => t.count("GET", "/api/library/revision") > asked, 5000)
  await new Promise((done) => setTimeout(done, 200))
  const collections = t.count("GET", "/api/collections")
  const checks = t.count("GET", "/api/library/revision")
  await shown(t)
  await until("coming back asked for the revision", () => t.count("GET", "/api/library/revision") > checks)
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(t.count("GET", "/api/collections"), collections, "nothing is read again")
})

test("a reload while a note's save is on its way doesn't put the old note back in the field", async () => {
  const r = reference({ id: "ref1", pageCount: 1, notes: null })
  const t = await app.session({ state: { references: { ref1: r } } })
  const held = gate()
  t.on("PATCH", "/api/references/ref1", async (req) => {
    await held.opened
    r.notes = req.body.notes as string
    return { json: { ok: true } }
  })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(r, [savedPage({ id: "a", path: "/", title: "Home" })])))
  await t.goto("/?site=ref1&open=page:a")
  const field = t.page.getByPlaceholder("What to borrow from it")
  await field.fill(DESIGNER)
  await field.press("Tab")
  await t.page.getByText("Saving…").waitFor()
  const reads = t.count("GET", "/api/references/ref1")
  await t.page.evaluate(() => window.dispatchEvent(new Event("rs:reload")))
  await until("the site was read again, still without the note", () => t.count("GET", "/api/references/ref1") > reads)
  await new Promise((done) => setTimeout(done, 300))
  assert.equal(await field.inputValue(), DESIGNER)
  held.open()
  await t.page.getByText("Saved").first().waitFor()
  assert.equal(await field.inputValue(), DESIGNER)
})

test("closing the inspector with the person's text beside a newer note keeps it in a toast to use", async () => {
  const r = reference({ id: "ref1", pageCount: 1, notes: null })
  const t = await app.session({ state: { references: { ref1: r } } })
  const patches: Record<string, unknown>[] = []
  t.on("PATCH", "/api/references/ref1", async (req) => {
    patches.push(req.body)
    if (patches.length === 1) {
      r.notes = AGENT
      return { status: 409, json: { error: "This note changed since you opened it", notes: AGENT } }
    }
    r.notes = req.body.notes as string
    return { json: { ok: true } }
  })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(r, [savedPage({ id: "a", path: "/", title: "Home" })])))
  await t.goto("/?site=ref1&open=page:a")
  const field = t.page.getByPlaceholder("What to borrow from it")
  await field.fill(DESIGNER)
  await field.press("Tab")
  await t.page.getByRole("status").filter({ hasText: "changed elsewhere" }).getByText(DESIGNER).waitFor()
  await t.page.getByRole("button", { name: /^Close/ }).first().click()
  await until("the inspector closed", async () => (await field.count()) === 0)
  const toast = t.page.locator("[data-sonner-toast]").filter({ hasText: "wasn't saved" })
  await toast.getByText(DESIGNER).waitFor()
  await toast.getByRole("button", { name: "Use mine" }).click()
  await until("saved over the newer note, knowingly", () => patches.length === 2)
  assert.deepEqual(patches[1], { notes: DESIGNER, notesBase: AGENT })
})

test("closing the site's details while its note's save is on its way keeps the text when that save meets a newer note", async () => {
  const r = reference({ id: "ref1", title: "Poll Target", pageCount: 1, notes: null })
  const t = await app.session({ state: { references: { ref1: r } } })
  const held = gate()
  t.on("PATCH", "/api/references/ref1", async () => {
    await held.opened
    r.notes = AGENT
    return { status: 409, json: { error: "This note changed since you opened it", notes: AGENT } }
  })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(r, [savedPage({ id: "a", path: "/", title: "Home" })])))
  await t.goto("/?site=ref1")
  await t.page.getByRole("button", { name: "Site details: Poll Target" }).click()
  const note = t.page.getByRole("textbox", { name: "Note" })
  await note.fill(DESIGNER)
  await t.page.mouse.click(5, 400)
  await until("the details closed", async () => (await note.count()) === 0)
  held.open()
  const toast = t.page.locator("[data-sonner-toast]").filter({ hasText: "wasn't saved" })
  await toast.getByText(DESIGNER).waitFor()
})

test("text typed while a save is on its way is kept too when that save meets a newer note", async () => {
  const r = reference({ id: "ref1", pageCount: 1, notes: null })
  const t = await app.session({ state: { references: { ref1: r } } })
  const held = gate()
  let patches = 0
  t.on("PATCH", "/api/references/ref1", async () => {
    patches++
    await held.opened
    r.notes = AGENT
    return { status: 409, json: { error: "This note changed since you opened it", notes: AGENT } }
  })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(r, [savedPage({ id: "a", path: "/", title: "Home" })])))
  await t.goto("/?site=ref1&open=page:a")
  const field = t.page.getByPlaceholder("What to borrow from it")
  await field.fill("Designer")
  await field.press("Tab")
  await until("the save is on its way", () => patches === 1)
  await field.focus()
  await field.press("End")
  await t.page.keyboard.type(" and more")
  held.open()
  const kept = t.page.getByRole("status").filter({ hasText: "changed elsewhere" })
  await kept.getByText("Designer and more").waitFor()
  assert.equal(await field.inputValue(), AGENT)
})

test("the site's details note keeps the person's text beside a newer note an agent saved", async () => {
  const r = reference({ id: "ref1", title: "Poll Target", pageCount: 1, notes: null })
  const t = await app.session({ state: { references: { ref1: r } } })
  const patches: Record<string, unknown>[] = []
  t.on("PATCH", "/api/references/ref1", async (req) => {
    patches.push(req.body)
    if (req.body.notesBase !== (r.notes ?? "")) return { status: 409, json: { error: "This note changed since you opened it", notes: r.notes } }
    r.notes = req.body.notes as string
    return { json: { ok: true } }
  })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(r, [savedPage({ id: "a", path: "/", title: "Home" })])))
  await t.goto("/?site=ref1")
  await t.page.getByRole("button", { name: "Site details: Poll Target" }).click()
  const note = t.page.getByRole("textbox", { name: "Note" })
  await note.fill(DESIGNER)
  r.notes = AGENT // the agent saves first
  await note.press("Meta+Enter")
  await until("the save was refused", () => patches.length === 1)
  await until("the field shows the agent's note", async () => (await note.inputValue()) === AGENT)
  const kept = t.page.getByRole("status").filter({ hasText: "changed elsewhere" })
  await kept.getByText(DESIGNER).waitFor()
  await kept.getByRole("button", { name: "Use mine" }).click()
  await until("saved over the agent's note, knowingly", () => patches.length === 2)
  assert.deepEqual(patches[1], { notes: DESIGNER, notesBase: AGENT })
})
