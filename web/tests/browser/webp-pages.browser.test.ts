// Mixed legacy JPEG and new WebP page images across home tiles, page-screens JPEG cache, item inspector, and board export.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { BoardItem, PageWithRef } from "../../shared/types.ts"
import { boardOf, reference, savedPage, startApp, until, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

async function makeImages(t: Awaited<ReturnType<App["session"]>>) {
  const mk = (type: "image/webp" | "image/jpeg", w: number, h: number, color: string) =>
    t.page.evaluate(
      ({ type, w, h, color }) => {
        const c = document.createElement("canvas")
        c.width = w
        c.height = h
        const g = c.getContext("2d")!
        g.fillStyle = color
        g.fillRect(0, 0, w, h)
        g.fillStyle = "#ffffff"
        g.fillRect(20, 20, w - 40, 80)
        return c.toDataURL(type, 0.8)
      },
      { type, w, h, color },
    )
  const decode = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64")
  return {
    webpFull: decode(await mk("image/webp", 640, 1280, "#0b5fff")),
    webpThumb: decode(await mk("image/webp", 320, 200, "#0b5fff")),
    webpMobile: decode(await mk("image/webp", 390, 844, "#00875a")),
    jpgFull: decode(await mk("image/jpeg", 640, 1280, "#d92d20")),
    jpgThumb: decode(await mk("image/jpeg", 320, 200, "#d92d20")),
    jpgDark: decode(await mk("image/jpeg", 640, 1280, "#111827")),
  }
}

test("home tiles and page-screens cache handle mixed WebP and legacy JPEG multi-screen pages", async () => {
  const r = reference({ id: "ref1", domain: "mixed.test", title: "Mixed" })
  const webpPage: PageWithRef = {
    ...savedPage({
      id: "p_webp",
      referenceId: "ref1",
      path: "/webp",
      title: "WebP Page",
      desktopKey: "refs/ref1/a1/p0/desktop.webp",
      desktopThumbKey: "refs/ref1/a1/p0/desktop-thumb.webp",
      desktopWidth: 1440,
      desktopHeight: 2880,
      mobileKey: "refs/ref1/a1/p0/mobile.webp",
      mobileThumbKey: "refs/ref1/a1/p0/mobile-thumb.webp",
      mobileWidth: 585,
      mobileHeight: 1266,
      altScheme: {
        scheme: "dark",
        desktopKey: "refs/ref1/a1/p0/desktop-dark.jpg",
        desktopThumbKey: "refs/ref1/a1/p0/desktop-dark-thumb.jpg",
        desktopWidth: 1440,
        desktopHeight: 2880,
        sectionKeys: [],
      },
    }),
    reference: { id: "ref1", title: "Mixed", domain: "mixed.test", favicon: null },
  }
  const jpgPage: PageWithRef = {
    ...savedPage({
      id: "p_jpg",
      referenceId: "ref1",
      path: "/legacy",
      title: "Legacy Page",
      desktopKey: "refs/ref1/a1/p1/desktop.jpg",
      desktopThumbKey: "refs/ref1/a1/p1/desktop-thumb.jpg",
      desktopWidth: 1440,
      desktopHeight: 2880,
      mobileKey: "refs/ref1/a1/p1/mobile.jpg",
      mobileThumbKey: "refs/ref1/a1/p1/mobile-thumb.jpg",
      mobileWidth: 585,
      mobileHeight: 1266,
    }),
    reference: { id: "ref1", title: "Mixed", domain: "mixed.test", favicon: null },
  }

  const sectionPage: PageWithRef = {
    ...savedPage({
      id: "p_sec_webp",
      referenceId: "ref1",
      path: "/sections-webp",
      title: "WebP Sections",
      desktopKey: "refs/ref1/a1/p2/desktop.webp",
      desktopThumbKey: "refs/ref1/a1/p2/desktop-thumb.webp",
      desktopWidth: 1440,
      desktopHeight: 1800,
      sections: [
        { kind: "hero", label: "Hero", y: 0, height: 900, key: "refs/ref1/a1/p2/section-0.webp", thumbKey: "refs/ref1/a1/p2/section-0-thumb.webp" },
        { kind: "section", label: "Details", y: 900, height: 900, key: "refs/ref1/a1/p2/section-1.webp" },
      ],
      altScheme: {
        scheme: "dark",
        desktopKey: "refs/ref1/a1/p2/desktop-dark.webp",
        desktopThumbKey: "refs/ref1/a1/p2/desktop-dark-thumb.webp",
        desktopWidth: 1440,
        desktopHeight: 1200,
        sectionKeys: ["refs/ref1/a1/p2/section-0-dark.webp", null],
      },
    }),
    reference: { id: "ref1", title: "Mixed", domain: "mixed.test", favicon: null },
  }

  const t = await app.session({ state: { references: { ref1: r } }, viewport: { width: 1440, height: 900 } })
  const imgs = await makeImages(t)
  const fileMap = new Map<string, { body: Buffer; contentType: string }>([
    ["/files/refs/ref1/a1/p0/desktop.webp", { body: imgs.webpFull, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p0/desktop-thumb.webp", { body: imgs.webpThumb, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p0/mobile.webp", { body: imgs.webpMobile, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p0/mobile-thumb.webp", { body: imgs.webpMobile, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p1/desktop.jpg", { body: imgs.jpgFull, contentType: "image/jpeg" }],
    ["/files/refs/ref1/a1/p1/desktop-thumb.jpg", { body: imgs.jpgThumb, contentType: "image/jpeg" }],
    ["/files/refs/ref1/a1/p0/desktop-dark.jpg", { body: imgs.jpgDark, contentType: "image/jpeg" }],
    ["/files/refs/ref1/a1/p0/desktop-dark-thumb.jpg", { body: imgs.jpgDark, contentType: "image/jpeg" }],
    ["/files/refs/ref1/a1/p2/desktop.webp", { body: imgs.webpFull, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p2/desktop-thumb.webp", { body: imgs.webpThumb, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p2/section-0.webp", { body: imgs.webpFull, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p2/section-0-thumb.webp", { body: imgs.webpThumb, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p2/section-1.webp", { body: imgs.webpFull, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p2/desktop-dark.webp", { body: imgs.webpFull, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p2/desktop-dark-thumb.webp", { body: imgs.webpThumb, contentType: "image/webp" }],
    ["/files/refs/ref1/a1/p2/section-0-dark.webp", { body: imgs.webpFull, contentType: "image/webp" }],
  ])
  await t.page.route(/\/files\//, (route) => {
    const path = new URL(route.request().url()).pathname
    const hit = fileMap.get(path)
    return hit
      ? route.fulfill({ status: 200, contentType: hit.contentType, body: hit.body })
      : route.fulfill({ status: 404, body: "missing" })
  })
  const animWebp = {
    id: "anim_webp",
    referenceId: "ref1",
    pageId: "p_webp",
    kind: "scroll" as const,
    label: "WebP scroll",
    selector: null,
    viewport: "desktop" as const,
    gifKey: "refs/ref1/a1/p0/scroll.webm",
    width: 720,
    height: 450,
    sheetKey: "refs/ref1/a1/p0/scroll-sheet.webp",
    meta: {
      version: 1,
      frameCount: 1,
      playbackMs: 500,
      timing: "synthetic" as const,
      frames: [{ key: "refs/ref1/a1/p0/scroll-f0.webp", width: 640, height: 1280, sourceIndex: 0, playbackMs: 0, captureOffsetMs: null, scrollY: 0, phase: "scroll" as const }],
      sheet: { width: 640, height: 1280, columns: 1 },
      observedStyles: null,
      motion: [],
    },
    createdAt: "2026-12-27T00:00:00.000Z",
    collectionIds: [],
    reference: { id: "ref1", title: "Mixed", domain: "mixed.test", favicon: null },
  }
  const animJpg = {
    ...animWebp,
    id: "anim_jpg",
    pageId: "p_jpg",
    label: "JPEG scroll",
    gifKey: "refs/ref1/a1/p1/scroll.webm",
    sheetKey: "refs/ref1/a1/p1/scroll-sheet.jpg",
    meta: {
      ...animWebp.meta,
      frames: [{ ...animWebp.meta.frames[0]!, key: "refs/ref1/a1/p1/scroll-f0.jpg" }],
    },
  }
  fileMap.set("/files/refs/ref1/a1/p0/scroll-f0.webp", { body: imgs.webpFull, contentType: "image/webp" })
  fileMap.set("/files/refs/ref1/a1/p0/scroll-sheet.webp", { body: imgs.webpFull, contentType: "image/webp" })
  fileMap.set("/files/refs/ref1/a1/p1/scroll-f0.jpg", { body: imgs.jpgFull, contentType: "image/jpeg" })
  fileMap.set("/files/refs/ref1/a1/p1/scroll-sheet.jpg", { body: imgs.jpgFull, contentType: "image/jpeg" })
  t.on("GET", /^\/api\/pages$/, () => ({ json: { items: [webpPage, jpgPage, sectionPage], nextCursor: null } }))
  t.on("GET", /^\/api\/references\/ref1$/, () => ({ json: { reference: r, pages: [webpPage, jpgPage, sectionPage], animations: [animWebp, animJpg] } }))

  await t.goto("/?view=pages")
  await until("page-screens cache populated for both WebP and legacy JPEG", async () => {
    const keys = await t.page.evaluate(async () => {
      const cache = await caches.open("snip-page-screens-v1")
      return (await cache.keys()).map((req) => new URL(req.url).pathname).sort()
    })
    return keys.includes("/files/refs/ref1/a1/p0/desktop.webp") && keys.includes("/files/refs/ref1/a1/p1/desktop.jpg")
  })
  const cacheTypes = await t.page.evaluate(async () => {
    const cache = await caches.open("snip-page-screens-v1")
    const out: Record<string, string | null> = {}
    for (const req of await cache.keys()) {
      const res = await cache.match(req)
      out[new URL(req.url).pathname] = res?.headers.get("content-type") ?? null
    }
    return out
  })
  assert.equal(cacheTypes["/files/refs/ref1/a1/p0/desktop.webp"], "image/jpeg")
  assert.equal(cacheTypes["/files/refs/ref1/a1/p1/desktop.jpg"], "image/jpeg")

  // Item inspector displays WebP desktop, switches to WebP mobile, and toggles legacy JPEG dark scheme.
  await t.goto("/?site=ref1&open=page:p_webp")
  const dialog = t.page.getByRole("dialog")
  const desktopImg = dialog.locator('img[src="/files/refs/ref1/a1/p0/desktop.webp"]')
  await desktopImg.waitFor()
  await until("webp desktop decoded", () => desktopImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 640))

  await dialog.getByRole("radio", { name: "Mobile" }).click()
  const mobileImg = dialog.locator('img[src="/files/refs/ref1/a1/p0/mobile.webp"]')
  await mobileImg.waitFor()
  await until("webp mobile decoded", () => mobileImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 390))

  await dialog.getByRole("radio", { name: "Desktop" }).click()
  await dialog.getByRole("radio", { name: "Dark" }).click()
  const darkImg = dialog.locator('img[src="/files/refs/ref1/a1/p0/desktop-dark.jpg"]')
  await darkImg.waitFor()
  await until("legacy jpeg dark decoded", () => darkImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 640))

  // WebP Family 2 page renders WebP full/thumb/alt-scheme/section crops cleanly.
  await t.goto("/?site=ref1&open=page:p_sec_webp")
  const secDialog = t.page.getByRole("dialog")
  const secDark = secDialog.locator('img[src="/files/refs/ref1/a1/p2/desktop-dark.webp"]')
  await secDark.waitFor()
  await until("webp alt-scheme dark decoded", () => secDark.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 640))
  await secDialog.getByRole("radio", { name: "Light" }).click()
  const secDesktop = secDialog.locator('img[src="/files/refs/ref1/a1/p2/desktop.webp"]')
  await secDesktop.waitFor()
  await until("webp sections page decoded", () => secDesktop.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 640))
  await secDialog.getByRole("radio", { name: "Dark" }).click()
  await t.goto("/?site=ref1&open=section:p_sec_webp:0")
  const sectionImg = t.page.getByRole("dialog").locator('img[src="/files/refs/ref1/a1/p2/section-0-dark.webp"], img[src="/files/refs/ref1/a1/p2/section-0.webp"]').first()
  await sectionImg.waitFor()
  await until("webp section crop decoded", () => sectionImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 640))

  // Item inspector animation preview wires WebP and legacy JPEG posters accurately.
  await t.goto("/?site=ref1&open=animation:anim_webp")
  const webpVideo = t.page.getByRole("dialog").locator('video[poster="/files/refs/ref1/a1/p0/scroll-f0.webp"]')
  await webpVideo.waitFor()
  await t.goto("/?site=ref1&open=animation:anim_jpg")
  const jpgVideo = t.page.getByRole("dialog").locator('video[poster="/files/refs/ref1/a1/p1/scroll-f0.jpg"]')
  await jpgVideo.waitFor()
})

