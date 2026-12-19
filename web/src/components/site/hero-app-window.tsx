// Ported from the Wonder prototype "Snip Hero App Window coded". The sample library is exported from one local capture
// by web/scripts/sample-library.ts: the canvas layout and sprite sheets below, and the data the inspector opens on a click.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { LENS_DIM, LENS_SHOWN, LENS_SIZE, lensStrengthAtZoom, lensTargets, pickTile, type Geometry } from "@/lib/fisheye-math"
import { PUBLIC_SITE } from "@/lib/site"
import { DEMO_ICONS as IC, DemoIcon as Icon } from "./demo-icons"
import SAMPLE from "./sample-library.json"

// Layout effects measure real DOM boxes; during prerendering there is none, so
// they degrade to passive effects instead of warning about SSR.
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect

type Tile = [key: string, x: number, y: number, h: number, disc: number, label: string, sheet: number, sx: number, sy: number, sw: number, sh: number]
const TILES = SAMPLE.tiles as Tile[]
const SITES = SAMPLE.sites
/** A tile's picture from its sprite sheet, as the background of a box the tile's size. */
function shot([, , , , , , s, x, y, w, h]: Tile) {
  const sheet = SAMPLE.sheets[s]
  return {
    backgroundImage: `url(${sheet.src})`,
    backgroundSize: `${(sheet.w / w) * 100}% ${(sheet.h / h) * 100}%`,
    backgroundPosition: `${(x / (sheet.w - w)) * 100}% ${(y / (sheet.h - h)) * 100}%`,
  }
}

const COLUMN = 240
const HERO_GHOST_PAD = 8
const siteOfDisc = SAMPLE.discs.map((d) => d[3])
const farGeo: Geometry = { x: Float64Array.from(TILES, (t) => t[1]), y: Float64Array.from(TILES, (t) => t[2]), w: Float64Array.from(TILES, () => COLUMN), h: Float64Array.from(TILES, (t) => t[3]) }
const farCluster = TILES.map((t) => t[4])
const farCentres = SAMPLE.discs.map(([x, y]) => ({ x, y }))
const discTops = SAMPLE.discs.map((_, k) => {
  let best = -1
  TILES.forEach((t, i) => {
    if (t[4] === k && (best < 0 || t[2] - t[3] / 2 < TILES[best][2] - TILES[best][3] / 2)) best = i
  })
  return { x: TILES[best][1], y: TILES[best][2] - TILES[best][3] / 2 }
})
const isPage = TILES.map(([key]) => key.startsWith("page:"))
/** The page tile each tile belongs to (a section's page, a page itself): what takes focus back when the inspector closes. */
const pageTile = TILES.map(([key]) => TILES.findIndex(([other]) => other === "page:" + key.split(":")[1]))
const HOMES = SITES.map((s) => s.home)
const siteOfTile = TILES.map((t) => SITES[siteOfDisc[t[4]]])
const TEXT = TILES.map(([, , , , , label], i) => (siteOfTile[i].domain + " " + siteOfTile[i].title + " " + label).toLowerCase())
const MATCH: Record<string, (i: number) => boolean> = {
  all: () => true,
  websites: (i) => HOMES.includes(TILES[i][0]),
  pages: (i) => isPage[i],
  sections: (i) => !isPage[i],
  animations: () => false,
  images: () => false,
}
const FILTERS = (
  [
    { key: "all", label: "All", icon: "grid" },
    { key: "websites", label: "Websites", icon: "globe" },
    { key: "pages", label: "Pages", icon: "file" },
    { key: "sections", label: "Sections", icon: "sections" },
    { key: "animations", label: "Animations", icon: "play" },
    { key: "images", label: "Images", icon: "image" },
  ] as const
).map((f) => ({ ...f, count: TILES.filter((_, i) => MATCH[f.key](i)).length }))
const BOX = SAMPLE.discs.reduce((b, [x, y, r]) => [Math.min(b[0], x - r), Math.min(b[1], y - r), Math.max(b[2], x + r), Math.max(b[3], y + r)], [Infinity, Infinity, -Infinity, -Infinity])
const MAX_Z = 1
/** Where the lens rests while the pointer is away: the page with the sample's recording, so every tab has something. */
const REST = TILES.findIndex(([key]) => key === SAMPLE.recording)
const CAM_TRANSITION = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1)"
const DISC_TRANSITION = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease-out"
const TILE_TRANSITION = "transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out"
type View = { x: number; y: number; z: number; disc: number }
const overviewFor = (h: number, W: number): View => {
  const z = Math.min(0.25, (W - 48) / (BOX[2] - BOX[0]), (h - 188) / (BOX[3] - BOX[1]))
  return { x: (BOX[0] + BOX[2]) / 2, y: (BOX[1] + BOX[3]) / 2 - 14 / z, z, disc: -1 }
}
const framing = (k: number, h: number): View => ({ x: SAMPLE.discs[k][0], y: SAMPLE.discs[k][1], z: Math.min(0.5, Math.max(0.4, (h * 0.84) / (2 * SAMPLE.discs[k][2]))), disc: k })
const lensGate = (z: number) => lensStrengthAtZoom(z, COLUMN, 110, 175)

