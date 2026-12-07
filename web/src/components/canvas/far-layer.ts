import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { LENS_DIM, LENS_SHOWN, LENS_PREVIEW_RADIUS, LENS_RADIUS, LENS_SIZE, LENS_SPRING, lensTargets, pickTile, springCoefficients, type Geometry, type Point } from "./fisheye"
import { BAND_ZOOM, CAMERA_SPRING, discRoom, discZoom, farLayout, floorZoom, frameCentre, GHOST_PAD, HANDOVER_ZOOM, isFar, LEAVE_SHARE, lensGate, PITCH, SHARP_SIZES, SMALL_W, sourceFor, type Disc } from "./far-view"
import { COLUMN, type Placement, type Rect } from "./home-layout"
import { CUT_FADE_FROM } from "./types"
import { MAX_ZOOM, type CanvasView, type InfiniteCanvasHandle } from "./infinite-canvas"

/** fade: a page cut at its tile's height, which fades out at the bottom as its DOM tile does (see isCutPage). */
export type FarImage = { src: string; fit: "top" | "center" | "contain"; fade?: boolean } | null
/** A hit on a disc but not on one of its saves (the gap between them, its rim). */
export const DISC_HIT = "disc:"

// Each tile's drawn offset, scale and opacity as springs: value and velocity per channel.
const CHANNELS = 4
const STRIDE = CHANNELS * 2
const REST = [0, 0, 1, 1] as const
const EPSILON = [0.05, 0.05, 0.0005, 0.002] as const
/** The small copies are packed on pages of ATLAS px. */
const ATLAS = 2048
const LOADING = 12
/** Sharper copies: at most this many decoded pixels kept, this many loading at once, and this many px uploaded a frame. */
const SHARP_BUDGET = 24e6
const SHARP_LOADING = 6
const UPLOAD_PER_FRAME = 1.5e6
/** Small copies of saves no longer loaded that are kept before the atlas starts over. */
const PRUNE_AT = 256

type Small = { page: number; x: number; y: number; w: number; h: number }
/** A save's small copy, and the width of its tile's crop in the stored file (the sharpest source there is). */
type Entry = { small?: Small; natural?: number; failed?: boolean }
/** A sharper copy, and the decoded pixels it holds against the budget (none once it failed). */
type Sharp = { bitmap: ImageBitmap | null; width: number; pixels: number; failed: boolean; shown: boolean; used: number }
type Ask = { src: string; fit: string; aspect: number; width: number; priority: number }

/** The crop of a source image a tile of this aspect shows, in source px (as its DOM tile crops it). */
function crop(iw: number, ih: number, aspect: number, fit: string) {
  if (fit === "contain" || !iw || !ih) return { sx: 0, sy: 0, sw: iw, sh: ih }
  if (iw / ih > aspect) {
    const sw = ih * aspect
    return { sx: (iw - sw) / 2, sy: 0, sw, sh: ih }
  }
  const sh = iw / aspect
  return { sx: 0, sy: fit === "center" ? (ih - sh) / 2 : 0, sw: iw, sh }
}

/** A file's size in px, from its header: an image's load event comes before any decode. */
function sizeOf(src: string) {
  return new Promise<{ w: number; h: number }>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = reject
    img.src = src
  })
}

/**
 * A copy of the part of a file a tile of this aspect shows, at most width px wide, and that part's width in the file.
 * Decoded from bytes off the main thread: cutting from an image element re-decodes on it, a frame or three for a long page.
 */
async function cutFrom(src: string, aspect: number, fit: string, width: number) {
  const [size, blob] = await Promise.all([sizeOf(src), fetch(src).then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))])
  const c = crop(size.w, size.h, aspect, fit)
  const w = Math.min(width, Math.round(c.sw)), h = Math.max(1, Math.round((w * c.sh) / c.sw))
  const bitmap = await createImageBitmap(blob, Math.round(c.sx), Math.round(c.sy), Math.round(c.sw), Math.round(c.sh), { resizeWidth: w, resizeHeight: h, resizeQuality: "high" })
  return { bitmap, natural: Math.round(c.sw) }
}

/**
 * The far view's images, cropped as each DOM tile crops its file. Every save keeps a SMALL_W copy on a few atlas pages,
 * so hundreds draw from a handful of textures; a save drawn wider gets a sharper copy (see sourceFor). Keyed by file.
 */
class Thumbnails {
  pages: HTMLCanvasElement[] = []
  private shelves: { page: number; y: number; h: number; x: number }[] = []
  private bottom = 0
  entries = new Map<string, Entry>()
  private sharp = new Map<string, Sharp>()
  private sharpPixels = 0
  private sharpLoading = 0
  private asks = new Map<string, Ask>()
  private queue: { src: string; fit: string; aspect: number; key: string }[] = []
  private queued = new Set<string>()
  private active = 0
  /** Bumped when the atlas starts over, so a load that began before lands nowhere. */
  private generation = 0
  /** The draw this is, and the pixels uploaded in it: a copy used in this draw is never let go for another. */
  frame = 0
  uploaded = 0
  /** Whether this draw left a ready copy for the next one (the uploads were full). */
  deferred = false
  constructor(private onReady: () => void) {}

