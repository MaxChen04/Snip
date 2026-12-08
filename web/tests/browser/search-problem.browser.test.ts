// The account menu's one line while search can't use its models; nothing while it can.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { startApp, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

/** preload.cjs's read-only bridge, starting at `state`; the test moves it with window.__models.emit(...). */
async function desktop(page: Page, state: object) {
  await page.addInitScript(`(function () {
    var listeners = new Set()
    var current = ${JSON.stringify(state)}
    window.__models = { emit: function (state) { current = state; listeners.forEach(function (listener) { listener(state) }) } }
    window.snipDesktop = { initialState: {}, remember: function () {}, checkQueue: function () {} }
    window.snipModels = {
      state: function () { return Promise.resolve(current) },
      onProgress: function (callback) { listeners.add(callback); return function () { listeners.delete(callback) } },
    }
  })()`)
}

const ready = (id: string) => ({ state: "ready", received: 1, total: 1, version: id })
const models = { "clip-b32": ready("clip"), "bge-small": ready("bge"), "minilm-rerank": ready("rerank"), "gemma2-text": { state: "off", received: 0, total: 1, version: "gemma" } }
const openMenu = async (page: Page) => {
  await page.getByRole("button", { name: "Account" }).click()
  return page.getByRole("menu")
}

test("while search can't reach its models, the account menu says so in one line, and the line goes once it can", async () => {
  const t = await app.session()
  await desktop(t.page, { available: true, running: true, models, search: { reachable: false } })
  await t.goto("/")
  const menu = await openMenu(t.page)
  const line = menu.getByRole("status")
  await line.waitFor()
  assert.equal(await line.innerText(), "Search can’t reach its models right now, so it’s matching page text only.")
  // Download progress can't say whether search reaches the service: the last answer holds.
  await t.page.evaluate(`window.__models.emit(${JSON.stringify({ available: true, running: true, models })})`)
  await t.page.waitForTimeout(200)
  assert.equal(await line.count(), 1)
  await t.page.evaluate(`window.__models.emit(${JSON.stringify({ available: true, running: true, models, search: { reachable: true } })})`)
  await line.waitFor({ state: "detached" })
})

test("a stopped model service is one line too", async () => {
  const t = await app.session()
  await desktop(t.page, { available: true, running: false, starting: false, error: "The model service stopped." })
  await t.goto("/")
  const menu = await openMenu(t.page)
  assert.equal(await menu.getByRole("status").innerText(), "Search models aren’t running, so search is matching page text only.")
})

test("with every model ready, in cloud mode, or in a browser, the menu has no such line", async () => {
  for (const state of [{ available: true, running: true, models, search: { reachable: true } }, { available: false }, null]) {
    const t = await app.session()
    if (state) await desktop(t.page, state)
    await t.goto("/")
    const menu = await openMenu(t.page)
    await menu.getByText("Theme").waitFor()
    assert.equal(await menu.getByRole("status").count(), 0, JSON.stringify(state))
    assert.deepEqual(t.consoleErrors, [])
  }
})
