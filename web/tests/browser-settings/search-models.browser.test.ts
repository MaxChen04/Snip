// Settings' Search section: one switch turns off (and back on) both search models Snip downloads by itself.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import type { Browser, Page } from "playwright"
import { launch, openSettings, startVite, type Server } from "./harness"

let server: Server
let browser: Browser
before(async () => {
  server = await startVite()
  browser = await launch()
})
after(async () => {
  await browser?.close()
  await server?.stop()
})

const defaults = (page: Page) => page.evaluate(async () => {
  const { models } = await (window as any).snipModels.state()
  return [models["bge-small"].state, models["minilm-rerank"].state]
})

test("Theme search models turns both default models off and back on, with their real size", async () => {
  const { page, close, pageErrors } = await openSettings(browser, server, { search: "?models=off" })
  try {
    const toggle = page.getByRole("switch", { name: "Theme search models" })
    const row = toggle.locator("xpath=ancestor::div[contains(@class, 'items-start')][1]")
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute("aria-checked"), "true")
    await row.getByText("On · 58 MB on this Mac").waitFor()

    await toggle.click()
    await row.getByText("Off · search uses keywords, page types and page text. Turning on downloads 58 MB once.").waitFor()
    assert.equal(await toggle.getAttribute("aria-checked"), "false")
    assert.deepEqual(await defaults(page), ["off", "off"])

    await toggle.click()
    await page.getByRole("progressbar", { name: "Downloading Theme search models" }).waitFor()
    assert.match(await row.innerText(), /Downloading \d+(\.\d)? of 58 MB/)
    await row.getByText("On · 58 MB on this Mac").waitFor({ timeout: 15_000 })
    assert.deepEqual(await defaults(page), ["ready", "ready"])
    assert.deepEqual(pageErrors, [])
  } finally {
    await close()
  }
})

test("Cancel during the download turns both off; the opt-in rows keep their own switches and copy", async () => {
  const { page, close } = await openSettings(browser, server, { search: "?models=off&defaults=downloading" })
  try {
    await page.getByRole("progressbar", { name: "Downloading Theme search models" }).waitFor()
    await page.getByRole("button", { name: "Cancel" }).click()
    await page.getByText(/^Off · search uses keywords/).waitFor()
    assert.deepEqual(await defaults(page), ["off", "off"])

    await page.getByText("Matches what a page is about more closely, with slightly slower searches. Downloads 346 MB once and uses up to about 1.5 GB of memory.").waitFor()
    await page.getByText("Find pages by colour, style and layout. Downloads 155 MB once.").waitFor()
    assert.deepEqual(await page.getByRole("switch").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))), ["Search by look", "Theme search models", "More accurate theme search"])
  } finally {
    await close()
  }
})

test("models that are on but out of search's reach say so in one line, and the line is absent when search reaches them", async () => {
  const line = "Search can’t reach these models right now, so it’s matching page text only."
  // A download in progress pushes updates from the model service, which never say whether search reaches it.
  const away = await openSettings(browser, server, { search: "?models=ready&theme=downloading&search=unreachable" })
  try {
    await away.page.getByRole("alert").filter({ hasText: line }).waitFor()
    const progress = away.page.getByRole("progressbar", { name: "Downloading More accurate theme search" })
    const before = await progress.getAttribute("aria-valuenow")
    await away.page.waitForFunction(([name, was]) => document.querySelector(`[role=progressbar][aria-label="${name}"]`)?.getAttribute("aria-valuenow") !== was, ["Downloading More accurate theme search", before] as const)
    assert.equal(await away.page.getByText(line).count(), 1, "it stays through progress updates")
  } finally {
    await away.close()
  }
  const reached = await openSettings(browser, server, { search: "?models=ready" })
  try {
    await reached.page.getByText("On · 155 MB on this Mac").waitFor()
    assert.equal(await reached.page.getByText(line).count(), 0)
  } finally {
    await reached.close()
  }
})
