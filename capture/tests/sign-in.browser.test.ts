import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import https from "node:https"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright"
import type { Job, JobComplete, PageUpload } from "../../web/shared/types"
import { GOOGLE, readAccount, saveAccount, type Provider } from "../src/accounts"
import { captureJob, SignInAgainError } from "../src/capture"
import { NOT_A_GOOGLE_PAGE } from "../../web/shared/capture-errors"
import { profileOf, refreshSignIn, signIn } from "../src/sign-in"
import { closeRenderer } from "../src/sheet"

// The sign-in window against a fake Google: every host goes to a local HTTPS server (a host resolver rule), so the real
// Google provider and its google.com filter are what is tested. Chrome for Testing stands in for the installed Chrome.
// The fake password is typed into the fake page and must never reach the saved file.

const PASSWORD = "not-a-real-password-7731"
const prose = "Your Google Account settings and privacy controls. ".repeat(60)
let loggedOut = 0
// Google ending every session on its side; the cookies stay in the browser until a page clears them.
let endedByGoogle = false
let rotations = 0
let policiesOpened = 0

function certificate(dir: string) {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=snip-test"], { stdio: "ignore" })
  return { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }
}

const cookieOf = (header: string | undefined, name: string) => header?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1)

async function withFakeGoogle(run: (rules: string) => Promise<void>) {
  const certs = mkdtempSync(join(tmpdir(), "snip-cert-"))
  const server = https.createServer(certificate(certs), (req, res) => {
    const host = req.headers.host?.split(":")[0]
    const path = req.url!.split("?")[0]
    const query = new URL(req.url!, "https://x").searchParams
    const html = (body: string, headers: Record<string, string | string[]> = {}) => {
      res.writeHead(200, { "content-type": "text/html", ...headers })
      res.end(`<!doctype html>${body}`)
    }
    const redirect = (location: string, cookies: string[] = []) => {
      res.writeHead(302, { location, "set-cookie": cookies })
      res.end()
    }
    const year = "Max-Age=31536000; Path=/; Secure; HttpOnly; SameSite=Lax"
    if (host === "accounts.google.com" && path === "/signin" && req.method === "POST") {
      req.resume()
      // Like Google: sign-in cookies for google.com, then a hop through another site that sets its own.
      req.on("end", () => redirect("https://tracker.example/pixel?next=https://myaccount.google.com/", [`SID=good; Domain=google.com; ${year}`, `LSID=l; ${year}`, "NID=n; Domain=google.com; Max-Age=31536000; Path=/; Secure"]))
      return
    }
    if (host === "accounts.google.com" && path === "/signin") {
      // "auto" types the password and submits, as a person would; "close" closes the window; otherwise it waits.
      const script = query.has("auto")
        ? `localStorage.setItem("acct", "1"); window.open("https://tracker.example/stash"); setTimeout(() => { document.querySelector("[name=pw]").value = ${JSON.stringify(PASSWORD)}; document.forms[0].submit() }, 500)`
        : query.has("close") ? "setTimeout(() => window.close(), 500)"
        : query.has("policies") ? `window.open("https://policies.google.com/privacy")`
        // A cross-site frame still loading when the page opens a tab (Privacy), then the person signs in.
        : query.has("framed") ? `window.open("https://policies.google.com/privacy"); setTimeout(() => { document.querySelector("[name=pw]").value = "x"; document.forms[0].submit() }, 1500)` : ""
      if (query.has("framed")) return html(`<title>Sign in - Google Accounts</title><iframe src="https://tracker.example/slow-frame"></iframe><form method="post" action="/signin"><input name="email" value="someone@example.com"><input type="password" name="pw"><button>Next</button></form><script>${script}</script>`)
      return html(`<title>Sign in - Google Accounts</title><form method="post" action="/signin"><input name="email" value="someone@example.com"><input type="password" name="pw"><button>Next</button></form><script>${script}</script>`)
    }
    // Another site open in the same browser (a tab the sign-in page opened), holding what a page could have stashed: none of it may be kept.
    if (host === "tracker.example" && path === "/stash") return html(`<title>Elsewhere</title><script>localStorage.setItem("stash", ${JSON.stringify(PASSWORD)})</script>`, { "set-cookie": `stash=${PASSWORD}; ${year}` })
    if (host === "tracker.example" && path === "/slow-frame") return void setTimeout(() => html("<p>frame</p>"), 300)
    if (host === "tracker.example" && path === "/landing") return html(`<title>Elsewhere</title><p>${prose}</p>`)
    if (host === "tracker.example") return redirect(query.get("next") ?? "/", [`track=1; ${year}`])
    // A Google page anyone can open, signed in or not (Privacy, from the sign-in page's footer).
    if (host === "policies.google.com" && ++policiesOpened) return html(`<title>Privacy Policy</title><p>${prose}</p>`)
    if (host === "myaccount.google.com" && path === "/logo.svg") {
      res.writeHead(200, { "content-type": "image/svg+xml" })
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 80"><rect width="240" height="80" fill="#4285f4"/><path d="M20 20h200v40H20z" fill="#fff"/></svg>`)
    }
    if (host === "myaccount.google.com") {
      const sid = cookieOf(req.headers.cookie, "SID")
      // Visiting it would sign the saved account out for good.
      if (path === "/Logout") {
        loggedOut++
        return html(`<title>Signed out</title>`, { "set-cookie": "SID=; Domain=google.com; Max-Age=0; Path=/; Secure" })
      }
      if (path === "/ServiceLogin") return html(`<title>Sign in - Google Accounts</title><form><input name="email"><input type="password" name="pw"></form>`)
      // A page that signs this visitor out on its own host, so a crawl reaches it (another host is skipped as off-site anyway).
      if (path === "/security") return redirect("/ServiceLogin?continue=/security")
      if (path === "/out") return redirect("https://tracker.example/landing")
      // Google signing the account out part way through a crawl.
      if (path === "/personal-info" && sid === "crawl-revoke") return html(`<title>Personal info</title><p>${prose}</p>`, { "set-cookie": "SID=; Domain=google.com; Max-Age=0; Path=/; Secure" })
      // Google's landing page for signed-out visitors, on the same host; the old cookie stays.
      if (path.startsWith("/intro")) return html(`<title>Google Account</title><p>Sign in to see your account</p>`)
      if (sid === "intro") return redirect("/intro/?continue=https://myaccount.google.com/")
      if (!sid || sid === "stale" || endedByGoogle) return redirect("https://accounts.google.com/ServiceLogin?continue=https://myaccount.google.com/")
      // Google taking a sign-in back: the cookie is cleared, the page itself still loads.
      // Like Google, a signed-in visit renews a rotating cookie.
      const clear = sid === "revoked" ? { "set-cookie": "SID=; Domain=google.com; Max-Age=0; Path=/; Secure" } : { "set-cookie": `SIDCC=r${++rotations}; Domain=google.com; ${year}` }
      return html(`<title>Google Account</title><h1>Welcome back</h1><nav><a href="/personal-info">Personal info</a> <a href="/security">Security</a> <a href="/Logout">Sign out</a></nav><p>${prose}</p><img src="/logo.svg" width="240" height="80" alt="Google"><script>localStorage.setItem("seen", "1")</script>`, clear)
    }
    if (host === "accounts.google.com" && path === "/ServiceLogin") return html(`<title>Sign in - Google Accounts</title><form><input name="email"><input type="password" name="pw"></form>`)
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as { port: number }).port
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  try {
    await run(`MAP * 127.0.0.1:${port}`)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(certs, { recursive: true, force: true })
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  }
}

const chrome = chromium.executablePath()
const fakeGoogle = (query: string): Provider => ({ ...GOOGLE, signInUrl: `https://accounts.google.com/signin?${query}` })
const chromeArgs = (rules: string) => [`--host-resolver-rules=${rules}`, "--ignore-certificate-errors", "--headless=new", "--no-sandbox"]
const running = (marker: string) => {
  try {
    return execFileSync("pgrep", ["-f", marker], { encoding: "utf8" }).trim().length > 0
  } catch {
    return false
  }
}

async function withFolders(run: (f: { dir: string; profiles: () => string[] }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "snip-sign-in-test-"))
  const dir = join(root, "accounts")
  try {
    await run({ dir, profiles: () => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(".sign-in-")) : []) })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test("the sign-in window notices the sign-in, saves only Google's state, and keeps Snip's own Chrome profile", { timeout: 120_000 }, async () => {
  await withFakeGoogle(async (rules) => {
    await withFolders(async ({ dir, profiles }) => {
      // A throwaway profile from before profiles were kept still holds a session: the next sign-in deletes it.
      mkdirSync(join(dir, ".sign-in-killed", "Default"), { recursive: true })
      writeFileSync(join(dir, ".sign-in-killed", "Default", "Cookies"), "old session")
      // Chrome's lock left by a Chrome that was killed, whose pid now belongs to another program (this test): it would stop the
      // window from opening. It is cleared, and that program is left alone.
      mkdirSync(profileOf(dir, GOOGLE), { recursive: true })
      symlinkSync(`${hostname()}-${process.pid}`, join(profileOf(dir, GOOGLE), "SingletonLock"))
      let opened = false
      const result = await signIn({ provider: fakeGoogle("auto"), chrome, dir, chromeArgs: [...chromeArgs(rules), "--disable-popup-blocking"], pollMs: 200, settleMs: 1500, onOpen: () => (opened = true) })
      assert.equal(result, "saved")
      assert.ok(opened)
      const file = join(dir, "google.json")
      assert.equal(statSync(file).mode & 0o777, 0o600)
      const text = readFileSync(file, "utf8")
      assert.ok(!text.includes(PASSWORD), "what another site held (here, the typed password) is never saved")
      assert.ok(!text.includes("tracker.example") && !text.includes("track") && !text.includes("stash"), "another site's cookies and storage are dropped")
      const saved = readAccount(dir, GOOGLE)!
      assert.deepEqual(saved.state.cookies.map((c) => `${c.domain}:${c.name}`).sort(), [".google.com:NID", ".google.com:SID", ".google.com:SIDCC", "accounts.google.com:LSID"])
      const origins = saved.state.origins.map((o) => o.origin).sort()
      assert.deepEqual(origins, ["https://myaccount.google.com"], "the open Google page's localStorage")
      assert.deepEqual(saved.state.origins[0]!.localStorage, [{ name: "seen", value: "1" }])
      assert.deepEqual(profiles(), [], "the old throwaway profile is deleted")
      const profile = profileOf(dir, GOOGLE)
      assert.equal(statSync(profile).mode & 0o777, 0o700, "Snip's Chrome profile is kept, owner-only")
      const prefs = JSON.parse(readFileSync(join(profile, "Default", "Preferences"), "utf8"))
      assert.notEqual(prefs.credentials_enable_service, false, "Chrome may offer to save the password there")
      assert.notEqual(prefs.profile?.password_manager_enabled, false)
      assert.equal(prefs.signin?.allowed, false, "Chrome itself is never signed in to Google there")
      assert.equal(prefs.session?.restore_on_startup, 5, "old tabs never reopen")
      assert.equal(running(dir), false, "its Chrome has quit")
    })
  })
})

