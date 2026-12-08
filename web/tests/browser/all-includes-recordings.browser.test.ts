// All is everything the dock filters: its count adds up, recordings show in it, and bringing them in moves no saved tile.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Animation, LibraryPosition } from "../../shared/types.ts"
import { reference, savedPage, startApp, until, type App } from "./harness.ts"
import { library, mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

test("All's count is the sum of Pages, Sections, Animations and Images, at home and inside a site", async () => {
  const lib = library()
  const t = await app.session()
  t.on("GET", /^\/api\//, mockLibrary(lib))
  await t.goto("/")
  const dock = t.page.getByRole("toolbar", { name: "Filter saves" })
  const n = async (name: string) => Number((await dock.getByRole("button", { name: new RegExp(`^${name}, \\d+$`) }).getAttribute("aria-label"))!.split(", ")[1])
  await dock.getByRole("button", { name: /^All, \d+$/ }).waitFor()
  assert.equal(await n("All"), (await n("Pages")) + (await n("Sections")) + (await n("Animations")) + (await n("Images")))
  await t.page.getByRole("button", { name: /^Boards, in / }).click()
  await t.page.getByText(`${await n("All")} items`, { exact: true }).waitFor({ timeout: 4000 })
  await t.page.keyboard.press("Escape")
  await t.goto(`/?site=${lib.references[0]!.id}`)
  await dock.getByRole("button", { name: /^Tokens/ }).waitFor()
  await dock.getByRole("button", { name: /^All, \d+$/ }).waitFor()
  assert.equal(await n("All"), (await n("Pages")) + (await n("Sections")) + (await n("Animations")))
})

test("recordings join All beside their page without moving a single saved tile", async () => {
  const ref = reference({ pageCount: 2 })
  const pages = [
    savedPage({ id: "a", title: "Alpha sample", path: "/a", createdAt: "2026-01-03T00:00:00Z" }),
    savedPage({ id: "b", title: "Beta sample", path: "/b", createdAt: "2026-01-02T00:00:00Z" }),
  ]
  const recording = (id: string, kind: Animation["kind"], label: string): Animation => ({ id, referenceId: ref.id, pageId: "a", kind, label, selector: null, viewport: "desktop", gifKey: `anim/${id}.gif`, width: kind === "hover" ? 320 : 1280, height: kind === "hover" ? 120 : 800, sheetKey: null, meta: null, createdAt: "2026-01-04T00:00:00Z" })
  const lib = oneSite(ref, pages, [recording("r1", "scroll", "Hero scroll"), recording("r2", "hover", "Buy button")])
  // A library laid out before: its two pages already have places, one of them moved there by hand.
  const saved: LibraryPosition[] = [
    { kind: "page", id: "a", x: 400, y: -900, placed: true },
    { kind: "page", id: "b", x: -1200, y: 300 },
  ]
  const t = await app.session({ viewport: { width: 1440, height: 900 }, state: { libraryPositions: { version: 3, positions: saved } } })
  t.on("GET", /^\/api\/(?!library-positions)/, mockLibrary(lib))
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  await until("the recordings were given places", () => t.state.libraryPositions.positions.length === 4)
  const seeds = t.requests.filter((r) => r.method === "POST" && r.path === "/api/library-positions/seed")
  assert.deepEqual(seeds.flatMap((r) => r.body.positions.map((p: LibraryPosition) => `${p.kind}:${p.id}`)).sort(), ["animation:r1", "animation:r2"], "only the new tiles are written")
  assert.equal(t.requests.filter((r) => r.method === "PUT" && r.path === "/api/library-positions").length, 0, "nothing saved was moved")
  for (const p of saved) assert.deepEqual(t.state.libraryPositions.positions.find((q) => q.kind === p.kind && q.id === p.id), p)
  await t.page.evaluate(() => { localStorage.setItem("rs.view", "grid"); window.dispatchEvent(new Event("rs:view")) })
  await t.page.getByRole("button", { name: /Hero scroll/ }).first().waitFor()
  assert.deepEqual(t.state.libraryPositions.positions.filter((p) => p.kind === "page"), saved, "the saved places are untouched")
  assert.deepEqual(t.consoleErrors, [])
})
