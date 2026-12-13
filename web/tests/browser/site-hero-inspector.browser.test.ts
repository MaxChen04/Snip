// The homepage hero's sample library opens in the app's real inspector: a click (or Enter, or a tap) on a page shows
// that page's sections, tokens, assets and motion, from the static site build. Nothing of the inspector loads with the
// page itself, closing goes back to the page that was opened, and the site's saves stay read-only.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium, type Browser, type Page } from "playwright"

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const dist = path.join(web, "dist-site")
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".avif": "image/avif", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webm": "video/webm", ".jpg": "image/jpeg" }

/** The deployed headers (dist-site/_headers): a path's own block replaces what a "/*" block set where it says "! Name". */
function headersFor(pathname: string) {
  const out: Record<string, string> = {}
  let match = false
  for (const line of fs.readFileSync(path.join(dist, "_headers"), "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue
    if (!line.startsWith(" ")) {
      const pattern = line.trim()
      match = pattern.endsWith("/*") ? pathname.startsWith(pattern.slice(0, -1)) : pattern === pathname
      continue
    }
    if (!match) continue
    const t = line.trim()
    if (t.startsWith("! ")) delete out[t.slice(2).toLowerCase()]
    else out[t.slice(0, t.indexOf(":")).toLowerCase()] = t.slice(t.indexOf(":") + 1).trim()
  }
  // Served over http here: the deployment's https-only parts would only get in the way.
  delete out["strict-transport-security"]
  if (out["content-security-policy"]) out["content-security-policy"] = out["content-security-policy"].replace("; upgrade-insecure-requests", "")
  delete out["speculation-rules"]
  return out
}

let browser: Browser
let server: http.Server
let origin = ""
before(async () => {
  execFileSync("npm", ["run", "build:site"], { cwd: web, stdio: "ignore" })
  // The public site's routes, the way its host serves them: /site/inspector is site/inspector.html.
  server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url!, "http://x").pathname)
    let file = path.join(dist, pathname === "/" ? "index.html" : pathname)
    if (!path.extname(file) && fs.existsSync(file + ".html")) file += ".html"
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return void res.writeHead(404).end()
    res.writeHead(200, { ...headersFor(pathname), "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" })
    fs.createReadStream(file).pipe(res)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  origin = "http://127.0.0.1:" + (server.address() as { port: number }).port
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  server?.close()
})

async function home(width: number, height: number, phone = false) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone })
  const requests: string[] = []
  const writes: string[] = []
  const errors: string[] = []
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()))
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => {
    requests.push(new URL(r.url()).pathname)
    if (r.method() !== "GET") writes.push(r.method() + " " + r.url())
  })
  await page.goto(origin + "/", { waitUntil: "load" })
  return { page, firstLoad: [...requests], writes, errors }
}

const inspector = (page: Page) => page.frameLocator("iframe[title='Snip inspector']")
const customers = (page: Page) => page.getByRole("button", { name: "Open Linear Customers, linear.app" })

test("nothing of the inspector loads with the page", async () => {
  const { page, firstLoad } = await home(1440, 900)
  const html = await (await fetch(origin + "/")).text()
  assert.doesNotMatch(html, /inspector/, "the homepage HTML names no inspector file")
  assert.deepEqual(firstLoad.filter((p) => /inspector|library\.json|InterVariable/.test(p)), [], "no inspector request before the page has loaded")
  // Nor is any of it bundled into what the page loads: the inspector's own words appear in no first-load script.
  for (const script of firstLoad.filter((p) => p.endsWith(".js"))) {
    const code = fs.readFileSync(path.join(dist, script), "utf8")
    assert.doesNotMatch(code, /Website note|What to borrow from it/, script)
  }
  await page.close()
})

