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
    await confirm.getByText("Snip captures the whole website again. Each of its 2 pages stays as it is, on its boards, until its new capture is saved, so stopping or a failure keeps them.").waitFor()
    assert.equal(t.count("POST", "/api/references/ref1/recapture"), 0)
    await confirm.getByRole("button", { name: "Re-capture", exact: true }).click()
    await until("the existing site recapture endpoint is called once", () => t.count("POST", "/api/references/ref1/recapture") === 1)
    await surface.waitFor({ state: "hidden" })
  })
}

for (const via of ["All saves", "board"] as const) {
  test(`completed recapture refreshes ${via} after the inspector closes`, async (test) => {
    const boardOfPage = (p: typeof still) => boardOf([{ kind: "page", id: p.id, x: -120, y: -120, w: null, z: 0, groupId: null, page: { ...p, reference: ref } }])
    const t = await app.session({ state: { boards: { board1: boardOfPage(still) } } })
    const { page } = t
    test.after(() => page.context().close())
    let library = oneSite(ref, [still])
    t.on("GET", /^\/api\//, (req) => mockLibrary(library)(req))
    t.on("POST", "/api/references/ref1/recapture", () => {
      library = oneSite({ ...ref, status: "queued", pageCount: 0 }, [])
      t.state.boards.board1 = boardOf([])
      return { json: { ok: true } }
    })
    await t.goto(via === "board" ? "/b/board1" : "/?open=page:still")
    const old = page.getByRole("button", { name: still.title!, exact: true })
    if (via === "board") await old.dblclick()
    const surface = page.getByRole("dialog", { name: still.title! })
    await liveOption(surface).hover()
    await page.getByRole("button", { name: "Re-capture site", exact: true }).click()
    await page.getByRole("dialog", { name: "Re-capture example.com?" }).getByRole("button", { name: "Re-capture", exact: true }).click()
    await surface.waitFor({ state: "hidden" })
    await old.waitFor({ state: "detached" })
    const replacement = savedPage({ ...still, id: "replacement", title: "Re-captured study" })
    library = oneSite({ ...ref, status: "ready", pageCount: 1 }, [replacement])
    t.state.boards.board1 = boardOfPage(replacement)
    await page.getByRole("button", { name: replacement.title!, exact: true }).waitFor({ timeout: 8000 })
  })
}

test("preview radio arrows change playback, not the inspected page", async (test) => {
  const t = await app.session()
  const { page } = t
  test.after(() => page.context().close())
  t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [motion, still])))
  await page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/?site=ref1&open=page:motion")
  const surface = page.getByRole("dialog", { name: motion.title! })
  await fullScreen(surface).click()
  await staticOption(surface).focus()
  await page.keyboard.press("ArrowRight")
  assert.equal(await liveOption(surface).getAttribute("aria-checked"), "true")
  assert.ok(await liveOption(surface).evaluate(el => document.activeElement === el))
  await page.keyboard.press("ArrowLeft")
  assert.equal(await staticOption(surface).getAttribute("aria-checked"), "true")
})

test("reopening a prompt page restores its theme without overwriting the selection", async (test) => {
  const t = await app.session({ hasTouch: true, viewport: { width: 430, height: 800 } })
  const { page } = t
  test.after(() => page.context().close())
  const themed = savedPage({ ...motion, altScheme: {
    scheme: "dark", desktopKey: "dark.png", desktopThumbKey: "dark.png", desktopWidth: 1440, desktopHeight: 400, sectionKeys: ["dark-section.png"],
  } })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [themed, still])))
  await page.addInitScript(`
    localStorage.setItem("snip.viewer.scheme", "light");
    window.snipDesktop = {
      initialState: { "snip:ref1:selection": { pages: ["motion"], animations: [], tokens: false, views: { motion: { viewport: "desktop", scheme: "dark" } } } },
      remember() {},
    };
  `)
  await t.goto("/?site=ref1&open=page:motion")
  const surface = page.getByRole("dialog", { name: motion.title! })
  const dark = surface.getByRole("radio", { name: "Dark", exact: true })
  await dark.waitFor()
  await until("the saved theme is restored once the prompt loads", async () => await dark.getAttribute("aria-checked") === "true")
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("snip:ref1:selection")!).views.motion.scheme), "dark")
  await fullScreen(surface).tap()
  const picker = surface.getByRole("checkbox", { name: "Add section Orbit to the prompt" })
  assert.deepEqual(await picker.evaluate(el => [getComputedStyle(el).opacity, el.getBoundingClientRect().width]), ["1", 44])
  await picker.tap()
  assert.equal(await picker.getAttribute("aria-checked"), "true")
  assert.deepEqual(t.consoleErrors, [])
})

test("the expanded sidebar keeps readable HTML and CSS in a short window", async (test) => {
  const t = await app.session({ viewport: { width: 1100, height: 280 } })
  const { page } = t
  test.after(() => page.context().close())
  const coded = savedPage({ ...still, snapshotKey: "snapshot.html", stylesKey: "styles.json" })
  t.on("GET", /^\/api\//, mockLibrary(oneSite(ref, [coded])))
  await page.route("**/files/snapshot.html", route => route.fulfill({ body: "<h1>Sample</h1>" }))
  await page.route("**/files/styles.json", route => route.fulfill({ json: { cssVariables: { "--sample": "red" } } }))
  await t.goto("/?site=ref1&open=page:still")
  const surface = page.getByRole("dialog", { name: still.title! })
  await fullScreen(surface).click()
  await surface.getByRole("tab", { name: "HTML", exact: true }).click()
  for (const code of ["HTML", "CSS"]) {
    if (code === "CSS") {
      await surface.getByRole("tab", { name: "CSS", exact: true }).click()
      await surface.getByRole("combobox", { name: "CSS section" }).selectOption("variables")
    }
    const pre = surface.getByRole("tabpanel", { name: code }).locator("pre").first()
    await pre.scrollIntoViewIfNeeded()
    assert.ok(await pre.evaluate(el => {
      const box = el.getBoundingClientRect()
      const scroll = el.closest(".overflow-auto")!.getBoundingClientRect()
      return scroll.height >= 64 && box.top < innerHeight && box.bottom > 0
    }), `${code} remains readable after scrolling`)
  }
})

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
