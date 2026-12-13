// Builds the homepage's sample library from a running local Snip: the hero window's canvas (sprite sheets and the far
// view layout the app itself computes) and the read-only data its inspector opens, all from one capture so they match.
//
//   node --import tsx web/scripts/sample-library.ts http://localhost:5173
//
// What ships is limited to what the public site may show of other companies' sites: screenshots, section images,
// extracted token values, section names, asset thumbnails with their metadata, and one short recording. Page HTML,
// stylesheets, font files and original asset files stay out (THIRD_PARTY_NOTICES.md lists the sources).
import { createHash } from "node:crypto"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import sharp from "sharp"
import { farLayout } from "../src/components/canvas/far-view.ts"
import { layoutHome, PLAZA, type HomeItem } from "../src/components/canvas/home-layout.ts"
import type { Animation, Page, PageAsset, Reference } from "../src/lib/api.ts"

const SITES = [
  { domain: "linear.app", title: "Linear", pages: "all" },
  { domain: "mistral.ai", title: "Mistral", pages: "home" },
  { domain: "vercel.com", title: "Vercel", pages: "home" },
] as const
/** The one recording that ships: a two-second hover on a card. */
const RECORDING = { domain: "linear.app", path: "/customers", kind: "hover", width: 432 }

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
// Files go in a folder named by their contents, so a new export never meets the old one in a cache.
const outRoot = path.join(web, "public/site/sample")
const outFiles = path.join(outRoot, "next")
const outData = path.join(web, "src/components/site/sample-library.json")
const base = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "")
const get = async <T>(p: string): Promise<T> => {
  const res = await fetch(base + p)
  if (!res.ok) throw new Error(p + ": " + res.status)
  return (await res.json()) as T
}
const file = async (key: string) => {
  const res = await fetch(base + "/files/" + key)
  if (!res.ok) throw new Error(key + ": " + res.status)
  return Buffer.from(await res.arrayBuffer())
}

let bytes = 0
const shipped: string[] = []
const version = createHash("sha256")
async function save(name: string, data: Buffer | Promise<Buffer>) {
  const buf = await data
  version.update(name).update(buf)
  await mkdir(path.dirname(path.join(outFiles, name)), { recursive: true })
  await writeFile(path.join(outFiles, name), buf)
  bytes += buf.length
  shipped.push(name)
  return name
}
const webp = (key: string, width: number, quality = 72) => file(key).then((b) => sharp(b).resize({ width, withoutEnlargement: true }).webp({ quality, effort: 6 }).toBuffer())

/** Token values only: colours, type names and sizes, spacing, radii and shadows. No CSS, keyframes or font files. */
const tokensOf = (t: Page["tokens"]) =>
  t && { colors: t.colors, fonts: t.fonts, fontSizes: t.fontSizes, spacing: t.spacing, radii: t.radii, shadows: t.shadows, transitions: [], keyframes: [], cssVariables: [], motion: null }

/** A site icon as a PNG: .ico files hold PNG or 32-bit bitmap images; the largest one is used. */
async function iconPng(buf: Buffer) {
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return sharp(buf).resize(64, 64).png().toBuffer()
  const entries = Array.from({ length: buf.readUInt16LE(4) }, (_, i) => ({ size: buf.readUInt32LE(6 + i * 16 + 8), at: buf.readUInt32LE(6 + i * 16 + 12), w: buf[6 + i * 16] || 256 }))
  const e = entries.sort((a, b) => b.w - a.w)[0]!
  const img = buf.subarray(e.at, e.at + e.size)
  if (img.readUInt32BE(0) === 0x89504e47) return sharp(img).resize(64, 64).png().toBuffer()
  const w = img.readInt32LE(4), h = img.readInt32LE(8) / 2, bpp = img.readUInt16LE(14), header = img.readUInt32LE(0)
  if (bpp !== 32) throw new Error("Unsupported icon: " + bpp + " bits")
  const rgba = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const src = header + ((h - 1 - y) * w + x) * 4, dst = (y * w + x) * 4
      rgba[dst] = img[src + 2]!
      rgba[dst + 1] = img[src + 1]!
      rgba[dst + 2] = img[src]!
      rgba[dst + 3] = img[src + 3]!
    }
  return sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).resize(64, 64).png().toBuffer()
}

const refs = (await get<{ items: Reference[] }>("/api/references?limit=100")).items
const library: { reference: Reference; pages: Page[]; animations: Animation[]; assets: Record<string, PageAsset[]> }[] = []
const tiles: { key: string; site: number; aspect: number; image: () => Promise<Buffer>; label: string; kind: "page" | "section" }[] = []

