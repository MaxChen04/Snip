// The running capture's status, pinned under search, and adding from search.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { STOPPED_EMPTY, WAITING } from "../../shared/capture-errors.ts"
import type { Reference } from "../../shared/types.ts"
import { parseProgress } from "../../src/lib/capture-progress.ts"
import { realLibrary } from "./real-library.ts"
import { openAddDialog, typeAddress, boardOf, reference, savedPage, searchField, sleep, startApp, until, websiteItem, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

test("search's Save linked pages saves a page count the Add dialog offers too, and search shows no count picker", async () => {
  const t = await app.session({ state: { boards: { board1: boardOf() } } })
  const { page } = t
  await t.goto("/")
  await typeAddress(page, "example.org")
  const linked = (await page.getByRole("option", { name: /^\W*Save linked pages/ }).textContent()) ?? ""
  const cap = linked.match(/Up to (\d+) pages/)?.[1]
  assert.equal(cap, "25", linked)
  assert.equal(await page.getByRole("group", { name: "Pages to crawl" }).count(), 0)

  await t.goto("/b/board1")
  const dialog = await openAddDialog(page)
  await dialog.getByRole("radio", { name: /Crawl site/ }).click()
  const row = dialog.getByText("Up to", { exact: true }).locator("xpath=..")
  const dlg = (await row.getByRole("button").allInnerTexts()).map((s) => s.trim())

  assert.deepEqual(dlg, ["10", "25", "50", "100"])
  assert.ok(dlg.includes(cap!), "More options can save the same count, or another")
})

// ---------------------------------------------------------------- a capture that is already running

/** The home page with one capture running: it is adopted when the app loads, as one started elsewhere would be. */
const withRunning = async (r: Reference, opts: { viewport?: { width: number; height: number }; agent?: "recent" | "stale" } = {}) => {
  const t = await app.session({ state: { references: { [r.id]: r } }, viewport: opts.viewport })
  t.on("GET", "/api/references", (req) => (req.query.get("status") === r.status ? { json: { items: [r], nextCursor: null } } : undefined))
  if (opts.agent) t.on("GET", "/api/agent", () => ({ json: { lastSeenAt: "2026-01-01T00:00:00.000Z", freshness: opts.agent, activity: "idle" } }))
  await t.goto("/")
  return t
}
const card = (t: Awaited<ReturnType<typeof withRunning>>) => t.page.locator("[data-capture-status]")

test("a suggestion capture has a Hugeicons Cancel control while queued, with one pending request and a neutral stopped state", async () => {
  const t = await app.session()
  const ref = reference({ id: "suggested", domain: "stripe.com", url: "https://stripe.com/", status: "queued", mode: "single", progress: WAITING, pageCount: 0 })
  t.on("POST", "/api/references", () => {
    t.state.references[ref.id] = ref
    return { json: ref }
  })
  const release = Promise.withResolvers<void>()
  t.on("POST", "/api/references/suggested/cancel", async () => {
    await release.promise
    t.state.references[ref.id] = { ...ref, status: "failed", error: STOPPED_EMPTY, progress: null }
    return { json: t.state.references[ref.id] }
  })
  await t.goto("/")
  await t.page.getByRole("button", { name: "stripe.com", exact: true }).click()
  const cancel = card(t).getByRole("button", { name: "Cancel", exact: true })
  await cancel.waitFor()
  assert.equal(t.list("POST", "/api/references")[0]!.body.mode, "single")
  assert.equal(await cancel.locator("svg").count(), 1)
  assert.equal(await card(t).getByRole("button", { name: "Pause" }).count(), 0)
  try {
    await cancel.click()
    await until("cancel pending", () => t.count("POST", "/api/references/suggested/cancel") === 1)
    assert.deepEqual(t.list("POST", "/api/references/suggested/cancel")[0]!.body, { run: 1 }, "Cancel names the capture run on screen")
    assert.equal(await cancel.isDisabled(), true)
    assert.equal(await cancel.getAttribute("aria-busy"), "true")
    await cancel.evaluate((el) => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click() })
    assert.equal(t.count("POST", "/api/references/suggested/cancel"), 1)
  } finally { release.resolve() }
  await card(t).getByText("You stopped this capture before any pages were saved.").waitFor()
  assert.equal(await t.page.getByRole("alert").count(), 0)
  assert.equal(await card(t).getByRole("progressbar").count(), 0)
  assert.equal(await cancel.count(), 0)
  assert.deepEqual(t.consoleErrors, [])
})

