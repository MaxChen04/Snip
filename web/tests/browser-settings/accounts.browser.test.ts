// Settings → Accounts with the dev accounts bridge (web/src/settings/dev/accounts-fixture.ts): one linear path to add the
// Google account, see the window is open, cancel, remove, and sign in again once Google has signed it out.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import type { Browser } from "playwright"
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

test("adding the Google account is one click; the row says what is happening, then offers Remove", async () => {
  const { page, pageErrors, close } = await openSettings(browser, server, { mode: "local", search: "?accounts=empty" })
  try {
    await page.getByRole("heading", { name: "Accounts" }).waitFor()
    await page.getByRole("button", { name: "Add Google account" }).click()
    await page.getByText("Sign in in the Chrome window that opened. Snip continues by itself.").waitFor()
    assert.equal(await page.getByRole("button", { name: "Add Google account" }).count(), 0, "no second Add while the window is open")
    await page.getByText(/^Google pages you capture use it\. Last renewed .+\.$/).waitFor({ timeout: 10_000 })
    // Google can sign it out before any date passes, so signing in again is always one click away.
    await page.getByRole("button", { name: "Sign in again" }).waitFor()
    await page.getByRole("button", { name: "Remove" }).click()
    await page.getByRole("button", { name: "Add Google account" }).waitFor()
    await page.getByText("Google account removed").waitFor()
    await page.getByText("Snip deleted its Chrome profile and saved sign-in, with any password Chrome saved there.").waitFor()
    assert.deepEqual(pageErrors, [])
  } finally {
    await close()
  }
})

test("Cancel closes the sign-in and leaves no account", async () => {
  const { page, close } = await openSettings(browser, server, { mode: "local", search: "?accounts=empty" })
  try {
    await page.getByRole("button", { name: "Add Google account" }).click()
    await page.getByRole("button", { name: "Cancel" }).click()
    await page.getByRole("button", { name: "Add Google account" }).waitFor()
    assert.equal(await page.getByRole("button", { name: "Remove" }).count(), 0)
  } finally {
    await close()
  }
})

test("a signed-out account offers Sign in again; a Mac without Chrome is told so in one line", async () => {
  const expired = await openSettings(browser, server, { mode: "local", search: "?accounts=expired" })
  try {
    await expired.page.getByText("Google signed you out. Sign in again to keep capturing Google pages signed in.").waitFor()
    await expired.page.getByRole("button", { name: "Sign in again" }).waitFor()
    await expired.page.getByRole("button", { name: "Remove" }).waitFor()
  } finally {
    await expired.close()
  }
  const noChrome = await openSettings(browser, server, { mode: "local", search: "?accounts=no-chrome" })
  try {
    await noChrome.page.getByRole("button", { name: "Add Google account" }).click()
    const alert = noChrome.page.getByRole("alert").filter({ hasText: "Chrome" })
    await alert.waitFor({ timeout: 10_000 })
    assert.equal(await alert.innerText(), "Google Chrome isn’t installed on this Mac. Install it, then try again.")
  } finally {
    await noChrome.close()
  }
})

test("without the app's bridge (a plain browser) there is no Accounts section", async () => {
  const { page, close } = await openSettings(browser, server, { mode: "local", search: "?accounts=none" })
  try {
    await page.getByRole("heading", { name: "Search" }).waitFor()
    assert.equal(await page.getByRole("heading", { name: "Accounts" }).count(), 0)
  } finally {
    await close()
  }
})
