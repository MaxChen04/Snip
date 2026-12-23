// The public site draws Snip's pixel cursor everywhere a mouse is used: the arrow on the page, the hand on links and
// buttons, the I-beam on text and fields. Touch screens and the app itself keep the system cursor.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Page } from "playwright"
import { startApp, type App } from "./harness.ts"

let app: App
before(async () => {
  app = await startApp()
})
after(async () => {
  await app?.stop()
})

const cursorOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).cursor)

async function siteHome(o: { hasTouch?: boolean } = {}) {
  const t = await app.session({ viewport: { width: 1440, height: 1000 }, hasTouch: o.hasTouch })
  await t.goto("/site/home.html")
  await t.page.getByRole("heading", { level: 1 }).waitFor()
  return t.page
}

test("every part of the public site shows the pixel cursor for its state", async () => {
  const page = await siteHome()
  assert.match(await cursorOf(page, ".snip-site"), /image-set\(url\(".*\/site\/cursor\.png"\) 1(x|dppx), url\(".*\/site\/cursor@2x\.png"\) 2(x|dppx)\) 1 1, default/)
  assert.match(await cursorOf(page, "#top"), /\/site\/cursor\.png/, "plain sections inherit the arrow")
  for (const selector of ["nav a[href]", "a.site-btn", "button[aria-label='Say hi to Snip']", "summary"])
    assert.match(await cursorOf(page, selector), /\/site\/cursor-pointer\.png.* 10 1, pointer/, selector)
  for (const selector of ["h1", "#top p", "input[type='text'], input:not([type])"])
    assert.match(await cursorOf(page, selector), /\/site\/cursor-text\.png.* 5 13, text/, selector)
  assert.match(await cursorOf(page, "summary span"), /cursor-pointer\.png/, "text inside a control keeps the hand")
  await page.close()
})

test("the hero window's hand tool keeps the system grab on the canvas and the pixel hand on its controls", async () => {
  const page = await siteHome()
  await page.getByRole("button", { name: "Hand" }).click()
  assert.equal(await cursorOf(page, "[data-tool='hand']"), "grab")
  assert.match(await cursorOf(page, "button[aria-label='Select']"), /cursor-pointer\.png/)
  await page.close()
})

test("the cursor images load at 1x and 2x, and the SVG source is a 24 × 27 drawing", async () => {
  const page = await siteHome()
  for (const name of ["cursor", "cursor-pointer", "cursor-text"]) {
    for (const [file, scale] of [[`${name}.png`, 1], [`${name}@2x.png`, 2]] as const) {
      const size = await page.evaluate(async (src) => {
        const img = new Image()
        img.src = src
        await img.decode()
        return [img.naturalWidth, img.naturalHeight]
      }, `/site/${file}`)
      assert.deepEqual(size, [(name === "cursor-text" ? 12 : 24) * scale, 27 * scale], file)
    }
    const svg = await page.evaluate(async (src) => (await fetch(src)).text(), `/site/${name}.svg`)
    assert.match(svg, /height="27"/, `${name}.svg`)
  }
  await page.close()
})

test("the small cursor on the dotted U-stroke beside the hero buttons is gone", async () => {
  const page = await siteHome()
  assert.equal(await page.locator(".cut-line").count(), 0)
  assert.equal(await page.locator("img[src*='scissors']").count(), 0)
  await page.close()
})

test("touch screens keep the system cursor", async () => {
  const page = await siteHome({ hasTouch: true })
  assert.equal(await cursorOf(page, ".snip-site"), "auto")
  await page.close()
})

test("the app keeps the system cursor", async () => {
  const t = await app.session()
  await t.goto("/")
  await t.page.locator('[aria-roledescription="canvas"]').waitFor()
  const cursors = await t.page.evaluate(() => [...document.querySelectorAll("body, body *")].map((el) => getComputedStyle(el).cursor).join(" "))
  assert.doesNotMatch(cursors, /\/site\/cursor/)
  await t.page.close()
})
