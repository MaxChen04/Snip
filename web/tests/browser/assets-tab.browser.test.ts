// The Assets tab of a page, a section and a website: its grid in page order, the role filters, Save to Images with its link back to
// the page and section, the plain-words states when nothing was kept, and the account menu's asset storage limit.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { PageAsset, SavedImage } from "../../shared/types.ts"
import { gate, image, reference, savedPage, startApp, until, type App } from "./harness.ts"
import { mockLibrary, oneSite, type Library } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const sections = (["header", "hero", "section"] as const).map((kind, i) => ({ kind, label: ["Header", "Hero", "Pricing table"][i]!, y: i * 600, height: 600, key: `pages/page1/s${i}.png` }))

const asset = (id: string, o: Partial<PageAsset> = {}): PageAsset => ({
  id, pageId: "page1", referenceId: "ref1", sha256: id.padEnd(64, "0"), key: `refs/ref1/1/assets/${id}.png`, thumbKey: null, mime: "image/png", bytes: 2048,
  width: 64, height: 64, role: "image", source: "img", url: `https://example.com/${id}.png`, alt: null, section: null, rect: null, visible: true, uses: 1, ...o,
})

const ASSETS = [
  asset("logo", { role: "logo", mime: "image/svg+xml", key: "refs/ref1/1/assets/logo.svg", section: 0, alt: "Example logo", width: 120, height: 32 }),
  asset("menu", { role: "icon", mime: "image/svg+xml", key: "refs/ref1/1/assets/menu.svg", section: 0 }),
  asset("hero", { role: "image", mime: "image/jpeg", section: 1, alt: "A mountain at dawn", width: 1600, height: 900, bytes: 180_000 }),
  asset("clip", { role: "video", mime: "video/mp4", key: null, sha256: null, bytes: 0, thumbKey: "refs/ref1/1/assets/clip-thumb.webp", section: 1 }),
  asset("favicon", { role: "icon", section: null }),
]

/** A website with one page whose assets the Worker answers with, and a saved image list Save to Images adds to. */
async function site(o: { status?: PageAsset["role"] | "collected" | "limit" | null; items?: PageAsset[] } = {}) {
  const r = reference({ id: "ref1", pageCount: 1 })
  const page = savedPage({ id: "page1", title: "Home", sections, assetsStatus: o.status === undefined ? "collected" : (o.status as never), assetCount: (o.items ?? ASSETS).length })
  const lib: Library = oneSite(r, [page])
  const t = await app.session({ state: { references: { ref1: r } }, viewport: { width: 1440, height: 900 } })
  t.on("GET", /^\/api\//, mockLibrary(lib))
  const asked: (string | null)[] = []
  t.on("GET", /^\/api\/pages\/page1\/assets$/, (req) => {
    const section = req.query.get("section")
    asked.push(section)
    const items = (o.items ?? ASSETS).filter((a) => section === null || a.section === Number(section))
    return { json: { status: o.status === undefined ? "collected" : o.status, items } }
  })
  return { t, lib, asked }
}

const tiles = (t: { page: import("playwright").Page }) => t.page.locator("[data-asset]")
const openAssets = async (t: { page: import("playwright").Page }) => {
  await t.page.getByRole("tab", { name: "Assets" }).click()
}

test("a page's assets are grouped under its sections in page order, and the role filters narrow them", async () => {
  const { t } = await site()
  // A real SVG body with a marker: if the app ever put the file's markup into the page, the marker would be there.
  await t.page.route(/\/files\/refs\/ref1\/1\/assets\/logo\.svg$/, (route) =>
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g id="snip-svg-marker"><rect width="10" height="10"/></g></svg>' }),
  )
  await t.goto("/?site=ref1&open=page:page1")
  await openAssets(t)
  await tiles(t).first().waitFor()
  const groups = t.page.getByRole("dialog").locator("section[aria-label]")
  assert.deepEqual(await groups.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))), ["Header", "Hero", "Elsewhere on the page"])
  assert.deepEqual(await groups.evaluateAll((els) => els.map((e) => e.querySelectorAll("[data-asset]").length)), [2, 2, 1])
  // An SVG is only ever an <img src>, never markup in the page.
  assert.equal(await t.page.locator('[data-asset="logo"] img').getAttribute("src"), "/files/refs/ref1/1/assets/logo.svg")
  await until("the logo is drawn", () => t.page.locator('[data-asset="logo"] img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
  assert.equal(await t.page.locator("#snip-svg-marker").count(), 0)
  assert.equal(await t.page.locator('[data-asset="logo"] svg').count(), 0)
  // The video has no file: its preview shows.
  assert.equal(await t.page.locator('[data-asset="clip"] img').getAttribute("src"), "/files/refs/ref1/1/assets/clip-thumb.webp")

  const chips = t.page.getByRole("radiogroup", { name: "Show" }).getByRole("radio")
  assert.deepEqual(await chips.allInnerTexts(), ["All", "Logos", "Icons", "Images", "Motion"], "no Backgrounds filter when there are none")
  await t.page.getByRole("radio", { name: "Icons" }).click()
  await until("only icons", async () => (await tiles(t).count()) === 2)
  assert.deepEqual(await tiles(t).evaluateAll((els) => els.map((e) => e.getAttribute("data-asset"))), ["menu", "favicon"])
  await t.page.getByRole("radio", { name: "Motion" }).click()
  await until("only the video", async () => (await tiles(t).count()) === 1)
  assert.equal(await tiles(t).first().getAttribute("data-asset"), "clip")

  // Role, size and alt are in each tile's name for keyboard and screen readers, and show on hover.
  await t.page.getByRole("radio", { name: "All" }).click()
  const hero = t.page.locator('[data-asset="hero"]')
  assert.match((await hero.getAttribute("aria-label"))!, /^A mountain at dawn\. Image · 1600 × 900 · 176 KB$/)
})

