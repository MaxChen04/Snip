import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { LENS_DIM, LENS_DISC_SHARE, LENS_MAGNIFY, LENS_PREVIEW, LENS_PREVIEW_SHARE, LENS_PREVIEW_RADIUS, LENS_RADIUS, LENS_SPRING, lensTargets, pickTile, springCoefficients, type Geometry, type Point } from "./fisheye"
import { BAND_ZOOM, CAMERA_SPRING, discRadius, discZoom, farLayout, floorZoom, geometryAt, ghostPad, HANDOVER_ZOOM, isFar, LEAVE_SHARE, lensGate, morphAt, pitchAt, FAR, type Disc } from "./far-view"
import { COLUMN, type Placement, type Rect } from "./home-layout"
import { MAX_ZOOM, type CanvasView, type InfiniteCanvasHandle } from "./infinite-canvas"

export type FarImage = { src: string; fit: "top" | "center" | "contain" } | null
/** A hit on a disc but not on one of its saves (the gap between them, its rim). */
export const DISC_HIT = "disc:"

// Each tile's drawn offset, scale and opacity as springs: value and velocity per channel.
const CHANNELS = 4
const STRIDE = CHANNELS * 2
const REST = [0, 0, 1, 1] as const
const EPSILON = [0.05, 0.05, 0.0005, 0.002] as const
/** The small copies the far view draws from: this many device px wide, packed on pages of ATLAS px. */
const SMALL_W = 128
const ATLAS = 2048
const LOADING = 12
const LARGE_KEEP = 48
const FRESH_PER_FRAME = 3
/** A save under the lens shows its real shape, uncropped, once it is drawn this many times its resting size. */
const REVEAL_AT = 1.5
/** Small copies of saves no longer loaded that are kept before the atlas starts over. */
const PRUNE_AT = 256
/** A save draws its full image once it is drawn this many times wider than its small copy. */
const LARGE_AT = 2
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

type Small = { page: number; x: number; y: number; w: number; h: number }
type Entry = { small?: Small; square?: boolean; failed?: boolean; loading?: boolean }
type Large = { img: HTMLImageElement; ready: boolean; failed: boolean; shown: boolean; used: number }

/**
 * The thumbnails the far view draws. Each save's stored thumbnail (the file its DOM tile shows) is loaded once, cropped
 * to its tile as the tile crops it, and kept as a SMALL_W copy on a few atlas pages: hundreds of saves draw from a
 * handful of textures, and the full images are not kept. A save drawn larger than its copy (under the lens, in a
 * framed disc) draws its full image, from a small cache of recent ones. Keyed by file, so a recapture (a new file)
 * loads anew.
 */
class Thumbnails {
  pages: HTMLCanvasElement[] = []
  private shelves: { page: number; y: number; h: number; x: number }[] = []
  private bottom = 0
  entries = new Map<string, Entry>()
  large = new Map<string, Large>()
  private queue: { src: string; fit: string; aspect: number; key: string }[] = []
  private queued = new Set<string>()
  private active = 0
  /** Bumped when the atlas starts over, so a load that began before lands nowhere. */
  private generation = 0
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

  /** The crop of a source image a tile of this aspect shows, in source px. */
  static crop(img: HTMLImageElement, aspect: number, fit: string) {
    const iw = img.naturalWidth, ih = img.naturalHeight
    if (fit === "contain" || !iw || !ih) return { sx: 0, sy: 0, sw: iw, sh: ih }
    if (iw / ih > aspect) {
      const sw = ih * aspect
      return { sx: (iw - sw) / 2, sy: 0, sw, sh: ih }
    }
    const sh = iw / aspect
    return { sx: 0, sy: fit === "center" ? (ih - sh) / 2 : 0, sw: iw, sh }
  }

  /**
   * What a save's copy holds, in source px. A wide tile whose capture is a tall page holds the page's top as a square, so
   * the even thumbnail shows the top of the page uncropped across (logo and headline in frame) and the tile's own crop is
   * the top of that square; anything else holds the tile's own crop.
   */
  static region(img: HTMLImageElement, aspect: number, fit: string) {
    const iw = img.naturalWidth, ih = img.naturalHeight
    if (fit === "top" && aspect >= 1 && iw && ih >= iw) return { sx: 0, sy: 0, sw: iw, sh: iw, square: true }
    return { ...Thumbnails.crop(img, aspect, fit), square: false }
  }