test("board export uses .webp extension for WebP pages and .jpg for legacy JPEG pages", async () => {
  const refSummary = { id: "ref1", title: "Mixed", domain: "mixed.test", favicon: null }
  const makeBoardPage = (id: string, path: string, ext: "webp" | "jpg", x: number): BoardItem => ({
    id,
    kind: "page",
    x,
    y: 0,
    z: 0,
    w: 240,
    h: 160,
    page: {
      ...savedPage({
        id,
        referenceId: "ref1",
        path,
        title: `${ext} page`,
        desktopKey: `refs/ref1/a1/${id}/desktop.${ext}`,
        desktopThumbKey: `refs/ref1/a1/${id}/desktop-thumb.${ext}`,
        desktopWidth: 1440,
        desktopHeight: 900,
      }),
      reference: refSummary,
    },
  })
  const t = await app.session({
    state: {
      boards: {
        board1: boardOf([
          makeBoardPage("p_webp", "/webp", "webp", 0),
          makeBoardPage("p_jpg", "/legacy", "jpg", 320),
        ]),
      },
    },
  })
  await t.page.route(/\/files\//, (route) => route.fulfill({ status: 200, contentType: "application/octet-stream", body: Buffer.from("ok") }))
  await t.page.addInitScript(() => {
    ;(window as unknown as { __downloads: { href: string; download: string }[] }).__downloads = []
    const origClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute("download")) {
        ;(window as unknown as { __downloads: { href: string; download: string }[] }).__downloads.push({
          href: this.getAttribute("href") ?? "",
          download: this.download,
        })
        return
      }
      return origClick.call(this)
    }
  })

  await t.goto("/b/board1")
  const triggerExport = async (key: string) => {
    const node = t.page.locator(`[data-key="page:${key}"]`)
    await node.waitFor()
    await node.click({ button: "right" })
    await t.page.getByRole("menuitemradio", { name: "Pro" }).click()
    await t.page.getByRole("menuitem", { name: /Export/ }).click()
  }
  await triggerExport("p_webp")
  await triggerExport("p_jpg")

  const downloads = await t.page.evaluate(() => (window as unknown as { __downloads: { href: string; download: string }[] }).__downloads)
  assert.deepEqual(downloads, [
    { href: "/files/refs/ref1/a1/p_webp/desktop.webp", download: "mixed.test-webp.webp" },
    { href: "/files/refs/ref1/a1/p_jpg/desktop.jpg", download: "mixed.test-legacy.jpg" },
  ])
})