await rm(outRoot, { recursive: true, force: true })
for (const [s, site] of SITES.entries()) {
  const ref = refs.find((r) => r.domain === site.domain && r.status === "ready")
  if (!ref) throw new Error("No ready capture of " + site.domain + " in " + base)
  const detail = await get<{ reference: Reference; pages: Page[]; animations: Animation[] }>("/api/references/" + ref.id)
  const chosen = detail.pages.filter((p) => site.pages === "all" || p.ord === Math.min(...detail.pages.map((q) => q.ord))).sort((a, b) => a.ord - b.ord)
  const dir = site.domain.replace(/\W+/g, "-")
  const pages: Page[] = []
  const assets: Record<string, PageAsset[]> = {}
  for (const [n, p] of chosen.entries()) {
    const at = dir + "/p" + n
    const sections = []
    for (const [i, sec] of p.sections.entries()) {
      const key = await save(at + "/section-" + i + ".webp", webp(sec.key, 800))
      sections.push({ kind: sec.kind, label: sec.label, y: sec.y, height: sec.height, key })
      tiles.push({ key: "section:" + p.id + ":" + i, site: s, aspect: Math.min(4, Math.max(0.64, (p.desktopWidth ?? 1440) / sec.height)), image: () => file(sec.key), label: sec.label, kind: "section" })
    }
    const page: Page = {
      ...p,
      desktopKey: p.desktopKey && (await save(at + "/desktop.webp", webp(p.desktopKey, 960, 70))),
      desktopThumbKey: p.desktopThumbKey && (await save(at + "/desktop-thumb.webp", webp(p.desktopThumbKey, 480))),
      mobileKey: p.mobileKey && (await save(at + "/mobile.webp", webp(p.mobileKey, 390, 70))),
      mobileThumbKey: p.mobileThumbKey && (await save(at + "/mobile-thumb.webp", webp(p.mobileThumbKey, 240))),
      snapshotKey: null,
      stylesKey: null,
      altScheme: null,
      tokens: tokensOf(p.tokens),
      sections,
      collectionIds: [],
      signedIn: false,
    }
    pages.push(page)
    const desktop = p.desktopKey
    if (desktop) tiles.push({ key: "page:" + p.id, site: s, aspect: 0.8, image: () => file(desktop), label: p.title || p.path, kind: "page" })
    // Thumbnails and metadata; no original files, and no fonts.
    const items = (await get<{ items: PageAsset[] }>("/api/pages/" + p.id + "/assets")).items.filter((a) => a.role !== "font")
    assets[p.id] = []
    for (const a of items) {
      const thumb = a.thumbKey ?? (a.key && /^image\/(png|jpeg|webp|gif|avif|svg\+xml)$/.test(a.mime) ? a.key : null)
      const thumbKey = thumb ? await save(at + "/assets/" + a.id + ".webp", file(thumb).then((b) => sharp(b, { density: 144 }).resize({ width: 160, height: 160, fit: "inside", withoutEnlargement: true }).webp({ quality: 74 }).toBuffer())).catch(() => null) : null
      assets[p.id]!.push({ ...a, key: null, thumbKey, url: null })
    }
    page.assetCount = assets[p.id]!.length
  }
  const pick = detail.animations.find((a) => site.domain === RECORDING.domain && a.kind === RECORDING.kind && a.width === RECORDING.width && chosen.find((p) => p.id === a.pageId)?.path === RECORDING.path)
  const animations: Animation[] = []
  if (pick) {
    const poster = pick.meta?.frames?.[0]?.key
    animations.push({
      ...pick,
      gifKey: await save(dir + "/recording.webm", file(pick.gifKey)),
      sheetKey: null,
      // The recorded element's CSS selector is the site's own markup: left out.
      selector: null,
      meta: pick.meta && { ...pick.meta, frames: poster ? [{ ...pick.meta.frames[0]!, key: await save(dir + "/recording-poster.webp", webp(poster, pick.width * 2)) }] : [], sheet: undefined, observedStyles: undefined, motion: pick.meta.motion?.map(({ target: _, ...m }) => m), keyFrames: pick.meta.keyFrames && { ...pick.meta.keyFrames, sheet: undefined } },
    } as Animation)
  }
  const favicon = ref.favicon && (await save(dir + "/favicon.png", file(ref.favicon).then(iconPng)))
  const reference: Reference = {
    ...detail.reference,
    description: null,
    runUrl: null,
    error: null,
    favicon: favicon || null,
    coverKey: pages[0]?.desktopThumbKey ?? null,
    previewKeys: pages.slice(0, 3).map((p) => p.desktopThumbKey).filter((k): k is string => !!k),
    pageCount: pages.length,
    animationCount: animations.length,
    tokens: tokensOf(detail.reference.tokens),
    collectionIds: [],
    notes: null,
    options: null,
    shareSignedIn: false,
  }
  library.push({ reference, pages, animations, assets })
}

