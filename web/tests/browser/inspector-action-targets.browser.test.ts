// The inspector's actions name what they act on: a section or recording adds its page to a board and says so, the note
// is the website's, and a page's Motion tab opens each recording's own inspector or plays it in the page preview.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Animation } from "../../shared/types.ts"
import { reference, savedPage, startApp, type App } from "./harness.ts"
import { mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const ref = reference({ id: "ref1", pageCount: 1 })
const home = savedPage({
  id: "page1", title: "Home", collectionIds: ["board1"], sections: [
    { kind: "header", label: "Header", y: 0, height: 600, key: "pages/page1/s0.png" },
    { kind: "hero", label: "Hero", y: 600, height: 600, key: "pages/page1/s1.png", live: { key: "hero.webm", height: 600, durationMs: 1000 } },
  ],
})
const recording = (id: string, o: Partial<Animation>): Animation => ({
  id, referenceId: "ref1", pageId: "page1", kind: "scroll", label: null, selector: null, viewport: "desktop", gifKey: `anim/${id}.gif`,
  width: 1280, height: 800, sheetKey: null, meta: null, createdAt: "2026-11-12T12:00:00.000Z", ...o,
})
const keyFrames = (y: number) => ({
  version: 1, frameCount: 2, playbackMs: 1000, timing: "synthetic" as const, frames: [], sheet: null, observedStyles: null,
  keyFrames: { version: 1, summary: "", tags: [], probe: { width: 1280, height: 800, frames: 2, durationMs: 1000, bytes: 1 }, frames: [], sheet: null,
    events: [{ kind: "animates" as const, scrollY: [0, 400] as [number, number], box: [0, y, 1280, 200] as [number, number, number, number], frames: [0, 1] as [number, number], peakFrame: 1, tags: [], motion: [], matchedBy: "box" as const }] },
})
const ANIMATIONS = [
  recording("a1", { label: "Hero scroll", meta: keyFrames(700) }),
  recording("a2", { label: "Get started button", kind: "hover" }),
]

async function site(start: string) {
  const t = await app.session({ state: { references: { ref1: ref } } })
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

for (const via of ["site scope", "All saves"] as const) {
  test(`a Motion preview in a page's inspector opens that recording's inspector, from ${via}`, async () => {
    const t = await site(via === "site scope" ? "/?site=ref1&open=page:page1" : "/?open=page:page1")
    const dialog = t.page.getByRole("dialog", { name: "Home" })
    await dialog.getByRole("tab", { name: "Motion" }).click()
    await dialog.getByRole("link", { name: "Open recording: Hero scroll" }).click()
    const opened = t.page.getByRole("dialog", { name: "Hero scroll" })
    await opened.waitFor()
    assert.equal(new URL(t.page.url()).searchParams.get("open"), "animation:a1")
    await opened.getByRole("tab", { name: "Motion" }).click()
    await opened.getByRole("link", { name: "Open recording: Get started button" }).waitFor()
    assert.equal(await opened.getByRole("link", { name: "Open recording: Hero scroll" }).count(), 0, "the recording in view offers to open itself")
  })
}

test("Play in page turns the page preview Live at the recording's section; a hover recording can't play in the page", async () => {
  const t = await site("/?site=ref1&open=page:page1")
  const dialog = t.page.getByRole("dialog", { name: "Home" })
  await dialog.getByRole("radio", { name: "Static", exact: true }).click()
  await dialog.getByRole("tab", { name: "Motion" }).click()
  const play = dialog.getByRole("button", { name: "Play Hero scroll in page" })
  await play.focus()
  await t.page.keyboard.press("Enter")
  assert.equal(await dialog.getByRole("radio", { name: "Live", exact: true }).getAttribute("aria-checked"), "true")
  assert.match((await dialog.locator('[data-section="1"]').getAttribute("class")) ?? "", /\boutline-note\b/, "the recording's section is picked")
  assert.equal(await dialog.getByRole("button", { name: "Play Get started button in page" }).count(), 0)
})