test("All assets puts focus back on the asset that was opened, so Tab carries on through the grid", async () => {
  const { t } = await site()
  await t.goto("/?site=ref1&open=page:page1")
  await openAssets(t)
  await tiles(t).first().waitFor()
  const focused = () => t.page.evaluate(() => {
    const el = document.activeElement
    return el?.getAttribute("data-asset") ?? (el?.getAttribute("role") === "dialog" ? "the dialog" : el?.textContent?.trim() ?? null)
  })
  for (const via of ["keyboard", "pointer"] as const) {
    await t.page.locator('[data-asset="hero"]').focus()
    await t.page.keyboard.press("Enter")
    const back = t.page.getByRole("button", { name: "All assets" })
    await back.waitFor()
    await until("the detail focuses All assets", async () => (await focused()) === "All assets")
    if (via === "keyboard") await t.page.keyboard.press("Enter")
    else await back.click()
    await tiles(t).first().waitFor()
    // The dialog's own focus restore runs a frame after the detail goes; focus must still be on the tile after it.
    await t.page.waitForTimeout(300)
    assert.equal(await focused(), "hero", `${via}: focus returns to the opened asset`)
    await t.page.keyboard.press("Tab")
    assert.equal(await focused(), "clip", `${via}: Tab moves on to the next asset, not back to the top of the dialog`)
  }
})

test("a section's Assets tab asks for that section only, and Found in shows the section on the page", async () => {
  const { t, asked } = await site()
  await t.goto("/?site=ref1&open=section:page1:1")
  await t.page.getByRole("dialog").getByRole("heading", { name: "Hero" }).waitFor()
  await openAssets(t)
  await tiles(t).first().waitFor()
  assert.deepEqual(asked, ["1"])
  assert.deepEqual(await tiles(t).evaluateAll((els) => els.map((e) => e.getAttribute("data-asset"))), ["hero", "clip"])
  assert.equal(await t.page.getByRole("dialog").locator("section[aria-label]").count(), 0, "no group headings inside one section")

  await t.page.locator('[data-asset="hero"]').click()
  await t.page.getByText("Found in").waitFor()
  await t.page.getByRole("button", { name: "Hero", exact: true }).click()
  await until("the section is picked on the page", async () => (await t.page.locator('[data-section="1"]').getAttribute("class"))?.includes("outline-2"))
})