// The sign-in window is the user's own Chrome, launched by sign-in.ts with flags of its own: the capture browser's popup block
// never reaches it. This checks the behaviour a person relies on, a tab opened while a frame from another site loads.
test("the sign-in window still opens the tabs a sign-in page opens, even while a frame from another site loads, and the sign-in is saved", { timeout: 120_000 }, async () => {
  await withFakeGoogle(async (rules) => {
    await withFolders(async ({ dir }) => {
      const opened = policiesOpened
      assert.equal(await signIn({ provider: fakeGoogle("framed"), chrome, dir, chromeArgs: [...chromeArgs(rules), "--disable-popup-blocking"], pollMs: 200, settleMs: 1500 }), "saved")
      assert.ok(policiesOpened > opened, "the Privacy tab did open")
      assert.ok(readAccount(dir, GOOGLE)!.state.cookies.some((c) => c.name === "SID"), "the sign-in was saved")
      assert.equal(running(dir), false, "its Chrome has quit")
    })
  })
})

test("stopping the wait, closing the window or timing out saves nothing, and a first sign-in's profile goes with it", { timeout: 120_000 }, async () => {
  await withFakeGoogle(async (rules) => {
    await withFolders(async ({ dir }) => {
      const profile = profileOf(dir, GOOGLE)
      const nothingLeft = () => {
        assert.equal(existsSync(join(dir, "google.json")), false)
        assert.equal(existsSync(profile), false, "whatever Chrome saved before the sign-in finished is deleted")
        assert.equal(running(dir), false)
      }
      const stop = new AbortController()
      const result = await signIn({ provider: fakeGoogle("wait"), chrome, dir, chromeArgs: chromeArgs(rules), pollMs: 200, signal: stop.signal, onOpen: () => setTimeout(() => stop.abort(), 1000) })
      assert.equal(result, "cancelled")
      nothingLeft()

      assert.equal(await signIn({ provider: fakeGoogle("close"), chrome, dir, chromeArgs: chromeArgs(rules), pollMs: 200, timeoutMs: 30_000 }), "cancelled")
      nothingLeft()

      assert.equal(await signIn({ provider: fakeGoogle("wait"), chrome, dir, chromeArgs: chromeArgs(rules), pollMs: 200, timeoutMs: 3000 }), "timed-out")
      nothingLeft()
    })
  })
})