test("a running single capture can retry a failed cancellation without pretending it stopped", async () => {
  const ref = reference({ status: "capturing", mode: "single", progress: "Capturing 1/1: /", pageCount: 0 })
  const t = await withRunning(ref)
  t.on("POST", "/api/references/ref1/cancel", () => ({ status: 503, json: { error: "Temporarily unavailable" } }))
  const cancel = card(t).getByRole("button", { name: "Cancel", exact: true })
  await cancel.click()
  await t.page.getByText("Couldn't cancel: Temporarily unavailable").waitFor()
  await until("cancel enabled again", () => cancel.isEnabled())
  assert.equal(await card(t).getByRole("progressbar").count(), 1)
  t.on("POST", "/api/references/ref1/cancel", () => {
    t.state.references.ref1 = { ...ref, status: "failed", error: STOPPED_EMPTY, progress: null }
    return { json: t.state.references.ref1 }
  })
  await cancel.focus()
  await t.page.keyboard.press("Enter")
  await card(t).getByText("You stopped this capture before any pages were saved.").waitFor()
  assert.equal(t.count("POST", "/api/references/ref1/cancel"), 2)
})

test("crawls offer Cancel beside Pause or Resume and retain completed pages in the website scope", async () => {
  for (const status of ["capturing", "paused"] as const) {
    const ref = reference({ status: "capturing", mode: "crawl", maxPages: 10, pageCount: 2, progress: "Capturing 3/10: /pricing" })
    const t = await withRunning(ref)
    if (status === "paused") {
      t.on("POST", "/api/references/ref1/pause", () => {
        t.state.references.ref1 = { ...ref, status: "paused", progress: "Paused" }
        return { json: t.state.references.ref1 }
      })
      await card(t).getByRole("button", { name: "Pause" }).click()
    }
    await card(t).getByRole("button", { name: status === "paused" ? "Resume" : "Pause" }).waitFor()
    await card(t).getByRole("button", { name: "Cancel", exact: true }).waitFor()
    t.on("POST", "/api/references/ref1/cancel", () => {
      t.state.references.ref1 = { ...ref, status: "ready", progress: null, cancelled: true, stopped: true }
      return { json: t.state.references.ref1 }
    })
    await t.goto("/?site=ref1")
    assert.equal(await t.page.getByRole("button", { name: "Cancel", exact: true }).getAttribute("title"), status === "paused" ? "Stop now and keep the 2 pages saved so far." : "Stop now. Keeps the 2 pages saved so far and discards the page in progress.")
    await t.page.getByRole("button", { name: "Cancel", exact: true }).click()
    await t.page.getByText("Stopped · 2 pages kept", { exact: true }).first().waitFor()
    // Stopping is not finishing: the website keeps saying so under search.
    await t.page.getByRole("status").filter({ hasText: "Stopped · 2 pages kept" }).first().waitFor()
    assert.equal(await t.page.getByRole("button", { name: "Cancel", exact: true }).count(), 0)
    assert.equal(t.state.references.ref1!.pageCount, 2)
  }
})