test("clicking a page in the hero opens the app's inspector with its sections, tokens, assets and motion", async () => {
  const { page, writes, errors } = await home(1440, 900)
  await assert.doesNotReject(page.getByText("Click a page to inspect it").waitFor())
  // The hint and the sample chip read as the window's own UI: its sans, not a monospace.
  const font = (text: string) => page.getByText(text, { exact: true }).evaluate((el) => getComputedStyle(el).fontFamily)
  assert.equal(await font("Click a page to inspect it"), await font("Sample library"))
  assert.match(await font("Sample library"), /^"General Sans"/)
  const tile = customers(page)
  await tile.scrollIntoViewIfNeeded()
  const box = (await tile.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)

  const frame = inspector(page)
  await frame.getByRole("heading", { name: "Linear Customers" }).waitFor()
  assert.equal(await frame.getByText("linear.app/customers", { exact: false }).first().isVisible(), true)
  assert.equal(await frame.getByRole("tab", { name: "Sections", selected: true }).count(), 1)
  assert.equal(await frame.getByRole("button", { name: /^Header 1440 × \d+$/ }).count(), 1, "the page's sections are listed")

  await frame.getByRole("tab", { name: "Tokens" }).click()
  await frame.getByText("Colors", { exact: true }).waitFor()
  await frame.getByText("Typography", { exact: true }).waitFor()
  assert.ok(await frame.getByText(/^#[0-9a-f]{6}$/i).count() > 0, "colour values are listed")

  await frame.getByRole("tab", { name: "Assets" }).click()
  await frame.getByText("Logos", { exact: true }).waitFor()

  await frame.getByRole("tab", { name: "Motion" }).click()
  await frame.getByRole("link", { name: /^Open recording: / }).or(frame.locator("video")).first().waitFor()

  // A sample can't change, so the inspector shows only controls that work: no board, note, live clips or re-capture.
  assert.equal(await frame.getByRole("button", { name: "Add to board" }).count(), 0)
  assert.equal(await frame.getByText("Website note").count(), 0)
  assert.equal(await frame.getByRole("radio", { name: "Live" }).or(frame.getByRole("button", { name: "Live" })).count(), 0)
  assert.equal(await frame.getByText(/Re-capture/).count(), 0)
  assert.equal(await frame.getByRole("link", { name: /^Visit/ }).getAttribute("href"), "https://linear.app/customers")
  await frame.getByRole("tab", { name: "Assets" }).click()
  await frame.locator("[data-asset]").first().click()
  await frame.getByText("Found in").waitFor()
  assert.equal(await frame.getByRole("button", { name: "Save to Images" }).count(), 0)

  await page.keyboard.press("Escape")
  await page.locator("iframe[title='Snip inspector'][data-open='false']").waitFor({ state: "attached" })
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Open Linear Customers, linear.app", "focus returns to the page that was opened")
  assert.equal(await page.getByText("Click a page to inspect it").count(), 0, "the hint is gone after the first open")
  assert.deepEqual(writes, [])
  assert.deepEqual(errors, [], "no errors, and no Content-Security-Policy violation in the page or its inspector")
  await page.close()
})

test("when the sample library can't be read, the hero says so and the next click opens it", async () => {
  const { page } = await home(1440, 900)
  await page.route("**/library.json", (route) => route.fulfill({ status: 500, body: "" }))
  const tile = customers(page)
  await tile.scrollIntoViewIfNeeded()
  await tile.click()
  await page.getByText("Couldn’t open it. Try again").waitFor()
  await page.unroute("**/library.json")
  await tile.click()
  await inspector(page).getByRole("heading", { name: "Linear Customers" }).waitFor()
  await page.close()
})

test("the keyboard opens a page with Enter, and a phone opens it with a tap as a full-screen sheet", async () => {
  {
    const { page } = await home(1280, 720)
    await customers(page).focus()
    await page.keyboard.press("Enter")
    await inspector(page).getByRole("heading", { name: "Linear Customers" }).waitFor()
    await page.close()
  }
  {
    const { page } = await home(390, 844, true)
    await page.getByText("Tap a page to inspect it").waitFor()
    const tile = customers(page)
    await tile.scrollIntoViewIfNeeded()
    const box = (await tile.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    const frame = inspector(page)
    await frame.getByRole("heading", { name: "Linear Customers" }).waitFor()
    const sheet = (await frame.locator("[data-slot='dialog-content']").boundingBox())!
    assert.equal(Math.round(sheet.width), 390, "the inspector fills the phone's width")
    await frame.getByRole("tab", { name: "Tokens" }).click()
    await frame.getByText("Colors", { exact: true }).waitFor()
    await page.close()
  }
})