test("an SVG or a video is saved from its raster preview, never from the original file", async () => {
  const badge = asset("badge", { role: "icon", mime: "image/svg+xml", key: "refs/ref1/1/assets/badge.svg", thumbKey: "refs/ref1/1/assets/badge-thumb.png", section: 0 })
  const { t } = await site({ items: [...ASSETS, badge] })
  const files: string[] = []
  const all: string[] = []
  const forms: string[] = []
  t.page.on("request", (req) => {
    const path = new URL(req.url()).pathname
    if (path.startsWith("/files/")) files.push(path), all.push(path)
    if (req.method() === "POST" && path === "/api/images") forms.push(req.postDataBuffer()?.toString("latin1") ?? "")
  })
  t.on("POST", "/api/images", () => ({ status: 201, json: image({ id: `img${forms.length}`, collectionIds: [] }) }))
  await t.goto("/?site=ref1&open=page:page1")
  await openAssets(t)
  for (const id of ["badge", "clip"]) {
    await t.page.locator(`[data-asset="${id}"]`).click()
    files.length = 0
    await t.page.getByRole("button", { name: "Save to Images" }).click()
    await t.page.getByRole("link", { name: "Saved to Images" }).waitFor()
    await t.page.getByRole("button", { name: "All assets" }).click()
  }
  assert.equal(forms.length, 2)
  assert.match(forms[0]!, /name="assetId"\r\n\r\nbadge\r\n/)
  assert.match(forms[1]!, /name="assetId"\r\n\r\nclip\r\n/)
  for (const f of forms) assert.doesNotMatch(f, /<svg/, "no SVG markup is ever uploaded")
  // The last save fetched the video's preview; the SVG's own file was never fetched to save.
  assert.ok(files.includes("/files/refs/ref1/1/assets/clip-thumb.webp"), files.join(", "))
  assert.ok(forms[0]!.includes('filename="badge.png"'), "the SVG went up as its PNG preview")
  assert.ok(!all.includes("/files/refs/ref1/1/assets/badge.svg"), all.join(", "))
})

test("Save to Images uploads the asset with its id, marks it saved, and the image links back to its page and section", async () => {
  const { t, lib } = await site()
  let form = ""
  t.page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/images") form = req.postDataBuffer()?.toString("latin1") ?? ""
  })
  const savedImage: SavedImage = image({ id: "img9", title: "A mountain at dawn", collectionIds: [], source: { assetId: "hero", pageId: "page1", referenceId: "ref1", section: 1, url: "https://example.com/hero.png" } })
  t.on("POST", "/api/images", () => {
    lib.images.push(savedImage)
    return { status: 201, json: savedImage }
  })
  await t.goto("/?site=ref1&open=page:page1")
  await openAssets(t)
  // An SVG with no raster preview is never uploaded as an image: it could carry script.
  await t.page.locator('[data-asset="logo"]').click()
  assert.equal(await t.page.getByRole("button", { name: "Save to Images" }).isDisabled(), true)
  await t.page.getByRole("button", { name: "All assets" }).click()
  await t.page.locator('[data-asset="hero"]').click()
  await t.page.getByRole("button", { name: "Save to Images" }).click()
  const saved = t.page.getByRole("link", { name: "Saved to Images" })
  await saved.waitFor()
  assert.match(form, /name="assetId"\r\n\r\nhero\r\n/, "the upload names the asset it came from")
  // Named for its alt text; the harness serves every file as a PNG, and the type comes from the bytes fetched.
  assert.match(form, /name="file"; filename="A mountain at dawn\.png"/)
  assert.equal(t.count("POST", "/api/images"), 1)

  // The grid marks it, so it isn't saved twice.
  await t.page.getByRole("button", { name: "All assets" }).click()
  assert.match((await t.page.locator('[data-asset="hero"]').getAttribute("aria-label"))!, /Saved to Images$/)
  await t.page.locator('[data-asset="hero"]').click()

  // It is in Images now, and says where it came from.
  await saved.click()
  const from = t.page.getByRole("link", { name: "Home · Hero" })
  await from.waitFor()
  assert.equal(await t.page.getByRole("dialog").getByRole("heading", { name: "A mountain at dawn" }).count(), 1)
  assert.equal(await t.page.getByText("Saved from a page").count(), 1)
  await from.click()
  await until("the section opens in its site", () => new URL(t.page.url()).search === "?site=ref1&open=section%3Apage1%3A1")
  await t.page.getByRole("dialog").getByRole("heading", { name: "Hero" }).waitFor()
})