function Tip({ label, hint, side = "up" }: { label: string; hint?: string | number; side?: string }) {
  return (
    <span aria-hidden="true" data-side={side} className="pointer-events-none absolute bottom-[calc(100%+12px)] left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] font-medium leading-4 [background-color:var(--ink-12)] [color:var(--ink-1)] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-hover:delay-200 data-[side=down]:top-[calc(100%+10px)] data-[side=down]:right-0 data-[side=down]:bottom-auto data-[side=down]:left-auto data-[side=down]:translate-x-0 data-[side=end]:right-0 data-[side=end]:left-auto data-[side=end]:translate-x-0">
      {label}
      {hint !== undefined && <span className="[color:var(--ink-9)]">{hint}</span>}
    </span>
  )
}

/** Messages between the hero and the inspector frame (src/site/entry-inspector.tsx), same origin only. */
export type InspectorMessage =
  | { type: "open"; key: string; keys: string[] }
  | { type: "ready" }
  | { type: "shown" }
  | { type: "closed" }
  | { type: "failed" }
  | { type: "site"; id: string }

/**
 * The app's own inspector, in a frame of its own so none of its code or styles reach the homepage's first load: the frame
 * loads once a visitor reaches for the window (a pointer over it, a touch, or focus inside it) after the page has
 * loaded, so a visit that never does pays nothing for it. Only the public site builds the frame
 * (site/inspector.html); a self-hosted Snip's signed-out page has its own library behind the sign-in.
 */
function useInspector(onSite: (id: string) => void) {
  const frame = useRef<HTMLIFrameElement>(null)
  const ready = useRef(false)
  const queued = useRef<InspectorMessage | null>(null)
  const opener = useRef<{ el: HTMLElement | null; keyboard: boolean }>({ el: null, keyboard: false })
  const site = useRef(onSite)
  site.current = onSite
  const [mounted, setMounted] = useState(false)
  const [state, setState] = useState<"closed" | "opening" | "open" | "failed">("closed")

  useEffect(() => {
    if (!PUBLIC_SITE) return
    const onMessage = (e: MessageEvent<InspectorMessage>) => {
      if (e.origin !== window.location.origin || !frame.current || e.source !== frame.current.contentWindow) return
      const m = e.data
      if (m.type === "ready") {
        ready.current = true
        if (queued.current) frame.current.contentWindow!.postMessage(queued.current, window.location.origin)
        queued.current = null
      } else if (m.type === "shown") {
        setState("open")
        frame.current.focus()
      } else if (m.type === "closed") {
        setState("closed")
        // A ring only for the keyboard: a click that opened it leaves the tile looking as it did.
        opener.current.el?.focus({ preventScroll: true, focusVisible: opener.current.keyboard })
      } else if (m.type === "failed") setState("failed")
      else if (m.type === "site") site.current(m.id)
    }
    window.addEventListener("message", onMessage)
    return () => {
      window.removeEventListener("message", onMessage)
    }
  }, [])

  // The page behind stays put while the inspector is over it.
  useEffect(() => {
    if (state !== "open") return
    const root = document.documentElement
    const before = [root.style.overflow, root.style.scrollbarGutter]
    root.style.overflow = "hidden"
    root.style.scrollbarGutter = "stable"
    return () => {
      ;[root.style.overflow, root.style.scrollbarGutter] = before
    }
  }, [state])

  const asked = useRef(false)
  // The frame boots on this page's thread, so it waits for an idle moment: the gesture that asked for it stays quick.
  const prefetch = () => {
    if (!PUBLIC_SITE || asked.current) return
    asked.current = true
    const mount = () => (typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(() => setMounted(true), { timeout: 2000 }) : window.setTimeout(() => setMounted(true), 300))
    if (document.readyState === "complete") mount()
    else window.addEventListener("load", mount, { once: true })
  }

  // A frame that never answers (offline, a failed load) gives up instead of saying "Opening…" for ever.
  useEffect(() => {
    if (state !== "opening") return
    const t = window.setTimeout(() => setState("failed"), 15000)
    return () => window.clearTimeout(t)
  }, [state])

  // Focus goes back to the tile that opened it: Safari does not focus a button on a click, so it is passed, not read.
  const open = (key: string, keys: string[], from: HTMLElement | null, keyboard: boolean) => {
    opener.current = { el: from, keyboard }
    setState("opening")
    setMounted(true)
    const m: InspectorMessage = { type: "open", key, keys }
    if (ready.current && frame.current?.contentWindow) frame.current.contentWindow.postMessage(m, window.location.origin)
    else queued.current = m
  }

  const element = mounted
    ? createPortal(
        <iframe
          ref={frame}
          src="/site/inspector"
          title="Snip inspector"
          allow="clipboard-write"
          tabIndex={state === "open" ? 0 : -1}
          aria-hidden={state !== "open" || undefined}
          data-open={state === "open"}
          className="invisible fixed inset-0 z-[1000] size-full border-0 bg-transparent [color-scheme:light] data-[open=true]:visible"
        />,
        document.body,
      )
    : null
  return { open, prefetch, opening: state === "opening", failed: state === "failed", element }
}