test("the quiet refresh saves only after a signed-in page, and a session Google ended is never saved", { timeout: 180_000 }, async () => {
  await withFakeGoogle(async (rules) => {
    await withFolders(async ({ dir }) => {
      const args = chromeArgs(rules)
      const replay = [`--host-resolver-rules=${rules}`, "--ignore-certificate-errors"]
      assert.equal(await refreshSignIn({ provider: GOOGLE, dir, chromeArgs: replay }), "no-account", "nothing to refresh before a sign-in")
      endedByGoogle = false
      assert.equal(await signIn({ provider: fakeGoogle("auto"), chrome, dir, chromeArgs: [...args, "--disable-popup-blocking"], pollMs: 200, settleMs: 1000 }), "saved")
      const file = join(dir, "google.json")
      const profile = profileOf(dir, GOOGLE)
      const profileFiles = () => readdirSync(join(profile, "Default")).sort().join()
      const first = readAccount(dir, GOOGLE)!
      const rotated = (a: typeof first) => a.state.cookies.find((c) => c.name === "SIDCC")?.value

      await new Promise((r) => setTimeout(r, 20))
      const before = profileFiles()
      assert.equal(await refreshSignIn({ provider: GOOGLE, dir, chromeArgs: replay }), "saved")
      const refreshed = readAccount(dir, GOOGLE)!
      assert.ok(refreshed.savedAt > first.savedAt)
      assert.notEqual(rotated(refreshed), rotated(first), "the renewed cookie is what is saved")
      assert.equal(statSync(file).mode & 0o777, 0o600)
      assert.equal(profileFiles(), before, "the refresh never opens Snip's Chrome profile")

      // Google clearing the cookie on its signed-in page: nothing is saved.
      const kept = readFileSync(file, "utf8")
      saveAccount(dir, GOOGLE, { cookies: [sid("revoked")], origins: [] })
      const revoked = readFileSync(file, "utf8")
      assert.equal(await refreshSignIn({ provider: GOOGLE, dir, chromeArgs: replay }), "signed-out")
      assert.equal(readFileSync(file, "utf8"), revoked)
      // Google's signed-out landing page on myaccount itself, with the old cookie still there: nothing is saved.
      saveAccount(dir, GOOGLE, { cookies: [sid("intro")], origins: [] })
      const intro = readFileSync(file, "utf8")
      assert.equal(await refreshSignIn({ provider: GOOGLE, dir, chromeArgs: replay }), "signed-out")
      assert.equal(readFileSync(file, "utf8"), intro)
      writeFileSync(file, kept, { mode: 0o600 })

      endedByGoogle = true
      try {
        assert.equal(await refreshSignIn({ provider: GOOGLE, dir, chromeArgs: replay }), "signed-out")
        assert.equal(readFileSync(file, "utf8"), kept, "a refresh that lands on the sign-in page leaves the saved copy alone")
        // Sign in again: the old cookie is still in the profile, and a Google page anyone can open (Privacy) opens beside the
        // sign-in page. Neither is a sign-in: the window waits for the person.
        const opened = policiesOpened
        assert.equal(await signIn({ provider: fakeGoogle("policies"), chrome, dir, chromeArgs: [...args, "--disable-popup-blocking"], pollMs: 200, timeoutMs: 4000 }), "timed-out")
        assert.ok(policiesOpened > opened, "the Privacy tab did open")
        assert.equal(readFileSync(file, "utf8"), kept)
        assert.ok(existsSync(profile), "Sign in again keeps the profile, so Chrome can fill the page next time")
      } finally {
        endedByGoogle = false
      }
      assert.equal(running(dir), false)
    })
  })
})