// The hero's canvas: the app's own home layout and far view over these saves, drawn from two sprite sheets.
const items: HomeItem[] = tiles.map((t) => ({ key: t.key, aspect: t.aspect, site: "domain:" + SITES[t.site]!.domain }))
const { tiles: placed } = layoutHome(items, PLAZA)
const far = farLayout(placed, (t) => items[t.index]!.site!)
const sheets: { name: string; width: number; rects: Record<string, number[]> }[] = [
  { name: "pages", width: 480, rects: {} },
  { name: "sections", width: 320, rects: {} },
]
for (const sheet of sheets) {
  const own = tiles.filter((t) => (sheet.name === "pages") === (t.kind === "page"))
  const cols = 1920 / sheet.width
  const heights = new Array(cols).fill(0)
  const parts: sharp.OverlayOptions[] = []
  for (const t of own) {
    const h = Math.round(sheet.width / t.aspect)
    const c = heights.indexOf(Math.min(...heights))
    const img = await sharp(await t.image()).resize({ width: sheet.width, height: h, fit: "cover", position: "top" }).toBuffer()
    sheet.rects[t.key] = [c * sheet.width, heights[c], sheet.width, h]
    parts.push({ input: img, left: c * sheet.width, top: heights[c] })
    heights[c] += h
  }
  const height = Math.max(...heights)
  const out = await sharp({ create: { width: 1920, height, channels: 3, background: "#ffffff" } }).composite(parts).webp({ quality: 60, effort: 6 }).toBuffer()
  await save("atlas-" + sheet.name + ".webp", Promise.resolve(out))
  ;(sheet as { height?: number }).height = height
}

// Every file key the inspector can read must be a file this export wrote: nothing else of a capture may slip through.
const read = { references: Object.fromEntries(library.map(({ assets, ...d }) => [d.reference.id, d])), assets: Object.fromEntries(library.flatMap((d) => Object.entries(d.assets))) }
const written = new Set(shipped)
JSON.stringify(read, (k, v) => {
  if (/key$/i.test(k) && typeof v === "string" && !written.has(v)) throw new Error("Not exported, but named in the library: " + k + " " + v)
  if (k === "keys" || k === "previewKeys" || k === "sectionKeys") for (const x of v ?? []) if (typeof x === "string" && !written.has(x)) throw new Error("Not exported: " + x)
  return v
})
await save("library.json", Promise.resolve(Buffer.from(JSON.stringify(read))))
const hash = version.digest("hex").slice(0, 10)
await rename(outFiles, path.join(outRoot, hash))
const served = "/site/sample/" + hash + "/"
const recorded = library.flatMap((d) => d.animations)[0]
const data = {
  // The page carrying the one recording: the canvas rests on it, so the first page a visitor opens has every tab filled.
  recording: recorded ? "page:" + recorded.pageId : null,
  base: served,
  sites: SITES.map((s, i) => ({ domain: s.domain, title: s.title, id: library[i]!.reference.id, favicon: library[i]!.reference.favicon, home: "page:" + library[i]!.pages[0]!.id })),
  sheets: sheets.map((s) => ({ src: served + "atlas-" + s.name + ".webp", w: 1920, h: (s as { height?: number }).height! })),
  // [key, x, y, height, disc, label, sheet, ...its rectangle on that sheet]
  tiles: placed.map((t, i) => {
    const sheet = sheets.findIndex((s) => t.key in s.rects)
    return [t.key, far.geometry.x[i], far.geometry.y[i], far.geometry.h[i], far.disc[i], tiles.find((x) => x.key === t.key)!.label, sheet, ...sheets[sheet]!.rects[t.key]!]
  }),
  discs: far.discs.map((d) => [d.cx, d.cy, d.r, SITES.findIndex((s) => "domain:" + s.domain === d.site)]),
}
await writeFile(outData, JSON.stringify(data))
console.log(shipped.length + " files, " + Math.round(bytes / 1024) + " KB in web/public/site/sample/" + hash + "; hero layout " + Math.round(JSON.stringify(data).length / 1024) + " KB")