  request(key: string, image: NonNullable<FarImage>, aspect: number) {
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
      const img = new Image()
      img.decoding = "async"
      img.src = job.src
      img.decode().then(async () => {
        if (generation !== this.generation) return
        const c = Thumbnails.region(img, job.aspect, job.fit)
        const square = job.fit !== "contain" && c.square
        const w = SMALL_W, h = square ? SMALL_W : Math.max(1, Math.round(SMALL_W / job.aspect))
        const small = this.place(w, h)
        const ctx = this.pages[small.page]!.getContext("2d")!
        ctx.imageSmoothingQuality = "high"
        if (job.fit === "contain") {
          // A small hover recording sits letterboxed with 16 px of padding, as in its DOM tile.
          const pad = (16 * w) / COLUMN
          const s = Math.min((w - 2 * pad) / img.naturalWidth, (h - 2 * pad) / img.naturalHeight)
          const dw = img.naturalWidth * s, dh = img.naturalHeight * s
          ctx.drawImage(img, small.x + (w - dw) / 2, small.y + (h - dh) / 2, dw, dh)
        } else {
          // A resize that averages, not samples: a 600 px capture drawn at 128 px otherwise shimmers.
          const bitmap = typeof createImageBitmap === "function"
            ? await createImageBitmap(img, c.sx, c.sy, c.sw, c.sh, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" }).catch(() => null)
            : null
          if (bitmap) {
            ctx.drawImage(bitmap, small.x, small.y)
            bitmap.close()
          } else ctx.drawImage(img, c.sx, c.sy, c.sw, c.sh, small.x, small.y, w, h)
        }
        if (generation === this.generation) this.entries.set(job.key, { small, square })
      }, () => { if (generation === this.generation) this.entries.set(job.key, { failed: true }) }).finally(() => {
        this.queued.delete(job.key)
        this.active--
        this.onReady()
        this.pump()
      })
    }
  }
  /** Full images drawn for the first time this frame: each is a texture upload, so a few per frame at most. */
  fresh = 0
  /** The draw this is: a full image asked for in this draw is never evicted to make room for another. */
  frame = 0
  /**
   * The full image, once it has loaded and its turn to be uploaded has come; null while it is on its way (asking starts
   * the load), false when it will not come (it failed, or this draw already holds as many full images as are kept).
   */
  full(src: string): HTMLImageElement | null | false {
    const hit = this.large.get(src)
    if (hit) {
      this.large.delete(src)
      this.large.set(src, hit)
      hit.used = this.frame
      if (hit.failed) return false
      if (!hit.ready || (!hit.shown && this.fresh >= FRESH_PER_FRAME)) return null
      if (!hit.shown) this.fresh++
      hit.shown = true
      return hit.img
    }
    if (this.large.size >= LARGE_KEEP) {
      const [oldest, entry] = this.large.entries().next().value!
      if (entry.used === this.frame) return false
      this.large.delete(oldest)
    }
    const img = new Image()
    img.decoding = "async"
    const entry: Large = { img, ready: false, failed: false, shown: false, used: this.frame }
    img.src = src
    img.decode().then(() => {
      entry.ready = true
      this.onReady()
    }, () => {
      entry.failed = true
    })
    this.large.set(src, entry)
    return null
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
    this.large.clear()
  }
}

/**
 * The home canvas's far view (see far-view.ts). Below reading size it draws every save on one canvas under the world:
 * even cover-cropped thumbnails in round discs that ease into the saved layout as they grow, the lens (a light preview
 * in the overview, full inside a framed disc), the framed disc's dimmed neighbours, and the hover, selection and focus
 * rings. From HANDOVER_ZOOM the DOM tiles show the field as they always did, with the drawing kept under them up to
 * BAND_ZOOM while their images load. It never changes a position.
 *
 * The framed disc (level two) is the caller's state; frame() draws for the camera each frame the canvas draws, in step
 * with the world. hit() is the gallery's hit test while far: the save under the cursor's proxy, or a disc.
 */
