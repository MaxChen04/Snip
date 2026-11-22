import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { boardOf, reference, savedPage, startApp, until, type App } from "./harness.ts"
import { mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => { app = await startApp() })
after(async () => app?.stop())

for (const via of ["All saves", "site scope", "board", "legacy link"] as const) {
  test(`the full-page viewer exposes Static/Live when opened from ${via}`, async (test) => {
    const ref = reference({ pageCount: 2 })
    const motion = savedPage({
      id: "motion", title: "Orbit Studio", mobileKey: "mobile.png", mobileThumbKey: "mobile-thumb.png",
      sections: [{ kind: "hero", label: "Orbit", y: 0, height: 400, key: "hero.png", live: { key: "orbit.webm", height: 400, durationMs: 1000 } }],
    })
    const still = savedPage({ id: "still", title: "Static study", path: "/still" })
    const board = boardOf([{ kind: "page", id: motion.id, x: -120, y: -120, w: null, z: 0, groupId: null, page: { ...motion, reference: ref } }])
    const t = await app.session({ state: { boards: { board1: board } } })
    const { page } = t
    test.after(() => page.context().close())
    t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [motion, still])))
    await page.route("**/files/orbit.webm", (route) => route.fulfill({
      path: fileURLToPath(new URL("./fixtures/orbit.webm", import.meta.url)),
      contentType: "video/webm",
    }))
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: via === "board" || via === "legacy link" ? "dark" : "light" })
    await t.goto(via === "legacy link" ? "/r/ref1?page=motion" : via === "board" ? "/b/board1" : via === "site scope" ? "/?site=ref1" : "/")
    if (via === "board") await page.getByRole("button", { name: motion.title, exact: true }).dblclick()
    else if (via !== "legacy link") await page.getByRole("button", { name: motion.title, exact: true }).click()
    const openViewer = () => page.getByRole("button", { name: "Full page" }).click()
    await openViewer()
    const viewer = page.getByRole("dialog").last()
    const live = viewer.getByRole("button", { name: "Live: play sections that move" })
    const staticMode = viewer.getByRole("button", { name: "Static screenshot" })
    assert.equal(await staticMode.getAttribute("aria-pressed"), "true")
    await live.click()
    const clip = viewer.locator("video")
    await until("the actual video plays", () => clip.evaluate((v) => !v.paused && v.currentTime > 0))
    await staticMode.click()
    await until("Static pauses the same clip", () => clip.evaluate((v) => v.paused))
    assert.equal(await staticMode.getAttribute("aria-pressed"), "true")

    await viewer.getByRole("button", { name: "Mobile", exact: true }).click()
    assert.equal(await live.isVisible(), true, "Mobile shows why the viewer is static")
    assert.equal(await live.isDisabled(), true)
    assert.equal(await viewer.getByText("Live playback is available in Desktop view.", { exact: true }).isVisible(), true)
    await viewer.getByRole("button", { name: "Desktop", exact: true }).click()
    assert.equal(await live.isEnabled(), true)

    if (via === "All saves") {
      await t.goto("/?open=page:still")
      await openViewer()
      await staticMode.waitFor()
      assert.equal(await live.isDisabled(), true)
      assert.equal(await viewer.getByText("No live clips were recorded for this page.", { exact: true }).isVisible(), true)
      assert.equal(await viewer.locator("video").count(), 0)
    }
    assert.deepEqual(t.consoleErrors, [])
  })
}

test("a phone can see why Mobile preview disables Live without hovering", async (test) => {
  const t = await app.session({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const { page } = t
  test.after(() => page.context().close())
  const motion = savedPage({
    title: "Orbit Studio", mobileKey: "mobile.png", mobileThumbKey: "mobile-thumb.png",
    sections: [{ kind: "hero", label: "Orbit", y: 0, height: 400, key: "hero.png", live: { key: "orbit.webm", height: 400, durationMs: 1000 } }],
  })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(reference({ pageCount: 1 }), [motion])))
  await page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/?open=page:page1")
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true)
  await page.getByRole("button", { name: "Full page" }).tap()
  const viewer = page.getByRole("dialog").last()
  await viewer.getByRole("button", { name: "Mobile", exact: true }).tap()
  const live = viewer.getByRole("button", { name: "Live: play sections that move" })
  const reason = viewer.getByText("Live playback is available in Desktop view.", { exact: true })
  assert.equal(await live.isDisabled(), true)
  assert.equal(await reason.isVisible(), true)
  const reasonId = await reason.getAttribute("id")
  assert.ok(reasonId, "the visible Live explanation has an id")
  assert.equal(await live.getAttribute("aria-describedby"), reasonId)
  await viewer.getByRole("button", { name: "Desktop", exact: true }).tap()
  assert.equal(await reason.count(), 0)
  assert.equal(await live.isEnabled(), true)
})
