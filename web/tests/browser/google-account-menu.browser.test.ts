// The account menu's Google account pop-up, with a stand-in for preload.cjs's accounts bridge: one linear path to add the
// Google account, see the Chrome window is open, cancel, remove, and sign in again once Google has signed it out.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { startApp, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

/** scenario: empty | saved | expired | signed-out | no-chrome. Add opens a pretend Chrome window that saves when window.__accounts.finish() runs. */
async function desktop(page: Page, scenario: string) {
  await page.addInitScript(`(function () {
    var scenario = ${JSON.stringify(scenario)}
    var listeners = new Set()
    var account = function (expired) { return { provider: "google", name: "Google", domains: ["google.com"], savedAt: "2026-12-06T18:00:00.000Z", expired: expired } }
    var saved = scenario === "saved" ? account(false) : scenario === "expired" ? account(true) : scenario === "signed-out" ? Object.assign(account(false), { signedOut: true }) : null
    var adding = null
    var removed = 0
    var emit = function (status) { listeners.forEach(function (l) { l({ provider: "google", status: status }) }) }
    window.__accounts = {
      removed: function () { return removed },
      finish: function () {
        if (!adding) return
        var status = scenario === "no-chrome" ? "no-chrome" : "saved"
        if (status === "saved") saved = account(false)
        var resolve = adding; adding = null
        emit(status); resolve({ status: status })
      },
    }
    window.snipDesktop = { initialState: {}, remember: function () {}, checkQueue: function () {} }
    window.snipAccounts = {
      list: function () { return Promise.resolve({ accounts: saved ? [saved] : [], adding: adding ? "google" : null }) },
      add: function () { emit("opening"); return new Promise(function (resolve) { adding = resolve }) },
      cancel: function () { if (adding) { var resolve = adding; adding = null; emit("cancelled"); resolve({ status: "cancelled" }) } return Promise.resolve({}) },
      remove: function () { saved = null; removed++; emit("removed"); return Promise.resolve({ removed: true }) },
      onProgress: function (callback) { listeners.add(callback); return function () { listeners.delete(callback) } },
    }
  })()`)
}

async function openGoogle(page: Page, item: string) {
  await page.getByRole("button", { name: "Account", exact: true }).click()
  await page.getByRole("menuitem", { name: item }).click()
  const dialog = page.getByRole("dialog", { name: "Google account" })
  await dialog.waitFor()
  return dialog
}

test("Add Google account is in the account menu; its pop-up says what is happening, then offers Sign in again and Remove", async () => {
  const t = await app.session()
  await desktop(t.page, "empty")
  await t.goto("/")
  const dialog = await openGoogle(t.page, "Add Google account")
  await dialog.getByText("Neither is ever uploaded, exported or shown to agents.", { exact: false }).waitFor()
  await dialog.getByRole("button", { name: "Add Google account" }).click()
  await dialog.getByText("Sign in in the Chrome window that opened. Snip continues by itself.", { exact: false }).waitFor()
  assert.equal(await dialog.getByRole("button", { name: "Add Google account" }).count(), 0, "no second Add while the window is open")
  await t.page.evaluate("window.__accounts.finish()")
  await dialog.getByText("Google pages you capture use it. Last renewed Dec 6.").waitFor()
  await dialog.getByRole("button", { name: "Sign in again" }).waitFor()
  await dialog.getByRole("button", { name: "Remove" }).click()
  // Remove deletes Snip's Chrome profile, with any saved password: it asks once, in place.
  await dialog.getByText("Remove the Google account? Snip deletes its Chrome profile and saved sign-in, with any password Chrome saved there.").waitFor()
  assert.equal(await t.page.evaluate("window.__accounts.removed()"), 0)
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await dialog.getByRole("button", { name: "Sign in again" }).waitFor()
  assert.equal(await t.page.evaluate("window.__accounts.removed()"), 0, "Cancel keeps it")
  await dialog.getByRole("button", { name: "Remove" }).click()
  await dialog.getByRole("button", { name: "Remove" }).click()
  await dialog.getByRole("button", { name: "Add Google account" }).waitFor()
  await t.page.getByText("Google account removed").waitFor()
  await t.page.getByText("Snip deleted its Chrome profile and saved sign-in, with any password Chrome saved there.").waitFor()
  assert.equal(await t.page.evaluate("window.__accounts.removed()"), 1)
  assert.deepEqual(t.consoleErrors, [])
})

test("with an account saved, the menu says Google account and the pop-up shows when it was last renewed", async () => {
  const t = await app.session()
  await desktop(t.page, "saved")
  await t.goto("/")
  const dialog = await openGoogle(t.page, "Google account")
  await dialog.getByText("Last renewed Dec 6.", { exact: false }).waitFor()
  assert.equal(await dialog.getByRole("button", { name: "Add Google account" }).count(), 0)
})

test("Cancel closes the sign-in and leaves no account", async () => {
  const t = await app.session()
  await desktop(t.page, "empty")
  await t.goto("/")
  const dialog = await openGoogle(t.page, "Add Google account")
  await dialog.getByRole("button", { name: "Add Google account" }).click()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await dialog.getByRole("button", { name: "Add Google account" }).waitFor()
  assert.equal(await dialog.getByRole("button", { name: "Remove" }).count(), 0)
})

test("a signed-out account is marked in the menu and offers Sign in again; a Mac without Chrome is told so in one line", async () => {
  const expired = await app.session()
  await desktop(expired.page, "expired")
  await expired.goto("/")
  await expired.page.getByRole("button", { name: "Account", exact: true }).click()
  await expired.page.getByRole("menuitem", { name: /Google account/ }).getByText("Signed out").waitFor()
  await expired.page.getByRole("menuitem", { name: /Google account/ }).click()
  const dialog = expired.page.getByRole("dialog", { name: "Google account" })
  await dialog.getByText("Google signed you out. Sign in again to keep capturing Google pages signed in.").waitFor()
  await dialog.getByRole("button", { name: "Sign in again" }).waitFor()

  // The quiet refresh's finding (signedOut, not yet expired) reads the same.
  const refreshed = await app.session()
  await desktop(refreshed.page, "signed-out")
  await refreshed.goto("/")
  await refreshed.page.getByRole("button", { name: "Account", exact: true }).click()
  await refreshed.page.getByRole("menuitem", { name: /Google account/ }).getByText("Signed out").waitFor()
  await refreshed.page.getByRole("menuitem", { name: /Google account/ }).click()
  await refreshed.page.getByRole("dialog", { name: "Google account" }).getByText("Google signed you out. Sign in again to keep capturing Google pages signed in.").waitFor()

  const noChrome = await app.session()
  await desktop(noChrome.page, "no-chrome")
  await noChrome.goto("/")
  const sheet = await openGoogle(noChrome.page, "Add Google account")
  await sheet.getByRole("button", { name: "Add Google account" }).click()
  await noChrome.page.evaluate("window.__accounts.finish()")
  const alert = sheet.getByRole("alert")
  await alert.waitFor()
  assert.equal(await alert.innerText(), "Google Chrome isn’t installed on this Mac. Install it, then try again.")
})

test("without the app's bridge (a browser, or a cloud library) the menu has no Google item", async () => {
  const t = await app.session()
  await t.goto("/")
  await t.page.getByRole("button", { name: "Account", exact: true }).click()
  await t.page.getByRole("menuitem", { name: "Passkeys and devices" }).waitFor()
  assert.equal(await t.page.getByRole("menuitem", { name: /Google account/ }).count(), 0)
})
