// The inspector's actions name what they act on: a section or recording adds its page to a board and says so, the note
// is the website's, and a page's Motion tab opens each recording's own inspector or plays it in the page preview.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Animation, KeyFrameEvent } from "../../shared/types.ts"
import { reference, savedPage, startApp, until, type App } from "./harness.ts"
import { mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const ref = reference({ id: "ref1", pageCount: 1 })
// Header is still; Hero has its own clip; Pricing and Footer share one clip that starts at Pricing.
const home = savedPage({
  id: "page1", title: "Home", collectionIds: ["board1"], mobileKey: "pages/page1/mobile.png", mobileThumbKey: "pages/page1/mobile-thumb.png", sections: [
    { kind: "header", label: "Header", y: 0, height: 600, key: "pages/page1/s0.png" },
    { kind: "hero", label: "Hero", y: 600, height: 600, key: "pages/page1/s1.png", live: { key: "hero.webm", height: 600, durationMs: 1000 } },
    { kind: "section", label: "Pricing", y: 1200, height: 600, key: "pages/page1/s2.png", live: { key: "pricing.webm", height: 1200, durationMs: 1000 } },
    { kind: "footer", label: "Footer", y: 1800, height: 600, key: "pages/page1/s3.png", live: { key: "pricing.webm", y: 1200, height: 1200, durationMs: 1000 } },
  ],
})
const recording = (id: string, o: Partial<Animation>): Animation => ({
  id, referenceId: "ref1", pageId: "page1", kind: "scroll", label: null, selector: null, viewport: "desktop", gifKey: `anim/${id}.gif`,
  width: 1280, height: 800, sheetKey: null, meta: null, createdAt: "2026-11-12T12:00:00.000Z", ...o,
})
/** A recording whose first moving region is a 200px-tall box at `y`: page Y, or screen Y for a pinned one. */
const moving = (y: number, kind: KeyFrameEvent["kind"] = "animates", scrollY: [number, number] = [0, 400]): Animation["meta"] => ({
  version: 1, frameCount: 2, playbackMs: 1000, timing: "synthetic", frames: [], sheet: null, observedStyles: null,
  keyFrames: { version: 1, summary: "", tags: [], probe: { width: 1280, height: 800, frames: 2, durationMs: 1000, bytes: 1 }, frames: [], sheet: null,
    events: [{ kind, scrollY, box: [0, y, 1280, 200], frames: [0, 1], peakFrame: 1, tags: [], motion: [], matchedBy: "box" }] },
})
const ANIMATIONS = [
  recording("a1", { label: "Hero scroll", meta: moving(700) }),
  recording("a2", { label: "Get started button", kind: "hover" }),
  recording("a3", { label: "Pricing scroll", meta: moving(1300) }),
  recording("a4", { label: "Pinned pricing", meta: moving(100, "pinned", [1200, 1600]) }),
  recording("a5", { label: "Header scroll", meta: moving(100) }),
  recording("a6", { label: "Unread scroll", meta: null }),
  recording("a7", { label: "Footer scroll", meta: moving(1900) }),
]

async function site(start: string) {
  const t = await app.session({ state: { references: { ref1: ref } } })
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [home], ANIMATIONS)))
  await t.goto(start)
  return t
}

test("a section's board button adds its page and says so; a page's says Add to board", async () => {
  const t = await site("/?site=ref1&open=section:page1:1")
  const dialog = t.page.getByRole("dialog", { name: "Hero" })
  await dialog.getByRole("button", { name: "Add page to board" }).waitFor()
  assert.equal(await dialog.getByRole("button", { name: "Add to board", exact: true }).count(), 0)
  await dialog.getByText("Page is on", { exact: true }).waitFor()
  await dialog.getByRole("link", { name: "Moodboard" }).waitFor()
  await dialog.getByRole("button", { name: "Add page to board" }).click()
  await t.page.getByRole("checkbox", { name: /Moodboard/ }).click()
  await until("the board toggle", () => t.count("POST", /^\/api\/collections\/board1\/pages$/) === 1)
  assert.equal(t.count("POST", /^\/api\/collections\/board1\/(items|references|sections)/), 0, "the toggle went somewhere other than the page")

  await t.goto("/?site=ref1&open=page:page1")
  const page = t.page.getByRole("dialog", { name: "Home" })
  await page.getByRole("button", { name: "Add to board", exact: true }).waitFor()
  assert.equal(await page.getByRole("button", { name: "Add page to board" }).count(), 0)
  await page.getByRole("link", { name: "Moodboard" }).waitFor()
  assert.equal(await page.getByText("Page is on", { exact: true }).count(), 0)
})