/** The playable sample library in the hero: lens, framing, search, dock filters, zoom and the hand tool; a page or section opens in the app's inspector. */
export function HeroAppWindow() {
  const body = useRef<HTMLDivElement>(null)
  const tileButtons = useRef<(HTMLButtonElement | null)[]>([])
  const input = useRef<HTMLInputElement>(null)
  const grab = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const current = useRef(-1)
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  const [size, setSize] = useState({ w: 1080, h: 592 })
  const [view, setView] = useState<View | null>(null)
  const [ptr, setPtr] = useState<{ x: number; y: number } | null>(null)
  const [away, setAway] = useState(true)
  const [tool, setTool] = useState("arrow")
  const [lensOn, setLensOn] = useState(true)
  const [filter, setFilter] = useState("all")
  const [query, setQuery] = useState("")
  const [dragging, setDragging] = useState(false)
  const [focused, setFocused] = useState(-1)
  const [opened, setOpened] = useState(false)

  useIsoLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Phones lay the app out at 560 px instead of 1280 so its controls stay readable.
  const compact = size.w < 640
  const W = compact ? 560 : 1280
  const k = size.w / W
  const H = size.h / k
  const home = overviewFor(H, W)
  const v = view ?? home
  const pct = Math.round(v.z * 100)
  const q = query.trim().toLowerCase()
  const ok = useMemo(() => TILES.map((_, i) => MATCH[filter](i) && (!q || TEXT[i].includes(q))), [filter, q])
  const shown = ok.filter(Boolean).length
  const strength = lensOn && tool === "arrow" ? lensGate(v.z) : 0
  const toWorld = (p: { x: number; y: number }) => ({ x: (p.x - W / 2) / v.z + v.x, y: (p.y - H / 2) / v.z + v.y })
  const toApp = (e: { clientX: number; clientY: number }) => {
    const r = body.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }
  }

  const pickOpts = { pad: HERO_GHOST_PAD, width: COLUMN, allow: (i: number) => ok[i] }
  let target = -1
  if (focused >= 0) target = focused
  else if (ptr && !dragging) {
    const w = toWorld(ptr)
    const hit = pickTile(farGeo, w, v.z, current.current, pickOpts)
    target = hit >= 0 && (v.disc < 0 || farCluster[hit] === v.disc) ? hit : -1
  } else if (away && v.disc < 0 && ok[REST]) target = REST
  current.current = target
  const lens = useMemo(
    () =>
      lensTargets({
        geometry: farGeo,
        cluster: farCluster,
        centres: farCentres,
        target,
        strength,
        centre: v.disc >= 0 ? LENS_SIZE.disc : LENS_SIZE.overview,
        radius: v.disc >= 0 ? 768 : 512,
        zoom: v.z,
        width: W,
        height: H,
        shown: v.disc >= 0 ? LENS_SHOWN : undefined,
      }),
    [target, v.disc, v.z, W, H, strength],
  )

  const inspector = useInspector((id) => {
    const k = SAMPLE.discs.findIndex((d) => SITES[d[3]].id === id)
    if (k >= 0) setView(framing(k, H))
  })
  // Stepping in the inspector goes through what is shown of the same website, in canvas order.
  const inspect = (i: number, keyboard = false) => {
    if (!PUBLIC_SITE) return setView(framing(farCluster[i], H))
    setOpened(true)
    inspector.open(TILES[i][0], TILES.flatMap((t, j) => (ok[j] && t[4] === TILES[i][4] ? [t[0]] : [])), tileButtons.current[pageTile[i]] ?? null, keyboard)
  }

  const zoomTo = (z: number) => {
    const nz = Math.min(MAX_Z, Math.max(home.z, z))
    if (v.disc >= 0 && nz < framing(v.disc, H).z * 0.7) setView(null)
    else setView({ ...v, z: nz })
  }

  useIsoLayoutEffect(() => {
    keys.current = (e) => {
      const root = body.current?.parentElement
      if (!root || !(root.matches(":hover") || root.contains(document.activeElement))) return
      const typing = (e.target as HTMLElement | null)?.tagName === "INPUT"
      if (e.key === "Escape") {
        if (typing && query) setQuery("")
        else if (typing) input.current?.blur()
        else setView(null)
        return
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "/") {
        e.preventDefault()
        input.current?.focus()
      } else if (e.key === "l" || e.key === "L") setLensOn((on) => !on)
      else if (e.key === "v" || e.key === "V") setTool("arrow")
      else if (e.key === "h" || e.key === "H") setTool("hand")
      else if (e.key === "+" || e.key === "=") zoomTo(v.z * 1.25)
      else if (e.key === "-" || e.key === "_") zoomTo(v.z / 1.25)
      else if (e.key === "0") setView(null)
      else if (e.key.startsWith("Arrow")) {
        e.preventDefault()
        const d = 60 / (k * v.z)
        setView({ ...v, x: v.x + (e.key === "ArrowRight" ? d : e.key === "ArrowLeft" ? -d : 0), y: v.y + (e.key === "ArrowDown" ? d : e.key === "ArrowUp" ? -d : 0) })
      }
    }
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-island]")) return
    grab.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, moved: false }
    body.current?.setPointerCapture(e.pointerId)
  }

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = grab.current
    if (g) {
      const dx = e.clientX - g.x
      const dy = e.clientY - g.y
      if (!g.moved && Math.abs(dx) + Math.abs(dy) > 3) {
        g.moved = true
        setDragging(true)
      }
      if (g.moved) setView({ ...v, x: g.vx - dx / (k * v.z), y: g.vy - dy / (k * v.z) })
      return
    }
    if ((e.target as HTMLElement).closest("[data-island]")) setPtr(null)
    else setPtr(toApp(e))
  }

  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = grab.current
    grab.current = null
    if (body.current?.hasPointerCapture(e.pointerId)) body.current.releasePointerCapture(e.pointerId)
    if (!g) return
    if (g.moved) return setDragging(false)
    if (tool === "hand") return
    const w = toWorld(toApp(e))
    const hit = pickTile(farGeo, w, v.z, target, pickOpts)
    if (hit >= 0 && v.disc >= 0 && farCluster[hit] !== v.disc) setView(framing(farCluster[hit], H))
    else if (hit >= 0) inspect(hit)
    else if (v.disc >= 0) setView(null)
  }

  return (
    <div className="flex w-full flex-1 flex-col [background-color:var(--card)] border-t [border-top-color:var(--dev-fiber)] border-b [border-bottom-color:var(--dev-fiber)] border-l [border-left-color:var(--dev-fiber)] border-r [border-right-color:var(--dev-fiber)] shadow-[0px_2px_4px_var(--dev-shadow),0px_24px_60px_var(--dev-shadow)] font-sans text-base font-normal not-italic leading-normal tracking-[0px] rounded-[20px] overflow-clip">
      <div ref={body} data-tool={tool} data-dragging={dragging} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerEnter={() => { setAway(false); inspector.prefetch() }} onPointerDownCapture={inspector.prefetch} onFocusCapture={inspector.prefetch} onPointerLeave={() => { setAway(true); setPtr(null) }} className="relative w-full flex-1 overflow-clip select-none touch-pan-y [background-color:var(--ground)] data-[tool=hand]:cursor-grab data-[dragging=true]:cursor-grabbing">
        <div style={{ width: W, height: H, transform: `scale(${k})` }} className="absolute left-0 top-0 origin-top-left [color:var(--ink-12)]">
          <div className="absolute inset-0 isolate overflow-clip">
            <div style={{ transform: `translate3d(${W / 2 - v.x * v.z}px, ${H / 2 - v.y * v.z}px, 0) scale(${v.z})`, transition: dragging ? "none" : CAM_TRANSITION, "--ring": 2 / (k * v.z) + "px" } as React.CSSProperties} className="absolute top-0 left-0 origin-top-left">
              {TILES.map((tile, i) => {
                const lx = lens[i * 3]
                const ly = lens[i * 3 + 1]
                const ls = lens[i * 3 + 2]
                const dimmed = !ok[i] || (v.disc >= 0 && farCluster[i] !== v.disc)
                const style = {
                  left: tile[1] - COLUMN / 2,
                  top: tile[2] - tile[3] / 2,
                  width: COLUMN,
                  height: tile[3],
                  zIndex: i === target ? 999 : Math.round(ls * 100),
                  transform: lx || ly || ls !== 1 ? `translate3d(${lx}px, ${ly}px, 0) scale(${ls})` : undefined,
                  opacity: dimmed ? LENS_DIM : undefined,
                  transition: TILE_TRANSITION,
                  ...shot(tile),
                }
                // Pages take focus, so the keyboard can open them; the many sections open by pointer only.
                return isPage[i] ? (
                  <button
                    key={tile[0]}
                    ref={(el) => {
                      tileButtons.current[i] = el
                    }}
                    type="button"
                    aria-label={(PUBLIC_SITE ? "Open " : "Show ") + tile[5] + ", " + siteOfTile[i].domain}
                    tabIndex={ok[i] ? undefined : -1}
                    onFocus={(e) => {
                      // The keyboard's focus leads the lens and the camera; a click's focus leaves both to the pointer.
                      if (!e.currentTarget.matches(":focus-visible")) return
                      setFocused(i)
                      if (v.disc >= 0 && farCluster[i] !== v.disc) setView(framing(farCluster[i], H))
                    }}
                    onBlur={() => setFocused(-1)}
                    onClick={(e) => e.detail === 0 && inspect(i, true)}
                    className="absolute block overflow-hidden [background-color:var(--ink-3)] [mask-image:linear-gradient(to_bottom,#000_78%,transparent)] outline-none focus-visible:[mask-image:none] focus-visible:[outline:var(--ring)_solid_var(--ink-12)]"
                    style={style}
                  />
                ) : (
                  <div key={tile[0]} className="absolute overflow-hidden [background-color:var(--ink-3)]" style={style} />
                )
              })}
            </div>
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-20 bg-linear-to-b from-(--ground) to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-linear-to-t from-(--ground) to-transparent" />
          <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
            {discTops.map((top, i) => {
              const showDisc = v.z < 0.3
              const dx = (top.x - v.x) * v.z + W / 2
              const dy = (top.y - v.y) * v.z + H / 2 - 33
              return (
                <button
                  key={SITES[siteOfDisc[i]].id}
                  type="button"
                  data-island="true"
                  aria-label={"Focus " + SITES[siteOfDisc[i]].domain}
                  tabIndex={showDisc ? undefined : -1}
                  aria-hidden={!showDisc || undefined}
                  onClick={() => setView(framing(i, H))}
                  style={{
                    transform: `translate3d(${dx}px, ${dy}px, 0) translateX(-50%)`,
                    opacity: showDisc ? 1 : 0,
                    transition: dragging ? "opacity 140ms ease-out" : DISC_TRANSITION,
                  }}
                  className={`site-pop-in absolute left-0 top-0 flex h-7 items-center gap-1.5 rounded-full px-2 [animation-delay:350ms] [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] hover:[background-color:var(--ink-2)] ${showDisc ? "pointer-events-auto" : "pointer-events-none"}`}
                >
                  <img src={SAMPLE.base + SITES[siteOfDisc[i]].favicon} alt="" width={14} height={14} loading="lazy" className="block size-3.5 shrink-0 rounded-[4px]" />
                  {SITES[siteOfDisc[i]].title}
                </button>
              )
            })}
          </div>
          {shown === 0 && (
            <div data-island="true" className="site-pop-in absolute top-[46%] left-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5 text-center">
              <span className="text-[15px] font-medium [color:var(--ink-12)]">{q ? "No matches for “" + query.trim() + "”" : filter === "animations" ? "No animations yet" : "No images yet"}</span>
              {q ? (
                <button type="button" onClick={() => { setQuery(""); setFilter("all") }} className="text-[13px] underline decoration-(--ink-7) underline-offset-2 [color:var(--ink-11)] hover:[color:var(--ink-12)]">Clear the search</button>
              ) : (
                <span className="max-w-[320px] text-[13px] leading-5 [color:var(--ink-11)]">{filter === "animations" ? "Hover and scroll recordings land here as Snip captures sites." : "Images you drop on the canvas land here."}</span>
              )}
            </div>
          )}
          {PUBLIC_SITE && (!opened || inspector.opening || inspector.failed) && (
            <span role="status" className="site-pop-in pointer-events-none absolute top-[72px] left-1/2 z-40 flex h-8 -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full px-3 text-[13px] font-[450] leading-none [color:var(--play-ink-soft)] [animation-delay:600ms] [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
              {inspector.opening ? "Opening…" : inspector.failed ? "Couldn’t open it. Try again" : (
                <>
                  <span className="pointer-coarse:hidden">Click a page to inspect it</span>
                  <span className="hidden pointer-coarse:inline">Tap a page to inspect it</span>
                </>
              )}
            </span>
          )}
          {v.disc >= 0 && (
            <button type="button" data-island="true" onClick={() => setView(null)} className="site-pop-in absolute top-[72px] left-6 z-40 flex h-8 items-center gap-1 rounded-full pr-3 pl-2 text-[13px] [color:var(--ink-12)] [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] hover:[background-color:var(--ink-2)] active:scale-[0.97]">
              <span className="size-4">
                <Icon d={[["path", { d: "M15 6L9 12L15 18" }]]} />
              </span>
              All sites
            </button>
          )}
          {inspector.element}
          <div className="absolute top-[26px] left-[18px] z-[70] flex gap-2">
            <div className="size-3 rounded-full [background-color:var(--video-red)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
            <div className="size-3 rounded-full [background-color:var(--video-yellow)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
            <div className="size-3 rounded-full [background-color:var(--play-mint)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-0 z-50 grid grid-cols-[64px_minmax(0,1fr)] items-center gap-3 px-6 py-3 sm:grid-cols-[minmax(0,1fr)_384px_minmax(0,1fr)] *:pointer-events-auto">
            <div />
            <label data-island="true" className="flex h-10 w-full cursor-text items-center gap-2 rounded-full px-3 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md transition-[scale] duration-(--spring-duration) ease-(--spring-ease) motion-safe:hover:scale-[1.02] motion-safe:has-[input:focus]:scale-[1.02]">
              <span className="size-3.5 shrink-0 [color:var(--ink-9)]">
                <Icon d={IC.search} />
              </span>
              <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search saves or paste a link" aria-label="Search your saves" className="min-w-0 flex-1 bg-transparent outline-none [color:var(--ink-12)] placeholder:[color:var(--ink-10)]" />
              {query && (
                <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="grid size-5 shrink-0 place-items-center rounded-full [background-color:var(--ink-3)] [color:var(--ink-11)] hover:[color:var(--ink-12)]">
                  <span className="size-3">
                    <Icon d={IC.x} w={2.5} />
                  </span>
                </button>
              )}
            </label>
            <div className="hidden items-center gap-3 justify-self-end sm:flex">
              <span className="flex h-8 w-fit items-center whitespace-nowrap rounded-full px-3 text-left text-[13px] leading-none font-[450] not-italic [color:var(--play-ink-soft)] [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">Sample library</span>
              <div data-island="true" className="flex h-10 items-center gap-1.5 rounded-full p-1 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
                <button type="button" aria-label="Connect MCP" className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.mcp} />
                  </span>
                  <Tip label="Connect MCP" side="down" />
                </button>
                <div className="grid size-8 place-items-center rounded-full text-[12px] uppercase [background-color:var(--ink-3)] [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-4)]">
                  <span>M</span>
                </div>
              </div>
            </div>
          </div>
          <div className={"pointer-events-none absolute inset-x-0 bottom-0 z-50 items-end gap-3 px-6 pb-6 *:pointer-events-auto " + (compact ? "flex justify-between" : "grid grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)]")}>
            <div className="flex justify-start gap-2">
              {!compact && (
                <div aria-hidden data-island="true" className="flex h-10 shrink-0 items-center gap-0.5 rounded-full p-1 text-xs font-medium tracking-[-0.01em] [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
                  <span className="grid h-8 place-items-center rounded-full px-3 [background-color:var(--ink-3)] [color:var(--ink-12)] [box-shadow:inset_0_0_0_1px_var(--ink-6)]">Canvas</span>
                  <span className="grid h-8 place-items-center rounded-full px-3 [color:var(--ink-11)]">Grid</span>
                </div>
              )}
              <div data-island="true" className="flex h-10 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
                {!compact && (<>
<button type="button" aria-label="Select" aria-pressed={tool === "arrow"} onClick={() => setTool("arrow")} className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.cursor} w={1.5} />
                  </span>
                  <Tip label="Select" hint="V" />
                </button>
                <button type="button" aria-label="Hand" aria-pressed={tool === "hand"} onClick={() => setTool("hand")} className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.hand} w={1.5} />
                  </span>
                  <Tip label="Hand" hint="H" />
                </button>