test("a running capture's status and Cancel stay on screen after the canvas pans away and in a scrolled Grid", async () => {
  const viewport = { width: 1280, height: 800 }
  const ref = reference({ id: "ref1", status: "capturing", mode: "single", progress: "Capturing 1/1: /", pageCount: 0 })
  const pages = Array.from({ length: 40 }, (_, i) => ({
    ...savedPage({ id: `p${i}`, referenceId: "saved", title: `Page ${i}`, path: `/p${i}`, createdAt: new Date(Date.UTC(2026, 0, 1) - i * 60_000).toISOString() }),
    reference: { id: "saved", title: "Saved", domain: "saved.example", favicon: null },
  }))
  const t = await app.session({ state: { references: { ref1: ref } }, viewport })
  t.on("GET", "/api/references", (req) => (req.query.get("status") === "capturing" ? { json: { items: [ref], nextCursor: null } } : undefined))
  t.on("GET", "/api/pages", () => ({ json: { items: pages, nextCursor: null } }))
  t.on("GET", "/api/counts", () => ({ json: { websites: 2, pages: pages.length, sections: 0, animations: 0, images: 0 } }))
  const { page } = t
  const inView = async () => {
    const b = await card(t).boundingBox()
    return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= viewport.width && b.y + b.height <= viewport.height
  }
  const cancel = card(t).getByRole("button", { name: "Cancel", exact: true })

  await t.goto("/")
  await page.getByRole("button", { name: "Page 0", exact: true }).waitFor()
  await cancel.waitFor()
  const before = (await page.getByRole("button", { name: "Page 0", exact: true }).boundingBox())!
  await page.getByRole("region", { name: /^All saves/ }).focus()
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowDown")
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight")
  await sleep(400)
  const moved = await page.getByRole("button", { name: "Page 0", exact: true }).boundingBox()
  assert.ok(!moved || Math.hypot(moved.x - before.x, moved.y - before.y) > 800, "the canvas moved well away from the origin")
  assert.equal(await inView(), true, "the status is on screen after panning away from the origin")
  assert.equal(await page.locator("[data-capture-status]").count(), 1, "one status, in one place")
  await cancel.click({ trial: true })

  await page.evaluate(() => { localStorage.setItem("rs.view", "grid"); window.dispatchEvent(new Event("rs:view")) })
  await page.getByRole("button", { name: "Page 39", exact: true }).waitFor()
  // At the top of the Grid, the status and its preview are at the bottom, clear of the newest saves.
  await sleep(200)
  const first = (await page.getByRole("button", { name: "Page 0", exact: true }).boundingBox())!
  for (const pinned of [card(t), page.locator("[data-capture-preview]")]) {
    assert.ok((await pinned.boundingBox())!.y >= first.y + first.height, "the newest save is above the drawer, not under it")
  }
  await page.getByRole("button", { name: "Page 39", exact: true }).scrollIntoViewIfNeeded()
  await sleep(200)
  assert.equal(await inView(), true, "the status is on screen in a scrolled Grid")
  assert.equal(await page.locator("[data-capture-status]").count(), 1)
  t.on("POST", "/api/references/ref1/cancel", () => {
    t.state.references.ref1 = { ...ref, status: "failed", error: STOPPED_EMPTY, progress: null }
    return { json: t.state.references.ref1 }
  })
  await cancel.click()
  await card(t).getByText("You stopped this capture before any pages were saved.").waitFor()
  assert.deepEqual(t.consoleErrors, [])
})

test("Cancel stays inside narrow capture cards in light and dark themes", async () => {
  for (const colorScheme of ["light", "dark"] as const) for (const mode of ["single", "crawl"] as const) {
    const t = await withRunning(reference({ domain: "a-very-long-domain.example.com", status: "capturing", mode, maxPages: 10, progress: "Capturing 4/10: /a-very-long-path" }), { viewport: { width: 320, height: 720 } })
    await t.page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
    const cdp = await t.page.context().newCDPSession(t.page)
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true })
    const cancel = card(t).getByRole("button", { name: "Cancel", exact: true })
    await cancel.waitFor()
    const container = (await card(t).boundingBox())!
    const button = (await cancel.boundingBox())!
    const label = (await card(t).locator("p[aria-live]").boundingBox())!
    assert.ok(button.x >= container.x && button.x + button.width <= container.x + container.width + 1)
    assert.ok(button.x + button.width <= 320 && button.y + button.height <= 720)
    assert.ok(button.height >= 44, "touch controls have a 44px target")
    assert.ok(label.x + label.width <= button.x && label.y < button.y + button.height && label.y + label.height > button.y, "the capture label is beside the controls, not under them")
    assert.deepEqual(t.consoleErrors, [])
  }
})

test("while a site captures, search shows it capturing instead of offering it again, and still adds other sites", async () => {
  const lib = await realLibrary([{ url: "https://example.com/", title: "Example Domain", status: "capturing" }])
  try {
    const t = await withRunning(reference({ status: "capturing", progress: "Capturing 1/1: /" }))
    await card(t).getByText("Capturing example.com").waitFor()
    lib.serve(t)
    const field = searchField(t.page)
    await field.fill("example.com")
    const site = t.page.getByRole("option", { name: /example\.com/ })
    await site.filter({ hasText: "Capturing" }).waitFor()
    assert.equal(await t.page.getByRole("option", { name: /Re-capture|again/ }).count(), 0)
    await typeAddress(t.page, "another.example.org")
    await t.page.getByRole("option", { name: /^\W*Save linked pages/ }).waitFor()
    await field.fill("")
    await t.page.getByRole("option", { name: /Upload images/ }).waitFor()
  } finally {
    await lib.dispose()
  }
})