  private place(w: number, h: number): Small {
    const bucket = Math.ceil(h / 16) * 16
    let shelf = this.shelves.find((s) => s.page === this.pages.length - 1 && s.h === bucket && s.x + w <= ATLAS)
    if (!shelf) {
      if (!this.pages.length || this.bottom + bucket > ATLAS) {
        const page = document.createElement("canvas")
        page.width = page.height = ATLAS
        this.pages.push(page)
        this.bottom = 0
      }
      shelf = { page: this.pages.length - 1, y: this.bottom, h: bucket, x: 0 }
      this.bottom += bucket + 2
      this.shelves.push(shelf)
    }
    const at = { page: shelf.page, x: shelf.x, y: shelf.y, w, h }
    shelf.x += w + 2
    return at
  }

  /** Bytes of decoded image the far view holds: the atlas pages and the sharper copies. */
  bytes() {
    return this.pages.length * ATLAS * ATLAS * 4 + this.sharpPixels * 4
  }

  request(image: NonNullable<FarImage>, aspect: number) {
    const id = `${image.src}|${aspect.toFixed(3)}`
    if (this.entries.has(id) || this.queued.has(id)) return
    this.queued.add(id)
    this.queue.push({ src: image.src, fit: image.fit, aspect, key: id })
    this.pump()
  }
  get(image: NonNullable<FarImage>, aspect: number) {
    return this.entries.get(`${image.src}|${aspect.toFixed(3)}`)
  }
  private pump() {
    while (this.active < LOADING && this.queue.length) {
      const job = this.queue.shift()!
      const generation = this.generation
      this.active++
      const w = SMALL_W, h = Math.max(1, Math.round(SMALL_W / job.aspect))
      const load = job.fit === "contain"
        ? (() => {
            const img = new Image()
            img.decoding = "async"
            img.src = job.src
            return img.decode().then(() => ({ img, bitmap: null, natural: SMALL_W }))
          })()
        : cutFrom(job.src, job.aspect, job.fit, w).then(({ bitmap, natural }) => ({ img: null, bitmap, natural }))
      load.then(({ img, bitmap, natural }) => {
        if (generation !== this.generation) return bitmap?.close()
        const small = this.place(w, h)
        const ctx = this.pages[small.page]!.getContext("2d")!
        ctx.imageSmoothingQuality = "high"
        if (img) {
          // A small hover recording sits letterboxed with 16 px of padding, as in its DOM tile.
          const pad = (16 * w) / COLUMN
          const s = Math.min((w - 2 * pad) / img.naturalWidth, (h - 2 * pad) / img.naturalHeight)
          const dw = img.naturalWidth * s, dh = img.naturalHeight * s
          ctx.drawImage(img, small.x + (w - dw) / 2, small.y + (h - dh) / 2, dw, dh)
        } else if (bitmap) {
          // Resized by averaging, not sampling: a 960 px capture drawn at 128 px otherwise shimmers.
          ctx.drawImage(bitmap, small.x, small.y, w, h)
          bitmap.close()
        }
        this.entries.set(job.key, { small, natural })
      }, () => { if (generation === this.generation) this.entries.set(job.key, { failed: true }) }).finally(() => {
        this.queued.delete(job.key)
        this.active--
        this.onReady()
        this.pump()
      })
    }
  }

  /**
   * The sharpest copy of a save that is ready and fits this draw's uploads, at least `width` px wide if one exists. Asks
   * for the copy that would be (made after the draw, in priority order: lower first). Returns null for the small copy.
   */
  best(image: NonNullable<FarImage>, aspect: number, width: number, priority: number): Sharp | null {
    const base = `${image.src}|${aspect.toFixed(3)}|`
    let found: Sharp | null = null
    for (const w of [width, ...SHARP_SIZES.filter((s) => s !== width).sort((a, b) => b - a)]) {
      const hit = this.sharp.get(base + w)
      if (!hit?.bitmap || (w < width && found)) continue
      if (!hit.shown && this.uploaded + w * (w / aspect) > UPLOAD_PER_FRAME) {
        this.deferred = true
        continue
      }
      if (!found || hit.width > found.width) found = hit
      if (w >= width) break
    }
    if (found) {
      found.used = this.frame
      if (!found.shown) this.uploaded += found.width * (found.width / aspect)
      found.shown = true
    }
    const want = this.sharp.get(base + width)
    if (want) want.used = this.frame
    else {
      const ask = this.asks.get(base + width)
      if (!ask || priority < ask.priority) this.asks.set(base + width, { src: image.src, fit: image.fit, aspect, width, priority })
    }
    return found && found.width >= SMALL_W ? found : null
  }

  /** Whether a save has a copy ready that is at least `width` px wide. */
  has(image: NonNullable<FarImage>, aspect: number, width: number) {
    return !!this.sharp.get(`${image.src}|${aspect.toFixed(3)}|${width}`)?.bitmap
  }

