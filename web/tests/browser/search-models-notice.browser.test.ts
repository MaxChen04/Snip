// The main window's one notice for the search models Snip downloads by itself, Search by look included.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const BGE = 34_725_822
const RERANK = 23_723_800
const CLIP = 154_943_787

/** A stand-in for preload.cjs's read-only bridge; the test moves the service with window.__models.emit(...). */
async function desktop(page: Page) {
  // A plain string, evaluated in the page: tsx would inject helpers into a function body.
  await page.addInitScript(`(function () {
    var listeners = new Set()
    function models(bge, bgeReceived, rerank, rerankReceived, clip, clipReceived) {
      return { available: true, running: true, models: {
        "bge-small": { state: bge, received: bgeReceived, total: ${BGE}, version: "bge" },
        "minilm-rerank": { state: rerank, received: rerankReceived, total: ${RERANK}, version: "rerank" },
        "clip-b32": { state: clip || "ready", received: clipReceived || 0, total: ${CLIP}, version: "clip" },
        "gemma2-text": { state: "off", received: 0, total: 346390609, version: "gemma" },
      } }
    }
    var current = models("downloading", 9000000, "downloading", 3000000, "downloading", 10000000)
    window.__models = { models: models, emit: function (state) { current = state; listeners.forEach(function (listener) { listener(state) }) } }
    window.snipDesktop = { initialState: {}, remember: function () {}, checkQueue: function () {} }
    window.snipModels = {
      state: function () { return Promise.resolve(current) },
      onProgress: function (callback) { listeners.add(callback); return function () { listeners.delete(callback) } },
    }
  })()`)
}

const notice = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: "Downloading search models" })
const emit = (page: Page, bge: string, bgeReceived: number, rerank: string, rerankReceived: number, clip = "ready", clipReceived = 0) =>
  page.evaluate(`window.__models.emit(window.__models.models(${JSON.stringify(bge)}, ${bgeReceived}, ${JSON.stringify(rerank)}, ${rerankReceived}, ${JSON.stringify(clip)}, ${clipReceived}))`)

test("the notice shows every model's combined size and progress, Search by look included, and closes once they finish", async () => {
  const t = await app.session()
  await desktop(t.page)
  await t.goto("/")
  await notice(t.page).waitFor()
  assert.match(await notice(t.page).innerText(), /22 of 213 MB/)
  assert.equal(await notice(t.page).getByRole("progressbar").getAttribute("aria-valuenow"), "10.3")

  await emit(t.page, "ready", BGE, "ready", RERANK, "downloading", 100_000_000)
  await until("progress moves", async () => /158 of 213 MB/.test(await notice(t.page).innerText()))
  await emit(t.page, "ready", BGE, "ready", RERANK)
  await notice(t.page).waitFor({ state: "detached" })

  // A later launch that has something to fetch (a new model version) says so again.
  await t.page.reload()
  await emit(t.page, "downloading", 1_000_000, "ready", RERANK)
  await notice(t.page).waitFor()
})

test("Hide closes the notice for this launch; the next launch shows it while a download is still going", async () => {
  const t = await app.session()
  await desktop(t.page)
  await t.goto("/")
  await notice(t.page).getByRole("button", { name: "Hide" }).click()
  await notice(t.page).waitFor({ state: "detached" })
  await emit(t.page, "downloading", 20_000_000, "downloading", 5_000_000, "downloading", 30_000_000)
  await t.page.waitForTimeout(500)
  assert.equal(await notice(t.page).count(), 0)
  await t.page.reload()
  await notice(t.page).waitFor()
})

test("a failed download closes the notice for this launch only, and the next launch shows it again", async () => {
  const t = await app.session()
  await desktop(t.page)
  await t.goto("/")
  await notice(t.page).waitFor()
  await emit(t.page, "error", 9_000_000, "error", 3_000_000, "error", 0)
  await notice(t.page).waitFor({ state: "detached" })
  // The automatic retry starts and fails again: no flashing notice.
  await emit(t.page, "downloading", 9_000_000, "error", 3_000_000, "error", 0)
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

test("a download of only More accurate theme search counts only its own size, not models already on disk", async () => {
  const t = await app.session()
  await desktop(t.page)
  await t.page.addInitScript(`(function () {
    var state = window.__models.models("ready", ${BGE}, "ready", ${RERANK}, "ready", 0)
    state.models["gemma2-text"] = { state: "downloading", received: 100000000, total: 346390609, version: "gemma" }
    window.__models.emit(state)
  })()`)
  await t.goto("/")
  await notice(t.page).waitFor()
  assert.match(await notice(t.page).innerText(), /100 of 346 MB/)
})