test("a queued capture reads the Worker's progress text on the card and the reference page, agent online or not", async () => {
  for (const agent of ["recent", "stale"] as const) {
    const t = await withRunning(reference({ status: "queued", progress: WAITING }), { agent })
    await card(t).getByText(WAITING).waitFor()
    assert.equal(await card(t).getByText("Waiting to capture").count(), 0, `a client wording of its own while the agent is ${agent}`)
    await t.goto("/?site=ref1")
    await t.page.getByText(WAITING).first().waitFor()
  }
  // Whatever the Worker says is what shows: nothing on the card rewrites it.
  const custom = await withRunning(reference({ status: "queued", progress: "Waiting behind 2 other captures" }))
  await card(custom).getByText("Waiting behind 2 other captures").waitFor()
})

// ---------------------------------------------------------------- the bar

const bar = (t: Awaited<ReturnType<typeof withRunning>>) => card(t).getByRole("progressbar", { name: "Capturing" })

test("a single page is under way without a percentage, and nothing turns for reduced motion", async () => {
  const t = await withRunning(reference({ status: "capturing", mode: "single", progress: "Capturing 1/1: /" }))
  await card(t).getByText("Capturing example.com").waitFor()
  await bar(t).waitFor()
  assert.equal(await bar(t).getAttribute("aria-valuenow"), null, "a single page claims no share done")
  const animation = () => bar(t).locator("[data-slot=spinner]").evaluate((el) => getComputedStyle(el).animationName)
  assert.equal(await animation(), "spinner-turn")
  // No filled share of a track anywhere in the card.
  assert.equal(await card(t).locator("[style*='width']").count(), 0)

  await t.page.emulateMedia({ reducedMotion: "reduce" })
  assert.equal(await animation(), "spinner-breathe")
})

test("a crawl keeps its real fraction and shows it once, as its count; a queued capture shows no progress at all", async () => {
  const crawl = await withRunning(reference({ status: "capturing", mode: "crawl", maxPages: 10, progress: "Capturing 5/10: /pricing" }))
  await card(crawl).getByText("Crawling example.com").waitFor()
  assert.equal(await bar(crawl).getAttribute("aria-valuenow"), "40")
  await card(crawl).getByText("5 of 10 pages").waitFor()
  assert.equal(await card(crawl).locator("[data-slot=progress], [style*='width']").count(), 0, "no bar repeats the count")

  const queued = await withRunning(reference({ status: "queued", mode: "single", progress: WAITING }))
  await card(queued).getByText(WAITING).waitFor()
  assert.equal(await bar(queued).count(), 0)
  assert.equal(await card(queued).locator("[style*='width']").count(), 0)
})

// ---------------------------------------------------------------- a capture the user stopped

test("a stopped capture is a neutral state with Re-capture, not a red failure", async () => {
  const stopped = reference({ status: "failed", error: STOPPED_EMPTY })
  const t = await app.session({ state: { references: { ref1: stopped } } })
  t.on("GET", "/api/references", (req) => (req.query.get("status") === "queued" ? { json: { items: [{ ...stopped, status: "queued" }], nextCursor: null } } : undefined))
  await t.goto("/")
  await card(t).getByText("You stopped this capture before any pages were saved.").waitFor()
  assert.equal(await t.page.getByRole("alert").count(), 0)
  assert.equal(await t.page.getByText(STOPPED_EMPTY).count(), 0, "the raw error is not shown")
  await card(t).getByRole("button", { name: "Re-capture" }).click()
  await until("re-capture sent", () => t.count("POST", "/api/references/ref1/recapture") === 1)

  // A real failure keeps its alert.
  const failed = reference({ id: "ref2", status: "failed", error: "Timeout 30000ms exceeded" })
  const f = await app.session({ state: { references: { ref2: failed } } })
  f.on("GET", "/api/references", (req) => (req.query.get("status") === "queued" ? { json: { items: [{ ...failed, status: "queued" }], nextCursor: null } } : undefined))
  await f.goto("/")
  await f.page.getByRole("alert").waitFor()
})

