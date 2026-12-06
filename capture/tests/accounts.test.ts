import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GOOGLE, onlyProvider, providerFor, readAccount, saveAccount, signedIn, type StorageState } from "../src/accounts"
import { savedSignIn, SignInAgainError } from "../src/capture"
import { NO_GOOGLE_ACCOUNT, NOT_A_GOOGLE_PAGE, SIGN_IN_AGAIN, diagnoseCaptureError } from "../../web/shared/capture-errors"

const inYear = Math.round(Date.now() / 1000) + 365 * 86400
const cookie = (name: string, domain: string, expires = inYear) => ({ name, value: `value-of-${name}`, domain, path: "/", expires, httpOnly: true, secure: true, sameSite: "Lax" as const })
const state = (): StorageState => ({
  cookies: [
    cookie("SID", ".google.com"),
    cookie("OSID", "myaccount.google.com"),
    cookie("LSID", "accounts.google.com"),
    cookie("SID", ".notgoogle.com"),
    cookie("track", ".google.com.evil.example"),
    cookie("ads", ".doubleclick.net"),
  ],
  origins: [
    { origin: "https://myaccount.google.com", localStorage: [{ name: "k", value: "v" }] },
    { origin: "https://evil.example", localStorage: [{ name: "token", value: "t" }] },
    { origin: "https://google.com.evil.example", localStorage: [{ name: "token", value: "t" }] },
  ],
})
const withDir = (run: (dir: string) => void) => {
  const root = mkdtempSync(join(tmpdir(), "snip-accounts-"))
  try {
    run(join(root, "accounts"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test("a Google account covers google.com and its subdomains, nothing that only looks like it", () => {
  for (const url of ["https://google.com/", "https://myaccount.google.com/", "https://docs.google.com/document/d/1", "https://WWW.Google.com./search"]) assert.equal(providerFor(url), GOOGLE, url)
  for (const url of ["https://notgoogle.com/", "https://google.com.evil.example/", "https://youtube.com/", "https://google.co.uk/", "not a url"]) assert.equal(providerFor(url), null, url)
})

test("only Google's cookies and localStorage are kept", () => {
  const kept = onlyProvider(state(), GOOGLE)
  assert.deepEqual(kept.cookies.map((c) => `${c.domain}:${c.name}`), [".google.com:SID", "myaccount.google.com:OSID", "accounts.google.com:LSID"])
  assert.deepEqual(kept.origins.map((o) => o.origin), ["https://myaccount.google.com"])
})

test("signed in means an unexpired Google sign-in cookie", () => {
  assert.equal(signedIn([cookie("SID", ".google.com")], GOOGLE), true)
  assert.equal(signedIn([cookie("__Secure-1PSID", ".google.com")], GOOGLE), true)
  assert.equal(signedIn([cookie("SID", ".google.com", -1)], GOOGLE), true, "a session cookie lasts while it is held")
  assert.equal(signedIn([cookie("SID", ".google.com", Date.now() / 1000 - 60)], GOOGLE), false, "past its expiry")
  assert.equal(signedIn([cookie("NID", ".google.com")], GOOGLE), false, "a signed-out visitor has NID, not SID")
  assert.equal(signedIn([cookie("SID", ".notgoogle.com")], GOOGLE), false)
})

test("the saved sign-in is an owner-only file holding only Google's state, under a header with no cookie in it", () => {
  withDir((dir) => {
    saveAccount(dir, GOOGLE, state(), new Date("2026-12-06T00:00:00Z"))
    const file = join(dir, "google.json")
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    const text = readFileSync(file, "utf8")
    assert.ok(!text.includes("notgoogle") && !text.includes("evil.example") && !text.includes("doubleclick"), text)
    assert.equal(readAccount(dir, GOOGLE)?.state.cookies.length, 3)
    const { state: _, ...header } = JSON.parse(text)
    assert.deepEqual(header, { provider: "google", name: "Google", domains: ["google.com"], savedAt: "2026-12-06T00:00:00.000Z", expiresAt: new Date(Math.round(inYear) * 1000).toISOString() })
    assert.ok(!JSON.stringify(header).includes("value-of"), "the header Settings reads holds no cookie")
    saveAccount(dir, GOOGLE, { cookies: [cookie("SID", ".google.com", -1)], origins: [] })
    assert.equal(JSON.parse(readFileSync(file, "utf8")).expiresAt, null, "a session sign-in has no expiry date")
  })
})

test("a sign-in file others can read, or a link to another file, is not used", () => {
  withDir((dir) => {
    saveAccount(dir, GOOGLE, state())
    const file = join(dir, "google.json")
    chmodSync(file, 0o644)
    assert.equal(readAccount(dir, GOOGLE), null)
    chmodSync(file, 0o600)
    const elsewhere = join(dir, "..", "elsewhere.json")
    writeFileSync(elsewhere, readFileSync(file), { mode: 0o600 })
    rmSync(file)
    symlinkSync(elsewhere, file)
    assert.equal(readAccount(dir, GOOGLE), null)
    assert.equal(readAccount(undefined, GOOGLE), null)
  })
})

test("a capture marked signed in uses the saved Google account, or says plainly why it can't", () => {
  withDir((dir) => {
    assert.throws(() => savedSignIn("https://myaccount.google.com/", dir), { message: NO_GOOGLE_ACCOUNT })
    assert.throws(() => savedSignIn("https://myaccount.google.com/", undefined), { message: NO_GOOGLE_ACCOUNT })
    assert.throws(() => savedSignIn("https://example.com/", dir), { message: NOT_A_GOOGLE_PAGE })
    saveAccount(dir, GOOGLE, state())
    const { provider, state: used } = savedSignIn("https://docs.google.com/", dir)
    assert.equal(provider, GOOGLE)
    assert.deepEqual(used.origins.map((o) => o.origin), ["https://myaccount.google.com"])
    saveAccount(dir, GOOGLE, { cookies: [cookie("SID", ".google.com", Date.now() / 1000 - 60)], origins: [] })
    assert.throws(() => savedSignIn("https://docs.google.com/", dir), (e) => e instanceof SignInAgainError && e.message === SIGN_IN_AGAIN)
  })
})

test("each sign-in error reads as its own plain diagnosis", () => {
  assert.match(diagnoseCaptureError(SIGN_IN_AGAIN)!.fix, /^Sign in again/)
  assert.match(diagnoseCaptureError(NO_GOOGLE_ACCOUNT)!.fix, /^Add your Google account/)
  assert.match(diagnoseCaptureError(NOT_A_GOOGLE_PAGE)!.summary, /Google pages only/)
})
