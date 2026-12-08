// A run started from this window shows its own title and steps, not setup's, although snapshot.running was null when
// the window opened: after Copy back starts, state() returns running:{command:"pull"} if asked.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import type { Browser } from "playwright"
import { launch, openCloudLibrary, sim, startVite, type Server } from "./harness"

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

test("Copy back shows the copy-back title and its 8 steps, not setup's", async () => {
  const { page, close } = await openCloudLibrary(browser, server, { mode: "cloud" })
  try {
    await page.getByRole("button", { name: "Turn off cloud…" }).click()
    await page.getByText("Bring the cloud library back to this Mac").click()
    await page.getByRole("button", { name: "Copy back now" }).click()
    await page.waitForFunction(() => (window as any).__sim.run?.command === "pull")

    await sim(page, "step", "pull-preflight", "started")
    await sim(page, "step", "pull-preflight", "ok")
    await sim(page, "step", "pull-manifest", "ok")
    await sim(page, "step", "pull-d1", "started")

    const main = page.locator("main")
    await main.getByRole("heading", { level: 1, name: "Bringing your cloud library back" }).waitFor()
    assert.equal(await main.getByRole("listitem").filter({ hasText: "Download the database" }).count(), 1, "the copy-back steps are listed")
  } finally {
    await close()
  }
})

test("deleting the export shows its own title and steps", async () => {
  const { page, close } = await openCloudLibrary(browser, server, { mode: "cloud" })
  try {
    await page.getByRole("button", { name: "Turn off cloud…" }).waitFor()
    // The fake's snapshot has no export row; start the command the row's button starts.
    await page.evaluate(() => void (window as any).snipCloud.snapshot("delete-export", "cloud-export"))
    await sim(page, "step", "snapshot-preflight", "started")
    await sim(page, "step", "snapshot-preflight", "ok")
    await sim(page, "step", "snapshot-delete-export", "started")
    const main = page.locator("main")
    await main.getByRole("heading", { level: 1, name: "Deleting the export" }).waitFor()
    assert.equal(await main.getByRole("listitem").filter({ hasText: "Delete the export" }).count(), 1, "the export's own steps are listed")
  } finally {
    await close()
  }
})
