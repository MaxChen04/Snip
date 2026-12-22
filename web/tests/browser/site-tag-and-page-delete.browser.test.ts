import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { after, before, test } from "node:test"
import { reference, savedPage, sleep, startApp, until, type App, type Req, type Reply } from "./harness.ts"
import { mockLibrary, type Library } from "./site-library.ts"

const SHOTS_DIR = process.env.SNIP_TAG_DELETE_SHOTS
let app: App

const shot = async (page: import("playwright").Page, name: string) => {
  if (!SHOTS_DIR) return
  await sleep(250)
  await page.screenshot({ path: path.join(SHOTS_DIR, name) })
}

before(async () => {
  if (SHOTS_DIR) fs.mkdirSync(SHOTS_DIR, { recursive: true })
  app = await startApp()
})
after(async () => app?.stop())

const makeLib = (): Library => {
  const sites = [
    { id: "linear", domain: "linear.app", title: "Linear", paths: ["/", "/pricing"] },
    { id: "stripe", domain: "stripe.com", title: "Stripe", paths: ["/", "/billing"] },
    { id: "figma", domain: "figma.com", title: "Figma", paths: ["/"] },
  ]
  const references = sites.map((s, i) =>
    reference({
      id: s.id,
      domain: s.domain,
      url: `https://${s.domain}/`,
      title: s.title,
      pageCount: s.paths.length,
      animationCount: i === 0 ? 1 : 0,
      createdAt: new Date(Date.UTC(2026, 1, 10 - i)).toISOString(),
    }),
  )
  const pages = sites.flatMap((s, i) =>
    s.paths.map((p, j) =>
      savedPage({
        id: `${s.id}-p${j}`,
        referenceId: s.id,
        url: `https://${s.domain}${p}`,
        path: p,
        title: `${s.title} ${p === "/" ? "Home" : p.slice(1)}`,
        ord: j,
        desktopKey: `pages/${s.id}/${j}/desktop.png`,
        desktopThumbKey: `pages/${s.id}/${j}/thumb.png`,
        sections: j === 0 && i === 0 ? [{ kind: "hero", label: "Hero section", y: 0, height: 600, key: `pages/${s.id}/${j}/s0.png` }] : [],
        createdAt: new Date(Date.UTC(2026, 1, 10 - i, 12 - j)).toISOString(),
      }),
    ),
  )
  const animations = [
    {
      id: "linear-a0",
      referenceId: "linear",
      pageId: "linear-p0",
      kind: "scroll" as const,
      label: "Hero parallax",
      selector: null,
      viewport: "desktop" as const,
      gifKey: "anim/linear/0.gif",
      width: 640,
      height: 400,
      sheetKey: null,
      meta: null,
      createdAt: new Date(Date.UTC(2026, 1, 10, 11)).toISOString(),
    },
  ]
  return { references, pages, animations, images: [], crawl: { id: "", done: 0, total: 0, status: "ready" } }
}

const wireLibraryMutations = (lib: Library, opts: { failDeleteRef?: string } = {}) => {
  const base = mockLibrary(lib)
  return (req: Req): Reply | undefined => {
    if (req.method === "DELETE") {
      const refMatch = req.path.match(/^\/api\/references\/([^/]+)$/)
      if (refMatch) {
        const id = refMatch[1]!
        if (opts.failDeleteRef === id) return { status: 500, json: { error: `Failed to delete ${id}` } }
        lib.references = lib.references.filter((r) => r.id !== id)
        lib.pages = lib.pages.filter((p) => p.referenceId !== id)
        lib.animations = lib.animations.filter((a) => a.referenceId !== id)
        return { json: { ok: true } }
      }
      const pageMatch = req.path.match(/^\/api\/pages\/([^/]+)$/)
      if (pageMatch) {
        const id = pageMatch[1]!
        const page = lib.pages.find((p) => p.id === id)
        if (!page) return { status: 404, json: { error: "not found" } }
        lib.pages = lib.pages.filter((p) => p.id !== id)
        lib.animations = lib.animations.filter((a) => a.pageId !== id)
        const remaining = lib.pages.filter((p) => p.referenceId === page.referenceId)
        if (remaining.length === 0) {
          lib.references = lib.references.filter((r) => r.id !== page.referenceId)
          return { json: { ok: true, referenceId: page.referenceId, deletedReference: true } }
        }
        lib.references = lib.references.map((r) => (r.id === page.referenceId ? { ...r, pageCount: remaining.length } : r))
        return { json: { ok: true, referenceId: page.referenceId, deletedReference: false, remainingPages: remaining.length } }
      }
    }
    return base(req)
  }
}

