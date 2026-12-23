// The message drawer and the capture preview behind it: bottom right of the window on every page, whatever the gallery does.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Locator, Page } from "playwright"
import { STOPPED_EMPTY } from "../../shared/capture-errors.ts"
import type { Reference } from "../../shared/types.ts"
import { boardOf, reference, savedPage, sleep, startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const at = (sec: number) => `2026-01-01T00:00:${String(sec).padStart(2, "0")}.000Z`
const running = (o: Partial<Reference> = {}) =>
  reference({ id: "ref1", domain: "studio.example", url: "https://studio.example/", status: "capturing", mode: "crawl", maxPages: 10, progress: "Capturing 2/10: /work", claimedAt: at(1), ...o })
const pageOf = (id: string, path: string, ref = "ref1", o = {}) => savedPage({ id, referenceId: ref, path, title: path, desktopThumbKey: `thumbs/${id}.png`, createdAt: at(5), ...o })
const saves = Array.from({ length: 40 }, (_, i) => ({
  ...savedPage({ id: `p${i}`, referenceId: "saved", title: `Page ${i}`, path: `/p${i}`, createdAt: new Date(Date.UTC(2025, 0, 1) - i * 60_000).toISOString() }),
  reference: { id: "saved", title: "Saved", domain: "saved.example", favicon: null },
}))

type Pages = Record<string, ReturnType<typeof savedPage>[]>
async function open(refs: Reference[], opts: { pages?: Pages; path?: string; clock?: boolean; touch?: boolean; viewport?: { width: number; height: number } } = {}) {
  const pages = opts.pages ?? {}
  const t = await app.session({ state: { references: Object.fromEntries(refs.map((r) => [r.id, r])), boards: { board1: boardOf() } }, clock: opts.clock, hasTouch: opts.touch, viewport: opts.viewport })
  t.on("GET", "/api/references", (req) => ({ json: { items: Object.values(t.state.references).filter((r) => r.status === req.query.get("status")), nextCursor: null } }))
  t.on("GET", /^\/api\/references\/[^/]+$/, (req) => {
    const r = t.state.references[req.path.split("/").at(-1)!]
    return r && { json: { reference: r, pages: pages[r.id] ?? [], animations: [] } }
  })
  const landed = () => Object.entries(pages).flatMap(([id, ps]) => ps.map((p) => ({ ...p, reference: { id, title: null, domain: t.state.references[id]!.domain, favicon: null } })))
  t.on("GET", "/api/pages", () => ({ json: { items: [...landed(), ...saves], nextCursor: null } }))
  t.on("GET", "/api/counts", () => ({ json: { websites: 2, pages: saves.length + landed().length, sections: 0, animations: 0, images: 0 } }))
  await t.goto(opts.path ?? "/")
  return { ...t, pages }
}
const drawer = (page: Page) => page.locator("[data-message-drawer]")
const status = (page: Page) => page.locator("[data-capture-status]")
const preview = (page: Page) => page.locator("[data-capture-preview]")
const messages = (page: Page) => page.locator("[data-message]")
/** Once its entrance has played. */
const boxOf = async (l: Locator) => {
  await l.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))))
  return (await l.boundingBox())!
}
const grid = (page: Page) => page.evaluate(() => { localStorage.setItem("rs.view", "grid"); window.dispatchEvent(new Event("rs:view")) })

test("the preview and its drawer hold the bottom right through a zoom, a pan, a scroll and a switch to Grid, clear of the controls", async () => {
  const { page, consoleErrors } = await open([running()], { pages: { ref1: [pageOf("one", "/")] } })
  await preview(page).waitFor()
  await status(page).getByText("Crawling studio.example").waitFor()
  const where = async () => ({ drawer: await boxOf(drawer(page)), preview: await boxOf(preview(page)) })
  const start = await where()
  const right = (b: { x: number; width: number }) => page.viewportSize()!.width - b.x - b.width
  assert.ok(right(start.drawer) < 40 && right(start.preview) < 40, "at the right")
  assert.ok(start.preview.x > page.viewportSize()!.width / 2, "and not past the middle")
  assert.ok(start.preview.y > 400, "at the bottom")
  // The drawer lies over the preview's lower edge.
  assert.ok(start.preview.y < start.drawer.y && start.preview.y + start.preview.height > start.drawer.y, "they overlap")
  const front = await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest("[data-message-drawer]"), [start.drawer.x + 60, start.preview.y + start.preview.height - 3])
  assert.equal(front, true, "the drawer is in front")
  const controls = await page.locator("[data-bottom-bar] > :last-child").boundingBox()
  assert.ok(start.drawer.y + start.drawer.height < controls!.y, "above the bottom controls")

  const canvas = page.locator('[aria-roledescription="canvas"]')
  await canvas.focus()
  for (let i = 0; i < 6; i++) await page.keyboard.press("-")
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight")
  await sleep(500)
  assert.deepEqual(await where(), start, "zooming out and panning leave them where they were")
  await status(page).getByText("Crawling studio.example").waitFor()

  await grid(page)
  const last = page.getByRole("button", { name: "Page 39", exact: true })
  await last.scrollIntoViewIfNeeded()
  assert.deepEqual(await where(), start, "so do Grid and a scroll")
  assert.equal(await page.locator("[data-capture-status]").count(), 1)
  // At the end of the Grid its last row scrolls clear of the preview.
  await last.evaluate((el) => { let p = el.parentElement!; while (p.scrollHeight <= p.clientHeight + 4) p = p.parentElement!; p.scrollTop = p.scrollHeight })
  await sleep(200)
  const end = (await last.boundingBox())!
  assert.ok(end.y + end.height <= start.preview.y, "the last save is not under the preview")
  assert.deepEqual(consoleErrors, [])
})