test("a capture that stopped or failed with pages says what it kept and stays; a recapture names what it saved again", async () => {
  const cases: [Partial<Reference>, string, boolean][] = [
    [{ stopped: true, cancelled: true, pageCount: 1 }, "Stopped · 1 page kept", false],
    [{ stopped: true, pageCount: 2, keptPages: 1, captureRun: 2 }, "Stopped · 1 page saved again, 1 page kept from before", false],
    [{ stopped: true, pageCount: 2, keptPages: 2, captureRun: 2 }, "Stopped · nothing new, 2 pages kept as before", false],
    [{ error: "Timeout 30000ms exceeded", pageCount: 2, keptPages: 2, captureRun: 2 }, "Couldn't capture example.com again", true],
  ]
  for (const [o, text, failed] of cases) {
    const ended = reference({ status: "ready", mode: "crawl", maxPages: 10, ...o })
    const t = await app.session({ state: { references: { ref1: ended } }, clock: true })
    t.on("GET", "/api/references", (req) => (req.query.get("status") === "queued" ? { json: { items: [{ ...ended, status: "queued" }], nextCursor: null } } : undefined))
    await t.goto("/")
    await card(t).getByText(text, { exact: !failed }).waitFor()
    if (failed) {
      await card(t).getByText("Kept its 2 pages from before.", { exact: false }).waitFor()
      await card(t).getByRole("button", { name: "Retry" }).waitFor()
    }
    // Not a finish: the receipt outlasts the six seconds a finished capture's does, until dismissed.
    await t.page.clock.fastForward(7000)
    await card(t).getByText(text, { exact: !failed }).waitFor({ timeout: 100 })
    await card(t).getByRole("button", { name: "Dismiss" }).click()
    assert.equal(await card(t).count(), 0)
    await t.page.close()
  }
  // A finished recapture that could not reach a page says so beside what it saved, then goes like any finish.
  const done = reference({ status: "ready", mode: "crawl", pageCount: 2, keptPages: 1, captureRun: 2 })
  const t = await app.session({ state: { references: { ref1: done } } })
  t.on("GET", "/api/references", (req) => (req.query.get("status") === "queued" ? { json: { items: [{ ...done, status: "queued" }], nextCursor: null } } : undefined))
  await t.goto("/")
  await card(t).getByText("Saved 1 page from example.com · 1 page kept from before").waitFor()
})

test("website tiles say Queued while waiting and Stopped once the user stopped them", async () => {
  const queued = reference({ id: "q", domain: "queued.example", title: "Queued Site", status: "queued", progress: WAITING, coverKey: null })
  const stopped = reference({ id: "s", domain: "stopped.example", title: "Stopped Site", status: "failed", error: STOPPED_EMPTY, coverKey: null })
  const failed = reference({ id: "f", domain: "failed.example", title: "Failed Site", status: "failed", error: "Something odd happened", coverKey: null })
  const board = boardOf([websiteItem(queued, 0, 0), websiteItem(stopped, 300, 0), websiteItem(failed, 600, 0)])
  const t = await app.session({ state: { boards: { board1: board } } })
  await t.goto("/b/board1")
  const tile = (name: string) => t.page.getByRole("button", { name })
  assert.match(await tile("Queued Site").innerText(), /Queued/)
  assert.match(await tile("Stopped Site").innerText(), /Stopped/)
  assert.match(await tile("Failed Site").innerText(), /Capture failed/)
})

// ---------------------------------------------------------------- several captures at once

/** The home page with several captures tracked at once, as the app adopts the running ones when it loads. */
const withCaptures = async (refs: Reference[], opts: { clock?: boolean } = {}) => {
  const t = await app.session({ state: { references: Object.fromEntries(refs.map((r) => [r.id, r])) }, clock: opts.clock })
  t.on("GET", "/api/references", (req) => ({ json: { items: Object.values(t.state.references).filter((r) => r.status === req.query.get("status")), nextCursor: null } }))
  await t.goto("/")
  return t
}
const at = (sec: number) => `2026-01-01T00:00:${String(sec).padStart(2, "0")}.000Z`
const capture = (id: string, o: Partial<Reference> = {}) =>
  reference({ id, domain: `${id}.example`, url: `https://${id}.example/`, status: "capturing", progress: "Capturing 1/1: /", ...o })

test("the card shows the capture that is capturing, not a newer one still queued", async () => {
  const a = capture("aaa", { claimedAt: at(10), createdAt: at(1) })
  const b = capture("bbb", { claimedAt: at(20), createdAt: at(2) })
  const c = capture("ccc", { status: "queued", progress: WAITING, createdAt: at(3) })
  const t = await withCaptures([a, b, c])
  // Of the two being captured, the one that started last.
  await card(t).getByText("Capturing bbb.example").waitFor()
  assert.equal(await card(t).getByText("+2 more").count(), 1)
})