test("a page captured before Snip kept assets says so, and Re-capture site says it re-captures the whole website", async () => {
  const { t } = await site({ status: null, items: [] })
  await t.goto("/?site=ref1&open=page:page1")
  await openAssets(t)
  await t.page.getByText("Assets weren't kept for pages captured before Snip collected them.").waitFor()
  await t.page.getByRole("button", { name: "Re-capture site" }).click()
  const confirm = t.page.getByRole("dialog", { name: "Re-capture example.com?" })
  await confirm.getByText(/captures the whole website again/).waitFor()
  await confirm.getByRole("button", { name: "Re-capture" }).click()
  await until("re-capture asked for", () => t.count("POST", "/api/references/ref1/recapture") === 1)
})

test("the other states say why in plain words: storage full and nothing found", async () => {
  const cases: [Parameters<typeof site>[0], string, string | null][] = [
    [{ status: "limit", items: [] }, "Asset storage was full when this page was captured.", "Change limit"],
    [{ status: "collected", items: [] }, "No images, icons or videos were found on this page.", null],
  ]
  for (const [o, text, action] of cases) {
    const { t } = await site(o)
    t.on("GET", "/api/assets/storage", () => ({ json: { usedBytes: 5 * 1024 ** 3, limitBytes: 5 * 1024 ** 3, full: true } }))
    await t.goto("/?site=ref1&open=page:page1")
    await openAssets(t)
    await t.page.getByText(text).waitFor()
    assert.equal(await tiles(t).count(), 0)
    if (action) {
      await t.page.getByRole("button", { name: action }).click()
      await t.page.getByRole("dialog", { name: "Asset storage" }).waitFor()
    }
    await t.page.close()
  }
})

test("after raising a full limit, the empty Assets panel's next step is Re-capture site, right there", async () => {
  const GB = 1024 ** 3
  const { t } = await site({ status: "limit", items: [] })
  let storage = { usedBytes: 5 * GB, limitBytes: 5 * GB, full: true }
  t.on("GET", "/api/assets/storage", () => ({ json: storage }))
  t.on("PUT", "/api/assets/storage", (req) => {
    storage = { usedBytes: 5 * GB, limitBytes: req.body.limitBytes, full: req.body.limitBytes <= 5 * GB }
    return { json: storage }
  })
  await t.goto("/?site=ref1&open=page:page1")
  await openAssets(t)
  await t.page.getByText("Asset storage was full when this page was captured.").waitFor()
  await t.page.getByRole("button", { name: "Change limit" }).click()
  const dialog = t.page.getByRole("dialog", { name: "Asset storage" })
  await dialog.getByRole("radio", { name: "10 GB" }).click()
  await dialog.getByRole("button", { name: "Save" }).click()
  await t.page.getByText("Assets weren't kept when this page was captured. There's room for them now.").waitFor()
  assert.equal(await t.page.getByRole("button", { name: "Change limit" }).count(), 0, "Change limit is not offered again")
  await t.page.getByRole("button", { name: "Re-capture site" }).click()
  await t.page.getByRole("dialog", { name: "Re-capture example.com?" }).getByRole("button", { name: "Re-capture" }).click()
  await until("re-capture asked for", () => t.count("POST", "/api/references/ref1/recapture") === 1)
  assert.deepEqual(t.consoleErrors, [])
})