test("the preview shows the pages the capture really saved, as they land, and the page being captured", async () => {
  const t = await open([running({ progress: "Capturing 1/10: /" })], { clock: true })
  const { page } = t
  await preview(page).getByText("studio.example", { exact: true }).first().waitFor()
  assert.equal(await preview(page).locator("img").count(), 0, "nothing is shown before a page is saved")
  t.pages.ref1 = [pageOf("one", "/")]
  t.state.references.ref1 = running({ pageCount: 1 })
  await page.clock.fastForward(5000)
  await until("the saved page's own picture", async () => ((await preview(page).locator("img").first().getAttribute("src")) ?? "").includes("thumbs/one.png"))
  await preview(page).getByText("/work").waitFor()
  // The page is in the gallery too, not only in the preview.
  await page.locator('[data-gallery-tile="page:one"]').waitFor()
})

test("a website captured again does not pass its earlier pages off as new", async () => {
  // claimedAt moves with every page the agent starts, so the run's own page is older than it.
  const { page } = await open([running({ captureRun: 2, claimedAt: at(30), pageCount: 1, keptPages: 1 })], { pages: { ref1: [pageOf("old", "/", "ref1", { createdAt: at(5), savedRun: 1 }), pageOf("again", "/about", "ref1", { createdAt: at(20), savedRun: 2 })] } })
  await preview(page).getByText("/about").waitFor()
  const shown = await preview(page).locator("img").evaluateAll((els) => els.map((el) => el.getAttribute("src")))
  assert.equal(shown.length, 1, shown.join())
  assert.match(shown[0]!, /again/)
})

test("one website is named once above its frames, which stand on nothing of their own", async () => {
  const { page } = await open([running()], { pages: { ref1: [pageOf("one", "/"), pageOf("two", "/pricing")] } })
  await preview(page).locator("img").nth(1).waitFor()
  await boxOf(preview(page))
  assert.equal(await preview(page).getByText("studio.example", { exact: true }).count(), 1)
  for (const path of ["/", "/pricing", "/work"]) assert.equal(await preview(page).getByText(path, { exact: true }).count(), 1, path)
  const bare = await preview(page).evaluate((el) => [el, el.lastElementChild!].map((x) => { const s = getComputedStyle(x); return [s.backgroundColor, s.boxShadow, s.borderTopWidth, s.paddingTop, s.pointerEvents] }))
  for (const b of bare) assert.deepEqual(b, ["rgba(0, 0, 0, 0)", "none", "0px", "0px", "none"], "no shared card, and the gallery between the frames can be used")
  // The drawer lies over the frames' lower edge, but not over the paths.
  await until("the drawer overlaps the frames, and their paths are clear of it", () => page.evaluate(() => {
    const [d, frame, path] = ["[data-message-drawer]", "[data-capture-preview] img", "[data-capture-preview] img + span"].map((s) => document.querySelector(s)!.getBoundingClientRect())
    return frame!.top < d!.top && frame!.bottom > d!.top && path!.bottom <= d!.top
  }))
})

test("several captures at once are previewed by website", async () => {
  const other = running({ id: "ref2", domain: "atlas.example", mode: "single", maxPages: 1, progress: "Capturing 1/1: /", claimedAt: at(2) })
  const { page } = await open([running(), other], { pages: { ref1: [pageOf("one", "/")] } })
  await preview(page).getByText("studio.example").waitFor()
  await preview(page).getByText("atlas.example").waitFor()
  assert.equal(await preview(page).evaluate((el) => el.lastElementChild!.childElementCount), 2, "a frame each")
  await status(page).getByText("+1 more").waitFor()
})

