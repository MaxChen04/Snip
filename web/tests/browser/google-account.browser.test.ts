// The Google account in the gallery, with a stand-in for the Mac app's bridge (desktop/preload.cjs): Google pages are
// captured with it by default once it is added, one checkbox turns that off, a signed-out capture offers Sign in again,
// and the empty library offers to add it. Without the bridge (a plain browser) none of it shows.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { pasteOnPage, reference, searchField, startApp, until, type App } from "./harness.ts"
import { SIGN_IN_AGAIN } from "../../shared/capture-errors.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

/** window.snipAccounts as preload.cjs exposes it, backed by an in-page model of desktop/accounts.cjs. */
const bridge = (saved: boolean) => `(() => {
  const listeners = new Set()
  let account = ${saved} ? { provider: "google", name: "Google", domains: ["google.com"], savedAt: "2026-12-06T18:00:00.000Z", expired: false } : null
  window.__adds = 0
  window.snipAccounts = {
    list: async () => ({ accounts: account ? [account] : [], adding: null }),
    add: () => new Promise((resolve) => {
      window.__adds++
      listeners.forEach((l) => l({ provider: "google", status: "opening" }))
      window.__finishSignIn = () => {
        account = { provider: "google", name: "Google", domains: ["google.com"], savedAt: new Date().toISOString(), expired: false }
        listeners.forEach((l) => l({ provider: "google", status: "saved" }))
        resolve({ status: "saved" })
      }
    }),
    cancel: async () => ({ cancelled: false }),
    onProgress: (cb) => (listeners.add(cb), () => listeners.delete(cb)),
  }
})()`

async function session(saved: boolean | null, state = {}) {
  const t = await app.session({ state })
  if (saved !== null) await t.page.addInitScript({ content: bridge(saved) })
  return t
}
const posted = (t: Awaited<ReturnType<typeof session>>) => t.list("POST", "/api/references").map((r) => ({ url: r.body.url, signedIn: r.body.options?.signedIn ?? false }))

test("with an account, a Google page in the Add dialog is captured with it unless unticked; other sites never are", async () => {
  const t = await session(true)
  await t.goto("/")
  const page = t.page
  await page.getByText("Start your library").waitFor()
  // Two sites pasted together go to search, whose Save 2 links row opens the Add dialog: one Google page, one other.
  await pasteOnPage(page, "https://docs.google.com/document/d/1 https://example.com/")
  await page.getByRole("option", { name: /Save 2 links/ }).click()
  const dialog = page.getByRole("dialog", { name: "New reference" })
  const box = dialog.getByRole("checkbox", { name: /Use my Google account/ })
  await box.waitFor()
  assert.equal(await box.isChecked(), true, "on by default once an account exists")
  await dialog.getByRole("button", { name: /Save 2 websites/ }).click()
  await until("both saved", () => t.count("POST", "/api/references") === 2)
  assert.deepEqual(posted(t).sort((a, b) => a.url.localeCompare(b.url)), [
    { url: "https://docs.google.com/document/d/1", signedIn: true },
    { url: "https://example.com/", signedIn: false },
  ])

  const u = await session(true)
  await u.goto("/")
  await u.page.getByText("Start your library").waitFor()
  await pasteOnPage(u.page, "https://mail.google.com/")
  await u.page.getByRole("option", { name: /More options/ }).click()
  const d2 = u.page.getByRole("dialog", { name: "New reference" })
  await d2.getByRole("checkbox", { name: /Use my Google account/ }).uncheck()
  await d2.getByRole("button", { name: /Save reference/ }).click()
  await until("saved", () => u.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(u), [{ url: "https://mail.google.com/", signedIn: false }])

  const v = await session(true)
  await v.goto("/")
  await v.page.getByText("Start your library").waitFor()
  await pasteOnPage(v.page, "https://example.com/")
  await v.page.getByRole("option", { name: /More options/ }).click()
  await v.page.getByRole("dialog", { name: "New reference" }).getByRole("textbox", { name: "Website URL" }).waitFor()
  assert.equal(await v.page.getByRole("checkbox", { name: /Use my Google account/ }).count(), 0, "nothing to choose on another site")
})

test("adding from search captures a Google page with the account, and says so", async () => {
  const t = await session(true)
  await t.goto("/")
  const field = searchField(t.page)
  await field.fill("https://myaccount.google.com/")
  await t.page.getByText("Saves signed in with your Google account", { exact: true }).waitFor()
  await field.press("Enter")
  await until("saved", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://myaccount.google.com/", signedIn: true }])

  await field.fill("https://example.com/")
  await t.page.getByRole("option", { name: /^\W*Save page/ }).waitFor()
  assert.equal(await t.page.getByText("Saves signed in with your Google account").count(), 0, "another site says nothing about the account")
})

test("without the Mac app's bridge nothing offers or uses the account", async () => {
  const t = await session(null)
  await t.goto("/")
  await t.page.getByText("Start your library").waitFor()
  assert.equal(await t.page.getByRole("button", { name: "Add Google account" }).count(), 0)
  const field = searchField(t.page)
  await field.fill("https://myaccount.google.com/")
  await t.page.getByRole("option", { name: /^\W*Save page/ }).click()
  await until("saved", () => t.count("POST", "/api/references") === 1)
  assert.deepEqual(posted(t), [{ url: "https://myaccount.google.com/", signedIn: false }])
  assert.equal(await t.page.getByText(/signed in with your Google account/).count(), 0)
})

test("the empty library offers the Google account as an optional step", async () => {
  const t = await session(false)
  await t.goto("/")
  await t.page.getByText("Start your library").waitFor()
  await t.page.getByRole("button", { name: "Add Google account" }).click()
  await t.page.getByText("Sign in in the Chrome window that opened. Snip continues by itself.").waitFor()
  await t.page.evaluate(() => (window as any).__finishSignIn())
  await t.page.getByText("Google account added. Google pages you save are captured signed in.").waitFor()
  assert.equal(await t.page.evaluate(() => (window as any).__adds), 1)
})

test("a capture Google signed out of offers Sign in again, which signs in and then retries by itself", async () => {
  const failed = reference({ id: "g1", url: "https://myaccount.google.com/", domain: "myaccount.google.com", status: "failed", error: SIGN_IN_AGAIN, options: { signedIn: true } })
  const t = await session(true, { references: { g1: failed } })
  t.on("GET", "/api/references", (req) => (req.query.get("status") === "queued" ? { json: { items: [{ ...failed, status: "queued" }], nextCursor: null } } : undefined))
  await t.goto("/")
  const card = t.page.locator("[data-capture-status]")
  await card.getByText("Signed out of Google. Nothing was saved.").waitFor()
  await card.getByRole("button", { name: "Sign in again" }).click()
  await card.getByRole("button", { name: "Signing in…" }).waitFor()
  assert.equal(t.count("POST", "/api/references/g1/recapture"), 0, "nothing is retried before the sign-in is saved")
  await t.page.evaluate(() => (window as any).__finishSignIn())
  await until("retried after the sign-in", () => t.count("POST", "/api/references/g1/recapture") === 1)
})