test("Keep none reads as assets turned off, not storage full, and its one action turns them on", async () => {
  const GB = 1024 ** 3
  for (const scope of ["page", "website"] as const) {
    const { t } = await site({ status: "limit", items: [] })
    let storage = { usedBytes: 7 * GB, limitBytes: 0, full: true }
    t.on("GET", "/api/assets/storage", () => ({ json: storage }))
    t.on("PUT", "/api/assets/storage", (req) => {
      storage = { usedBytes: 7 * GB, limitBytes: req.body.limitBytes, full: req.body.limitBytes <= 7 * GB }
      return { json: storage }
    })
    t.on("GET", "/api/references/ref1/assets", () => ({ json: { items: [], total: 0, nextOffset: null, statuses: { limit: 1 }, roles: {} } }))
    await t.goto(scope === "page" ? "/?site=ref1&open=page:page1" : "/?filter=websites&open=website:ref1")
    await openAssets(t)
    await t.page.getByText(scope === "page" ? "Assets are turned off, so this page kept none." : "1 page was captured without assets. Assets are turned off.").waitFor()
    assert.equal(await t.page.getByText(/storage (was|is) full/).count(), 0, "Keep none never reads as full")
    assert.equal(await t.page.getByRole("button", { name: "Change limit" }).count(), 0)
    await t.page.getByRole("button", { name: "Turn on assets" }).click()
    await until("limit set", () => t.count("PUT", "/api/assets/storage") === 1)
    assert.deepEqual(t.list("PUT", "/api/assets/storage")[0]!.body, { limitBytes: 10 * GB }, "the first preset with room past what is used")
    await t.page.getByRole("button", { name: scope === "page" ? "Re-capture site" : "Re-capture", exact: true }).waitFor()
    assert.equal(await t.page.getByRole("button", { name: "Turn on assets" }).count(), 0)
    assert.deepEqual(t.consoleErrors, [])
    await t.page.close()
  }
})

test("while the limit loads, the panel offers no step it might take back, and Turn on keeps a limit raised elsewhere", async () => {
  const GB = 1024 ** 3
  const { t } = await site({ status: "limit", items: [] })
  const hold = gate()
  let storage = { usedBytes: 1 * GB, limitBytes: 0, full: true }
  let reads = 0
  t.on("GET", "/api/assets/storage", async () => {
    if (reads++ === 0) await hold.opened
    return { json: storage }
  })
  await t.goto("/?site=ref1&open=page:page1")
  await openAssets(t)
  await t.page.getByText("Assets weren't kept when this page was captured.", { exact: true }).waitFor()
  assert.equal(await t.page.getByRole("button", { name: /Change limit|Turn on assets|Re-capture/ }).count(), 0, "no step before the limit is known")
  assert.equal(await t.page.getByText(/storage (was|is) full/).count(), 0)
  hold.open()
  await t.page.getByRole("button", { name: "Turn on assets" }).waitFor()
  // Raised in another window meanwhile: Turn on reads it and keeps it.
  storage = { usedBytes: 1 * GB, limitBytes: 25 * GB, full: false }
  await t.page.getByRole("button", { name: "Turn on assets" }).click()
  await t.page.getByRole("button", { name: "Re-capture site" }).waitFor()
  assert.equal(t.count("PUT", "/api/assets/storage"), 0, "a limit raised elsewhere is never replaced")
  assert.deepEqual(t.consoleErrors, [])
})

