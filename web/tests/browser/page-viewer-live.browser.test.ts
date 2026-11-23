import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import type { Locator } from "playwright"
import { boardOf, reference, savedPage, startApp, until, type App } from "./harness.ts"
import { mockLibrary, oneSite } from "./site-library.ts"

let app: App
before(async () => { app = await startApp() })
after(async () => app?.stop())

const motion = savedPage({
  id: "motion", title: "Orbit Studio", mobileKey: "mobile.png", mobileThumbKey: "mobile-thumb.png",
  sections: [{ kind: "hero", label: "Orbit", y: 0, height: 400, key: "hero.png", live: { key: "orbit.webm", height: 400, durationMs: 1000 } }],
})
const still = savedPage({ ...motion, id: "still", title: "Static study", path: "/still", sections: motion.sections.map(({ live, ...s }) => s) })
const ref = reference({ pageCount: 2 })
const liveOption = (surface: Locator) => surface.getByRole("radio", { name: "Live", exact: true })
const staticOption = (surface: Locator) => surface.getByRole("radio", { name: "Static", exact: true })
const fullScreen = (surface: Locator) => surface.getByRole("button", { name: "Full screen", exact: true })
const exitFullScreen = (surface: Locator) => surface.getByRole("button", { name: "Exit full screen" })

for (const via of ["All saves", "site scope", "board", "legacy link"] as const) {
  test(`Static/Live plays and pauses the same clip in both sizes, from ${via}`, async (test) => {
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

    const surface = page.getByRole("dialog", { name: motion.title! })
    const live = liveOption(surface)
    const staticMode = staticOption(surface)
    await staticMode.waitFor()
    assert.equal(await staticMode.getAttribute("aria-checked"), "true")
    await live.click()
    const clip = surface.locator("video")
    await until("the actual video plays", () => clip.evaluate((v) => !v.paused && v.currentTime > 0))
    const original = await clip.elementHandle()

    await fullScreen(surface).click()
    await exitFullScreen(surface).waitFor()
    assert.equal(await live.getAttribute("aria-checked"), "true")
    assert.equal(await clip.evaluate((v, first) => v === first, original), true, "expanding keeps the playing clip mounted")
    await staticMode.click()
    await until("Static pauses the same clip", () => clip.evaluate((v) => v.paused))
    assert.equal(await staticMode.getAttribute("aria-checked"), "true")

    await surface.getByRole("radio", { name: "Mobile" }).click()
    assert.equal(await live.isDisabled(), true)
    await live.hover()
    const reason = page.getByText("Live plays in Desktop view", { exact: true })
    await reason.waitFor()
    assert.equal(await page.getByRole("button", { name: "Re-capture site" }).count(), 0)
    await exitFullScreen(surface).hover()
    await reason.waitFor({ state: "hidden" })
    await exitFullScreen(surface).click()
    assert.equal(await surface.getByRole("radio", { name: "Mobile" }).getAttribute("aria-checked"), "true")
    await surface.getByRole("radio", { name: "Desktop" }).click()
    assert.equal(await live.isEnabled(), true)
    assert.deepEqual(t.consoleErrors, [])
  })
}