test("Hide folds only the preview, keeps the keyboard's place and the choice, and never touches the capture", async () => {
  const t = await open([running()], { pages: { ref1: [pageOf("one", "/")] } })
  const { page } = t
  await page.getByRole("button", { name: "Hide preview" }).focus()
  await page.keyboard.press("Enter")
  const show = page.getByRole("button", { name: "Show preview" })
  await show.waitFor()
  assert.equal(await show.evaluate((el) => el === document.activeElement), true, "focus stays on the button that brings it back")
  assert.equal(await preview(page).locator("img").count(), 0)
  await status(page).getByRole("button", { name: "Cancel", exact: true }).click({ trial: true })
  await until("the button stands clear of the drawer", () => page.evaluate(() => document.querySelector("[data-capture-preview] button")!.getBoundingClientRect().bottom <= document.querySelector("[data-message-drawer]")!.getBoundingClientRect().top))
  await grid(page)
  await page.getByRole("button", { name: "Page 0", exact: true }).waitFor()
  await show.waitFor()
  await page.reload()
  await status(page).waitFor()
  await show.click()
  await preview(page).locator("img").first().waitFor()
  assert.equal(t.requests.filter((r) => r.method !== "GET" && r.path.startsWith("/api/references")).length, 0, "the capture was left alone")
})

test("once the capture is done the preview goes by itself; a receipt that is still needed stays", async () => {
  const done = running({ status: "failed", error: "Timeout 30000ms exceeded", progress: null })
  const t = await open([running()], { pages: { ref1: [pageOf("one", "/")] }, clock: true })
  const { page } = t
  await preview(page).waitFor()
  t.state.references.ref1 = done
  await page.clock.fastForward(5000)
  await status(page).getByRole("button", { name: "Retry" }).waitFor()
  await page.clock.fastForward(7000)
  await preview(page).waitFor({ state: "detached" })
  t.on("POST", "/api/references/ref1/recapture", () => {
    t.state.references.ref1 = running({ captureRun: 2, claimedAt: at(50) })
    return { json: { ok: true } }
  })
  await status(page).getByRole("button", { name: "Retry" }).click()
  await status(page).getByText("Crawling studio.example").waitFor()
  await preview(page).waitFor()
})

test("messages join the drawer above the running status, each until read or dismissed", async () => {
  const refs = [running({ claimedAt: at(9) }), ...[2, 3, 4, 5, 6].map((n) => running({ id: `ref${n}`, domain: `site${n}.example`, mode: "single", claimedAt: at(n) }))]
  const t = await open(refs, { clock: true })
  const { page } = t
  await status(page).getByText("+5 more").waitFor()
  for (const n of [2, 3, 4, 5, 6]) t.state.references[`ref${n}`] = { ...refs[n - 1]!, status: "failed", error: "Timeout 30000ms exceeded", progress: null }
  await page.clock.fastForward(4200)
  await until("all five failures are said", async () => (await messages(page).count()) === 5)
  assert.equal(await page.locator("[data-sonner-toaster]").count(), 0, "there is no second place for messages")
  for (const n of [2, 3, 4, 5, 6]) await messages(page).filter({ hasText: `site${n}.example` }).getByRole("button", { name: "Open" }).waitFor()
  await status(page).getByText("Crawling studio.example").waitFor()
  // Two reads, so not while the drawer still slides in.
  await boxOf(drawer(page))
  const [list, below] = [await drawer(page).locator("ol").boundingBox(), await status(page).boundingBox()]
  assert.ok(list!.y + list!.height <= below!.y, "the status is under them, not covered")
  // Pointing at them holds them; dismissing one leaves the rest.
  await messages(page).filter({ hasText: "site3.example" }).getByRole("button", { name: "Dismiss message" }).click()
  await until("one gone", async () => (await messages(page).count()) === 4)
  await page.clock.fastForward(20_000)
  assert.equal(await messages(page).count(), 4, "held while pointed at")
  await page.mouse.move(900, 300)
  await page.clock.fastForward(1100)
  assert.equal(await messages(page).count(), 4, "and they have their time again after")
  await page.clock.fastForward(9000)
  await until("the rest go", async () => (await messages(page).count()) === 0)
  await status(page).getByText("Crawling studio.example").waitFor()
})