test("a website's Assets tab lists each file once with the pages using it, and sums up pages without assets", async () => {
  const { t } = await site()
  const seen: string[] = []
  t.on("GET", "/api/references/ref1/assets", (req) => {
    seen.push(req.query.get("role") ?? "")
    const all = [{ ...ASSETS[0]!, pages: 3 }, { ...ASSETS[2]!, pages: 1 }, { ...ASSETS[3]!, pages: 1 }]
    const roles = req.query.get("role")?.split(",")
    const items = roles ? all.filter((a) => roles.includes(a.role)) : all
    return { json: { items, total: items.length, nextOffset: null, statuses: { collected: 2, none: 3, limit: 1 }, roles: { logo: 1, image: 1, video: 1 } } }
  })
  t.on("GET", "/api/assets/storage", () => ({ json: { usedBytes: 5 * 1024 ** 3, limitBytes: 5 * 1024 ** 3, full: true } }))
  await t.goto("/?filter=websites&open=website:ref1")
  await openAssets(t)
  await tiles(t).first().waitFor()
  await t.page.getByText("3 pages were captured before Snip kept assets. Re-capture to get them.").waitFor()
  await t.page.getByText("1 page was captured while asset storage was full.").waitFor()
  assert.match((await t.page.locator('[data-asset="logo"]').getAttribute("aria-label"))!, /Used on 3 pages/)
  assert.deepEqual(await t.page.getByRole("radiogroup", { name: "Show" }).getByRole("radio").allInnerTexts(), ["All", "Logos", "Images", "Motion"])
  await t.page.getByRole("radio", { name: "Motion" }).click()
  await until("Motion asks for both moving roles", () => seen.includes("animation,video"))
  await until("only the video", async () => (await tiles(t).count()) === 1)
  await t.page.locator('[data-asset="clip"]').click()
  // Found in names the page and section and opens them in the site.
  const found = t.page.getByRole("link", { name: "Home · Hero" })
  assert.equal(await found.getAttribute("href"), "/?site=ref1&open=section%3Apage1%3A1")
})

test("the account menu shows asset storage against its limit, says plainly when it is full, and changes the limit", async () => {
  const t = await app.session()
  const GB = 1024 ** 3
  let storage = { usedBytes: 5 * GB, limitBytes: 5 * GB, full: true }
  t.on("GET", "/api/assets/storage", () => ({ json: storage }))
  t.on("PUT", "/api/assets/storage", (req) => {
    storage = { usedBytes: 5 * GB, limitBytes: req.body.limitBytes, full: req.body.limitBytes <= 5 * GB }
    return { json: storage }
  })
  await t.goto("/")
  await t.page.getByRole("button", { name: "Account" }).click()
  const row = t.page.getByRole("menuitem", { name: /^Assets: 5 GB of 5 GB/ })
  await row.waitFor()
  await t.page.getByText("Asset storage is full. New captures keep no assets until you raise the limit.").first().waitFor()
  await row.click()
  const dialog = t.page.getByRole("dialog", { name: "Asset storage" })
  await dialog.waitFor()
  assert.deepEqual(await dialog.getByRole("radio").allInnerTexts(), ["Keep none", "1 GB", "5 GB", "10 GB", "25 GB", "50 GB"])
  assert.equal(await dialog.getByRole("radio", { name: "5 GB", exact: true }).getAttribute("aria-checked"), "true")
  await dialog.getByRole("radio", { name: "10 GB", exact: true }).click()
  await dialog.getByRole("button", { name: "Save" }).click()
  await until("limit saved", () => t.count("PUT", "/api/assets/storage") === 1)
  assert.deepEqual(t.list("PUT", "/api/assets/storage")[0]!.body, { limitBytes: 10 * GB })
  assert.equal(t.count("DELETE", /assets/), 0, "nothing is deleted from here")
  await dialog.waitFor({ state: "detached" })
  await t.page.getByRole("button", { name: "Account" }).click()
  await t.page.getByRole("menuitem", { name: /^Assets: 5 GB of 10 GB/ }).waitFor()
  assert.equal(await t.page.getByText("Asset storage is full.", { exact: false }).count(), 0)
})