for (const expanded of [false, true]) {
  test(`missing Live keeps its place and offers the existing recapture path in the ${expanded ? "viewer" : "popup"}`, async (test) => {
    const t = await app.session()
    const { page } = t
    test.after(() => page.context().close())
    t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [motion, still])))
    await page.emulateMedia({ reducedMotion: "reduce" })
    const surface = page.getByRole("dialog", { name: /^(Orbit Studio|Static study)$/ })
    const show = async (id: string) => {
      await t.goto("/?site=ref1&open=page:" + id)
      if (expanded) await fullScreen(surface).click()
      await liveOption(surface).waitFor()
    }
    await show("motion")
    const withClip = await liveOption(surface).boundingBox()
    await show("still")
    const live = liveOption(surface)
    assert.equal(await live.isDisabled(), true)
    assert.deepEqual(await live.boundingBox(), withClip)
    assert.equal(await surface.locator("video").count(), 0)

    await staticOption(surface).focus()
    await page.keyboard.press("Tab")
    const reason = page.getByText("No live site available", { exact: true })
    await reason.waitFor()
    assert.equal(await live.getAttribute("aria-description"), "No live site available")
    await page.keyboard.press("Tab")
    const action = page.getByRole("button", { name: "Re-capture site", exact: true })
    assert.ok(await action.evaluate(el => el === document.activeElement))
    await page.keyboard.press("Enter")
    const confirm = page.getByRole("dialog", { name: "Re-capture example.com?" })
    await confirm.getByText("Its 2 captured pages will be replaced.").waitFor()
    assert.equal(t.count("POST", "/api/references/ref1/recapture"), 0)
    await confirm.getByRole("button", { name: "Re-capture", exact: true }).click()
    await until("the existing site recapture endpoint is called once", () => t.count("POST", "/api/references/ref1/recapture") === 1)
    await surface.waitFor({ state: "hidden" })
  })
}

test("a touch tap explains unavailable Live without selecting it", async (test) => {
  const t = await app.session({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const { page } = t
  test.after(() => page.context().close())
  t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [motion, still])))
  await page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/?open=page:motion")
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true)
  const surface = page.getByRole("dialog", { name: "Orbit Studio" })
  await fullScreen(surface).tap()
  await surface.getByRole("radio", { name: "Mobile" }).tap()
  const live = liveOption(surface)
  assert.equal(await live.isDisabled(), true)
  await live.tap({ force: true })
  await page.getByText("Live plays in Desktop view", { exact: true }).waitFor()
  assert.equal(await live.getAttribute("aria-checked"), "false")
  await surface.getByRole("radio", { name: "Desktop" }).tap()
  assert.equal(await live.isEnabled(), true)
  assert.equal(await page.getByText("Live plays in Desktop view", { exact: true }).count(), 0)
})

for (const inset of [0, 64]) {
  test(`the corner controls stay together with ${inset ? "Mac chrome" : "no browser inset"}`, async (test) => {
    const t = await app.session({ viewport: { width: 1100, height: 700 } })
    const { page } = t
    test.after(() => page.context().close())
    t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [motion, still])))
    await page.emulateMedia({ reducedMotion: "reduce" })
    await t.goto("/?open=page:still")
    if (inset) await page.addStyleTag({ content: ":root { --chrome-top: 64px }" })
    const surface = page.getByRole("dialog", { name: "Static study" })
    const check = async (expanded: boolean) => {
      const expand = expanded ? exitFullScreen(surface) : fullScreen(surface)
      await expand.waitFor()
      const close = await surface.getByRole("button", { name: "Close", exact: true }).boundingBox()
      const corner = await expand.boundingBox()
      const frame = await surface.boundingBox()
      assert.ok(close && corner && frame)
      assert.equal(close.y, corner.y)
      assert.ok(close.x - (corner.x + corner.width) > 0 && close.x - (corner.x + corner.width) <= 12)
      assert.ok(frame.x + frame.width - close.x - close.width <= 24)
      assert.ok(close.y - frame.y <= 24)
      if (expanded) assert.equal(frame.y, inset, "full screen starts at the safe edge and has no browser-only band")
      if (inset) {
        const above = await surface.evaluate((el, safe) =>
          [...el.querySelectorAll<HTMLElement>("button, a[href], [tabindex], textarea")].filter((node) =>
            node.checkVisibility() && node.getBoundingClientRect().height && node.getBoundingClientRect().top < safe,
          ).map(node => node.textContent || node.getAttribute("aria-label")),
        inset)
        assert.deepEqual(above, [], "no control crosses into the traffic light band")
      }
    }
    await check(false)
    await fullScreen(surface).click()
    await check(true)
    await liveOption(surface).hover()
    const reason = page.getByText("No live site available", { exact: true })
    await reason.waitFor()
    assert.ok((await reason.boundingBox())!.y >= inset)
    await exitFullScreen(surface).hover()
    await reason.waitFor({ state: "hidden" })
    await exitFullScreen(surface).click()
    await check(false)
  })
}