  /** After a draw: make the copies it asked for, most wanted first, letting go of copies this draw did not use. */
  flush() {
    const asks = [...this.asks.entries()].sort((a, b) => a[1].priority - b[1].priority)
    this.asks.clear()
    for (const [key, ask] of asks) {
      if (this.sharpLoading >= SHARP_LOADING) break
      const pixels = ask.width * (ask.width / ask.aspect)
      if (!this.makeRoom(pixels)) break
      const entry: Sharp = { bitmap: null, width: ask.width, pixels, failed: false, shown: false, used: this.frame }
      this.sharp.set(key, entry)
      this.sharpPixels += pixels
      this.sharpLoading++
      const generation = this.generation
      cutFrom(ask.src, ask.aspect, ask.fit, ask.width)
        .then(({ bitmap }) => {
          if (generation !== this.generation || this.sharp.get(key) !== entry) return bitmap.close()
          entry.bitmap = bitmap
        }, () => {
          entry.failed = true
          if (this.sharp.get(key) !== entry) return
          this.sharpPixels -= entry.pixels
          entry.pixels = 0
        })
        .finally(() => {
          this.sharpLoading--
          this.onReady()
        })
    }
  }

  /** Lets go of the least recently used copies not drawn this frame until `pixels` more fit the budget. */
  private makeRoom(pixels: number) {
    if (this.sharpPixels + pixels <= SHARP_BUDGET) return true
    const idle = [...this.sharp].filter(([, entry]) => entry.used !== this.frame && entry.bitmap).sort((a, b) => a[1].used - b[1].used)
    for (const [key, entry] of idle) {
      this.drop(key, entry)
      if (this.sharpPixels + pixels <= SHARP_BUDGET) return true
    }
    return false
  }
  private drop(key: string, entry: Sharp) {
    entry.bitmap?.close()
    this.sharp.delete(key)
    this.sharpPixels -= entry.pixels
  }

  /** Lets go of the small copies once most of them belong to saves no longer loaded (other filters, recaptures). */
  prune(srcs: ReadonlySet<string>) {
    let stale = 0
    for (const id of this.entries.keys()) if (!srcs.has(id.slice(0, id.lastIndexOf("|")))) stale++
    if (stale <= Math.max(PRUNE_AT, srcs.size)) return
    this.generation++
    this.pages = []
    this.shelves = []
    this.bottom = 0
    this.entries.clear()
    for (const [key, entry] of this.sharp) this.drop(key, entry)
  }
}

/**
 * The home canvas's far view (see far-view.ts): below reading size every save is drawn on one canvas under the world.
 * From HANDOVER_ZOOM the DOM tiles take over, with the drawing kept under them up to BAND_ZOOM while their images load.
 * It never changes a position; the framed disc is the caller's state.
 */