test("with nothing capturing the card shows a queued capture and counts the rest", async () => {
  const a = capture("aaa", { status: "queued", progress: WAITING, createdAt: at(1) })
  const b = capture("bbb", { status: "queued", progress: WAITING, createdAt: at(2) })
  const t = await withCaptures([a, b])
  await card(t).getByText(WAITING).waitFor()
  assert.equal(await card(t).getByText("+1 more").count(), 1)
})

test("a capture that finishes while another is capturing leaves the card, and the count follows", async () => {
  const a = capture("aaa", { claimedAt: at(20), createdAt: at(1) })
  const b = capture("bbb", { claimedAt: at(10), createdAt: at(2) })
  const t = await withCaptures([a, b], { clock: true })
  await card(t).getByText("Capturing aaa.example").waitFor()
  assert.equal(await card(t).getByText("+1 more").count(), 1)

  t.state.references.aaa = { ...a, status: "ready", pageCount: 1, progress: null }
  await t.page.clock.fastForward(5000)
  await card(t).getByText("Capturing bbb.example").waitFor()
  assert.equal(await card(t).getByText("more", { exact: false }).count(), 0, "the finished one no longer counts")
  assert.equal(await card(t).getByText("Saved 1 page").count(), 0)
})

test("a second page waiting on the same site counts as a queued capture", async () => {
  const t = await withCaptures([capture("react", { pending: ["https://react.example/learn"] })])
  await card(t).getByRole("button", { name: "+1 more" }).click()
  const row = card(t).getByRole("listitem")
  assert.match(await row.innerText(), /react\.example\/learn\s*Queued/)
})

test("a fresh tab counts the whole queue, lists it on demand, and tells Queued from Capturing", async () => {
  // Five capturing and fifteen waiting, read the way the Worker pages them: at most `limit` at a time, then a cursor.
  const refs = [
    ...Array.from({ length: 5 }, (_, i) => capture(`run${i}`, { claimedAt: at(10 + i), createdAt: at(i) })),
    ...Array.from({ length: 15 }, (_, i) => capture(`wait${i}`, { status: "queued", progress: WAITING, createdAt: at(20 + i) })),
  ]
  const t = await app.session({ state: { references: Object.fromEntries(refs.map((r) => [r.id, r])) } })
  t.on("GET", "/api/references", (req) => {
    const all = Object.values(t.state.references).filter((r) => r.status === req.query.get("status"))
    const from = Number(req.query.get("cursor") ?? 0)
    const limit = Number(req.query.get("limit") ?? 24)
    return { json: { items: all.slice(from, from + limit), nextCursor: from + limit < all.length ? String(from + limit) : null } }
  })
  await t.goto("/")
  await card(t).getByText("Capturing run4.example").waitFor()
  const more = card(t).getByRole("button", { name: /\+19 more/ })
  await more.waitFor()
  await more.click()
  const queue = card(t).getByRole("list", { name: "Capture queue" })
  await queue.waitFor()
  const rows = queue.getByRole("listitem")
  await until("all 19 listed", async () => (await rows.count()) === 19)
  const texts = await rows.allInnerTexts()
  assert.equal(texts.filter((x) => /Capturing$/.test(x)).length, 4, texts.join(" | "))
  assert.equal(texts.filter((x) => /Queued$/.test(x)).length, 15, texts.join(" | "))
  assert.match(texts[0]!, /run\d\.example/, "what is capturing comes first")
  assert.match(texts[4]!, /wait0\.example/, "then what waits, in the order it runs")
  await rows.filter({ hasText: "wait14.example" }).getByRole("button").click()
  await until("in the waiting site", () => new URL(t.page.url()).searchParams.get("site") === "wait14")
})

test("search calls a waiting site Queued, and only a capturing one says Capturing", async () => {
  const lib = await realLibrary([
    { url: "https://react.dev/", title: "React", status: "queued" },
    { url: "https://vuejs.org/", title: "Vue", status: "capturing" },
  ])
  try {
    const t = await app.session({ state: {} })
    lib.serve(t)
    await t.goto("/")
    const field = searchField(t.page)
    for (const [q, label, not] of [["react.dev", "Queued", "Capturing"], ["vuejs.org", "Capturing", "Queued"]] as const) {
      await field.fill(q)
      const row = t.page.getByRole("option", { name: new RegExp(q.replace(".", "\\.")) }).first()
      await until(`${q} says ${label}`, async () => new RegExp(`${label}$`).test((await row.textContent()) ?? ""))
      assert.doesNotMatch((await row.textContent()) ?? "", new RegExp(not), q)
    }
  } finally {
    await lib.dispose()
  }
})