</>)}
                <button type="button" aria-label="Lens" aria-pressed={lensOn} onClick={() => setLensOn((on) => !on)} className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.lens} w={1.5} />
                  </span>
                  <Tip label={lensOn ? "Lens on" : "Lens off"} hint="L" />
                </button>
              </div>
            </div>
            <div data-island="true" className="flex h-12 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
              {FILTERS.map((f) => (
                <button key={f.key} type="button" aria-label={f.label} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)} className="group relative grid size-10 shrink-0 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)] active:scale-[0.97] aria-pressed:[background-color:var(--ink-12)] aria-pressed:[color:var(--ink-1)] aria-pressed:hover:[background-color:var(--ink-12)] aria-pressed:hover:[color:var(--ink-1)]">
                  <span className="size-[18px] shrink-0">
                    <Icon d={IC[f.icon]} />
                  </span>
                  <Tip label={f.label} hint={f.count} />
                </button>
              ))}
              {!compact && (<>
<span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
              <button type="button" aria-label="Boards, in All saves" className="group relative grid size-10 shrink-0 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)]">
                <span className="size-[18px]">
                  <Icon d={IC.layers} />
                </span>
                <Tip label="Boards" hint="All saves" />
              </button>
</>)}
            </div>
            <div className={compact ? "hidden" : "flex justify-end"}>
              <div data-island="true" className="flex h-10 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
                <button type="button" aria-label="Zoom out" aria-disabled={v.z <= home.z + 0.001} onClick={() => zoomTo(v.z / 1.25)} className="grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92] aria-disabled:pointer-events-none aria-disabled:opacity-40">
                  <span className="size-4">
                    <Icon d={IC.minus} />
                  </span>
                </button>
                <button type="button" aria-label={"Zoom " + pct + "%, reset to 100%"} onClick={() => zoomTo(1)} className="grid h-8 w-11 place-items-center rounded-full text-[12px] tabular-nums transition-colors duration-150 hover:[background-color:var(--ink-3)]">{pct + "%"}</button>
                <button type="button" aria-label="Zoom in" aria-disabled={v.z >= MAX_Z - 0.001} onClick={() => zoomTo(v.z * 1.25)} className="grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92] aria-disabled:pointer-events-none aria-disabled:opacity-40">
                  <span className="size-4">
                    <Icon d={IC.plus} />
                  </span>
                </button>
                <button type="button" aria-label="Recenter" onClick={() => setView(null)} className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92]">
                  <span className="size-4">
                    <Icon d={IC.full} />
                  </span>
                  <Tip label="Recenter" hint="0" side="end" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