test("the note is labelled as the website's from a page and from the website", async () => {
  const t = await site("/?site=ref1&open=page:page1")
  await t.page.getByRole("dialog", { name: "Home" }).getByRole("textbox", { name: "Website note" }).waitFor()
  await t.goto("/?filter=websites&open=website:ref1")
  await t.page.getByRole("dialog").getByRole("textbox", { name: "Website note" }).waitFor()
})

test("inside a site, a Motion preview opens that recording in place, and closing it goes back to the page", async () => {
  const t = await site("/?site=ref1&open=page:page1")
  const dialog = t.page.getByRole("dialog", { name: "Home" })
  await dialog.getByRole("tab", { name: "Motion" }).click()
  await dialog.getByRole("link", { name: "Open recording: Hero scroll" }).click()
  const opened = t.page.getByRole("dialog", { name: "Hero scroll" })
  await opened.waitFor()
  const url = new URL(t.page.url())
  assert.equal(url.searchParams.get("open"), "animation:a1")
  assert.equal(url.searchParams.get("site"), "ref1")
  await opened.getByRole("tab", { name: "Motion" }).click()
  await opened.getByRole("link", { name: "Open recording: Get started button" }).waitFor()
  assert.equal(await opened.getByRole("link", { name: "Open recording: Hero scroll" }).count(), 0, "the recording in view offers to open itself")
  assert.equal(await t.page.evaluate(() => (history.state as { opened?: boolean } | null)?.opened), true, "the recording opened in place, so closing it goes back")
  await opened.getByRole("button", { name: "Close" }).click()
  await t.page.getByRole("dialog", { name: "Home" }).waitFor()
  assert.equal(new URL(t.page.url()).searchParams.get("open"), "page:page1")
})

test("from All saves, a Motion preview enters the site with that recording open", async () => {
  const t = await site("/?open=page:page1")
  const dialog = t.page.getByRole("dialog", { name: "Home" })
  await dialog.getByRole("tab", { name: "Motion" }).click()
  await dialog.getByRole("link", { name: "Open recording: Hero scroll" }).click()
  await t.page.getByRole("dialog", { name: "Hero scroll" }).waitFor()
  const url = new URL(t.page.url())
  assert.equal(url.searchParams.get("open"), "animation:a1")
  assert.equal(url.searchParams.get("site"), "ref1")
})

test("Play in page turns Live on at the section the recording moves in, without saving Live as the preference", async () => {
  const t = await site("/?site=ref1&open=page:page1")
  const dialog = t.page.getByRole("dialog", { name: "Home" })
  const live = dialog.getByRole("radio", { name: "Live", exact: true })
  await dialog.getByRole("radio", { name: "Static", exact: true }).waitFor()
  assert.equal(await live.getAttribute("aria-checked"), "false")
  await dialog.getByRole("tab", { name: "Motion" }).click()
  const picked = async () => {
    const classes = await dialog.locator("[data-section]").evaluateAll((els) => els.map((e) => e.className))
    return classes.flatMap((c, i) => (/\boutline-note\b/.test(c) && !/outline-note\//.test(c) ? [i] : []))
  }
  for (const [label, section] of [["Hero scroll", 1], ["Pricing scroll", 2], ["Pinned pricing", 2], ["Footer scroll", 3]] as const) {
    const play = dialog.getByRole("button", { name: `Play ${label} in page` })
    await play.focus()
    await t.page.keyboard.press("Enter")
    await until(`${label} picks section ${section}`, async () => JSON.stringify(await picked()) === JSON.stringify([section]))
    assert.equal(await live.getAttribute("aria-checked"), "true")
  }
  for (const label of ["Get started button", "Header scroll", "Unread scroll"]) {
    assert.equal(await dialog.getByRole("button", { name: `Play ${label} in page` }).count(), 0, `${label} can't play in the page`)
  }
  assert.equal(await t.page.evaluate(() => localStorage.getItem("snip.viewer.live")), null, "Play in page saved Live as the preference")
})

test("Play in page is offered in Mobile view and switches the preview to Desktop", async () => {
  const t = await site("/?site=ref1&open=page:page1")
  const dialog = t.page.getByRole("dialog", { name: "Home" })
  await dialog.getByRole("radio", { name: "Mobile" }).click()
  await dialog.getByRole("tab", { name: "Motion" }).click()
  await dialog.getByRole("button", { name: "Play Hero scroll in page" }).click()
  await until("Desktop view", async () => (await dialog.getByRole("radio", { name: "Desktop" }).getAttribute("aria-checked")) === "true")
  await until("Live", async () => (await dialog.getByRole("radio", { name: "Live", exact: true }).getAttribute("aria-checked")) === "true")
})