// ---------------------------------------------------------------- pause and resume say what happened

test("pausing a queued crawl says Paused; pausing one that is capturing says it pauses after the page", async () => {
  const queued = reference({ status: "queued", mode: "crawl", maxPages: 10, progress: WAITING })
  const q = await withRunning(queued)
  q.on("POST", "/api/references/ref1/pause", () => ({ json: (q.state.references.ref1 = { ...queued, status: "paused", progress: "Paused" }) }))
  await card(q).getByRole("button", { name: "Pause" }).click()
  await card(q).getByText("Paused", { exact: true }).waitFor()
  assert.equal(await q.page.getByText("Pausing after this page").count(), 0)

  const running = reference({ status: "capturing", mode: "crawl", maxPages: 10, progress: "Capturing 2/10: /pricing" })
  const c = await withRunning(running)
  c.on("POST", "/api/references/ref1/pause", () => ({ json: (c.state.references.ref1 = { ...running, control: "pause" }) }))
  await card(c).getByRole("button", { name: "Pause" }).click()
  await card(c).getByText("Pausing after this page").waitFor()
  for (const t of [q, c]) assert.equal(await t.page.locator("[data-message]").count(), 0, "the row says it; no message repeats it")
})

// ---------------------------------------------------------------- the agent's progress text, with or without a total

test("the progress text reads with a total (7/25) and without one (page 1), and only while capturing", () => {
  const at = (progress: string | null, status: Reference["status"] = "capturing") => parseProgress({ status, progress })
  assert.deepEqual(at("Capturing 7/25: /enterprise"), { n: 7, total: 25, path: "/enterprise" })
  assert.deepEqual(at("Capturing page 1: /"), { n: 1, total: null, path: "/" })
  assert.deepEqual(at("Capturing page 12: /docs/getting started"), { n: 12, total: null, path: "/docs/getting started" })
  assert.equal(at("Waiting for the capture agent"), null)
  assert.equal(at("Paused"), null)
  assert.equal(at(null), null)
  assert.equal(at("Capturing 7/25: /enterprise", "queued"), null)
})

test("a crawl with a known total shows N of M pages and a real fraction, and one without shows Page N and claims no share", async () => {
  const known = await withRunning(reference({ status: "capturing", mode: "crawl", maxPages: 25, progress: "Capturing 5/10: /pricing" }))
  await card(known).getByText("5 of 10 pages").waitFor()
  assert.equal(await bar(known).getAttribute("aria-valuenow"), "40")

  const unknown = await withRunning(reference({ status: "capturing", mode: "crawl", maxPages: 25, progress: "Capturing page 1: /" }))
  await card(unknown).getByText("Page 1", { exact: true }).waitFor()
  assert.equal(await card(unknown).getByText(/ of \d+ pages/).count(), 0, "a total that is not known is not shown")
  await bar(unknown).locator("[data-slot=spinner]").waitFor()
  assert.equal(await bar(unknown).getAttribute("aria-valuenow"), null)
  assert.equal(await card(unknown).locator("[style*='width']").count(), 0)
  // Nothing is claimed to be queued behind it either.
  assert.equal(await unknown.page.getByText(/more queued/).count(), 0)
})

test("the preview holds one place for the page being captured, the count is the status's, and nothing on the tile spins", async () => {
  const t = await withRunning(reference({ status: "capturing", mode: "crawl", maxPages: 10, progress: "Capturing 4/10: /pricing" }))
  const pending = t.page.locator("[data-slot=skeleton]").filter({ hasText: /pricing$/ })
  await pending.waitFor()
  await card(t).getByText("4 of 10 pages").waitFor()
  assert.equal(await t.page.locator("[data-slot=skeleton]").count(), 1, "one page is being captured")
  const looks = await pending.evaluateAll((els) => els.map((el) => { const s = getComputedStyle(el); return [el.className, s.animationName, s.borderStyle].join("|") }))
  assert.match(looks[0]!, /skeleton-breathe/)
  assert.equal(await pending.locator("[data-slot=spinner], svg").count(), 0)

  // The card's own spinner (the Snip button, Starting…) breathes instead of turning under reduced motion.
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  const breathing = await t.page.evaluate(() => {
    const el = document.createElement("div")
    el.className = "spinner"
    document.body.append(el)
    const name = getComputedStyle(el).animationName
    el.remove()
    return name
  })
  assert.equal(breathing, "spinner-breathe")
})