const mountLibrary = (t: Awaited<ReturnType<App["session"]>>, lib: Library, opts: { failDeleteRef?: string } = {}) => {
  const handler = wireLibraryMutations(lib, opts)
  t.on("GET", /^\/api\//, handler)
  t.on("POST", /^\/api\//, handler)
  t.on("DELETE", /^\/api\//, handler)
}

const zoomOutToLabels = async (page: import("playwright").Page) => {
  await page.locator("[data-gallery-tile]").first().waitFor()
  const zoomOut = page.getByRole("button", { name: "Zoom out" })
  for (let i = 0; i < 6; i++) await zoomOut.click()
  await page.locator("[data-site-label]").first().waitFor()
}

test("canvas website tag right-click menu deletes one website and captures screenshot", async () => {
  const lib = makeLib()
  const t = await app.session({ viewport: { width: 1440, height: 900 } })
  mountLibrary(t, lib)
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  await zoomOutToLabels(t.page)

  const linearTag = t.page.locator('[data-site-label="linear.app"]')
  await linearTag.waitFor()
  await linearTag.click({ button: "right" })
  const menu = t.page.getByRole("menu")
  await menu.waitFor()
  await menu.getByRole("menuitem", { name: "Zoom to cluster" }).waitFor()
  await menu.getByRole("menuitem", { name: "Open Linear" }).waitFor()
  await menu.getByRole("menuitem", { name: "Delete linear.app…" }).waitFor()
  await shot(t.page, "tag-context-menu-light.png")

  await menu.getByRole("menuitem", { name: "Delete linear.app…" }).click()
  const dialog = t.page.getByRole("dialog", { name: "Delete linear.app?" })
  await dialog.waitFor()
  await dialog.getByRole("button", { name: "Delete", exact: true }).click()
  await t.page.getByText("Deleted linear.app").waitFor()
  assert.equal(t.count("DELETE", "/api/references/linear"), 1)
  await linearTag.waitFor({ state: "detached" })
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})

test("double-clicking a website tag opens delete confirmation directly without zooming", async () => {
  const lib = makeLib()
  const t = await app.session({ viewport: { width: 1440, height: 900 } })
  mountLibrary(t, lib)
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  await zoomOutToLabels(t.page)

  const figmaTag = t.page.locator('[data-site-label="figma.com"]')
  const canvas = t.page.locator('[aria-roledescription="canvas"]')
  const zoomBefore = await canvas.locator(":scope > div").first().evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a)
  await figmaTag.dblclick()
  const dialog = t.page.getByRole("dialog", { name: "Delete figma.com?" })
  await dialog.waitFor()
  const zoomAfter = await canvas.locator(":scope > div").first().evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a)
  assert.ok(Math.abs(zoomAfter - zoomBefore) < 0.001, `camera should not zoom on double-click (${zoomBefore} -> ${zoomAfter})`)

  await dialog.getByRole("button", { name: "Delete", exact: true }).click()
  await t.page.getByText("Deleted figma.com").waitFor()
  assert.equal(t.count("DELETE", "/api/references/figma"), 1)
  await figmaTag.waitFor({ state: "detached" })
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})

test("Shift-click multi-selects website tags, shows bulk delete bar, confirms, and reports partial failures", async () => {
  const lib = makeLib()
  const t = await app.session({ viewport: { width: 1440, height: 900 } })
  mountLibrary(t, lib, { failDeleteRef: "stripe" })
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  await zoomOutToLabels(t.page)

  const linearTag = t.page.locator('[data-site-label="linear.app"]')
  const stripeTag = t.page.locator('[data-site-label="stripe.com"]')
  await linearTag.click({ modifiers: ["Shift"] })
  await stripeTag.click({ modifiers: ["Shift"] })
  assert.equal(await linearTag.getAttribute("aria-pressed"), "true")
  assert.equal(await stripeTag.getAttribute("aria-pressed"), "true")

  const bar = t.page.getByRole("toolbar", { name: "2 websites selected" })
  await bar.waitFor()
  await shot(t.page, "tag-bulk-select-light.png")

  // Capture dark mode check of the same state.
  await t.page.evaluate(() => document.documentElement.classList.add("dark"))
  await shot(t.page, "tag-bulk-select-dark.png")
  await t.page.evaluate(() => document.documentElement.classList.remove("dark"))

  // Right-click a selected tag shows bulk menu.
  await linearTag.click({ button: "right" })
  const menu = t.page.getByRole("menu")
  await menu.getByRole("menuitem", { name: "Delete 2 websites…" }).waitFor()
  await t.page.keyboard.press("Escape")
  await menu.waitFor({ state: "detached" })

  // Open bulk confirm dialog from bar.
  await bar.getByRole("button", { name: "Delete" }).click()
  const dialog = t.page.getByRole("dialog", { name: "Delete 2 websites?" })
  await dialog.waitFor()
  await dialog.getByText(/linear\.app.*stripe\.com/).waitFor()
  await shot(t.page, "tag-bulk-confirm-light.png")

  await dialog.getByRole("button", { name: "Delete", exact: true }).click()
  await dialog.waitFor({ state: "detached" })
  await t.page.getByText(/Deleted 1 of 2 websites/).waitFor()
  // Linear succeeded and was removed; Stripe failed and stayed selected.
  assert.equal(t.count("DELETE", "/api/references/linear"), 1)
  assert.equal(t.count("DELETE", "/api/references/stripe"), 1)
  await linearTag.waitFor({ state: "detached" })
  assert.equal(await stripeTag.getAttribute("aria-pressed"), "true")
  await t.page.keyboard.press("Escape")
  await until("selection cleared on Escape", async () => (await stripeTag.getAttribute("aria-pressed")) === "false")
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})

test("SourceChip right-click opens single-site context menu", async () => {
  const lib = makeLib()
  const t = await app.session({ viewport: { width: 1440, height: 900 } })
  mountLibrary(t, lib)
  await t.page.emulateMedia({ reducedMotion: "reduce" })
  await t.goto("/")
  const tile = t.page.locator('[data-gallery-tile="page:linear-p0"]')
  await tile.waitFor()
  await tile.hover()
  const chip = t.page.getByRole("link", { name: "Show everything from linear.app" })
  await chip.waitFor()
  await chip.click({ button: "right" })
  const menu = t.page.getByRole("menu")
  await menu.getByRole("menuitem", { name: "Open Linear" }).waitFor()
  await menu.getByRole("menuitem", { name: "Delete linear.app…" }).waitFor()
  assert.equal(await menu.getByRole("menuitem", { name: "Zoom to cluster" }).count(), 0)
  await t.page.keyboard.press("Escape")
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})

test("ItemInspector exposes Delete page and Delete website across scopes and handles last-page deletion", async () => {
  const lib = makeLib()
  const t = await app.session({ viewport: { width: 1440, height: 900 } })
  mountLibrary(t, lib)
  await t.page.emulateMedia({ reducedMotion: "reduce" })

  // Inside Linear (?site=linear): delete one page via ItemInspector.
  await t.goto("/?site=linear&open=page:linear-p1")
  const dialog = t.page.getByRole("dialog", { name: "Linear pricing" })
  await dialog.waitFor()
  await dialog.getByRole("button", { name: "More actions" }).click()
  const menu = t.page.getByRole("menu")
  await menu.getByRole("menuitem", { name: "Delete page" }).waitFor()
  await menu.getByRole("menuitem", { name: "Delete website" }).waitFor()
  await shot(t.page, "inspector-more-menu-light.png")

  await menu.getByRole("menuitem", { name: "Delete page" }).click()
  const confirmPage = t.page.getByRole("dialog", { name: "Delete /pricing?" })
  await confirmPage.waitFor()
  await confirmPage.getByRole("button", { name: "Delete", exact: true }).click()
  await t.page.getByText("Deleted /pricing").waitFor()
  assert.equal(t.count("DELETE", "/api/pages/linear-p1"), 1)
  await dialog.waitFor({ state: "detached" })
  // Still in Linear site scope because linear-p0 remains.
  assert.equal(new URL(t.page.url()).searchParams.get("site"), "linear")

  // Animation item (with backing pageId) also offers Delete page and Delete website.
  await t.goto("/?site=linear&open=animation:linear-a0")
  const animDialog = t.page.getByRole("dialog", { name: "Hero parallax" })
  await animDialog.waitFor()
  await animDialog.getByRole("button", { name: "More actions" }).click()
  await t.page.getByRole("menuitem", { name: "Delete page" }).waitFor()
  await t.page.getByRole("menuitem", { name: "Delete website" }).waitFor()
  await t.page.keyboard.press("Escape")
  await t.page.keyboard.press("Escape")
  await animDialog.waitFor({ state: "detached" })

  // Now delete the last remaining page from inside ?site=linear via its section inspector -> leaves site scope to /.
  await t.goto("/?site=linear&open=section:linear-p0:0")
  const sectionDialog = t.page.getByRole("dialog", { name: "Hero section" })
  await sectionDialog.waitFor()
  await sectionDialog.getByRole("button", { name: "More actions" }).click()
  await t.page.getByRole("menuitem", { name: "Delete page" }).click()
  const lastConfirm = t.page.getByRole("dialog", { name: "Delete /?" })
  await lastConfirm.getByText(/only saved page of linear\.app/).waitFor()
  await lastConfirm.getByRole("button", { name: "Delete", exact: true }).click()
  await t.page.getByText("Deleted linear.app").waitFor()
  assert.equal(t.count("DELETE", "/api/pages/linear-p0"), 1)
  await until("left deleted site scope", async () => !new URL(t.page.url()).searchParams.get("site"))

  // Open a website item from ?filter=websites -> shows Delete website (and not Delete page).
  await t.goto("/?filter=websites&open=website:stripe")
  const siteDialog = t.page.getByRole("dialog", { name: "Stripe" })
  await siteDialog.waitFor()
  await siteDialog.getByRole("button", { name: "More actions" }).click()
  assert.equal(await t.page.getByRole("menuitem", { name: "Delete page" }).count(), 0)
  await t.page.getByRole("menuitem", { name: "Delete website" }).click()
  const deleteSiteConfirm = t.page.getByRole("dialog", { name: "Delete stripe.com?" })
  await deleteSiteConfirm.getByRole("button", { name: "Delete", exact: true }).click()
  await t.page.getByText("Deleted stripe.com").waitFor()
  assert.equal(t.count("DELETE", "/api/references/stripe"), 1)
  await siteDialog.waitFor({ state: "detached" })
  assert.deepEqual(t.consoleErrors, [])
  await t.page.context().close()
})