test("a message lifts the preview, so what is being captured and Hide stay in sight", async () => {
  const refs = [running({ claimedAt: at(9) }), running({ id: "ref2", domain: "atelier.example", mode: "single", claimedAt: at(2) })]
  const t = await open(refs, { pages: { ref1: [pageOf("one", "/")] }, clock: true })
  const { page } = t
  await preview(page).waitFor()
  t.state.references.ref2 = { ...refs[1]!, status: "failed", error: "Timeout 30000ms exceeded", progress: null }
  await page.clock.fastForward(4200)
  await messages(page).getByText("Couldn't capture atelier.example").waitFor()
  await until("the preview stands on the drawer", async () => {
    const [p, d] = [(await preview(page).boundingBox())!, (await drawer(page).boundingBox())!]
    const img = (await preview(page).locator("img").boundingBox())!
    const seen = d.y - img.y
    return p.y + p.height > d.y && seen > img.height * 0.8
  })
  await page.getByRole("button", { name: "Hide preview" }).click({ trial: true })
})

test("the keyboard reaches the messages, none of their buttons first, and goes back where it was once they are dismissed", async () => {
  const refs = [running({ claimedAt: at(9) }), ...[2, 3].map((n) => running({ id: `ref${n}`, domain: `site${n}.example`, mode: "single", claimedAt: at(n) }))]
  const t = await open(refs, { clock: true })
  const { page } = t
  await status(page).getByText("+2 more").waitFor()
  for (const n of [2, 3]) t.state.references[`ref${n}`] = { ...refs[n - 1]!, status: "failed", error: "Timeout 30000ms exceeded", progress: null }
  await page.clock.fastForward(4200)
  await until("two messages", async () => (await messages(page).count()) === 2)
  const canvas = page.locator('[aria-roledescription="canvas"]')
  await canvas.focus()
  await page.keyboard.press("Alt+t")
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Messages")
  const dismissFirst = async () => {
    for (let i = 0; i < 5 && (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) !== "Dismiss message"; i++) await page.keyboard.press("Tab")
    await page.keyboard.press("Enter")
  }
  await dismissFirst()
  await until("one left", async () => (await messages(page).count()) === 1)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Messages", "the one left has the keyboard")
  await dismissFirst()
  await until("dismissed", async () => (await messages(page).count()) === 0)
  await until("back on the canvas", () => canvas.evaluate((el) => el === document.activeElement))
})

