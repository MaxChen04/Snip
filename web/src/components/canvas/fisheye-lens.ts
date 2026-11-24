import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react"
import { LENS_DIM, LENS_SPRING, lensGate, lensTargets, pickTile, springCoefficients, type Point } from "./fisheye"
import type { Placement } from "./home-layout"
import type { InfiniteCanvasHandle } from "./infinite-canvas"

const REST = [0, 0, 1, 1] as const
// Each tile's drawn offset, scale and opacity as springs: value and velocity per channel.
const CHANNELS = 4
const STRIDE = CHANNELS * 2
const EPSILON = [0.05, 0.05, 0.0005, 0.002] as const

/**
 * The fisheye lens on the home field. It draws tiles moved and scaled with CSS transforms written straight to the DOM,
 * outside React, and never changes a position: the field's layout, positions and Cmd-Z stay exactly as they are.
 *
 * on: the user's toggle, eased in and out on the lens spring, so turning it off mid-hover shrinks the lens away. The
 * zoom's share (lensGate) follows the camera each frame, so the lens fades out as tiles grow past LENS_TILE_PX.
 * hit(): the tile the lens is on for the pointer at a world point, for the gallery's hit test, so the tile that grows
 * is the tile a click hits.
 */
export function useFisheyeLens({ canvas, field, tiles, clusterOf, on, suspended }: {
  canvas: RefObject<InfiniteCanvasHandle | null>
  /** The mounted field (null while the canvas is not on screen, as in Grid view). */
  field: HTMLElement | null
  tiles: readonly Placement[]
  /** Each tile's cluster key (its site); tiles of a cluster bulge together and other clusters slide as units. */
  clusterOf: (tile: Placement) => string
  on: boolean
  /** While tiles are dragged the lens lets go of the pointer and rests. */
  suspended: boolean
}) {
  const geometry = useMemo(() => {
    const ids = new Map<string, number>()
    const sums: { x: number; y: number; x1: number; y1: number }[] = []
    const cluster = tiles.map((t) => {
      const key = clusterOf(t)
      let id = ids.get(key)
      if (id === undefined) {
        id = sums.length
        ids.set(key, id)
        sums.push({ x: Infinity, y: Infinity, x1: -Infinity, y1: -Infinity })
      }
      const s = sums[id]!
      s.x = Math.min(s.x, t.x)
      s.y = Math.min(s.y, t.y)
      s.x1 = Math.max(s.x1, t.x + t.w)
      s.y1 = Math.max(s.y1, t.y + t.h)
      return id
    })
    const index = new Map(tiles.map((t, i) => [t.key, i]))
    return { tiles, cluster, centres: sums.map((s) => ({ x: (s.x + s.x1) / 2, y: (s.y + s.y1) / 2 })), index }
  }, [tiles, clusterOf])

  const state = useRef({
    frame: 0,
    last: 0,
    pointer: null as { clientX: number; clientY: number } | null,
    current: null as string | null,
    toggle: { x: on ? 1 : 0, v: 0 },
    on,
    suspended,
    springs: new Float64Array(0),
    keys: [] as string[],
    written: new Map<HTMLElement, string>(),
    elements: null as Map<string, HTMLElement> | null,
    field,
    // Null, so the springs are set up for the first geometry below as for every later one.
    geometry: null as typeof geometry | null,
  })

  // Springs follow their tile by key when the field's tiles change, so a refresh mid-lens doesn't snap.
  const s = state.current
  if (s.geometry !== geometry) {
    const old = new Map(s.keys.map((key, i) => [key, i]))
    const next = new Float64Array(geometry.tiles.length * STRIDE)
    geometry.tiles.forEach((t, i) => {
      const j = old.get(t.key)
      if (j !== undefined) next.set(s.springs.subarray(j * STRIDE, j * STRIDE + STRIDE), i * STRIDE)
      else for (let c = 0; c < CHANNELS; c++) next[i * STRIDE + c * 2] = REST[c]!
    })
    s.springs = next
    s.keys = geometry.tiles.map((t) => t.key)
    s.geometry = geometry
    if (s.current !== null && !geometry.index.has(s.current)) s.current = null
  }
  s.on = on
  s.suspended = suspended
  s.field = field

  const pick = useCallback((world: Point, zoom: number) => {
    const st = state.current
    st.current = st.geometry ? pickTile(st.geometry.tiles, world, zoom, st.current) : null
    return st.current
  }, [])

  const tick = useCallback(function tick(now: number) {
    const st = state.current
    st.frame = 0
    const cam = canvas.current
    const stage = st.field
    if (!cam || !stage || !st.geometry) return
    const dt = st.last ? Math.min(64, now - st.last) : 16
    st.last = now
    const [a, b, c, d] = springCoefficients(dt, LENS_SPRING)
    // Reduced motion turns the lens off, at once.
    const snap = matchMedia("(prefers-reduced-motion: reduce)").matches
    const step = (x: number, v: number, to: number): [number, number] => {
      if (snap) return [to, 0]
      const e = x - to
      return [to + a * e + b * v, c * e + d * v]
    }
    const view = cam.getView()
    const goal = st.on ? 1 : 0
    ;[st.toggle.x, st.toggle.v] = step(st.toggle.x, st.toggle.v, goal)
    let moving = Math.abs(st.toggle.x - goal) > 0.001 || Math.abs(st.toggle.v) > 0.0001
    if (!moving) st.toggle = { x: goal, v: 0 }
    const strength = st.toggle.x * lensGate(view.zoom)
    const { tiles, cluster, centres, index } = st.geometry
    let target = -1
    if (st.pointer && !st.suspended && strength > 0.001) {
      const key = pick(cam.screenToWorld(st.pointer.clientX, st.pointer.clientY), view.zoom)
      target = key === null ? -1 : index.get(key)!
    } else if (strength <= 0.001) st.current = null
    const targets = lensTargets({ tiles, cluster, centres, target, strength, zoom: view.zoom, width: view.width, height: view.height })
    const own = target >= 0 ? cluster[target]! : -1
    const dim = 1 - (1 - LENS_DIM) * strength
    st.elements ??= new Map([...stage.querySelectorAll<HTMLElement>("[data-gallery-tile]")].map((el) => [el.dataset.galleryTile!, el]))
    const springs = st.springs
    for (let i = 0; i < tiles.length; i++) {
      const o = i * STRIDE
      for (let ch = 0; ch < CHANNELS; ch++) {
        const to = ch < 3 ? targets[i * 3 + ch]! : own >= 0 && cluster[i] !== own ? dim : 1
        const x = springs[o + ch * 2]!, v = springs[o + ch * 2 + 1]!
        if (Math.abs(x - to) < EPSILON[ch]! && Math.abs(v) < EPSILON[ch]! / 16) {
          springs[o + ch * 2] = to
          springs[o + ch * 2 + 1] = 0
          continue
        }
        moving = true
        const [nx, nv] = step(x, v, to)
        springs[o + ch * 2] = nx
        springs[o + ch * 2 + 1] = nv
      }
      const el = st.elements.get(tiles[i]!.key)
      if (!el) continue
      const ox = springs[o]!, oy = springs[o + 2]!, sc = springs[o + 4]!, op = springs[o + 6]!
      const rest = ox === 0 && oy === 0 && sc === 1
      const css = (rest ? "" : `translate(${ox.toFixed(2)}px, ${oy.toFixed(2)}px) scale(${sc.toFixed(4)})`) + "|" + (op === 1 ? "" : op.toFixed(3))
      if (st.written.get(el) === css) continue
      st.written.set(el, css)
      el.style.transform = rest ? "" : css.slice(0, css.indexOf("|"))
      el.style.opacity = op === 1 ? "" : op.toFixed(3)
      el.style.zIndex = sc > 1.001 ? String(10 + Math.round(sc * 4)) : ""
    }
    // Hovering keeps the lens awake: the camera can move under a still pointer (a wheel zoom, a glide).
    if (moving || (st.pointer && strength > 0.001)) st.frame = requestAnimationFrame(tick)
    else st.last = 0
  }, [canvas, pick])

  const kick = useCallback(() => {
    const st = state.current
    if (!st.frame) st.frame = requestAnimationFrame(tick)
  }, [tick])

  useEffect(kick, [on, suspended, geometry, kick])

  // The field mounts and unmounts tiles as the view moves: find them again, and write every mounted tile once.
  useLayoutEffect(() => {
    const el = field
    const st = state.current
    st.elements = null
    st.written = new Map()
    if (!el) {
      st.pointer = null
      st.current = null
      return
    }
    const observer = new MutationObserver(() => {
      const st = state.current
      st.elements = null
      st.written = new Map()
      kick()
    })
    observer.observe(el, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [field, kick])

  useEffect(() => {
    const el = field?.closest<HTMLElement>('[aria-roledescription="canvas"]')
    if (!el) return
    const st = state.current
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") return
      st.pointer = { clientX: e.clientX, clientY: e.clientY }
      kick()
    }
    const leave = (e: PointerEvent) => {
      if (e.pointerType === "touch") return
      st.pointer = null
      st.current = null
      kick()
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerdown", move)
    el.addEventListener("pointerleave", leave)
    return () => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerdown", move)
      el.removeEventListener("pointerleave", leave)
      cancelAnimationFrame(st.frame)
      st.frame = 0
    }
  }, [field, kick])

  return useMemo(() => ({
    /** The tile the lens is on at a world point (the gallery's hit test while the lens owns clicks). */
    hit: (world: Point, zoom: number) => pick(world, zoom),
    /** A touch held on the field: the lens follows it (null when it lifts). */
    hold: (p: { clientX: number; clientY: number } | null) => {
      const st = state.current
      st.pointer = p
      if (!p) st.current = null
      kick()
    },
    /** The camera moved: the lens re-picks under a still pointer. */
    kick,
  }), [pick, kick])
}
