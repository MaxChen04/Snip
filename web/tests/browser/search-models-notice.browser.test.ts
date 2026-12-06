// The main window's one notice for the search models Snip downloads by itself on first launch.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const BGE = 34_725_822
const RERANK = 23_723_800

/** A stand-in for preload.cjs's read-only bridge; the test moves the service with window.__models.emit(...). */
async function desktop(page: Page) {
  // A plain string, evaluated in the page: tsx would inject helpers into a function body.
  await page.addInitScript(`(function () {
    var listeners = new Set()
    function models(bge, bgeReceived, rerank, rerankReceived) {
      return { available: true, running: true, models: {
        "bge-small": { state: bge, received: bgeReceived, total: ${BGE}, version: "bge" },
        "minilm-rerank": { state: rerank, received: rerankReceived, total: ${RERANK}, version: "rerank" },
        "clip-b32": { state: "off", received: 0, total: 154943787, version: "clip" },
      } }
    }
    var current = models("downloading", 9000000, "downloading", 3000000)
    window.__models = { models: models, emit: function (state) { current = state; listeners.forEach(function (listener) { listener(state) }) } }
    window.snipDesktop = { initialState: {}, remember: function () {}, checkQueue: function () {} }
    window.snipModels = {
      state: function () { return Promise.resolve(current) },
      onProgress: function (callback) { listeners.add(callback); return function () { listeners.delete(callback) } },
    }
  })()`)
}

const notice = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "Downloading search models" })
const emit = (page: Page, bge: string, bgeReceived: number, rerank: string, rerankReceived: number) =>
  page.evaluate(`window.__models.emit(window.__models.models(${JSON.stringify(bge)}, ${bgeReceived}, ${JSON.stringify(rerank)}, ${rerankReceived}))`)

test("the notice shows the combined size and progress, follows the download, and is gone for good once it finishes", async () => {
  const t = await app.session()
  await desktop(t.page)
  await t.goto("/")
  await notice(t.page).waitFor()
  assert.match(await notice(t.page).innerText(), /12 of 58 MB/)
  assert.equal(await notice(t.page).getByRole("progressbar").getAttribute("aria-valuenow"), "20.5")

  await emit(t.page, "ready", BGE, "downloading", 20_000_000)
  await until("progress moves", async () => /54 of 58 MB/.test(await notice(t.page).innerText()))
  await emit(t.page, "ready", BGE, "ready", RERANK)
  await notice(t.page).waitFor({ state: "detached" })

  // A later download (a new model version) shows nothing.
  await t.page.reload()
  await emit(t.page, "downloading", 1_000_000, "ready", RERANK)
  await t.page.waitForTimeout(500)
  assert.equal(await notice(t.page).count(), 0)
})

test("hiding the notice, or turning the models off in Settings, means it never shows again", async () => {
  const hidden = await app.session()
  await desktop(hidden.page)
  await hidden.goto("/")
  await notice(hidden.page).getByRole("button", { name: "Hide" }).click()
  await notice(hidden.page).waitFor({ state: "detached" })
  await hidden.page.reload()
  await hidden.page.waitForTimeout(500)
  assert.equal(await notice(hidden.page).count(), 0)

  const off = await app.session()
  await desktop(off.page)
  await off.goto("/")
  await notice(off.page).waitFor()
  await emit(off.page, "off", 0, "off", 0)
  await notice(off.page).waitFor({ state: "detached" })
  await emit(off.page, "downloading", 1_000_000, "downloading", 1_000_000)
  await off.page.waitForTimeout(500)
  assert.equal(await notice(off.page).count(), 0)
})

test("a failed download closes the notice for this launch only, and the next launch shows it again", async () => {
  const t = await app.session()
  await desktop(t.page)
  await t.goto("/")
  await notice(t.page).waitFor()
  await emit(t.page, "error", 9_000_000, "error", 3_000_000)
  await notice(t.page).waitFor({ state: "detached" })
  // The automatic retry starts and fails again: no flashing notice.
  await emit(t.page, "downloading", 9_000_000, "error", 3_000_000)
  await t.page.waitForTimeout(500)
  assert.equal(await notice(t.page).count(), 0)

  await t.page.reload()
  await notice(t.page).waitFor()
})

test("in a browser, with no desktop bridge, there is no notice", async () => {
  const t = await app.session()
  await t.goto("/")
  await t.page.waitForTimeout(800)
  assert.equal(await notice(t.page).count(), 0)
  assert.deepEqual(t.consoleErrors, [])
})