test("a capture stopped before it saved a page can be deleted from the drawer", async () => {
  const t = await open([running({ mode: "single" })], { clock: true })
  const { page } = t
  await status(page).getByText("Capturing studio.example").waitFor()
  t.state.references.ref1 = running({ mode: "single", status: "failed", error: STOPPED_EMPTY, progress: null })
  t.on("DELETE", "/api/references/ref1", () => ({ json: { ok: true } }))
  await page.clock.fastForward(5000)
  await status(page).getByRole("button", { name: "Delete" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click()
  await status(page).waitFor({ state: "detached" })
  assert.equal(t.requests.filter((r) => r.method === "DELETE").length, 1)
})

test("the question before a delete stays about the website it was asked for, and deleting from a board stays on the board", async () => {
  const refs = [running({ mode: "single", claimedAt: at(9), createdAt: at(8) }), running({ id: "ref2", domain: "atelier.example", mode: "single", status: "queued", claimedAt: null, progress: null, createdAt: at(1) })]
  const t = await open(refs, { path: "/b/board1", clock: true })
  const { page } = t
  await status(page).getByText("Capturing studio.example").waitFor()
  t.state.references.ref1 = running({ mode: "single", status: "failed", error: STOPPED_EMPTY, progress: null })
  await page.clock.fastForward(4200)
  await status(page).getByRole("button", { name: "Delete" }).click()
  const question = page.getByRole("dialog", { name: "Delete studio.example?" })
  await question.waitFor()
  t.state.references.ref2 = running({ id: "ref2", domain: "atelier.example", mode: "single", claimedAt: at(12) })
  await page.clock.fastForward(4200)
  await status(page).getByText("Capturing atelier.example").waitFor()
  await question.getByRole("button", { name: "Delete" }).click()
  await question.waitFor({ state: "detached" })
  assert.deepEqual(t.requests.filter((r) => r.method === "DELETE").map((r) => r.path), ["/api/references/ref1"])
  assert.equal(new URL(page.url()).pathname, "/b/board1")
})

test("a message that came while the tab was hidden has its full time once the person is back", async () => {
  const refs = [running({ claimedAt: at(9) }), running({ id: "ref2", domain: "atelier.example", mode: "single", claimedAt: at(2) })]
  const t = await open(refs, { clock: true })
  const { page } = t
  await status(page).getByText("+1 more").waitFor()
  t.state.references.ref2 = { ...refs[1]!, status: "failed", error: "Timeout 30000ms exceeded", progress: null }
  await page.clock.fastForward(4200)
  await messages(page).waitFor()
  const tab = (hidden: boolean) => page.evaluate((h) => { Object.defineProperty(document, "hidden", { value: h, configurable: true }); document.dispatchEvent(new Event("visibilitychange")) }, hidden)
  await tab(true)
  await page.clock.fastForward(7000)
  await tab(false)
  await page.clock.fastForward(5000)
  assert.equal(await messages(page).count(), 1, "still there 5 s after coming back")
  await page.clock.fastForward(4000)
  await until("then it goes", async () => (await messages(page).count()) === 0)
})

test("after a second run Show page goes to the page that run saved, not to an older one listed after it", async () => {
  const again = { captureRun: 2, keptPages: 1, pageCount: 2, mode: "single" as const }
  const t = await open([running({ ...again, pageCount: 1 })], { pages: { ref1: [pageOf("old", "/z", "ref1", { savedRun: 1, ord: 5 })] }, clock: true })
  const { page } = t
  await status(page).getByText("Capturing studio.example").waitFor()
  t.pages.ref1 = [pageOf("again", "/about", "ref1", { savedRun: 2, ord: 0 }), pageOf("old", "/z", "ref1", { savedRun: 1, ord: 5 })]
  t.state.references.ref1 = running({ ...again, status: "ready", progress: null })
  await page.clock.fastForward(4200)
  await status(page).getByRole("button", { name: /^Show/ }).click()
  await until("the page this run saved has the focus", () => page.evaluate(() => document.activeElement?.closest("[data-gallery-tile]")?.getAttribute("data-gallery-tile") === "page:again"))
})

test("a message over the inspector stands beside its details, not on the note", async () => {
  const refs = [running({ claimedAt: at(9) }), running({ id: "ref2", domain: "atelier.example", mode: "single", claimedAt: at(2) }), reference({ id: "saved", domain: "saved.example" })]
  const t = await open(refs, { path: "/?open=page:p0", clock: true })
  const { page } = t
  const aside = page.locator('[data-slot="dialog-content"] aside')
  await aside.getByRole("textbox").last().waitFor()
  t.state.references.ref2 = { ...refs[1]!, status: "failed", error: "Timeout 30000ms exceeded", progress: null }
  await page.clock.fastForward(4200)
  await messages(page).waitFor()
  const beside = () => page.evaluate(() => {
    const [d, a] = ["[data-message-drawer]", '[data-slot="dialog-content"] aside'].map((s) => document.querySelector(s)!.getBoundingClientRect())
    return d!.right <= a!.left && d!.left >= 0
  })
  await until("beside the details", beside)
  await page.getByRole("button", { name: "Full screen", exact: true }).click()
  await until("and in full screen", beside)
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await aside.waitFor({ state: "detached" })
  await until("back at the right after", () => page.evaluate(() => innerWidth - document.querySelector("[data-message-drawer]")!.getBoundingClientRect().right < 40))
})

test("the gallery between the frames takes a click, and the website's chip opens it", async () => {
  const { page } = await open([running()], { pages: { ref1: [pageOf("one", "/"), pageOf("two", "/pricing")] } })
  await preview(page).locator("img").nth(1).waitFor()
  await until("a gap goes through to the page", () => page.evaluate(() => {
    const [a, b] = [...document.querySelectorAll("[data-capture-preview] img")].map((i) => i.getBoundingClientRect())
    return b!.left > a!.right && !document.elementFromPoint((a!.right + b!.left) / 2, a!.top + 20)?.closest("[data-capture-preview]")
  }))
  await preview(page).getByRole("button", { name: "studio.example" }).click()
  await until("in the website", () => new URL(page.url()).searchParams.get("site") === "ref1")
  await preview(page).getByRole("button", { name: "studio.example" }).click()
  await page.goBack()
  await until("one Back leaves it", () => !new URL(page.url()).searchParams.get("site"))
})

test("a failure names its website, whatever went wrong", async () => {
  const { page, state } = await open([running()], { clock: true })
  await status(page).getByText("Crawling studio.example").waitFor()
  state.references.ref1 = running({ status: "failed", error: "net::ERR_CERT_DATE_INVALID at https://studio.example/", progress: null })
  await page.clock.fastForward(5000)
  await status(page).getByText("Couldn't capture studio.example").waitFor()
  await status(page).getByText(/certificate has expired/).waitFor()
})

test("a board shows the capture too, and Show page goes to it in the gallery", async () => {
  const t = await open([running({ mode: "single", maxPages: 1, progress: "Capturing 1/1: /" })], { path: "/b/board1", clock: true })
  const { page } = t
  await status(page).getByText("Capturing studio.example").waitFor()
  await preview(page).waitFor()
  t.pages.ref1 = [pageOf("one", "/")]
  t.state.references.ref1 = running({ mode: "single", status: "ready", progress: null, pageCount: 1 })
  await page.clock.fastForward(5000)
  await status(page).getByRole("button", { name: "Show page" }).click()
  await until("back in All saves", () => new URL(page.url()).pathname === "/")
  await until("the save has the focus", () => page.evaluate(() => document.activeElement?.closest("[data-gallery-tile]")?.getAttribute("data-gallery-tile") === "page:one"))
  assert.equal(await status(page).count(), 0)
})

test("inside the website being captured it is said once, and dismissing its receipt settles it", async () => {
  const t = await open([running()], { path: "/?site=ref1", clock: true })
  const { page } = t
  await status(page).getByText("Crawling studio.example").waitFor()
  assert.equal(await page.getByRole("button", { name: "Cancel", exact: true }).count(), 1)
  t.state.references.ref1 = running({ status: "failed", error: "Timeout 30000ms exceeded", progress: null })
  await page.clock.fastForward(5000)
  await status(page).getByRole("button", { name: "Retry" }).waitFor()
  assert.equal(await page.getByRole("button", { name: "Retry" }).count(), 1)
  await status(page).getByRole("button", { name: "Dismiss" }).click()
  assert.equal(await page.getByRole("button", { name: "Retry" }).count(), 0)
})

test("search opens over the drawer, and a short window drops the preview but keeps the status", async () => {
  const { page } = await open([running()], { viewport: { width: 700, height: 560 } })
  await preview(page).waitFor()
  await page.keyboard.press("/")
  await page.getByRole("option").first().waitFor()
  const covered = await page.getByRole("option").evaluateAll((els) => els.filter((el) => {
    const r = el.getBoundingClientRect()
    return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("[data-message-drawer], [data-capture-preview]")
  }).length)
  assert.equal(covered, 0)
  await page.setViewportSize({ width: 844, height: 390 })
  await preview(page).waitFor({ state: "hidden" })
  await status(page).getByRole("button", { name: "Cancel", exact: true }).click({ trial: true })
})

test("on a phone it fits, above the controls, with full-size targets", async () => {
  for (const width of [320, 390]) {
    const { page } = await open([running({ domain: "a-very-long-domain.example.com" })], { viewport: { width, height: 760 }, touch: true, pages: { ref1: [pageOf("one", "/")] } })
    await preview(page).waitFor()
    const bar = (await page.locator("[data-bottom-bar] > :last-child").boundingBox())!
    for (const l of [preview(page), drawer(page)]) {
      const b = await boxOf(l)
      assert.ok(b.x >= 0 && b.x + b.width <= width && b.y > 0 && b.y + b.height <= bar.y, `${width}: ${JSON.stringify(b)}`)
    }
    for (const b of await page.locator("[data-message-drawer] button, [data-capture-preview] button").all()) assert.ok((await b.boundingBox())!.height >= 44, await b.innerText())
  }
})

test("a running capture is one row, with pause and stop apart from dismiss, and the queue one step away", async () => {
  const refs = [running({ claimedAt: at(9) }), running({ id: "ref2", domain: "atelier.example", mode: "single", claimedAt: at(2) })]
  const { page } = await open(refs)
  await status(page).getByText("+1 more").waitFor()
  const row = await boxOf(drawer(page))
  assert.ok(row.height <= 40 && row.width <= 384, JSON.stringify(row))
  const inks = await status(page).getByRole("button", { name: /Pause|Cancel/ }).evaluateAll((els) => els.map((el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.boxShadow] }))
  assert.deepEqual(inks, [["rgba(0, 0, 0, 0)", "none"], ["rgba(0, 0, 0, 0)", "none"]], "no filled pills")
  assert.equal(await status(page).getByRole("button", { name: /Dismiss/ }).count(), 0)
  for (const name of ["Pause", "Cancel"]) assert.ok(await status(page).getByRole("button", { name, exact: true }).getAttribute("title"), `${name} says what it does on hover`)
  const more = status(page).getByRole("button", { name: "+1 more" })
  await more.focus()
  await page.keyboard.press("Enter")
  await status(page).getByRole("list", { name: "Capture queue" }).getByText("atelier.example").waitFor()
  assert.equal((await boxOf(drawer(page))).width, row.width, "the list takes the row's width")
  assert.equal(await more.getAttribute("aria-expanded"), "true")
  await page.keyboard.press("Enter")
  assert.deepEqual(await boxOf(drawer(page)), row)
})

test("pausing and resuming from the keyboard stays on the one button", async () => {
  const t = await open([running()])
  const { page } = t
  const press = (action: string, next: Partial<Reference>) => t.on("POST", `/api/references/ref1/${action}`, () => ({ json: (t.state.references.ref1 = running(next)) }))
  press("pause", { status: "paused", pageCount: 3, progress: "Paused" })
  press("resume", {})
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"))
  await status(page).getByRole("button", { name: "Pause" }).focus()
  await page.keyboard.press("Enter")
  await status(page).getByText("Paused at 3 of 10").waitFor()
  await until("on Resume", async () => (await focused()) === "Resume")
  await page.keyboard.press("Enter")
  await status(page).getByText("Crawling studio.example").waitFor()
  await until("on Pause", async () => (await focused()) === "Pause")
})

test("on a narrow phone a running row's words are never cut off, and each target is a finger's size where it is tapped", async () => {
  const states: [Partial<Reference>, string][] = [
    [{}, "2 of 10 pages"],
    [{ status: "paused", pageCount: 3, progress: "Paused" }, "Paused at 3 of 10"],
    [{ control: "pause" }, "Pausing after this page"],
    [{ status: "queued", claimedAt: null, progress: "Waiting for the capture agent" }, "Waiting for the capture agent"],
  ]
  for (const [state, text] of states) {
    const first = running({ domain: "a-very-long-domain.example.com", claimedAt: at(9), createdAt: at(9) })
    const refs = [first, running({ id: "ref2", domain: "atelier.example", mode: "single", status: "queued", claimedAt: null, progress: null, createdAt: at(1) })]
    const t = await open(refs, { viewport: { width: 320, height: 760 }, touch: true })
    const { page } = t
    await status(page).getByText("2 of 10 pages").waitFor()
    t.state.references.ref1 = { ...first, ...state }
    await status(page).getByText(text).waitFor()
    await boxOf(drawer(page))
    const seen = await drawer(page).evaluate((el) => {
      const cut = [...el.querySelectorAll("p span:not(.sr-only)")].slice(1).filter((s) => !s.querySelector("button") && s.scrollWidth > s.clientWidth + 1 && s.clientWidth > 0).map((s) => s.textContent)
      const targets = [...el.querySelectorAll("[data-capture-status] button")].map((b) => {
        const r = b.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
        let w = 0, h = 0
        for (let i = -60; i <= 60; i++) {
          if (document.elementFromPoint(x + i, y)?.closest("button") === b) w++
          if (document.elementFromPoint(x, y + i)?.closest("button") === b) h++
        }
        return { name: b.getAttribute("aria-label") ?? b.textContent, w, h }
      })
      return { cut, targets, scrolls: el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth }
    })
    assert.deepEqual(seen.cut, [], text)
    assert.equal(seen.scrolls, false, text)
    assert.deepEqual(seen.targets.map((x) => x.name), ["+1 more", state.control || state.status === "paused" ? "Resume" : "Pause", "Cancel"], text)
    for (const x of seen.targets) assert.ok(x.w >= 43 && x.h >= 43, `${text}: ${JSON.stringify(x)}`)
    await page.close()
  }
})

test("Retry is heard though its row is replaced, and shown once", async () => {
  const t = await open([running()], { clock: true })
  const { page } = t
  await status(page).getByText("Crawling studio.example").waitFor()
  t.state.references.ref1 = running({ status: "failed", error: "Timeout 30000ms exceeded", progress: null })
  await page.clock.fastForward(5000)
  await page.evaluate(() => {
    const el = document.querySelector("[data-announcer]")!
    ;(window as any).heard = []
    new MutationObserver(() => el.textContent && (window as any).heard.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true })
  })
  t.on("POST", "/api/references/ref1/recapture", () => {
    t.state.references.ref1 = running({ captureRun: 2, status: "queued", claimedAt: null, progress: "Waiting for the capture agent" })
    return { json: { ok: true } }
  })
  await status(page).getByRole("button", { name: "Retry" }).click()
  await status(page).getByText("Waiting for the capture agent").waitFor()
  await page.clock.fastForward(200)
  await until("read out", () => page.evaluate(() => (window as any).heard.join() === "Retry queued"))
  assert.equal(await messages(page).count(), 0)
})

