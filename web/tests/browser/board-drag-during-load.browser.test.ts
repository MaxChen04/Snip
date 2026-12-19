// A drag made while a board load is in flight must not snap back when the older GET answers.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { boardOf, gate, noteItem, sleep, startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

test("an item dragged while a load is in flight stays where it was dropped", async () => {
  const board = boardOf([noteItem("x", "drag me", 0, 0), noteItem("y", "other", 400, 0)])
  const t = await app.session({ state: { boards: { board1: board } } })
  const { page } = t
  const release = gate()
  let armed = false
  let held = false
  t.on("GET", "/api/boards/board1", async () => {
    if (!armed || held) return undefined
    held = true
    const snapshot = structuredClone(t.state.boards.board1!) // X at its old position
    await release.opened
    return { json: snapshot }
  })
  await t.goto("/b/board1")
  const x = page.locator('[data-key="note:x"]')
  await x.waitFor()
  await sleep(300)
  const start = (await x.boundingBox())!

  // A reload starts (what a capture, an upload or the inspector triggers) and its response is held.
  armed = true
  await page.evaluate(() => window.dispatchEvent(new Event("rs:reload")))
  await until("board GET held", () => held)

  // Drag X by 200px to the right while the GET is pending.
  const [px, py] = [start.x + start.width / 2, start.y + start.height / 2]
  await page.mouse.move(px, py)
  await page.mouse.down()
  await page.mouse.move(px + 100, py, { steps: 5 })
  await page.mouse.move(px + 200, py, { steps: 5 })
  await page.mouse.up()
  // The drop spring settles from the drag offset (~3px short at mouseup) over ~300ms.
  const dropped = await until("the drag moves X by 200px", async () => {
    const b = (await x.boundingBox())!
    return Math.abs(b.x - (start.x + 200)) < 2 ? b : undefined
  }, 2000)

  release.open()
  await sleep(700)

  const end = (await x.boundingBox())!
  assert.ok(Math.abs(end.x - dropped.x) < 2, `X snapped back after the held GET was applied: it was at x=${Math.round(dropped.x)}, now at x=${Math.round(end.x)} (started at ${Math.round(start.x)})`)
})