const sid = (value: string) => ({ name: "SID", value, domain: ".google.com", path: "/", expires: Date.now() / 1000 + 86400, httpOnly: true, secure: true, sameSite: "Lax" as const })

async function capture(browser: import("playwright").Browser, url: string, { mode = "single", signedIn = true }: { mode?: "single" | "crawl"; signedIn?: boolean } = {}) {
  const saved = { pages: [] as PageUpload[], completed: null as JobComplete | null }
  const api = {
    control: async () => null,
    progress: async () => {},
    upload: async (key: string) => key,
    addPage: async (_id: string, page: PageUpload) => void saved.pages.push(page),
    complete: async (_id: string, complete: JobComplete) => void (saved.completed = complete),
  }
  const job = { id: "signed-in", url, mode, maxPages: 4, attempt: "c".repeat(32), resume: null, options: signedIn ? { signedIn: true } : null, features: ["text", "assets"], assetBudget: 1024 ** 3 }
  await captureJob(browser, api as never, job as unknown as Job).catch((error) => { throw Object.assign(error, { saved }) })
  return saved
}

test("a later capture of a Google page uses the saved sign-in, and a signed-out one stops with Sign in again", { timeout: 240_000 }, async () => {
  await withFakeGoogle(async (rules) => {
    await withFolders(async ({ dir }) => {
      const previous = process.env.SNIP_ACCOUNTS_DIR
      process.env.SNIP_ACCOUNTS_DIR = dir
      const browser = await chromium.launch({ headless: true, args: [`--host-resolver-rules=${rules}`, "--ignore-certificate-errors"] })
      try {
        const url = "https://myaccount.google.com/"
        const baseline = await capture(browser, url, { signedIn: false })
        assert.equal(baseline.pages[0]?.landing, "sign-in", "without the account the page is a sign-in page")

        saveAccount(dir, GOOGLE, { cookies: [sid("good")], origins: [] })
        const signedIn = await capture(browser, url)
        assert.equal(signedIn.pages.length, 1)
        assert.equal(signedIn.pages[0]!.landing, undefined)
        assert.equal(signedIn.pages[0]!.title, "Google Account")
        // Its assets are kept like any page's; the Worker withholds them with the page (pages.signed_in).
        assert.equal(signedIn.pages[0]!.assetsStatus, "collected")
        assert.ok(signedIn.pages[0]!.assets?.some((a) => a.url?.endsWith("/logo.svg")), JSON.stringify(signedIn.pages[0]!.assets))

        const crawl = await capture(browser, url, { mode: "crawl" })
        const paths = crawl.pages.map((p) => p.path).sort()
        assert.ok(paths.includes("/") && paths.includes("/personal-info"), JSON.stringify(paths))
        assert.ok(!paths.includes("/security"), "a page that was signed out is not saved")
        assert.equal(loggedOut, 0, "the crawl never follows the sign-out link")
        assert.ok(!crawl.pages.some((p) => p.landing === "sign-in"))

        // Signed out part way through a crawl: it stops with "Sign in again", keeping the pages captured before.
        saveAccount(dir, GOOGLE, { cookies: [sid("crawl-revoke")], origins: [] })
        const midway = await capture(browser, url, { mode: "crawl" }).then(() => null, (e) => e)
        assert.ok(midway instanceof SignInAgainError, String(midway))
        assert.deepEqual(midway.saved.pages.map((p: PageUpload) => p.path), ["/"])

        // A Google address that redirects to another site is not captured with the account.
        saveAccount(dir, GOOGLE, { cookies: [sid("good")], origins: [] })
        const off = await capture(browser, "https://myaccount.google.com/out").then(() => null, (e) => e)
        assert.equal(off?.message, NOT_A_GOOGLE_PAGE)
        assert.equal(off.saved.pages.length, 0)

        for (const value of ["stale", "revoked"]) {
          saveAccount(dir, GOOGLE, { cookies: [sid(value)], origins: [] })
          const error = await capture(browser, url).then(() => null, (e) => e)
          assert.ok(error instanceof SignInAgainError, `${value}: ${error}`)
          assert.equal(error.saved.pages.length, 0, `${value}: no sign-in page is saved`)
        }
      } finally {
        await closeRenderer()
        await browser.close()
        if (previous === undefined) delete process.env.SNIP_ACCOUNTS_DIR
        else process.env.SNIP_ACCOUNTS_DIR = previous
      }
    })
  })
})
