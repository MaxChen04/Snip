// Taking things off a board: members are removed (they stay in All saves), notes are deleted, and both come back with Undo.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { BoardItem } from "../../shared/types.ts"
import { boardOf, collection, frame, image, imageItem, noteItem, reference, savedPage, sleep, startApp, until, websiteItem, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const pageItem = (x: number, y: number, o: Partial<BoardItem> = {}): BoardItem => ({
  kind: "page",
  id: "page1",
  x,
  y,
  z: 0,
  w: null,
  groupId: null,
  page: { ...savedPage({ collectionIds: ["board1"] }), reference: { id: "ref1", title: "Example Domain", domain: "example.com", favicon: null } },
  ...o,
})

const open = async (items: BoardItem[], groups = [] as ReturnType<typeof frame>[]) => {
  const t = await app.session({ state: { boards: { board1: boardOf(items, groups) } } })
  t.on("POST", "/api/boards/board1/notes", ({ body }) => ({ status: 201, json: { kind: "note", id: body.id, x: body.x, y: body.y, z: body.z ?? 0, w: body.w ?? null, groupId: body.groupId ?? null, text: body.text } }))
  await t.goto("/b/board1")
  await t.page.locator(`[data-key="${items[0]!.kind}:${items[0]!.id}"]`).waitFor()
  await sleep(300)
  return t
}

test("a lone note's action is Delete note; a website, page or image's is Remove from board", async () => {
  const t = await open([noteItem("n1", "first", 0, 0), pageItem(320, 0)])
  const { page } = t
  await page.locator('[data-key="note:n1"]').click()
  await page.getByRole("toolbar", { name: "1 selected" }).getByRole("button", { name: "Delete note" }).waitFor()
  await page.keyboard.press("Escape")
  await page.locator('[data-key="page:page1"]').click({ modifiers: ["Shift"] })
  await page.getByRole("toolbar", { name: "1 selected" }).getByRole("button", { name: "Remove from board" }).waitFor()
  await page.locator('[data-key="note:n1"]').click({ modifiers: ["Shift"] })
  await page.getByRole("toolbar", { name: "2 selected" }).getByRole("button", { name: "Remove 1 · delete 1 note" }).waitFor()
  assert.deepEqual(t.consoleErrors, [])
})

test("a deleted note comes back with Cmd-Z: its text, place, size, stacking, look and group", async () => {
  const t = await open([noteItem("n1", "first", 10, 20, { z: 3, w: 240, groupId: "g1", style: { rot: 12 } })], [frame("g1", -40, -60, 520, 400)])
  const { page } = t
  const note = page.locator('[data-key="note:n1"]')
  await note.click()
  await page.keyboard.press("Delete")
  await note.waitFor({ state: "detached" })
  assert.equal(await page.getByRole("dialog").count(), 0, "a lone note asks nothing")
  await until("DELETE sent", () => t.count("DELETE", "/api/boards/board1/notes/n1") === 1)
  await page.getByRole("status").getByText("Deleted note").waitFor()

  await page.keyboard.press("ControlOrMeta+z")
  await page.locator('[data-key="note:n1"]').getByText("first").waitFor()
  const [made] = t.list("POST", "/api/boards/board1/notes")
  assert.deepEqual(made?.body, { id: "n1", text: "first", x: 10, y: 20, z: 3, w: 240, groupId: "g1" })
  await until("placement saved", () => t.count("PUT", "/api/boards/board1/items") > 0)
  const placed = t.list("PUT", "/api/boards/board1/items").flatMap((r) => r.body.items).find((i: { id: string }) => i.id === "n1")
  assert.deepEqual(placed, { kind: "note", id: "n1", x: 10, y: 20, z: 3, w: 240, groupId: "g1", style: { rot: 12 } })
  assert.deepEqual(t.consoleErrors, [])
})

test("the toast's Undo puts back a mixed removal, and removing a page never deletes it", async () => {
  const t = await open([noteItem("n1", "first", 0, 0), pageItem(320, 0, { z: 1, w: 260, style: { op: 0.5 } })])
  const { page } = t
  await page.mouse.click(5, 400)
  await page.keyboard.press("ControlOrMeta+a")
  await page.getByRole("toolbar", { name: "2 selected" }).getByRole("button", { name: "Remove 1 · delete 1 note" }).click()
  await page.locator('[data-key="page:page1"]').waitFor({ state: "detached" })
  assert.equal(await page.getByRole("dialog").count(), 0, "Undo replaces the question")
  await until("both sent", () => t.count("POST", "/api/collections/board1/pages") === 1 && t.count("DELETE", "/api/boards/board1/notes/n1") === 1)
  assert.deepEqual(t.list("POST", "/api/collections/board1/pages")[0]!.body, { pageIds: ["page1"], member: false })
  assert.deepEqual(
    t.requests.filter((r) => r.method === "DELETE").map((r) => r.path),
    ["/api/boards/board1/notes/n1"],
    "only the note is deleted; the page only leaves the board",
  )

  const toast = page.getByRole("status").filter({ hasText: "Removed 1 · deleted 1 note" })
  await toast.getByRole("button", { name: "Undo" }).click()
  await page.locator('[data-key="page:page1"]').waitFor()
  await page.locator('[data-key="note:n1"]').getByText("first").waitFor()
  assert.deepEqual(t.list("POST", "/api/collections/board1/pages")[1]!.body, { pageIds: ["page1"], member: true })
  await until("placement saved", () => t.count("PUT", "/api/boards/board1/items") > 0)
  const placed = t.list("PUT", "/api/boards/board1/items").flatMap((r) => r.body.items).find((i: { id: string }) => i.id === "page1")
  assert.deepEqual(placed, { kind: "page", id: "page1", x: 320, y: 0, z: 1, w: 260, groupId: null, style: { op: 0.5 } })
  assert.deepEqual(t.consoleErrors, [])
})

test("a note brought back keeps its id, so the undo step before its delete still applies to it", async () => {
  const t = await open([noteItem("n1", "first", 0, 0)])
  const { page } = t
  const note = page.locator('[data-key="note:n1"]')
  await note.click()
  await page.keyboard.press("Shift+h")
  await until("flip saved", () => t.list("PUT", "/api/boards/board1/items").some((r) => r.body.items.some((i: { style: { flip?: boolean } | null }) => i.style?.flip)))
  await page.keyboard.press("Delete")
  await note.waitFor({ state: "detached" })
  await page.keyboard.press("ControlOrMeta+z")
  await note.waitFor()
  const puts = t.count("PUT", "/api/boards/board1/items")
  await page.keyboard.press("ControlOrMeta+z")
  await until("unflip saved", () => t.count("PUT", "/api/boards/board1/items") > puts)
  const last = t.list("PUT", "/api/boards/board1/items").at(-1)!.body.items.find((i: { id: string }) => i.id === "n1")
  assert.equal(last.style, null, "the flip was undone on the note that came back")
  assert.deepEqual(t.consoleErrors, [])
})

test("locked items stay and the remove button doesn't count them", async () => {
  const t = await open([noteItem("n1", "first", 0, 0), noteItem("n2", "kept", 300, 0, { style: { locked: true } })])
  const { page } = t
  await page.mouse.click(5, 400)
  await page.keyboard.press("ControlOrMeta+a")
  await page.getByRole("toolbar", { name: "2 selected" }).getByRole("button", { name: "Delete note", exact: true }).click()
  await page.locator('[data-key="note:n1"]').waitFor({ state: "detached" })
  assert.equal(await page.locator('[data-key="note:n2"]').count(), 1)
  assert.equal(t.count("DELETE", "/api/boards/board1/notes/n2"), 0)
})

test("taking a tile off this board from its inspector is the board's removal: a toast with Undo, and Cmd-Z puts it back", async () => {
  const t = await open([pageItem(0, 0, { z: 2, w: 260 })])
  const { page } = t
  // A click opens the tile's inspector; its board list unticks this board.
  await page.locator('[data-key="page:page1"]').click()
  await page.getByRole("dialog").getByRole("button", { name: "Add to board" }).click()
  await page.getByRole("checkbox", { name: /^Moodboard/ }).click()
  await page.locator('[data-key="page:page1"]').waitFor({ state: "detached" })
  await until("inspector closed", async () => (await page.getByRole("dialog").count()) === 0 && !new URL(page.url()).searchParams.has("open"))
  await page.getByRole("status").getByText("Removed from board").waitFor()
  await until("sent", () => t.count("POST", "/api/collections/board1/pages") === 1)
  assert.deepEqual(t.list("POST", "/api/collections/board1/pages")[0]!.body, { pageIds: ["page1"], member: false })
  assert.deepEqual(t.requests.filter((r) => r.method === "DELETE").map((r) => r.path), [], "the page only leaves the board")

  await page.keyboard.press("ControlOrMeta+z")
  await page.locator('[data-key="page:page1"]').waitFor()
  assert.deepEqual(t.list("POST", "/api/collections/board1/pages")[1]!.body, { pageIds: ["page1"], member: true })
  await until("placement saved", () => t.count("PUT", "/api/boards/board1/items") > 0)
  const placed = t.list("PUT", "/api/boards/board1/items").flatMap((r) => r.body.items).find((i: { id: string }) => i.id === "page1")
  assert.deepEqual(placed, { kind: "page", id: "page1", x: 0, y: 0, z: 2, w: 260, groupId: null, style: null })
  assert.deepEqual(t.consoleErrors, [])
})

test("a website or image tile unticked in its inspector is removed the same way", async () => {
  for (const item of [websiteItem(reference({ collectionIds: ["board1"] }), 0, 0), imageItem(image({ collectionIds: ["board1"] }), 0, 0)]) {
    const t = await app.session({ state: { boards: { board1: boardOf([item]) }, references: { ref1: reference({ collectionIds: ["board1"] }) } } })
    const { page } = t
    const tile = page.locator(`[data-key="${item.kind}:${item.id}"]`)
    await t.goto("/b/board1")
    await tile.waitFor()
    await sleep(300)
    await tile.click()
    await page.getByRole("dialog").getByRole("button", { name: "Add to board" }).click()
    await page.getByRole("checkbox", { name: /^Moodboard/ }).click()
    await tile.waitFor({ state: "detached" })
    await page.getByRole("status").getByText("Removed from board").waitFor()
    assert.deepEqual(t.requests.filter((r) => r.method === "DELETE" && !r.path.includes("/collections/")).map((r) => r.path), [], `${item.kind}: only its membership changes`)
    await page.keyboard.press("ControlOrMeta+z")
    await tile.waitFor()
    assert.deepEqual(t.consoleErrors, [])
  }
})

test("after taking a tile off this board and putting it back, its inspector still shows the other boards it was added to", async () => {
  const t = await app.session({ state: { boards: { board1: boardOf([pageItem(0, 0)]) }, collections: [collection(), collection({ id: "board2", name: "Other" })] } })
  const { page } = t
  const tile = page.locator('[data-key="page:page1"]')
  await t.goto("/b/board1")
  await tile.waitFor()
  await sleep(300)
  await tile.click()
  await page.getByRole("dialog").getByRole("button", { name: "Add to board" }).click()
  await page.getByRole("checkbox", { name: /^Other/ }).click()
  await until("added to Other", () => t.count("POST", "/api/collections/board2/pages") === 1)
  await page.getByRole("checkbox", { name: /^Moodboard/ }).click()
  await tile.waitFor({ state: "detached" })
  await page.keyboard.press("ControlOrMeta+z")
  await tile.waitFor()
  await until("put back", () => t.count("POST", "/api/collections/board1/pages") === 2)
  await tile.click()
  await page.getByRole("dialog").getByRole("button", { name: "Add to board" }).click()
  assert.equal(await page.getByRole("checkbox", { name: /^Other/ }).getAttribute("aria-checked"), "true")
  assert.equal(await page.getByRole("checkbox", { name: /^Moodboard/ }).getAttribute("aria-checked"), "true")
  assert.deepEqual(t.consoleErrors, [])
})

test("a locked tile unticked in its inspector stays on the board, and the inspector stays open", async () => {
  const t = await open([pageItem(0, 0, { style: { locked: true } })])
  const { page } = t
  await page.locator('[data-key="page:page1"]').click()
  await page.getByRole("dialog").getByRole("button", { name: "Add to board" }).click()
  await page.getByRole("checkbox", { name: /^Moodboard/ }).click()
  await page.getByText("Layer is locked").waitFor()
  assert.equal(await page.getByRole("dialog").count() > 0, true)
  assert.equal(await page.locator('[data-key="page:page1"]').count(), 1)
  assert.equal(t.count("POST", "/api/collections/board1/pages"), 0)
})
