// The account menu's Cloud library… item: in the Mac app it links to the snip:// window main opens (local and cloud
// mode alike); in a browser there is no such window, so there is no item.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { startApp, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

test("in the Mac app the account menu offers Cloud library…, linking to its window", async () => {
  const t = await app.session()
  await t.page.addInitScript(`Object.defineProperty(navigator, "userAgent", { get: () => "Mozilla/5.0 (Macintosh) Snip/0.2.0 Electron/39.0.0" })`)
  await t.goto("/")
  await t.page.getByRole("button", { name: "Account", exact: true }).click()
  const item = t.page.getByRole("menuitem", { name: "Cloud library…" })
  await item.waitFor()
  assert.equal(await item.getAttribute("href"), "snip://cloud-library/index.html")
  assert.equal(await t.page.getByRole("menuitem", { name: /Settings/ }).count(), 0)
})

test("in a browser the account menu has no Cloud library item", async () => {
  const t = await app.session()
  await t.goto("/")
  await t.page.getByRole("button", { name: "Account", exact: true }).click()
  await t.page.getByRole("menuitem", { name: "Passkeys and devices" }).waitFor()
  assert.equal(await t.page.getByRole("menuitem", { name: "Cloud library…" }).count(), 0)
})