test("a new page is read as the whole count, not the digit that changed", async () => {
  const { page } = await open([running()])
  await status(page).getByText("2 of 10 pages").waitFor()
  assert.equal(await status(page).locator('[aria-live="polite"] [aria-atomic="true"]').textContent(), "2 of 10 pages")
})

test("in a website the drawer is not showing, its pill's Pause says so there, with no message", async () => {
  const refs = [running({ claimedAt: at(1) }), running({ id: "ref2", domain: "atelier.example", mode: "single", claimedAt: at(9) })]
  const t = await open(refs, { path: "/?site=ref1" })
  const { page } = t
  await status(page).getByText("Capturing atelier.example").waitFor()
  t.on("POST", "/api/references/ref1/pause", () => ({ json: (t.state.references.ref1 = running({ claimedAt: at(1), control: "pause" })) }))
  await page.getByRole("button", { name: "Pause", exact: true }).click()
  await page.getByRole("status").filter({ hasText: "Pausing after this page" }).waitFor()
  assert.equal(await messages(page).count(), 0)
})

test("a stopped capture on a narrow phone puts its three actions last, whole and in reach", async () => {
  const t = await open([running({ mode: "single" })], { clock: true, touch: true, viewport: { width: 320, height: 760 } })
  const { page } = t
  await status(page).waitFor()
  t.state.references.ref1 = running({ mode: "single", status: "failed", error: STOPPED_EMPTY, progress: null })
  await page.clock.fastForward(5000)
  const reason = status(page).getByText("You stopped this capture before any pages were saved.")
  await reason.waitFor()
  // Once the drawer has settled.
  const card = await boxOf(drawer(page))
  const why = (await reason.boundingBox())!
  for (const name of ["Re-capture", "Delete", "Dismiss"]) {
    const b = (await status(page).getByRole("button", { name }).boundingBox())!
    assert.ok(b.height >= 44 && b.width >= 44 && b.y >= why.y + why.height && b.x >= card.x && b.x + b.width <= card.x + card.width, `${name} ${JSON.stringify(b)}`)
  }
})

