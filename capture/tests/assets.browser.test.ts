import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { createHash } from "node:crypto"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright"
import sharp from "sharp"
import type { Job, PageUpload } from "../../web/shared/types"
import { validAssets } from "../../web/worker/assets"
import type { SnipApi } from "../src/api"
import { captureJob } from "../src/capture"
import { closeRenderer } from "../src/sheet"
import { UNSAFE_SVG } from "../src/assets"

// A page that uses images every way the DOM parser used to miss: a header logo, an inline sprite, <picture> sizes, a CSS background,
// a quoted data-URL mask, an image inside a web component, a lazy image far down, a video with a poster, a Lottie file loaded by
// script, a CSS-drawn chevron and a tracking pixel. One real capture, then what the Worker would accept.

const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 32" onload="alert(1)"><rect width="120" height="32" fill="#123"/></svg>'
const LOTTIE = JSON.stringify({ v: "5.7.4", fr: 30, ip: 0, op: 60, w: 100, h: 100, layers: [{ ty: 4 }] })
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")

const PAGE = `<!doctype html><title>Assets</title>
<style>
  body { margin: 0; font: 16px system-ui } header { height: 80px; display: flex; align-items: center; gap: 24px; padding: 0 24px }
  section { min-height: 600px; padding: 40px } .bg { background: url("/bg.jpg") center / cover; height: 700px }
  .mask { display: inline-block; width: 20px; height: 20px; background: #333; mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M2 2h20v20H2z'/%3E%3C/svg%3E") }
  button.more::after { content: ""; display: inline-block; width: 10px; height: 10px; border-right: 2px solid #111; border-bottom: 2px solid #111; transform: rotate(45deg); margin-left: 8px }
</style>
<svg style="display:none"><symbol id="star" viewBox="0 0 24 24"><path d="M12 2l3 7h7l-6 4 2 7-6-4-6 4 2-7-6-4h7z"/></symbol></svg>
<header><a href="/" aria-label="Home"><img src="/logo.svg" width="120" height="32" alt="Acme"></a>
  <nav><a href="/x"><svg width="20" height="20"><use href="#star"/></svg> Starred</a> <span class="mask"></span> <button class="more">More</button></nav></header>
<main>
  <section><h1>Hero</h1><picture><source type="image/png" srcset="/hero-400.png 400w, /hero-1600.png 1600w" sizes="800px"><img src="/hero-400.png" width="800" height="450" alt="The product"></picture></section>
  <section class="bg"><h2>Background</h2><shadow-card></shadow-card></section>
  <section><h2>Video</h2><video src="/clip.mp4" poster="/poster.jpg" width="640" height="360" muted></video><img src="/pixel.gif" width="1" height="1" alt=""></section>
  <section style="margin-top: 2400px"><h2>Far down</h2><img src="/lazy.png" loading="lazy" width="300" height="200" alt="Lazy"></section>
</main>
<script>
  customElements.define("shadow-card", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = '<img src="/shadow.png" width="200" height="120" alt="In a component">' } })
  fetch("/anim.json").then(r => r.json())
</script>`