test("in the site, the capture pill shows how far it has got only when the crawl's total is known", async () => {
  const share = async (progress: string) => {
    const r = reference({ id: "ref1", status: "capturing", mode: "crawl", maxPages: 25, progress })
    const t = await app.session({ state: { references: { ref1: r } } })
    await t.goto("/?site=ref1")
    await t.page.getByRole("button", { name: "Pause" }).waitFor()
    return t.page.getByRole("progressbar", { name: "Pages captured" }).getAttribute("aria-valuenow")
  }
  assert.equal(await share("Capturing 5/10: /pricing"), "40")
  assert.equal(await share("Capturing page 1: /"), null, "without a total the bar sweeps")
})

test("cancelling says what was kept once: the receipt stays and no toast repeats it, in the website view and on home, stopped or failed", async () => {
  const toasts = (t: Awaited<ReturnType<typeof withRunning>>) => t.page.locator("[data-message]")
  const cases = [
    { where: "/?site=ref1", ended: { status: "ready", cancelled: true, stopped: true }, receipt: "Stopped · 2 pages kept" },
    { where: "/", ended: { status: "ready", cancelled: true, stopped: true }, receipt: "Stopped · 2 pages kept" },
    { where: "/?site=ref1", ended: { status: "failed", error: STOPPED_EMPTY, pageCount: 0 }, receipt: "You stopped this capture before any pages were saved." },
    { where: "/", ended: { status: "failed", error: STOPPED_EMPTY, pageCount: 0 }, receipt: "You stopped this capture before any pages were saved." },
  ] as const
  for (const c of cases) {
    const ref = reference({ status: "capturing", mode: "crawl", maxPages: 10, pageCount: 2, keptPages: 0, captureRun: 2, progress: "Capturing 3/10: /pricing" })
    const t = await withRunning(ref)
    t.on("POST", "/api/references/ref1/cancel", () => {
      t.state.references.ref1 = { ...ref, progress: null, ...c.ended } as Reference
      return { json: t.state.references.ref1 }
    })
    if (c.where !== "/") await t.goto(c.where)
    await t.page.getByRole("button", { name: "Cancel", exact: true }).first().click()
    await t.page.getByText(c.receipt, { exact: true }).first().waitFor()
    await sleep(600)
    assert.equal(await t.page.getByText(c.receipt, { exact: true }).count(), 1, `${c.where} ${c.ended.status}: one ${c.receipt}`)
    assert.equal(await toasts(t).count(), 0, `${c.where} ${c.ended.status}: no toast beside the receipt`)
    await t.page.close()
  }
})

test("cancelling the capture the card shows while another runs leaves the card to that one and says once what the cancel kept", async () => {
  const ended = [
    [{ status: "ready", cancelled: true, stopped: true }, "Stopped · 2 pages kept"],
    [{ status: "failed", error: STOPPED_EMPTY, pageCount: 0 }, "Stopped example.com before any pages were saved"],
  ] as const
  for (const [after, said] of ended) {
    const other = reference({ id: "ref2", domain: "linear.app", url: "https://linear.app/", status: "capturing", mode: "crawl", maxPages: 10, pageCount: 1, claimedAt: "2026-01-01T00:00:00.000Z", progress: "Capturing 2/10: /about" })
    const ref = reference({ status: "capturing", mode: "crawl", maxPages: 10, pageCount: 2, keptPages: 0, captureRun: 2, claimedAt: "2026-01-02T00:00:00.000Z", progress: "Capturing 3/10: /pricing" })
    const t = await app.session({ state: { references: { ref1: ref, ref2: other } } })
    t.on("GET", "/api/references", (req) => (req.query.get("status") === "capturing" ? { json: { items: [t.state.references.ref2, t.state.references.ref1].filter((r) => r.status === "capturing"), nextCursor: null } } : undefined))
    t.on("POST", "/api/references/ref1/cancel", () => {
      t.state.references.ref1 = { ...ref, progress: null, ...after } as Reference
      return { json: t.state.references.ref1 }
    })
    await t.goto("/")
    await card(t).getByText(ref.domain).first().waitFor()
    await card(t).getByRole("button", { name: "Cancel", exact: true }).click()
    await t.page.getByText(said, { exact: true }).first().waitFor()
    await card(t).getByText("linear.app").first().waitFor()
    await sleep(600)
    assert.equal(await t.page.getByText(said, { exact: true }).count(), 1, `${after.status}: said once`)
    await t.page.close()
  }
})