test("on a phone +N more in a result's row takes a whole finger and none of its neighbours'", async () => {
  const ends: [string, Partial<Reference>][] = [
    ["stopped with nothing saved", { status: "failed", error: STOPPED_EMPTY }],
    ["failed", { status: "failed", error: "Timeout 30000ms exceeded" }],
    ["failed again", { status: "ready", error: "Timeout 30000ms exceeded", pageCount: 2, keptPages: 2, captureRun: 2 }],
    ["stopped", { status: "ready", stopped: true, cancelled: true, pageCount: 2 }],
    ["saved", { status: "ready", pageCount: 2 }],
    ["saved one page", { status: "ready", pageCount: 1 }],
    ["saved with a warning", { status: "ready", pageCount: 1 }],
  ]
  // A short name shares its line with +1 more, a longer one sends it to the next.
  for (const width of [320, 390]) for (const domain of ["a.co", "stripe.com", "github.com", "studio.example", "a-very-long-domain.example.com"]) for (const [name, end] of ends) {
    const first = running({ domain, claimedAt: at(9), createdAt: at(9) })
    const waits = running({ id: "ref2", domain: "atelier.example", status: "queued", claimedAt: null, progress: null, createdAt: at(1) })
    const pages = name.startsWith("saved") ? { ref1: [pageOf("one", "/", "ref1", { warnings: name === "saved with a warning" ? ["blank"] : [] })] } : undefined
    const t = await open([waits, first], { viewport: { width, height: 760 }, touch: true, clock: true, pages })
    const { page } = t
    await status(page).getByText(`Crawling ${domain}`).waitFor()
    t.state.references.ref1 = { ...first, progress: null, ...end }
    await page.clock.fastForward(4200)
    await status(page).getByRole("button", { name: "Dismiss" }).waitFor()
    await status(page).getByRole("button", { name: "+1 more" }).waitFor()
    await boxOf(drawer(page))
    const seen = await drawer(page).evaluate((el) => ({
      scrolls: el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth,
      targets: [...el.querySelectorAll("[data-capture-status] button")].map((b) => {
        const r = b.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
        let w = 0, h = 0
        for (let i = -120; i <= 120; i++) {
          if (document.elementFromPoint(x + i, y)?.closest("button") === b) w++
          if (document.elementFromPoint(x, y + i)?.closest("button") === b) h++
        }
        let lost = 0
        for (let i = r.left + 2; i < r.right - 2; i += 2) for (let j = r.top + 2; j < r.bottom - 2; j += 2) {
          const over = document.elementFromPoint(i, j)?.closest("button")
          if (over && over !== b) lost++
        }
        return { name: b.getAttribute("aria-label") ?? b.textContent, w, h, lost }
      }),
    }))
    assert.equal(seen.scrolls, false, `${width} ${domain} ${name}`)
    for (const x of seen.targets) assert.ok(x.w >= 44 && x.h >= 44 && !x.lost, `${width} ${domain} ${name}: ${JSON.stringify(x)}`)
    await page.close()
  }
})