export function useFarView({ enabled, canvas, field, tiles, imageOf, siteOf, plaza, lens, suspended, selected, moving, disc, onLeave }: {
  /** Off, the canvas is as it was before the far view: DOM tiles at every zoom (a site's own canvas). */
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
  const far = useMemo(() => farLayout(tiles, siteOf, plaza), [tiles, siteOf, plaza])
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
    morph: -1,
    out: new Float64Array(0),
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
    colors: null as null | { key: string; tile: string; edge: string; ring: string; hover: string; focus: string },
    onLeave,
    setFloor,
    enabled,
    thumbs: null as Thumbnails | null,
    /** Whether the zoom was on the floor last frame (null before the first frame). */
    atFloor: null as boolean | null,
    settle: 0,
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
    s.far = far
    s.morph = -1
    s.geometry = geometryAt(far, s.view ? morphAt(s.view.zoom) : 0)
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
    const m = morphAt(zoom)
    const opts = { pad: ghostPad(zoom), width: lerp(FAR.uniform, COLUMN, m) }
    const own = pickTile(st.geometry, world, zoom, st.current, { ...opts, allow: allowFor(st) })
    st.current = own >= 0 ? own : pickTile(st.geometry, world, zoom, -1, opts)
    return st.current
  }, [])

  const colorsOf = (st: typeof s) => {
    const key = document.documentElement.className
    if (st.colors?.key === key) return st.colors
    const cs = getComputedStyle(document.documentElement)
    st.colors = { key, tile: cs.getPropertyValue("--ink-3").trim() || "#eee", edge: cs.getPropertyValue("--ink-5").trim() || "#ddd", ring: cs.getPropertyValue("--ink-12").trim() || "#111", hover: cs.getPropertyValue("--ink-9").trim() || "#888", focus: cs.getPropertyValue("--focus-ring").trim() || "#888" }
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
    const m = st.morph
    const sp = st.springs
    const band = k >= HANDOVER_ZOOM
    let pending = false
    thumbs.fresh = 0
    thumbs.frame++
    // A save the lens grows eases from the even square to its real shape: its own morph is at least how far it has grown.
    const rect = (i: number) => {
      const o = i * STRIDE, sc = sp[o + 4]!
      const mi = Math.max(m, Math.min(1, Math.max(0, (sc - 1) / (REVEAL_AT - 1))))
      const w = lerp(FAR.uniform, st.far.rw[i]!, mi) * sc * k, h = lerp(FAR.uniform, st.far.rh[i]!, mi) * sc * k
      return { x: (g.x[i]! + sp[o]!) * k + tx - w / 2, y: (g.y[i]! + sp[o + 2]!) * k + ty - h / 2, w, h, sc, mi, op: sp[o + 6]! }
    }
    const drawOne = (i: number) => {
      const { x, y, w, h, sc, mi, op } = rect(i)
      if (x > view.width || y > view.height || x + w < 0 || y + h < 0) return
      if (band && st.moving.has(st.keys[i]!)) return
      const aspect = st.far.rw[i]! / st.far.rh[i]!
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
      if (image && !entry) thumbs.request(st.keys[i]!, image, aspect)
      const large = !band && !!image && image.fit !== "contain" && w * dpr > SMALL_W * LARGE_AT
      const full = large ? thumbs.full(image.src) : null
      if (large && full === null) pending = true
      const region = full ? Thumbnails.region(full, aspect, image!.fit) : null
      // The even thumbnail grows into the whole tile as the save morphs: from the page's top square (see region), or else
      // the tile's top square, left-anchored on a wide capture (where logos and headlines start) and centred on an image.
      let fx = 0, fw = 1, fh = 1
      if (mi < 1) {
        if (region ? region.square : entry?.square) fh = lerp(1, 1 / aspect, mi)
        else {
          fw = lerp(aspect > 1 ? 1 / aspect : 1, 1, mi)
          fh = lerp(aspect < 1 ? aspect : 1, 1, mi)
          if (image?.fit === "center") fx = (1 - fw) / 2
        }
      }
      if (full && region) c.drawImage(full, region.sx + fx * region.sw, region.sy, fw * region.sw, fh * region.sh, x, y, w, h)
      else if (entry?.small) {
        const a = entry.small
        c.drawImage(thumbs.pages[a.page]!, a.x + fx * a.w, a.y, fw * a.w, fh * a.h, x, y, w, h)
      } else {
        c.fillStyle = colors.tile
        c.fillRect(x, y, w, h)
      }
      if (round) {
        c.lineWidth = 2
        c.stroke()
        c.restore()
      } else if (w > 6) c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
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
      if (st.current >= 0 && st.pointer && strength < 0.5 && !st.suspended) ring(st.current, colors.hover, 1.5, 2)
      const focused = (document.activeElement as HTMLElement | null)?.dataset?.galleryTile
      const fi = focused ? st.index.get(focused) : undefined
      if (fi !== undefined) ring(fi, colors.focus, 2, 4)
    }
    return pending
  }, [])

  const onCanvas = useCallback((p: { clientX: number; clientY: number }) => {
    const r = state.current.canvasEl?.getBoundingClientRect()
    return r ? { x: p.clientX - r.left, y: p.clientY - r.top } : null
  }, [])

  /** One frame: the morph, the anchor, the lens and dim springs, the drawing, and the DOM tiles' dim at reading size. */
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
    // view the camera was sent to (Back restoring a panned overview, F, recenter) stays where it was sent.
    const atFloor = k <= f.zoom * 1.002
    if (framed) clearTimeout(st.settle)
    else if (atFloor && st.atFloor === false && st.disc < 0 && !st.flight) {
      clearTimeout(st.settle)
      st.settle = window.setTimeout(() => {
        const now = state.current, v = cam.getView()
        if (v.zoom > now.floor.zoom * 1.002 || now.disc >= 0 || now.flight) return
        const animate = !matchMedia("(prefers-reduced-motion: reduce)").matches
        now.flight = animate ? { ...now.floor.centre, zoom: now.floor.zoom, until: performance.now() + 1400 } : null
        cam.setView({ ...now.floor.centre, zoom: now.floor.zoom }, { animate, spring: CAMERA_SPRING })
      }, 200)
    }
    st.atFloor = atFloor
    // The morph: zooming eases the even thumbnails into the saved layout. The save under the pointer (or the focused
    // one) stays where it is on the screen, so the reflow happens around what the user is looking at.
    const m = morphAt(k)
    if (m !== st.morph) {
      const prev = st.morph
      let anchor = -1
      if (prev >= 0 && !st.flight && !framed) {
        if (st.pointer) {
          const p = toWorld(st.pointer)
          anchor = pickTile(st.geometry, p, k, st.current, { pad: ghostPad(k), width: lerp(FAR.uniform, COLUMN, prev) })
        }
        if (anchor < 0) {
          const focused = (document.activeElement as HTMLElement | null)?.dataset?.galleryTile
          anchor = focused ? (st.index.get(focused) ?? -1) : -1
        }
      }
      const before = anchor >= 0 ? { x: st.geometry.x[anchor]!, y: st.geometry.y[anchor]! } : null
      geometryAt(st.far, m, st.geometry)
      st.morph = m
      if (before && anchor >= 0) {
        const dx = st.geometry.x[anchor]! - before.x, dy = st.geometry.y[anchor]! - before.y
        if (Math.abs(dx) + Math.abs(dy) > 0.01) cam.shift(dx, dy)
      }
    }
    // Zooming well out of a framed disc, or panning it off the screen, goes back to the overview.
    if (st.disc >= 0 && !st.flight) {
      const d = st.far.discs[st.disc]!
      const r = discRadius(d, m) * k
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
    lensTargets({
      geometry: st.geometry,
      cluster: st.far.disc,
      centres: st.far.discs.map((dd) => ({ x: dd.cx, y: dd.cy })),
      target: inside && target >= 0 && st.far.disc[target] !== st.disc ? -1 : target,
      strength,
      magnify: inside ? LENS_MAGNIFY : LENS_PREVIEW,
      radius: (inside ? LENS_RADIUS : LENS_PREVIEW_RADIUS) * pitchAt(k),
      zoom: k,
      width: view.width,
      height: view.height,
      centrePx: LENS_DISC_SHARE * (inside ? 2 * discRadius(st.far.discs[st.disc]!, st.morph) * k : LENS_PREVIEW_SHARE * FAR.fill * Math.min(view.width, view.height)),
    }, st.out)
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
    // screen, the framed disc.
    if (st.canvasEl) {
      const lensSaid = (i: number) => {
        const sc = sp[i * STRIDE + 4]!, mi = Math.max(st.morph, Math.min(1, Math.max(0, (sc - 1) / (REVEAL_AT - 1))))
        const px = Math.max(lerp(FAR.uniform, st.far.rw[i]!, mi), lerp(FAR.uniform, st.far.rh[i]!, mi)) * sc * k
        return `${st.keys[i]} ${sc.toFixed(1)} ${Math.round(px)}`
      }
      let big = -1
      for (let i = 0; i < st.keys.length; i++) if (sp[i * STRIDE + 4]! > 1.05 && (big < 0 || sp[i * STRIDE + 4]! > sp[big * STRIDE + 4]!)) big = i
      const said = [st.current >= 0 ? st.keys[st.current]! : "", big >= 0 ? lensSaid(big) : "", st.disc >= 0 ? st.far.discs[st.disc]!.key : ""]
      const ds = st.canvasEl.dataset
      ;(["hover", "lens", "disc"] as const).forEach((name, i) => {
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
  useEffect(kick, [enabled, lens, suspended, far, selected, disc, moving, kick])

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
        const m = morphAt(zoom)
        for (const d of st.far.discs) if (Math.hypot(world.x - d.cx, world.y - d.cy) < discRadius(d, m) + 20 / zoom) return DISC_HIT + d.key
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
      /** Frame a disc: the camera springs to it (moves at once from the keyboard) and the lens becomes full inside it. */
      enter: (d: Disc, animate = true) => {
        const st = state.current
        const cam = canvas.current
        if (!cam) return
        const v = cam.getView()
        const zoom = discZoom(d, v.width, v.height, st.floor.zoom, MAX_ZOOM)
        st.frameK = zoom
        st.flight = animate ? { x: d.cx, y: d.cy, zoom, until: performance.now() + 1400 } : null
        cam.setView({ x: d.cx, y: d.cy, zoom }, { animate, spring: CAMERA_SPRING })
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
