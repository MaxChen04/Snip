// The homepage's first view: "Meet Snip", one line naming the agents, one dark button,
// and the sample library window in the Pixel Village panel, all inside the first screen.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { startApp, type App } from "./harness.ts"

let app: App
before(async () => {
  app = await startApp()
})
after(async () => {
  await app?.stop()
})

async function siteHome(width: number, height: number, mobile = false) {
  const t = await app.session({ viewport: { width, height }, hasTouch: mobile })
  await t.goto("/site/home.html")
  await t.page.getByRole("heading", { level: 1 }).waitFor()
  return t.page
}

const lede = "#top h1 + p"

// The public build's links (Install on macOS to the install command, How to install to the guide) are asserted on the
// prerendered HTML by bench-site.mjs --assert-static; this app serves the self-hosted variant, whose primary signs in.
test("the hero's primary is the first view's one dark button; the nav button is paper and How to install opens the guide", async () => {
  const page = await siteHome(1440, 900)
  const firstView = await page.locator(".site-btn.is-primary").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().top < innerHeight).map((el) => el.closest("header") ? "nav" : "hero"))
  assert.deepEqual(firstView, ["hero"])
  assert.equal(await page.locator("#top .site-btn.is-primary").innerText(), "Sign in", "self-hosted, the hero's primary signs in")
  assert.match((await page.locator("header .site-btn", { hasText: /GitHub|Sign in/ }).getAttribute("class")) ?? "", /is-paper/)
  assert.match((await page.getByRole("link", { name: "How to install" }).getAttribute("class")) ?? "", /is-paper/)
  await page.close()
})

test("the line under Meet Snip names Claude Code, Codex and Cursor as chips, on one line at 1440 and 1280", async () => {
  for (const [w, h] of [[1440, 900], [1280, 720]]) {
    const page = await siteHome(w, h)
    assert.equal((await page.locator(lede).innerText()).replace(/\s+/g, " ").trim(), "Your local design gallery for Claude Code, Codex and Cursor. 100% free.")
    assert.equal(await page.locator(`${lede} img[src$='claude.svg'], ${lede} img[src$='codex.svg'], ${lede} svg[viewBox='0 0 24 24']`).count(), 3)
    const lines = await page.locator(lede).evaluate((p) => Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)))
    assert.equal(lines, 1, `${w}: one line`)
    await page.close()
  }
})

test("on a phone the line wraps between words, and a chip keeps its comma or full stop", async () => {
  for (const width of [320, 390]) {
    const page = await siteHome(width, 844, true)
    const lines = await page.locator(lede).evaluate((p) => Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)))
    assert.ok(lines >= 2, `${width}: wraps`)
    const split = await page.locator(`${lede} > span`).evaluateAll((spans) => spans.filter((s) => new Set([...s.getClientRects()].map((r) => Math.round(r.bottom))).size > 1).length)
    assert.equal(split, 0, `${width}: no chip breaks away from its punctuation`)
    await page.close()
  }
})

test("the sample library window starts inside the first view at 1440 × 900 and 1280 × 720", async () => {
  for (const [w, h] of [[1440, 900], [1280, 720]]) {
    const page = await siteHome(w, h)
    const top = await page.locator("#top [data-tool]").first().evaluate((el) => el.getBoundingClientRect().top)
    assert.ok(top < h - 250, `${w}: the canvas starts at ${Math.round(top)}`)
    await page.close()
  }
})

test("the Works with row is one typeface: the label is set like the sentence beside the chips", async () => {
  const page = await siteHome(1440, 900)
  const row = page.locator("section[aria-label='Works with']")
  const style = (text: string) => row.getByText(text, { exact: true }).evaluate((el) => { const s = getComputedStyle(el); return [s.fontFamily, s.fontSize, s.fontWeight, s.textTransform, s.letterSpacing, s.color].join(" | ") })
  assert.equal(await style("Works with"), await style("or any MCP client"))
  await page.close()
})