export function useFarView({ enabled, canvas, field, tiles, imageOf, siteOf, plaza, lens, suspended, selected, moving, disc, onLeave }: {
  /** Off: DOM tiles at every zoom (a site's own canvas). */
  enabled: boolean
  canvas: RefObject<InfiniteCanvasHandle | null>
  /** The mounted field (null while the canvas is not on screen, as in Grid view). */
  field: HTMLElement | null
  tiles: readonly Placement[]
  /** The image a tile shows. */
  imageOf: (tile: Placement) => FarImage
  /** A tile's site: each site's clusters are its discs. */
  siteOf: (tile: Placement) => string
  plaza?: Rect
  /** The lens toggle (off under reduced motion and while selecting for a prompt). */
  lens: boolean
  /** While tiles are dragged the lens lets go of the pointer and rests. */
  suspended: boolean
  selected: ReadonlySet<string>
  moving: ReadonlySet<string>
  /** The framed disc's key, or null in the overview. */
  disc: string | null
  /** Zoomed out of the framed disc: back to the overview. */
  onLeave: () => void
}) {
  const far = useMemo(() => farLayout(tiles, siteOf), [tiles, siteOf])
  const index = useMemo(() => new Map(tiles.map((t, i) => [t.key, i])), [tiles])
  const discIndex = useMemo(() => new Map(far.discs.map((d, i) => [d.key, i])), [far])
  const images = useMemo(() => tiles.map(imageOf), [tiles, imageOf])
  const [floor, setFloor] = useState(0.25)

  const state = useRef({
    view: null as CanvasView | null,
    last: 0,
    /** The pointer on the canvas, in px from its top left (measured when it moves, so a frame never reads layout). */
    pointer: null as { x: number; y: number } | null,
    current: -1,
    toggle: { x: lens ? 1 : 0, v: 0 },
    lens,
    suspended,
    springs: new Float64Array(0),
    keys: [] as string[],
    far,
    images,
    index,
    discIndex,
    disc: -1,
    frameK: 0,
    geometry: null as Geometry | null,
    out: new Float64Array(0),
    lensKey: "",
    field,
    canvasEl: null as HTMLCanvasElement | null,
    elements: null as Map<string, HTMLElement> | null,
    written: new Map<HTMLElement, string>(),
    selected,
    moving,
    floor: { zoom: 0.25, centre: { x: 0, y: 0 } },
    flight: null as { x: number; y: number; zoom: number; until: number } | null,
    cleared: true,
    attrs: "",
    colors: null as null | { key: string; tile: string; edge: string; ring: string; hover: string; focus: string; canvas: string; clear: string },
    onLeave,
    setFloor,
    enabled,
    thumbs: null as Thumbnails | null,
    /** Whether the zoom was on the floor last frame (null before the first frame). */
    atFloor: null as boolean | null,
    settle: 0,
    /** Arrived on the floor by input, its centring still to come. */
    arriving: false,
    /** The view the last frame drew. */
    seen: null as { x: number; y: number; zoom: number } | null,
  })
  const s = state.current
  s.thumbs ??= new Thumbnails(() => canvas.current?.requestFrame())
  // Springs follow their tile by key when the field's tiles change, so a refresh mid-lens doesn't snap.
  if (s.far !== far || !s.geometry) {
    const old = new Map(s.keys.map((key, i) => [key, i]))
    const next = new Float64Array(tiles.length * STRIDE)
    tiles.forEach((t, i) => {
      const j = old.get(t.key)
      if (j !== undefined) next.set(s.springs.subarray(j * STRIDE, j * STRIDE + STRIDE), i * STRIDE)
      else for (let c = 0; c < CHANNELS; c++) next[i * STRIDE + c * 2] = REST[c]!
    })
    const currentKey = s.current >= 0 ? s.keys[s.current] : undefined
    s.springs = next
    s.keys = tiles.map((t) => t.key)
    s.current = currentKey !== undefined ? (index.get(currentKey) ?? -1) : -1
    s.out = new Float64Array(tiles.length * 3)
    s.lensKey = ""
    s.far = far
    s.geometry = far.geometry
  }
  if (s.images !== images) s.thumbs.prune(new Set(images.flatMap((image) => (image ? [image.src] : []))))
  s.images = images
  s.index = index
  s.discIndex = discIndex
  s.disc = disc === null ? -1 : (discIndex.get(disc) ?? -1)
  s.lens = lens
  s.suspended = suspended
  s.selected = selected
  s.moving = moving
  s.field = field
  s.onLeave = onLeave
  s.enabled = enabled

  const allowFor = (st: typeof s) => st.disc >= 0 ? (i: number) => st.far.disc[i] === st.disc : undefined

  /** The save the cursor's proxy is on at a world point (the lens's own pick, so the save that grows is the one hit). */
  const pick = useCallback((world: Point, zoom: number) => {
    const st = state.current
    if (!st.geometry) return -1
    const opts = { pad: GHOST_PAD, width: COLUMN }
    const own = pickTile(st.geometry, world, zoom, st.current, { ...opts, allow: allowFor(st) })
    st.current = own >= 0 ? own : pickTile(st.geometry, world, zoom, -1, opts)
    return st.current
  }, [])

  const colorsOf = (st: typeof s) => {
    const key = document.documentElement.className
    if (st.colors?.key === key) return st.colors
    const cs = getComputedStyle(document.documentElement)
    // A cut page fades into the canvas behind it, from the canvas colour at no opacity so the fade never greys. Resolved
    // to rgb once, since a gradient stop parses its colour each frame for every cut page drawn.
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!
    probe.fillStyle = cs.getPropertyValue("--background").trim() || "#fff"
    probe.fillRect(0, 0, 1, 1)
    const [r, gr, b] = probe.getImageData(0, 0, 1, 1).data
    st.colors = { key, tile: cs.getPropertyValue("--ink-3").trim() || "#eee", edge: cs.getPropertyValue("--ink-5").trim() || "#ddd", ring: cs.getPropertyValue("--ink-12").trim() || "#111", hover: cs.getPropertyValue("--ink-9").trim() || "#888", focus: cs.getPropertyValue("--focus-ring").trim() || "#888", canvas: `rgb(${r},${gr},${b})`, clear: `rgba(${r},${gr},${b},0)` }
    return st.colors
  }

  const draw = useCallback((st: typeof s, view: CanvasView, strength: number) => {
    const el = st.canvasEl, g = st.geometry, thumbs = st.thumbs!
    if (!el || !g) return false
    const k = view.zoom
    if (k >= BAND_ZOOM) {
      if (!st.cleared) {
        el.getContext("2d")?.clearRect(0, 0, el.width, el.height)
        st.cleared = true
      }
      return false
    }
    st.cleared = false
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const bw = Math.round(view.width * dpr), bh = Math.round(view.height * dpr)
    if (el.width !== bw || el.height !== bh) {
      el.width = bw
      el.height = bh
    }
    const c = el.getContext("2d")!
    const colors = colorsOf(st)
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    c.clearRect(0, 0, view.width, view.height)
    c.imageSmoothingQuality = "high"
    const tx = view.width / 2 - view.x * k, ty = view.height / 2 - view.y * k
    const sp = st.springs
    const band = k >= HANDOVER_ZOOM
    thumbs.uploaded = 0
    thumbs.deferred = false
    thumbs.frame++
    const lensed = st.current
    const pointer = st.pointer
    // Every save is drawn whole at its saved place and size, as its DOM tile shows it, grown and pushed by the lens.
    // On whole device px, so a small save is not softened by a sub-pixel offset.
    const snap = (v: number) => Math.round(v * dpr) / dpr
    const rect = (i: number) => {
      const o = i * STRIDE, sc = sp[o + 4]!
      const w = g.w[i]! * sc * k, h = g.h[i]! * sc * k
      const x = snap((g.x[i]! + sp[o]!) * k + tx - w / 2), y = snap((g.y[i]! + sp[o + 2]!) * k + ty - h / 2)
      return { x, y, w: snap(x + w) - x, h: snap(y + h) - y, sc, op: sp[o + 6]! }
    }
    const drawOne = (i: number) => {
      const { x, y, w, h, sc, op } = rect(i)
      if (x > view.width || y > view.height || x + w < 0 || y + h < 0) return
      if (band && st.moving.has(st.keys[i]!)) return
      const aspect = g.w[i]! / g.h[i]!
      c.globalAlpha = op
      const round = w > 64
      if (round) {
        c.save()
        c.beginPath()
        c.roundRect(x, y, w, h, Math.max(2, Math.min(6 * k * sc, w / 8)))
        c.clip()
      }
      const image = st.images[i]
      const entry = image ? thumbs.get(image, aspect) : undefined
      if (image && !entry) thumbs.request(image, aspect)
      // The copy covering the save's device px: the lens's save first, then the saves nearest the pointer.
      const want = image && entry?.small ? sourceFor(w * dpr) : 0
      const priority = i === lensed ? -1 : pointer ? Math.hypot(x + w / 2 - pointer.x, y + h / 2 - pointer.y) : Math.hypot(x + w / 2 - view.width / 2, y + h / 2 - view.height / 2)
      const sharp = want ? thumbs.best(image!, aspect, want, priority) : null
      if (image?.fit === "contain" && (sharp || !entry?.small)) {
        c.fillStyle = colors.tile
        c.fillRect(x, y, w, h)
      }
      // A copy about the save's size is drawn with plain bilinear filtering: the "high" filter's mipmaps blur a copy only a
      // little larger than the screen. A copy much larger (the atlas copy of a save drawn small) keeps the high filter.
      const source = sharp?.bitmap ? sharp.bitmap.width : entry?.small?.w ?? 0
      c.imageSmoothingQuality = source < w * dpr * 1.5 ? "low" : "high"
      if (sharp?.bitmap && image) {
        const b = sharp.bitmap
        if (image.fit === "contain") {
          // A small hover recording sits letterboxed with 16 px of padding, as in its DOM tile.
          const pad = 16 * k * sc
          const s = Math.min((w - 2 * pad) / b.width, (h - 2 * pad) / b.height)
          c.drawImage(b, x + (w - b.width * s) / 2, y + (h - b.height * s) / 2, b.width * s, b.height * s)
        } else c.drawImage(b, x, y, w, h)
      } else if (entry?.small) {
        const a = entry.small
        c.drawImage(thumbs.pages[a.page]!, a.x, a.y, a.w, a.h, x, y, w, h)
      } else {
        c.fillStyle = colors.tile
        c.fillRect(x, y, w, h)
      }
      if (round) {
        c.lineWidth = 2
        c.stroke()
      } else if (w > 6) c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
      if (image?.fade && h * (1 - CUT_FADE_FROM) >= 2) {
        const fade = c.createLinearGradient(0, y + h * CUT_FADE_FROM, 0, y + h)
        fade.addColorStop(0, colors.clear)
        fade.addColorStop(1, colors.canvas)
        c.fillStyle = fade
        c.fillRect(x - 1, y + h * CUT_FADE_FROM, w + 2, h * (1 - CUT_FADE_FROM) + 1)
      }
      if (round) c.restore()
    }
    c.strokeStyle = colors.edge
    c.lineWidth = 1
    const big: number[] = []
    for (let i = 0; i < st.keys.length; i++) {
      if (sp[i * STRIDE + 4]! > 1.001) big.push(i)
      else drawOne(i)
    }
    big.sort((a, b) => sp[a * STRIDE + 4]! - sp[b * STRIDE + 4]!)
    for (const i of big) drawOne(i)
    c.globalAlpha = 1
    const ring = (i: number, color: string, width: number, gap: number) => {
      const { x, y, w, h } = rect(i)
      c.strokeStyle = color
      c.lineWidth = width
      c.beginPath()
      c.roundRect(x - gap, y - gap, w + 2 * gap, h + 2 * gap, Math.max(3, Math.min(8, w / 6)))
      c.stroke()
    }
    if (!band) {
      for (const key of st.selected) {
        const i = st.index.get(key)
        if (i !== undefined) ring(i, colors.ring, 2, 3)
      }
      // Without the lens (or with it weak), the save a click would take is outlined: a small target still reads.
      if (st.current >= 0 && st.pointer && sp[st.current * STRIDE + 4]! < 1.15 && !st.suspended) ring(st.current, colors.hover, 1.5, 2)
      const focused = (document.activeElement as HTMLElement | null)?.dataset?.galleryTile
      const fi = focused ? st.index.get(focused) : undefined
      if (fi !== undefined) ring(fi, colors.focus, 2, 4)
    }
    thumbs.flush()
    return thumbs.deferred
  }, [])

  const onCanvas = useCallback((p: { clientX: number; clientY: number }) => {
    const r = state.current.canvasEl?.getBoundingClientRect()
    return r ? { x: p.clientX - r.left, y: p.clientY - r.top } : null
  }, [])

  /** One frame: the floor, the lens and dim springs, the drawing, and the DOM tiles' dim at reading size. */
  const frame = useCallback((view: CanvasView, framed: boolean) => {
    const st = state.current
    const cam = canvas.current
    st.view = view
    const toWorld = (p: { x: number; y: number }) => ({ x: view.x + (p.x - view.width / 2) / view.zoom, y: view.y + (p.y - view.height / 2) / view.zoom })
    if (!cam || !st.geometry) return
    if (!st.enabled) {
      const world = st.field?.parentElement
      if (world && st.attrs) {
        world.removeAttribute("data-drawn")
        world.removeAttribute("data-band")
      }
      st.attrs = ""
      if (!st.cleared && st.canvasEl) st.canvasEl.getContext("2d")?.clearRect(0, 0, st.canvasEl.width, st.canvasEl.height)
      st.cleared = true
      return
    }
    const now = performance.now()
    const dt = st.last ? Math.min(64, now - st.last) : 16
    st.last = now
    const k = view.zoom
    const farOut = isFar(k)
    // The overview's zoom fits the library on this screen.
    const f = floorZoom(st.far.discs, plaza, view.width, view.height)
    if (Math.abs(st.floor.zoom - f.zoom) > f.zoom * 0.002) st.setFloor(f.zoom)
    st.floor = f
    if (st.flight && (now > st.flight.until || (Math.abs(k / st.flight.zoom - 1) < 0.002 && Math.hypot(view.x - st.flight.x, view.y - st.flight.y) * k < 1))) st.flight = null
    // Zooming out onto the floor is asking for the whole library: once the zoom rests there, the camera centres it. A
    // view the camera was sent to (Back restoring a panned overview, F, recenter) stays where it was sent, and a pan at
    // the floor keeps its place. Zoom input there (arriving, zooming on past the floor, or cutting the centring short with
    // another zoom out) restarts the wait, so the centring comes once that input stops.
    const atFloor = k <= f.zoom * 1.002
    const zoomed = !st.seen || st.seen.zoom !== view.zoom
    const panned = !zoomed && (st.seen!.x !== view.x || st.seen!.y !== view.y)
    st.seen = { x: view.x, y: view.y, zoom: view.zoom }
    if (framed || !atFloor || st.disc >= 0) {
      clearTimeout(st.settle)
      st.arriving = false
    } else if (panned) {
      clearTimeout(st.settle)
      st.flight = null
      st.arriving = false
    } else if (st.atFloor === false || st.flight || (st.arriving && zoomed)) {
      st.flight = null
      st.arriving = true
      clearTimeout(st.settle)
      st.settle = window.setTimeout(() => {
        const now = state.current, v = cam.getView()
        now.arriving = false
        if (v.zoom > now.floor.zoom * 1.002 || now.disc >= 0 || now.flight) return
        const animate = !matchMedia("(prefers-reduced-motion: reduce)").matches
        // At the zoom the camera came to rest at, so a further zoom out (clamped there) asks for nothing new.
        const zoom = Math.min(now.floor.zoom, v.zoom)
        now.flight = animate ? { ...now.floor.centre, zoom, until: performance.now() + 1400 } : null
        cam.setView({ ...now.floor.centre, zoom }, { animate, spring: CAMERA_SPRING })
      }, 200)
    }
    st.atFloor = atFloor
    // Zooming well out of a framed disc, or panning it off the screen, goes back to the overview.
    if (st.disc >= 0 && !st.flight) {
      const d = st.far.discs[st.disc]!
      const r = d.r * k
      const sx = (d.cx - view.x) * k + view.width / 2, sy = (d.cy - view.y) * k + view.height / 2
      const away = sx + r < 0 || sy + r < 0 || sx - r > view.width || sy - r > view.height
      if ((st.frameK && k < st.frameK * LEAVE_SHARE) || away) {
        st.frameK = 0
        st.onLeave()
      }
    }
    const [a, b, c, d] = springCoefficients(dt, LENS_SPRING)
    const snap = matchMedia("(prefers-reduced-motion: reduce)").matches
    const step = (x: number, v: number, to: number): [number, number] => {
      if (snap) return [to, 0]
      const e = x - to
      return [to + a * e + b * v, c * e + d * v]
    }
    const goal = st.lens ? 1 : 0
    ;[st.toggle.x, st.toggle.v] = step(st.toggle.x, st.toggle.v, goal)
    let moving = Math.abs(st.toggle.x - goal) > 0.001 || Math.abs(st.toggle.v) > 0.0001
    if (!moving) st.toggle = { x: goal, v: 0 }
    const strength = farOut ? st.toggle.x * lensGate(k) : 0
    let target = -1
    if (st.pointer && !st.suspended && farOut) {
      const i = pick(toWorld(st.pointer), k)
      if (strength > 0.001) target = i
    } else st.current = -1
    const inside = st.disc >= 0
    const lensed = inside && target >= 0 && st.far.disc[target] !== st.disc ? -1 : target
    // The targets change only with these; parting a disc's neighbours is not free, so a still lens is not recomputed.
    const lensKey = `${lensed} ${strength.toFixed(4)} ${k} ${view.width}x${view.height} ${Math.round(view.x)},${Math.round(view.y)} ${st.disc}`
    if (st.lensKey !== lensKey) lensTargets({
      geometry: st.geometry,
      cluster: st.far.disc,
      centres: st.far.discs.map((dd) => ({ x: dd.cx, y: dd.cy })),
      target: lensed,
      strength,
      centre: inside ? LENS_SIZE.disc : LENS_SIZE.overview,
      room: inside && target >= 0 ? discRoom(st.far.discs[st.disc]!, view) : undefined,
      shown: inside ? LENS_SHOWN : undefined,
      radius: (inside ? LENS_RADIUS : LENS_PREVIEW_RADIUS) * PITCH,
      zoom: k,
      width: view.width,
      height: view.height,
    }, st.out)
    st.lensKey = lensKey
    const sp = st.springs, out = st.out
    for (let i = 0; i < st.keys.length; i++) {
      const o = i * STRIDE
      for (let ch = 0; ch < CHANNELS; ch++) {
        const to = ch < 3 ? out[i * 3 + ch]! : inside && st.far.disc[i] !== st.disc ? LENS_DIM : 1
        const x = sp[o + ch * 2]!, v = sp[o + ch * 2 + 1]!
        if (Math.abs(x - to) < EPSILON[ch]! && Math.abs(v) < EPSILON[ch]! / 16) {
          sp[o + ch * 2] = to
          sp[o + ch * 2 + 1] = 0
          continue
        }
        moving = true
        const [nx, nv] = step(x, v, to)
        sp[o + ch * 2] = nx
        sp[o + ch * 2 + 1] = nv
      }
    }
    // The world says which side of the handover it is on, so the DOM tiles hide (drawn) or drop their placeholder (band).
    const world = st.field?.parentElement
    const attrs = k < HANDOVER_ZOOM ? "drawn" : k < BAND_ZOOM ? "band" : ""
    if (world && attrs !== st.attrs) {
      st.attrs = attrs
      world.toggleAttribute("data-drawn", attrs === "drawn")
      world.toggleAttribute("data-band", attrs === "band")
    }
    // At reading size a framed disc's neighbours stay dimmed on the DOM tiles.
    if (st.field && !farOut) {
      st.elements ??= new Map([...st.field.querySelectorAll<HTMLElement>("[data-gallery-tile]")].map((e) => [e.dataset.galleryTile!, e]))
      for (const [key, e] of st.elements) {
        const i = st.index.get(key)
        const op = i === undefined ? 1 : sp[i * STRIDE + 6]!
        const css = op >= 0.999 ? "" : op.toFixed(3)
        if (st.written.get(e) === css) continue
        st.written.set(e, css)
        e.style.opacity = css
      }
    }
    // What the canvas shows, said on it: the save a click takes, the lens's save with its scale and its longer side on
    // screen, the framed disc, and the MB of decoded copies the far view holds.
    if (st.canvasEl) {
      const lensSaid = (i: number) => {
        const sc = sp[i * STRIDE + 4]!
        const px = Math.max(st.geometry!.w[i]!, st.geometry!.h[i]!) * sc * k
        return `${st.keys[i]} ${sc.toFixed(1)} ${Math.round(px)}`
      }
      let big = -1
      for (let i = 0; i < st.keys.length; i++) if (sp[i * STRIDE + 4]! > 1.05 && (big < 0 || sp[i * STRIDE + 4]! > sp[big * STRIDE + 4]!)) big = i
      const said = [st.current >= 0 ? st.keys[st.current]! : "", big >= 0 ? lensSaid(big) : "", st.disc >= 0 ? st.far.discs[st.disc]!.key : "", String(Math.round(st.thumbs!.bytes() / 1e6))]
      const ds = st.canvasEl.dataset
      ;(["hover", "lens", "disc", "images"] as const).forEach((name, i) => {
        if ((ds[name] ?? "") === said[i]) return
        if (said[i]) ds[name] = said[i]
        else delete ds[name]
      })
    }
    if (draw(st, view, strength)) moving = true
    // Hovering keeps the lens awake: the camera can move under a still pointer.
    if (moving || (st.pointer && farOut)) cam.requestFrame()
    else st.last = 0
  }, [canvas, pick, draw, plaza])

  const kick = useCallback(() => canvas.current?.requestFrame(), [canvas])
  useEffect(kick, [enabled, lens, suspended, far, images, selected, disc, moving, kick])

  // The field mounts and unmounts tiles as the view moves: find them again for the dim at reading size.
  useLayoutEffect(() => {
    const st = state.current
    st.elements = null
    st.written = new Map()
    st.attrs = ""
    if (!field) {
      st.pointer = null
      st.current = -1
      return
    }
    const observer = new MutationObserver(() => {
      st.elements = null
      st.written = new Map()
    })
    observer.observe(field, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [field])

  useEffect(() => {
    const el = field?.closest<HTMLElement>('[aria-roledescription="canvas"]')
    if (!el) return
    const st = state.current
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return
      st.pointer = onCanvas(e)
      kick()
    }
    const leave = (e: PointerEvent) => {
      if (e.pointerType === "touch") return
      st.pointer = null
      st.current = -1
      kick()
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerdown", move)
    el.addEventListener("pointerleave", leave)
    el.addEventListener("focusin", kick)
    el.addEventListener("focusout", kick)
    return () => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerdown", move)
      el.removeEventListener("pointerleave", leave)
      el.removeEventListener("focusin", kick)
      el.removeEventListener("focusout", kick)
    }
  }, [field, kick, onCanvas])

  const canvasRef = useCallback((el: HTMLCanvasElement | null) => {
    state.current.canvasEl = el
    state.current.cleared = false
    kick()
  }, [kick])

  return useMemo(() => {
    const discOf = (key: string): Disc | undefined => {
      const st = state.current
      const i = st.index.get(key)
      return i === undefined ? undefined : st.far.discs[st.far.disc[i]!]
    }
    return {
      canvasRef,
      frame,
      kick,
      floor: enabled ? floor : 0.25,
      layout: far,
      discOf,
      disc: (key: string) => state.current.far.discs[state.current.discIndex.get(key) ?? -1],
      /** The gallery's hit test while far: a save's key, DISC_HIT and a disc's key, or null. */
      hit: (world: Point, zoom: number): string | null => {
        const st = state.current
        if (!st.geometry) return null
        const i = pick(world, zoom)
        if (i >= 0) return st.keys[i]!
        const g = st.geometry, sp = st.springs
        for (let j = 0; j < st.keys.length; j++) {
          const sc = sp[j * STRIDE + 4]!
          if (Math.abs(world.x - g.x[j]! - sp[j * STRIDE]!) <= (g.w[j]! * sc) / 2 && Math.abs(world.y - g.y[j]! - sp[j * STRIDE + 2]!) <= (g.h[j]! * sc) / 2) return st.keys[j]!
        }
        for (const d of st.far.discs) if (Math.hypot(world.x - d.cx, world.y - d.cy) < d.r + 20 / zoom) return DISC_HIT + d.key
        return null
      },
      /** The cursor for a hit: zoom in on a disc that is not framed, a pointer on a save in the framed one. */
      cursor: (id: string): "zoom-in" | "pointer" | "arrow" => {
        const st = state.current
        const d = id.startsWith(DISC_HIT) ? st.discIndex.get(id.slice(DISC_HIT.length)) : st.far.disc[st.index.get(id) ?? -1]
        if (d === undefined || d !== st.disc) return "zoom-in"
        return id.startsWith(DISC_HIT) ? "arrow" : "pointer"
      },
      /** A touch held on the field: the lens follows it (null when it lifts). */
      hold: (p: { clientX: number; clientY: number } | null) => {
        const st = state.current
        st.pointer = p && onCanvas(p)
        if (!p) st.current = -1
        kick()
      },
      /**
       * Frame a disc: the camera springs to it (moves at once from the keyboard) and the lens becomes full inside it. A big
       * site framed around its centre keeps the save that framed it (`from`) on the screen, so its focus stays.
       */
      enter: (d: Disc, animate = true, from?: string) => {
        const st = state.current
        const cam = canvas.current
        if (!cam) return
        const v = cam.getView()
        const zoom = discZoom(d, v.width, v.height, st.floor.zoom, MAX_ZOOM)
        const i = from === undefined ? undefined : st.index.get(from)
        const g = st.geometry
        const { x, y } = frameCentre(d, zoom, v.width, v.height, i !== undefined && g ? { x: g.x[i]!, y: g.y[i]!, w: g.w[i]!, h: g.h[i]! } : undefined)
        st.frameK = zoom
        st.flight = animate ? { x, y, zoom, until: performance.now() + 1400 } : null
        cam.setView({ x, y, zoom }, { animate, spring: CAMERA_SPRING })
      },
      /** Back to the overview: the whole library on the screen. */
      overview: (animate: boolean) => {
        const st = state.current
        const cam = canvas.current
        if (!cam) return
        st.frameK = 0
        const { zoom, centre } = st.floor
        st.flight = animate ? { ...centre, zoom, until: performance.now() + 1400 } : null
        cam.setView({ ...centre, zoom }, { animate, spring: CAMERA_SPRING })
      },
      /** Where each save is drawn at rest now (box-select and arrow-key focus in the far view use it). */
      geometry: () => state.current.geometry,
      keys: () => state.current.keys,
    }
  }, [canvasRef, frame, kick, floor, pick, canvas, enabled, far, onCanvas])
}