async function withSite(run: (url: string) => Promise<void>) {
  const previous = process.env.ALLOW_PRIVATE_URLS
  process.env.ALLOW_PRIVATE_URLS = "true"
  const raster = (w: number, h: number, color: string, format: "png" | "jpeg") => sharp({ create: { width: w, height: h, channels: 3, background: color } })[format]().toBuffer()
  const files: Record<string, [string, Buffer]> = {
    "/": ["text/html; charset=utf-8", Buffer.from(PAGE)],
    "/logo.svg": ["image/svg+xml", Buffer.from(LOGO)],
    "/hero-400.png": ["image/png", await raster(400, 225, "#4a7", "png")],
    "/hero-1600.png": ["image/png", await raster(1600, 900, "#4a7", "png")],
    "/bg.jpg": ["image/jpeg", await raster(1600, 900, "#a47", "jpeg")],
    "/shadow.png": ["image/png", await raster(200, 120, "#47a", "png")],
    "/lazy.png": ["image/png", await raster(300, 200, "#aa4", "png")],
    "/poster.jpg": ["image/jpeg", await raster(640, 360, "#222", "jpeg")],
    "/clip.mp4": ["video/mp4", Buffer.alloc(4096)],
    "/pixel.gif": ["image/gif", PIXEL],
    "/anim.json": ["application/json", Buffer.from(LOTTIE)],
  }
  const server = http.createServer((req, res) => {
    const file = files[(req.url ?? "/").split("?")[0]!]
    if (!file) return void res.writeHead(404).end()
    res.writeHead(200, { "content-type": file[0] })
    res.end(file[1])
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}/`)
  } finally {
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
    if (previous === undefined) delete process.env.ALLOW_PRIVATE_URLS
    else process.env.ALLOW_PRIVATE_URLS = previous
  }
}

test("a capture keeps every asset the page used, tied to its element and section, and only what the Worker accepts", { timeout: 240_000 }, async (t) => {
  await withSite(async (url) => {
    const browser = await chromium.launch()
    try {
      const capture = async (o: { features?: Job["features"]; budget?: number; signedIn?: boolean } = {}) => {
        const uploads = new Map<string, { body: Buffer; type: string }>()
        const pages: PageUpload[] = []
        const api = {
          control: async () => null,
          progress: async () => {},
          upload: async (key: string, body: Buffer | string, type: string) => { uploads.set(key, { body: Buffer.from(body), type }); return key },
          addPage: async (_id: string, page: PageUpload) => { pages.push(page) },
          complete: async () => {},
        } as unknown as SnipApi
        const job: Job = { id: "assets", url, mode: "single", maxPages: 1, attempt: "a".repeat(32), lease: "b".repeat(32), resume: null, options: o.signedIn ? { signedIn: true } : null,
          features: o.features ?? ["sections", "assets"], assetBudget: o.budget ?? 5 * 1024 ** 3 }
        const started = Date.now()
        await captureJob(browser, api, job)
        assert.equal(pages.length, 1)
        return { uploads, page: pages[0]!, ms: Date.now() - started }
      }

      await t.test("every kind of use is found and classified by role", async () => {
        const { uploads, page } = await capture()
        const prefix = `refs/assets/${"a".repeat(32)}/`
        assert.equal(page.assetsStatus, "collected")
        assert.ok(validAssets(page.assets, prefix), "the Worker would accept every asset")
        const assets = page.assets!
        const by = (pred: (a: (typeof assets)[number]) => boolean) => assets.filter(pred)
        const at = (path: string) => assets.find((a) => a.url?.endsWith(path))
        assert.equal(at("/logo.svg")?.role, "logo")
        // The browser picked one size from the srcset; that one is the image, any other size it loaded is not another asset.
        const hero = assets.filter((a) => /\/hero-\d+\.png$/.test(a.url ?? ""))
        assert.equal(hero.length, 1)
        assert.deepEqual([hero[0]!.role, hero[0]!.alt], ["image", "The product"])
        assert.equal(at("/bg.jpg")?.role, "background")
        assert.equal(at("/bg.jpg")?.source, "css")
        assert.equal(at("/shadow.png")?.alt, "In a component", "found inside the web component")
        assert.equal(at("/lazy.png")?.role, "image", "the lazy image loaded while the page was scrolled")
        assert.equal(at("/clip.mp4")?.role, "video")
        assert.equal(at("/clip.mp4")?.key, null, "a video is kept as its URL")
        assert.ok(at("/clip.mp4")?.thumbKey, "with a preview")
        assert.equal(at("/anim.json")?.role, "animation", "the Lottie file loaded by script")
        assert.equal(at("/anim.json")?.source, "network")
        assert.equal(at("/pixel.gif"), undefined, "the tracking pixel is dropped")
        assert.ok(by((a) => a.source === "svg" && a.role === "icon").length >= 1, "the sprite icon, with its symbol resolved")
        const sprite = by((a) => a.source === "svg" && a.role === "icon")[0]!
        assert.match(uploads.get(sprite.key!)!.body.toString(), /<path d="M12 2l3 7/)
        assert.ok(by((a) => a.source === "css" && a.role === "icon" && a.url === null).length >= 2, "the data-URL mask and the CSS-drawn chevron")
        // Sections follow the page's cuts; the hero is in the section after the header.
        assert.ok(page.sections!.length >= 3)
        const sectionOf = (path: string) => at(path)!.section
        assert.ok(sectionOf("/logo.svg")! < hero[0]!.section! && hero[0]!.section! < sectionOf("/bg.jpg")!, JSON.stringify(assets.map((a) => [a.url, a.section])))
        assert.deepEqual(hero[0]!.rect!.slice(2), [800, 450], "its rendered size")
        // Every stored file is named by its own hash and is what the key says.
        for (const a of assets) {
          if (!a.key) continue
          const file = uploads.get(a.key)!
          assert.equal(createHash("sha256").update(file.body).digest("hex"), a.sha256, a.key)
          assert.equal(file.body.length, a.bytes)
          if (a.mime === "image/svg+xml") assert.ok(!UNSAFE_SVG.test(file.body.toString()), "stored SVG is sanitised")
        }
        assert.ok(!uploads.get(at("/logo.svg")!.key!)!.body.toString().includes("onload"))
      })

      await t.test("a capture with the saved sign-in keeps its assets, for the Worker to mark with the page", async () => {
        const state = join(await mkdtemp(join(tmpdir(), "snip-state-")), "state.json")
        await writeFile(state, JSON.stringify({ cookies: [], origins: [] }))
        const previous = process.env.STORAGE_STATE
        process.env.STORAGE_STATE = state
        const { uploads, page } = await capture({ signedIn: true }).finally(() => {
          if (previous === undefined) delete process.env.STORAGE_STATE
          else process.env.STORAGE_STATE = previous
        })
        assert.equal(page.assetsStatus, "collected")
        assert.ok(page.assets!.length > 0 && page.assets!.every((a) => !a.key || uploads.has(a.key)))
      })

      await t.test("a full library keeps nothing new and says so", async () => {
        const { uploads, page } = await capture({ budget: 0 })
        assert.deepEqual([page.assets, page.assetsStatus], [[], "limit"])
        assert.deepEqual([...uploads.keys()].filter((k) => /\/assets\/[0-9a-f]{64}/.test(k)), [])
      })

      await t.test("a Worker without assets gets none, as before", async () => {
        const { uploads, page } = await capture({ features: ["sections"] })
        assert.ok(!("assets" in page) && !("assetsStatus" in page))
        assert.deepEqual([...uploads.keys()].filter((k) => /\/assets\/[0-9a-f]{64}/.test(k)), [])
      })
    } finally {
      await browser.close()
      await closeRenderer()
    }
  })
})
