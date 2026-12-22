import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactElement, type RefObject } from "react"
import { useLocation, useSearch } from "wouter"
import { navigate as go, useHistoryState } from "wouter/use-browser-location"
import { AgentBanner } from "@/components/agent-banner"
import { ArrowUpRightIcon, SparklesIcon, Trash2Icon, XIcon } from "@/components/icons"
import { EMPTY_SELECTION, pruneSelection, SelectionBar, selectionSize, toggleIn, togglePage, withPageView, type Selection } from "@/components/prompt-selection"
import { useDesktopState } from "@/hooks/use-desktop-state"
import { SavePagesButton } from "@/components/save-pages"
import { TokensPanel } from "@/components/tokens-panel"
import { TopBar } from "@/components/top-bar"
import { CaptureLanding, CaptureStatus, FirstRunPrompt } from "@/components/canvas/capture-card"
import { DropOverlay } from "@/components/canvas/drop-overlay"
import { notify } from "@/components/notify"
import { BottomBar, cornerButton, cornerIsland, IslandDivider } from "@/components/canvas/bottom-bar"
import { countOf, FilterDock } from "@/components/canvas/filter-dock"
import { GAP, layoutHome, placedByHand, onColumnGrid, PLAZA, settleKept, stageTiles, visibleTiles, type HomeItem, type HomeLayout, type Placement, type Plaza, type Slot } from "@/components/canvas/home-layout"
import { boundsOf, useGalleryEditing } from "@/components/canvas/gallery-editing"
import { tilePosition, useGalleryPositions } from "@/components/canvas/gallery-positions"
import { useGalleryReflow } from "@/components/canvas/gallery-reflow"
import { frameGallery, GallerySiteLabels, gallerySitePins, placeSiteLabels, SITE_LABEL_ZOOM, type SiteLabel } from "@/components/canvas/gallery-site-labels"
import { isFar, tileToward, type Disc } from "@/components/canvas/far-view"
import { DISC_HIT, useFarView } from "@/components/canvas/far-layer"
import { InfiniteCanvas, type CanvasView, type InfiniteCanvasHandle, type WorldRect } from "@/components/canvas/infinite-canvas"
import type { GalleryTool } from "@/components/canvas/gallery-gestures"
import { ItemInspector, type PagePrompt } from "@/components/canvas/item-inspector"
import { CapturePill, DeleteSitesDialog, isBusy, SiteScopeDetails, useSite, type SiteDeleteTarget, type SiteDetail } from "@/components/canvas/site-scope"
import { readyReceipt } from "@/components/capture-controls"
import { CanvasTile, HomeTile, homeImage, type SiteChipTarget } from "@/components/canvas/tiles"
import { keepPageScreens, pageScreensVersion, subscribePageScreens } from "@/components/canvas/page-screens"
import { itemAspect, RELOAD_EVENT, reloadCanvas, type CanvasFilter, type CanvasItem, type SiteFilter } from "@/components/canvas/types"
import { ViewSwitch } from "@/components/canvas/view-switch"
import { Zoom } from "@/components/canvas/zoom-controls"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { api, type Filters, type LibraryTypeCounts, type Page, type PageWithRef, type Paged, type RefSummary, type SectionItem } from "@/lib/api"
import { parseProgress } from "@/lib/capture-progress"
import { useCollections } from "@/lib/collections"
import { masonry, useGridColumns, useGridSize, useHomeView, useLensPref, useReducedMotion } from "@/lib/prefs"
import { galleryQuery } from "@/lib/search-intent"
import { revealed, seenLanded, useWantedSave } from "@/lib/landed"
import { backLabel, enterSite, entry, FILTER_NAMES, landedByHistory, leaveSite, patchEntry, providePosition, type Entry } from "@/lib/scope"
import { SPRING } from "@/lib/spring"
import { cn } from "@/lib/utils"
import { Cursor02Icon, HandIcon, SearchAddIcon, ZoomInAreaIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { siteNameOf } from "../../../shared/labels"

const FILTERS: CanvasFilter[] = ["all", "websites", "pages", "sections", "animations", "images"]
const SITE_FILTERS: SiteFilter[] = ["all", "pages", "sections", "animations", "tokens"]
export const keyOf = (it: CanvasItem) => `${it.kind}:${it.id}`

/** A section of one of a site's pages as the sections feed lists it, for a link that opens it outside that feed. */
const sectionItem = (page: Page, index: number, reference: RefSummary): CanvasItem => {
  const s = page.sections[index]!
  const section: SectionItem = {
    id: `${page.id}:${index}`, pageId: page.id, referenceId: page.referenceId, index, kind: s.kind, label: s.label, key: s.key, thumbKey: s.thumbKey ?? null,
    width: page.desktopWidth ?? 1440, height: Math.round(s.height), path: page.path, url: page.url, reference, createdAt: page.createdAt,
  }
  return { kind: "section", id: section.id, section }
}

// Each feed loads up to CAP items up front; the layout keeps placements when the feed refreshes.
const PAGE = 100
const CAP = 400

// A query's feeds page through search's order, which a capture landing between two pages can shift, so an item seen on
// an earlier page is not shown twice.
async function loadAll<T extends { id: string }>(fetchPage: (cursor: string | null) => Promise<Paged<T>>) {
  const out = new Map<string, T>()
  let cursor: string | null = null
  do {
    const page: Paged<T> = await fetchPage(cursor)
    for (const item of page.items) if (!out.has(item.id)) out.set(item.id, item)
    cursor = page.nextCursor
  } while (cursor && out.size < CAP)
  return [...out.values()]
}

const createdAt = (it: CanvasItem) =>
  (it.kind === "page" ? it.page : it.kind === "section" ? it.section : it.kind === "animation" ? it.animation : it.kind === "image" ? it.image : it.reference).createdAt

const pageTiles = (ps: PageWithRef[]) => ps.filter((p) => p.desktopThumbKey || p.mobileThumbKey).map((page): CanvasItem => ({ kind: "page", id: page.id, page }))

/**
 * All for a query, in search's order: each page where search ranks it, followed by its sections top to bottom; images,
 * matched by their title, after them.
 */
async function rankedAll(f: Filters): Promise<CanvasItem[]> {
  const [pages, sections, images] = await Promise.all([loadAll((c) => api.pages(f, c, PAGE)), FEEDS.sections(f), FEEDS.images(f)])
  const rank = new Map(pages.map((p, i) => [p.id, i]))
  const at = (it: CanvasItem) => rank.get(it.kind === "section" ? it.section.pageId : it.id) ?? rank.size
  const index = (it: CanvasItem) => (it.kind === "section" ? it.section.index : -1)
  return [...[...pageTiles(pages), ...sections].sort((a, b) => at(a) - at(b) || index(a) - index(b)), ...images]
}

const FEEDS: Record<CanvasFilter, (f: Filters) => Promise<CanvasItem[]>> = {
  websites: (f) => loadAll((c) => api.references(f, c, PAGE)).then((rs) => rs.map((reference): CanvasItem => ({ kind: "website", id: reference.id, reference }))),
  pages: (f) => loadAll((c) => api.pages(f, c, PAGE)).then(pageTiles),
  sections: (f) => loadAll((c) => api.sections(f, c, PAGE)).then((ss) => ss.map((section): CanvasItem => ({ kind: "section", id: section.id, section }))),
  animations: (f) => loadAll((c) => api.animations(f, c, PAGE)).then((as) => as.map((animation): CanvasItem => ({ kind: "animation", id: animation.id, animation }))),
  images: (f) => loadAll((c) => api.images(f, c, PAGE)).then((is) => is.map((image): CanvasItem => ({ kind: "image", id: image.id, image }))),
  // Animations stay out of All: hover recordings are small element crops that crowd the field as stills.
  all: (f) =>
    f.q ? rankedAll(f) : Promise.all([FEEDS.pages(f), FEEDS.sections(f), FEEDS.images(f)]).then((lists) => lists.flat().sort((a, b) => createdAt(b).localeCompare(createdAt(a)))),
}

// The last few feeds and counts, so Back to a place shows it at once while it refreshes, and each place's slots, so its
// items stay where they were when it refreshes or Back returns to it.
const feedCache = new Map<string, CanvasItem[]>()
const slotCache = new Map<string, Map<string, Slot>>()
const countCache = new Map<string, LibraryTypeCounts>()
function cache<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key)
  map.set(key, value)
  if (map.size > 12) map.delete(map.keys().next().value!)
}
window.addEventListener(RELOAD_EVENT, () => {
  feedCache.clear()
  countCache.clear()
})

/**
 * The current feed; items is null until the first load for this place (none when `filter` is null). Refetches on
 * RELOAD_EVENT and when `version` changes, keeping what it shows meanwhile.
 */
function useFeed(filter: CanvasFilter | null, q: string, site: string | null, version: string) {
  const key = `${site ?? ""}|${filter}|${q}`
  const [state, setState] = useState<{ key: string; items: CanvasItem[] | null; error?: string }>()
  useEffect(() => {
    if (!filter) return
    let latest = 0
    const load = () => {
      const n = ++latest
      FEEDS[filter]({ q: q || undefined, reference: site ?? undefined }).then(
        (items) => {
          if (n !== latest) return
          cache(feedCache, key, items)
          setState({ key, items })
        },
        (e: Error) => n === latest && setState((s) => ({ key, items: s?.key === key ? s.items : (feedCache.get(key) ?? null), error: e.message })),
      )
    }
    load()
    window.addEventListener(RELOAD_EVENT, load)
    return () => {
      latest = -1
      window.removeEventListener(RELOAD_EVENT, load)
    }
  }, [filter, q, site, key, version])
  if (!filter) return { items: [], error: undefined }
  return state?.key === key ? state : { items: feedCache.get(key) ?? null, error: undefined }
}

/** Counts for the dock: undefined while the first request is out, null if it failed. */
function useCounts(q: string, site: string | null, version: string) {
  const key = `${site ?? ""}|${q}`
  const [state, setState] = useState<{ key: string; counts: LibraryTypeCounts | null }>()
  useEffect(() => {
    let alive = true
    const load = () =>
      api.counts({ q: q || undefined, reference: site ?? undefined }).then(
        (c) => {
          if (!alive) return
          cache(countCache, key, c)
          setState({ key, counts: c })
        },
        () => alive && setState((s) => (s?.key === key ? s : { key, counts: countCache.get(key) ?? null })),
      )
    void load()
    window.addEventListener(RELOAD_EVENT, load)
    return () => {
      alive = false
      window.removeEventListener(RELOAD_EVENT, load)
    }
  }, [q, site, key, version])
  return state?.key === key ? state.counts : countCache.get(key)
}

/** Selecting for a prompt inside a site: pages and recordings can be picked. */
const pickable = (it: CanvasItem) => it.kind === "page" || it.kind === "animation"
const isPicked = (s: Selection, it: CanvasItem) => (it.kind === "page" ? s.pages.includes(it.id) : it.kind === "animation" ? s.animations.includes(it.id) : false)

/** A page a running capture hasn't saved yet. The one being captured and those behind it look the same, as on the capture card. */
type Pending = { label: string }
const PENDING_KEY = "pending:"
const siteKey = ({ domain, id }: { domain: string; id: string }) => domain ? `domain:${domain}` : `reference:${id}`
function homeItem(item: CanvasItem): HomeItem {
  const base = { key: keyOf(item), aspect: itemAspect(item, true) }
  switch (item.kind) {
    case "page": return { ...base, site: siteKey(item.page.reference) }
    case "section": return { ...base, site: siteKey(item.section.reference), parent: `page:${item.section.pageId}` }
    case "animation": return { ...base, site: siteKey(item.animation.reference), parent: item.animation.pageId ? `page:${item.animation.pageId}` : undefined }
    case "website": return { ...base, site: siteKey(item.reference) }
    case "image": return base
  }
}
const PendingTile = ({ p, style }: { p: Pending; style: CSSProperties }) => (
  <Skeleton aria-hidden className="pointer-events-none absolute rounded-md" style={style}>
    <span className="max-w-full truncate">{p.label}</span>
  </Skeleton>
)

/** What's still to come in a site that is capturing, as on the capture card: the page being captured, and how many are queued behind it when the total is known. */
function pendingOf(d: SiteDetail | null): Pending[] {
  const r = d?.reference
  // A capture whose agent went quiet is not working on a page: nothing to hold a place for.
  if (!r || !isBusy(r) || r.quietSince) return []
  const progress = parseProgress(r)
  const first: Pending =
    r.status === "paused" ? { label: "Paused" }
    : r.status === "queued" ? { label: "Queued" }
    : { label: progress?.path ?? "Starting…" }
  const queued = progress?.total ? progress.total - progress.n : 0
  return queued > 0 ? [first, { label: `${queued} more queued` }] : [first]
}

const at = (t: Pick<Placement, "x" | "y" | "w" | "h">) => ({ left: t.x, top: t.y, width: t.w, height: t.h })

/**
 * The tiles in (and near) view. Reuses the element of every tile that stays in view, so a new rect costs only the tiles
 * entering; a zoom step that brings in hundreds mounts them over a few frames (see stageTiles).
 */
const Field = memo(function Field({
  place,
  layout,
  items,
  rect,
  onOpen,
  scoped,
  pick,
  pending,
  selected,
  moving,
  onGallerySelect,
  onSiteMenu,
}: {
  place: string
  layout: HomeLayout
  items: CanvasItem[]
  rect: WorldRect
  onOpen: (item: CanvasItem) => void
  /** Inside a site. */
  scoped?: boolean
  /** Selecting for a prompt: what is picked. */
  pick?: Selection | null
  /** Slots after the items for pages a capture is still to save. */
  pending?: Pending[]
  selected: ReadonlySet<string>
  moving: readonly Placement[]
  onGallerySelect: (key: string, toggle: boolean) => void
  onSiteMenu?: (site: SiteChipTarget, point: { x: number; y: number }) => void
}) {
  // `mounted` is the set of keys the last commit put on the canvas.
  const cache = useMemo(() => ({ elements: new Map<string, ReactElement>(), mounted: new Set<string>() }), [layout, items, onOpen, scoped, pick, pending, selected, moving, onGallerySelect, onSiteMenu])
  const [, nextFrame] = useState(0)
  const stage = useRef<HTMLDivElement>(null)
  const mounted = useRef<ReadonlySet<string> | null>(null)
  const [retained, setRetained] = useState<{ place: string; keys: ReadonlySet<string> | null }>({ place, keys: null })
  if (retained.place !== place) {
    setRetained({ place, keys: matchMedia("(prefers-reduced-motion: reduce)").matches ? null : mounted.current })
  }
  useEffect(() => {
    if (!retained.keys) return
    const timer = setTimeout(() => setRetained((current) => current === retained ? { place, keys: null } : current), SPRING.duration)
    return () => clearTimeout(timer)
  }, [place, retained])
  const movingKeys = useMemo(() => new Set(moving.map((t) => t.key)), [moving])
  const wanted = moving.length || retained.keys ? layout.tiles.filter((t) => retained.keys?.has(t.key) || movingKeys.has(t.key) || (t.x < rect.x + rect.w && t.x + t.w > rect.x && t.y < rect.y + rect.h && t.y + t.h > rect.y)) : visibleTiles(layout, rect)
  // A new feed or layout mounts everything at once: there is no view to keep smooth yet.
  const { tiles: staged, later } = cache.mounted.size ? stageTiles(wanted, cache.mounted, rect) : { tiles: wanted, later: false }
  const kept = new Map<string, ReactElement>()
  const tiles = staged.map((t) => {
    let el = cache.elements.get(t.key)
    if (!el) {
      const item = items[t.index]
      el = item ? (
        <HomeTile
          key={t.key}
          item={item}
          x={t.x}
          y={t.y}
          w={t.w}
          h={t.h}
          onOpen={onOpen}
          scoped={scoped}
          checked={pick && pickable(item) ? isPicked(pick, item) : undefined}
          dim={!!pick && !pickable(item)}
          galleryKey={pick ? undefined : t.key}
          selected={selected.has(t.key)}
          moving={movingKeys.has(t.key)}
          onGallerySelect={onGallerySelect}
          onSiteMenu={onSiteMenu}
        />
      ) : (
        <PendingTile key={t.key} p={pending![t.index - items.length]!} style={at(t)} />
      )
    }
    kept.set(t.key, el)
    return el
  })
  cache.elements = kept
  useLayoutEffect(() => {
    cache.mounted = new Set(kept.keys())
    mounted.current = cache.mounted
    if (!later) return
    const frame = requestAnimationFrame(() => nextFrame((n) => n + 1))
    return () => cancelAnimationFrame(frame)
  })
  useGalleryReflow(place, layout.tiles, stage)
  return <div ref={stage} data-gallery-stage>{tiles}</div>
})

// Slots around the plaza: skeletons while loading, dashed placeholders when there's nothing to show yet.
const GHOST_ITEMS = [1.6, 0.8, 1.3, 1, 1.6, 0.75, 1.45, 1.6, 1.1, 0.9, 1.6, 1.25, 1.6, 0.8].map((aspect, i) => ({ key: `ghost${i}`, aspect }))
const Ghosts = memo(function Ghosts({ loading, plaza }: { loading: boolean; plaza: Plaza }) {
  // Laid out around the same measured plaza as the field, so they never cover what it holds.
  const ghosts = useMemo(() => layoutHome(GHOST_ITEMS, plaza).tiles, [plaza])
  return ghosts.map((t) =>
    loading ? (
      <Skeleton key={t.key} className="pointer-events-none absolute rounded-md" style={at(t)} />
    ) : (
      <div key={t.key} aria-hidden className="pointer-events-none absolute rounded-md border border-dashed border-ink-6" style={at(t)} />
    ),
  )
})

/**
 * The Grid: items in feed order, placed by masonry (see prefs.ts) so the newest fill the top row left to right, and Tab
 * follows the same order.
 */
function MasonryGrid({ aspects, columns, children }: { aspects: number[]; columns: number; children: (index: number, style: CSSProperties) => ReactElement }) {
  const [width, setWidth] = useState(0)
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    // Measured before the first paint, so Grid never shows a frame without its tiles.
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const column = Math.max(0, (width - GRID_GAP * (columns - 1)) / columns)
  const { at, height } = masonry(aspects, columns, column, GRID_GAP)
  return (
    <div ref={measure} data-grid className="relative" style={{ height }}>
      {width > 0 && at.map((p, i) => children(i, { position: "absolute", left: p.column * (column + GRID_GAP), top: p.top, width: column, aspectRatio: aspects[i] }))}
    </div>
  )
}
const GRID_GAP = 16

/** Bottom-left island: the Arrow and Hand tools and the lens toggle. */
function CanvasTools({ tool, onToolChange, movable, lens }: {
  tool: GalleryTool
  onToolChange?: (tool: GalleryTool) => void
  movable?: boolean
  /** The fisheye lens's toggle (home only). Unavailable under reduced motion, where the lens is always off. */
  lens?: { on: boolean; available: boolean; onToggle: () => void }
}) {
  // On reads as pressed in: a fill two steps above the island with a hairline, so it never passes for the one-step hover.
  const pressable = cn(cornerButton, "aria-pressed:bg-ink-3 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-ink-6 aria-pressed:ring-inset dark:aria-pressed:bg-ink-5 dark:aria-pressed:ring-ink-7")
  return (
    <div role="group" aria-label="Canvas tools" className={cornerIsland}>
      {(["arrow", "hand"] as const).map((name) => (
        <button
          key={name}
          type="button"
          aria-label={name === "arrow" ? "Arrow" : "Hand"}
          aria-pressed={tool === name}
          aria-keyshortcuts={name === "arrow" ? "V" : "H"}
          title={name === "arrow" ? movable ? "Arrow (V) · Open a tile or drag its edge" : "Arrow (V) · Open a tile or select with Shift. Tiles move in All saves with no search" : "Hand (H) · Pan"}
          className={pressable}
          onClick={() => onToolChange?.(name)}
        >
          <HugeiconsIcon icon={name === "arrow" ? Cursor02Icon : HandIcon} />
        </button>
      ))}
      {lens && (
        <>
          <IslandDivider />
          <button
            type="button"
            aria-label="Lens"
            aria-pressed={lens.on && lens.available}
            aria-keyshortcuts="L"
            disabled={!lens.available}
            title={!lens.available ? "Lens (L) · Off while your system reduces motion" : lens.on ? "Lens (L) · On: zoomed out, saves grow under the pointer" : "Lens (L) · Off: saves keep their size under the pointer"}
            className={pressable}
            onClick={lens.onToggle}
          >
            <HugeiconsIcon icon={ZoomInAreaIcon} />
          </button>
        </>
      )}
    </div>
  )
}

/**
 * What a canvas route shares: ?filter=, the inspector's ?open=<kind>:<id> (pushed so Back closes it, prev/next replace
 * it), the page title, and no trackpad-swipe bounce over the chrome. A replace keeps the entry's state (its saved
 * position and where Back goes).
 */
export function useCanvasRoute(title: string) {
  const search = useSearch()
  const [, navigate] = useLocation()
  const params = new URLSearchParams(search)
  const raw = params.get("filter") as CanvasFilter | null
  const filter: CanvasFilter = raw && FILTERS.includes(raw) ? raw : "all"
  const open = params.get("open")

  // Reads the live URL, so a change made after a delay (search typing) doesn't undo one made meanwhile.
  const setParams = useCallback(
    (patch: Record<string, string | null>, replace = true) => {
      const next = new URLSearchParams(location.search)
      for (const [k, v] of Object.entries(patch)) (v === null ? next.delete(k) : next.set(k, v))
      const qs = next.toString()
      navigate(`${location.pathname}${qs ? `?${qs}` : ""}`, { replace, state: replace ? history.state : ({ opened: true } satisfies Entry) })
    },
    [navigate],
  )

  useEffect(() => {
    document.title = `${title} · Snip`
    return () => {
      document.title = "Snip"
    }
  }, [title])

  // Trackpad swipes over the chrome must not bounce the page or navigate back.
  useEffect(() => {
    document.documentElement.classList.add("overscroll-none")
    return () => document.documentElement.classList.remove("overscroll-none")
  }, [])

  const onOpen = useCallback((item: CanvasItem) => setParams({ open: keyOf(item) }, false), [setParams])
  // However a save is opened (a tile, prev and next, a link), it is found, so it stops saying New.
  useEffect(() => {
    if (open) seenLanded(open)
  }, [open])
  // An inspector this entry opened closes by going back to the entry before it; one opened by a link replaces.
  const close = () => (entry().opened ? history.back() : setParams({ open: null }))
  return { filter, open, params, navigate, setParams, onOpen, close }
}

/** "7 images", "1 page": a count of one dock filter's kind. */
const kindCount = (n: number, f: CanvasFilter) => {
  const name = FILTER_NAMES[f].toLowerCase()
  return `${n} ${n === 1 ? name.replace(/s$/, "") : name}`
}

/**
 * Home: an infinite canvas around the plaza, scoped to All saves or to one website (?site=). Every place is a URL
 * plus the canvas position kept in its history entry, so leaving a site lands exactly where it was entered from.
 */
export function CanvasHome({ login }: { login: string }) {
  const search = useSearch()
  const params = new URLSearchParams(search)
  const site = params.get("site")
  const siteData = useSite(site)
  const detail = site ? siteData.detail : null
  const reference = detail?.reference
  const title = site ? (reference ? siteNameOf(reference) : "Website") : "All saves"
  const { filter: libraryFilter, open, setParams, onOpen, close } = useCanvasRoute(title)
  const rawFilter = params.get("filter") as SiteFilter | null
  const siteFilter: SiteFilter = rawFilter && SITE_FILTERS.includes(rawFilter) ? rawFilter : "pages"
  const filter: CanvasFilter | SiteFilter = site ? siteFilter : libraryFilter
  const feedFilter: CanvasFilter | null = filter === "tokens" ? null : filter

  // The query is in the URL (each place keeps its own); the field updates at once and the URL after a pause in typing.
  const typed = params.get("q") ?? ""
  const q = galleryQuery(typed)
  const [query, setQueryState] = useState(typed)
  // The query this field last wrote or was given: a URL change from elsewhere (Back, a new scope) replaces the field.
  const [written, setWritten] = useState(typed)
  // A draft still waiting to be written belongs to the scope it was typed in: entering or leaving a site drops it.
  const [draftSite, setDraftSite] = useState(site)
  if (typed !== written || site !== draftSite) {
    setWritten(typed)
    setQueryState(typed)
    setDraftSite(site)
  }
  useEffect(() => {
    const t = setTimeout(() => {
      const next = galleryQuery(query.trim())
      if (next === written) return
      setWritten(next)
      setParams({ q: next || null, open: null })
    }, 250)
    return () => clearTimeout(t)
  }, [query, written, setParams])
  const setQuery = useCallback((v: string) => setQueryState(v), [])

  const [view] = useHomeView()
  const [gridSize] = useGridSize()
  const gridColumns = useGridColumns(gridSize)
  // A capture saving pages into this site refreshes what it shows.
  const version = reference ? `${reference.status}|${reference.pageCount}|${reference.animationCount}|${reference.captureRun}` : ""
  const counts = useCounts(q, site, version)
  const total = counts ? countOf(counts, "all") : null
  // Zoom and the caption wait for the counts, so the page doesn't flash them.
  const chrome = counts !== undefined
  const { items, error } = useFeed(feedFilter, q, site, version)
  // Only once the saves themselves have loaded: counts that answer first must not call a loading library empty.
  const firstRun = !site && !q && !!counts && counts.websites + total! === 0 && items?.length === 0
  const pending = useMemo(() => (site && !q && (filter === "pages" || filter === "all") ? pendingOf(detail) : []), [site, q, filter, detail])

  // ---- Selecting for a prompt, inside a site ----
  // Kept per site in the desktop app, so it survives the idle window being released.
  const [selecting, setSelecting] = useDesktopState(`snip:${site}:selecting`, false)
  const [sel, setSel] = useDesktopState<Selection>(`snip:${site}:selection`, EMPTY_SELECTION)
  useEffect(() => {
    if (detail) setSel((x) => pruneSelection(x, detail.pages, detail.animations))
  }, [detail])
  const picking = !!detail && (selecting || selectionSize(sel) > 0)
  const doneSelecting = useCallback(() => {
    setSelecting(false)
    setSel(EMPTY_SELECTION)
  }, [])
  const pick = useCallback((it: CanvasItem) => {
    if (it.kind === "page") setSel((x) => togglePage(x, it.id))
    else if (it.kind === "animation") setSel((x) => ({ ...x, animations: toggleIn(x.animations, it.id) }))
  }, [])
  const prompt = useMemo<PagePrompt | undefined>(
    () => (detail ? { views: sel.views ?? {}, onView: (pageId, v) => {
      setSel((x) => withPageView(x, pageId, v))
      if (v) setSelecting(true)
    } } : undefined),
    [detail, sel.views],
  )
  const tileOpen = picking ? pick : onOpen

  // The plaza hugs what it holds (the pages a capture is landing, a message, the first-run prompt): its measured height, in 40-px
  // steps so small text changes don't relayout the field. Holding nothing, it closes and the tiles meet in the middle.
  const [libraryPlazaH, setLibraryPlazaH] = useState<number | null>(null)
  // Where the pinned status (a running capture, the agent banner) ends, so the Grid starts below it rather than under it.
  const [statusBottom, setStatusBottom] = useState(0)
  const measureStatus = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const ro = new ResizeObserver(() => setStatusBottom(el.offsetHeight ? el.offsetTop + el.offsetHeight : 0))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const [sitePlazaH, setSitePlazaH] = useState(0)
  const measurePlaza = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const setHeight = site ? setSitePlazaH : setLibraryPlazaH
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight ? Math.max(PLAZA.h, Math.ceil((el.offsetHeight + 2 * GAP) / 40) * 40) : 0))
    ro.observe(el)
    return () => ro.disconnect()
  }, [!!site])
  const plazaH = !site ? libraryPlazaH : error || (items?.length === 0 && (q || !pending.length)) ? sitePlazaH : 0
  const plazaRect = useMemo(() => (plazaH ? { w: PLAZA.w, h: plazaH } : { w: 0, h: 0 }), [plazaH])
  const place = `${site ?? ""}|${feedFilter}|${q}`
  const free = view === "canvas" && !site && feedFilter === "all" && !q
  const storage = useGalleryPositions(free)
  // Until a library is repacked, only its tiles the user moved hold their place: in a library laid out in columns those off
  // the column grid; once page tiles grew, those marked placed and those moved since the repack into discs.
  const fixed = useMemo(() => {
    if (!free || !storage.loaded) return undefined
    if (storage.repackDue === "discs") return settleKept((items ?? []).map(homeItem), new Map([...storage.positions].filter(([, p]) => !onColumnGrid(p.x))))
    // Positions written before the tall tiles (a save back in the feed, or a repack undone) may now overlap.
    if (storage.repackDue !== "tall") return settleKept((items ?? []).map(homeItem), storage.positions, (key) => !!storage.positions.get(key)?.placed)
    const before = new Map((storage.discs ?? []).map((p) => [`${p.kind}:${p.id}`, p]))
    const moved = placedByHand((items ?? []).map((item) => ({ ...homeItem(item), aspect: itemAspect(item) })), before, storage.positions)
    return settleKept((items ?? []).map(homeItem), new Map([...storage.positions].filter(([key, p]) => p.placed || moved.has(key))))
  }, [free, items, storage.loaded, storage.repackDue, storage.discs, storage.positions])
  const pendingSite = reference ? siteKey(reference) : undefined
  const layout = useMemo(() => {
    const next = layoutHome(
      [...(items ?? []).map(homeItem), ...pending.map((_, i) => ({ key: `${PENDING_KEY}${i}`, aspect: 16 / 10, site: pendingSite }))],
      plazaRect,
      free ? undefined : slotCache.get(place),
      fixed,
      free && !!storage.repackDue,
      !!q,
    )
    if (items && !free) cache(slotCache, place, new Map([...next.slots].filter(([key]) => !key.startsWith(PENDING_KEY))))
    return next
  }, [items, pending, plazaRect, place, pendingSite, free, fixed, storage.repackDue, q])
  const unseeded = useMemo(() => fixed ? layout.tiles.filter((t) => !fixed.has(t.key)) : [], [fixed, layout])
  useEffect(() => {
    if (!free || plazaH === null || !items) return
    if (storage.repackDue) void storage.repack(layout.tiles.filter((t) => !t.key.startsWith(PENDING_KEY)).map((t) => tilePosition(t.key, t)), [...fixed!].map(([key, p]) => tilePosition(key, p)))
    else if (unseeded.length) void storage.seed(unseeded.map((t) => tilePosition(t.key, t)))
  }, [free, plazaH, items, unseeded, layout, fixed, storage.repackDue, storage.repack, storage.seed])
  const showingTiles = !free || ((storage.loaded || storage.failed) && plazaH !== null)
  const galleryTiles = useMemo(() => showingTiles ? layout.tiles.filter((t) => !t.key.startsWith(PENDING_KEY)) : [], [layout, showingTiles])
  const plazaBounds = useMemo(() => plazaH ? { x: -PLAZA.w / 2, y: -plazaH / 2, w: PLAZA.w, h: plazaH } : undefined, [plazaH])
  // ---- The fisheye lens (see fisheye.ts): on the canvas view, unless the user turned it off or the system reduces motion ----
  const [lensPref, setLensPref] = useLensPref()
  const reducedMotion = useReducedMotion()
  const lensOn = lensPref && !reducedMotion && !picking && view === "canvas"
  // ---- The far view (see far-view.ts) on the home canvas: below reading size saves are drawn in round discs per site,
  // with two levels, the overview and a framed disc. A site's own canvas keeps its DOM tiles at every zoom. ----
  const farEnabled = !site && view === "canvas"
  // Whether tiles are under reading size; held while tiles are dragged, so a pinch mid-drag never drops them.
  const [farOut, setFarOut] = useState(false)
  const dragging = useRef(false)
  const far = farEnabled && farOut
  // The framed disc, or null in the overview.
  const [disc, setDisc] = useState<string | null>(null)
  const [selectedSites, setSelectedSites] = useState<ReadonlyMap<string, SiteDeleteTarget>>(() => new Map())
  const [siteMenu, setSiteMenu] = useState<{ target: SiteDeleteTarget; tile?: string; point: { x: number; y: number } } | null>(null)
  const [siteMenuOpen, setSiteMenuOpen] = useState(false)
  const [deletingSites, setDeletingSites] = useState<readonly SiteDeleteTarget[]>([])
  const [deleteSitesOpen, setDeleteSitesOpen] = useState(false)
  useEffect(() => {
    setDisc(null)
    setSelectedSites(new Map())
    setSiteMenuOpen(false)
  }, [place, view])
  const clearSelectedSites = useCallback(() => setSelectedSites(new Map()), [])
  const openDeleteSites = useCallback((targets: readonly SiteDeleteTarget[]) => {
    if (!targets.length) return
    setDeletingSites(targets)
    setDeleteSitesOpen(true)
  }, [])
  const toggleSiteSelect = useCallback((label: SiteLabel) => {
    setSelectedSites((prev) => {
      const next = new Map(prev)
      if (next.has(label.key)) next.delete(label.key)
      else next.set(label.key, { key: label.key, name: label.name, domain: label.domain, referenceIds: label.referenceIds, pageCount: label.pageCount })
      return next
    })
  }, [])
  const openTagMenu = useCallback((label: SiteLabel, point: { x: number; y: number }) => {
    setSiteMenu({
      target: { key: label.key, name: label.name, domain: label.domain, referenceIds: label.referenceIds, pageCount: label.pageCount },
      tile: label.tile,
      point,
    })
    setSiteMenuOpen(true)
  }, [])
  const openChipSiteMenu = useCallback((target: SiteChipTarget, point: { x: number; y: number }) => {
    setSiteMenu({
      target: { key: target.domain || target.id, name: target.name, domain: target.domain, referenceIds: [target.id], pageCount: 0 },
      point,
    })
    setSiteMenuOpen(true)
  }, [])
  const deleteSiteTag = useCallback((label: SiteLabel) => {
    openDeleteSites([{ key: label.key, name: label.name, domain: label.domain, referenceIds: label.referenceIds, pageCount: label.pageCount }])
  }, [openDeleteSites])
  const siteMenuAnchor = useMemo(
    () => (siteMenu ? { getBoundingClientRect: () => new DOMRect(siteMenu.point.x, siteMenu.point.y, 0, 0) } : undefined),
    [siteMenu],
  )
  const selectedSiteKeys = useMemo(() => new Set(selectedSites.keys()), [selectedSites])
  // Tiles move only at reading size, lens on or off.
  const editable = free && !picking && storage.loaded && !storage.failed && unseeded.length === 0 && !far
  const canvas = useRef<InfiniteCanvasHandle>(null)
  const farRef = useRef<ReturnType<typeof useFarView> | null>(null)
  // A click (or Enter) on a save: in the far view a save in a disc that is not framed frames it, and so does a disc's
  // rim; in the framed disc it opens. At reading size inside a framed disc, a save of a dimmed one frames that one.
  const inspectTile = useCallback((key: string, animate = true) => {
    const fv = farRef.current
    if (fv && farEnabled) {
      const d = key.startsWith(DISC_HIT) ? fv.disc(key.slice(DISC_HIT.length)) : fv.discOf(key)
      if (d && (far || disc) && d.key !== disc) {
        setDisc(d.key)
        return fv.enter(d, animate, key.startsWith(DISC_HIT) ? undefined : key)
      }
      if (key.startsWith(DISC_HIT)) return
    }
    const item = items?.find((t) => keyOf(t) === key)
    if (item) tileOpen(item)
  }, [items, tileOpen, far, disc, farEnabled])
  const leaveDisc = useCallback((animate = true) => {
    setDisc(null)
    if (far) farRef.current?.overview(animate)
  }, [far])
  const edit = useGalleryEditing(`${view}|${place}`, galleryTiles, plazaBounds, editable, storage, inspectTile)
  dragging.current = edit.moving.length > 0
  const clusterOf = useCallback((t: Placement) => (items?.[t.index] ? homeItem(items[t.index]!).site : undefined) ?? "uploads", [items])
  // A long page's far-view image changes once its first screens are cut (see page-screens.ts).
  const screens = useSyncExternalStore(subscribePageScreens, pageScreensVersion)
  useEffect(() => {
    if (items) keepPageScreens(new Set(items.flatMap((t) => (t.kind === "page" && t.page.desktopKey ? [t.page.desktopKey] : []))))
  }, [items, screens])
  // Only the canvas draws far: the Grid view resolves no images, so it starts no cuts of full captures.
  const imageOf = useCallback((t: Placement) => (farEnabled && items?.[t.index] ? homeImage(items[t.index]!) : null), [farEnabled, items, screens])
  // The field's element, so the far view binds to the canvas each time it mounts (it unmounts in Grid view).
  const [fieldEl, setFieldEl] = useState<HTMLDivElement | null>(null)
  const editField = edit.field
  const fieldRef = useCallback((el: HTMLDivElement | null) => {
    editField.current = el
    setFieldEl(el)
  }, [editField])
  const movingKeys = useMemo(() => new Set(edit.moving.map((t) => t.key)), [edit.moving])
  const farView = useFarView({
    enabled: farEnabled,
    canvas,
    field: fieldEl,
    tiles: galleryTiles,
    imageOf,
    siteOf: clusterOf,
    plaza: plazaBounds,
    lens: lensOn,
    suspended: edit.moving.length > 0,
    selected: edit.selected,
    moving: movingKeys,
    disc,
    onLeave: () => setDisc(null),
  })
  farRef.current = farView
  useEffect(() => {
    if (!edit.moving.length && canvas.current) setFarOut(isFar(canvas.current.getView().zoom))
  }, [edit.moving.length])
  const newest = layout.tiles[0]
  const home = newest && !newest.key.startsWith(PENDING_KEY) && (Math.abs(newest.x + newest.w / 2) > 256 || Math.abs(newest.y + newest.h / 2) > 240)
    ? { x: newest.x + newest.w / 2, y: newest.y + newest.h / 2 }
    : undefined

  // What a pan must keep on the screen: the tiles (saved and still capturing), and the plaza while it holds something
  // (landing pages, a welcome, no results, a retry). Nothing while the feed first loads, so a saved view isn't moved
  // before its tiles are there.
  const content = useMemo(() => {
    if ((!items && !error) || !showingTiles) return undefined
    const rects: WorldRect[] = plazaBounds ? [...layout.tiles, plazaBounds] : layout.tiles
    return rects.length ? rects : undefined
  }, [items, error, layout, plazaBounds, showingTiles])

  // Keep the entry's position current, so browser Back, ⌘[ and Forward all find it.
  const savePosition = useRef<ReturnType<typeof setTimeout>>(undefined)
  useLayoutEffect(() => clearTimeout(savePosition.current), [place])
  useEffect(() => {
    const stop = () => clearTimeout(savePosition.current)
    window.addEventListener("popstate", stop)
    const release = providePosition(() => {
      const view = canvas.current?.getView()
      return view && { x: view.x, y: view.y, zoom: view.zoom }
    })
    return () => {
      stop()
      window.removeEventListener("popstate", stop)
      release()
    }
  }, [])
  const zoomSink = useRef<((zoom: number) => void) | null>(null)
  const [labelView, setLabelView] = useState({ zoom: 0, height: 28 })
  const labelViewRef = useRef(labelView)
  const onViewChange = useCallback((v: CanvasView) => {
    zoomSink.current?.(v.zoom)
    if (!dragging.current) setFarOut(isFar(v.zoom))
    const zoom = v.zoom < SITE_LABEL_ZOOM ? Math.floor(v.zoom * 200) / 200 : 0
    const height = v.width < 768 ? 44 : 28
    if (zoom !== labelViewRef.current.zoom || height !== labelViewRef.current.height) {
      labelViewRef.current = { zoom, height }
      setLabelView(labelViewRef.current)
    }
    clearTimeout(savePosition.current)
    savePosition.current = setTimeout(() => patchEntry({ view: { x: v.x, y: v.y, zoom: v.zoom } }), 300)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.("input, textarea, select, [contenteditable]")) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [data-popup-open]')) return
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        if (selectedSites.size) setSelectedSites(new Map())
        else if (edit.selected.size) edit.select(null, false)
        else if (picking) doneSelecting()
        else if (disc) leaveDisc(false)
        else if (site) leaveSite()
        return
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && selectedSites.size && !picking && !open) {
        e.preventDefault()
        openDeleteSites([...selectedSites.values()])
        return
      }
      // In the far view the saves are drawn, not laid out: the arrow keys move the focus to the nearest save that way.
      const focused = t?.closest?.<HTMLElement>("[data-gallery-tile]")?.dataset.galleryTile
      if (far && focused && e.key.startsWith("Arrow") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        const g = farRef.current?.geometry(), keys = farRef.current?.keys()
        const from = keys?.indexOf(focused) ?? -1
        if (g && keys && from >= 0) {
          const to = tileToward(g, from, e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0, e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0)
          const find = (key: string) => fieldEl?.querySelector<HTMLElement>(`[data-gallery-tile="${CSS.escape(key)}"]`)
          const target = to >= 0 ? keys[to]! : null
          const el = target ? find(target) : null
          if (el) el.focus({ preventScroll: true })
          else if (target && canvas.current) {
            // Not mounted (out of view): the camera goes to it at once, and it takes the focus once it mounts.
            canvas.current.setView({ x: g.x[to]!, y: g.y[to]!, zoom: canvas.current.getView().zoom })
            let tries = 0
            const later = () => {
              const mounted = find(target)
              if (mounted) mounted.focus({ preventScroll: true })
              else if (++tries < 20) requestAnimationFrame(later)
            }
            requestAnimationFrame(later)
          }
          e.preventDefault()
          e.stopPropagation()
          return
        }
      }
      const key = e.key.toLowerCase()
      // Not while tiles are carried: the lens owning clicks would end the drag.
      if (key === "l" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && farEnabled && feedFilter && !reducedMotion && !edit.moving.length) {
        setLensPref(!lensPref)
        // A key press is easy to make by accident, so it says what it did; the button shows its own state.
        notify(lensPref ? "Lens off · L to turn on" : "Lens on · L to turn off", { id: "lens" })
        e.preventDefault()
        return
      }
      if (view !== "canvas" || !feedFilter || !canvas.current || edit.moving.length || picking || open) return
      if (free && (e.metaKey || e.ctrlKey) && !e.altKey && key === "z") {
        if (storage.step(e.shiftKey)) e.preventDefault()
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && key === "f") {
        frameGallery(canvas.current, boundsOf(edit.selectedTiles))
        e.preventDefault()
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && key.startsWith("arrow")) {
        const by = (e.shiftKey ? 48 : 16) / canvas.current.getView().zoom
        if (edit.nudge({ x: key === "arrowleft" ? -by : key === "arrowright" ? by : 0, y: key === "arrowup" ? -by : key === "arrowdown" ? by : 0 })) e.preventDefault()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [site, picking, doneSelecting, view, feedFilter, free, edit, open, storage, lensPref, setLensPref, reducedMotion, disc, leaveDisc, far, fieldEl, farEnabled, selectedSites, openDeleteSites])

  const list = items ?? []
  // Each feed stops at CAP items. Say so, or a big library looks like it lost its older saves.
  const inFilter = counts && feedFilter ? countOf(counts, feedFilter) : 0
  const capped = !firstRun && !q && !!total && list.length >= CAP && list.length < inFilter ? `Showing the newest ${list.length} of ${inFilter}. Search to find older saves.` : undefined
  // The count of what the gallery shows: under a dock filter that is the filter's, not the whole library's.
  const shownCount = feedFilter === "all" ? total : inFilter
  const caption = capped ?? (firstRun || q || !shownCount || site ? undefined : `${feedFilter === "all" ? `${shownCount} saved` : kindCount(shownCount, feedFilter!)} · newest first`)
  // A dock filter with nothing in it, in a library that has saves: say so, with the way back, as an empty search does.
  const emptyFilter = !site && !q && !firstRun && !!feedFilter && feedFilter !== "all" && items?.length === 0 && !error
  const index = open ? list.findIndex((it) => keyOf(it) === open) : -1
  // A page asked for by link (an old /r/:id?tab=…&page= link, or Tokens with a page open) may be outside this feed:
  // the site's own pages have it.
  const sitePage = index < 0 && detail ? detail.pages.find((p) => `page:${p.id}` === open) : undefined
  // So may a section: an asset's "Found in" and a saved image's "From" link to one.
  const sectionMatch = index < 0 && !sitePage && detail ? /^section:(.+):(\d+)$/.exec(open ?? "") : null
  const sectionPage = sectionMatch ? detail?.pages.find((p) => p.id === sectionMatch[1] && p.sections[Number(sectionMatch[2])]) : undefined
  // And a recording: a page's Motion tab opens any of its recordings.
  const siteAnimation = index < 0 && !sitePage && !sectionMatch && detail ? detail.animations.find((a) => `animation:${a.id}` === open) : undefined
  const siteRef = detail ? { id: detail.reference.id, title: detail.reference.title, name: detail.reference.name ?? null, domain: detail.reference.domain, favicon: detail.reference.favicon } : undefined
  const openItem: CanvasItem | undefined =
    index >= 0 ? list[index]
    : sitePage && siteRef ? { kind: "page", id: sitePage.id, page: { ...sitePage, reference: siteRef } }
    : sectionPage && sectionMatch && siteRef ? sectionItem(sectionPage, Number(sectionMatch[2]), siteRef)
    : siteAnimation && siteRef ? { kind: "animation", id: siteAnimation.id, animation: { ...siteAnimation, reference: siteRef } }
    : undefined
  // The open item left the list (deleted from the inspector, or filtered away): close, so ?open= and the
  // history entry don't outlive it. In a site, only once its pages are known.
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (open && items && !openItem && (!site || detail)) closeRef.current()
  }, [open, items, openItem, site, detail])

  const { collections } = useCollections()
  const historyState = useHistoryState() as Entry | null
  const backTo = backLabel(historyState?.back, (id) => collections.find((c) => c.id === id)?.name)
  // A framed disc and a site both offer the same way back, in the same place.
  const back = site ? { label: backTo, onBack: leaveSite } : disc ? { label: "All saves", onBack: () => { setDisc(null); farRef.current?.overview(true) } } : undefined
  const domain = reference?.domain
  const busy = !!reference && isBusy(reference)
  const emptyText: Record<SiteFilter, string> = {
    all: "Nothing captured from this site yet.",
    pages: "No pages captured yet.",
    sections: "No sections found on this site's pages.",
    animations: "No recordings from this site.",
    tokens: "",
  }
  const messages = useMemo(
    () =>
      error ? (
        <p className="flex items-center gap-2 text-xs text-ink-11" role="alert">
          Couldn't load your saves.
          <button type="button" data-no-pan onClick={reloadCanvas} className="tactile press h-7 rounded-full px-3 text-xs">
            Try again
          </button>
        </p>
      ) : items?.length === 0 && q ? (
        <div className="flex flex-col items-center gap-1 text-center" role="status">
          <p className="text-sm text-foreground">{site ? `Nothing in ${domain ?? "this site"} matches “${q}”` : `No matches for “${q}”`}</p>
          <p className="text-xs text-ink-11">
            {site ? (
              <>
                It may be on another site.{" "}
                <button type="button" data-no-pan onClick={() => go(`/?q=${encodeURIComponent(q)}`)} className="underline decoration-ink-7 underline-offset-2 hover:text-foreground">
                  Search all saves
                </button>
                {" or "}
              </>
            ) : (
              "Try a different word, or "
            )}
            <button type="button" data-no-pan onClick={() => setQuery("")} className="underline decoration-ink-7 underline-offset-2 hover:text-foreground">
              clear the search
            </button>
            .
          </p>
        </div>
      ) : emptyFilter ? (
        <div className="flex flex-col items-center gap-1 text-center" role="status">
          <p className="text-sm text-foreground">No {FILTER_NAMES[feedFilter!].toLowerCase()} saved yet</p>
          <p className="text-xs text-ink-11">
            <button type="button" data-no-pan onClick={() => setParams({ filter: null, open: null })} className="underline decoration-ink-7 underline-offset-2 hover:text-foreground">
              Show all saves
            </button>
          </p>
        </div>
      ) : site && items?.length === 0 && !pending.length && detail && siteFilter !== "tokens" ? (
        <p className="text-sm text-ink-11" role="status">
          {emptyText[siteFilter]}
        </p>
      ) : null,
    [site, error, items, q, domain, setQuery, pending.length, detail, siteFilter, emptyFilter, feedFilter, setParams],
  )
  const plaza = useMemo(
    () => (
      <div ref={measurePlaza} className={cn("absolute top-0 left-0 flex w-max -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-4", free && "z-10")}>
        {!site && firstRun && <FirstRunPrompt />}
        {!site && <CaptureLanding />}
        {messages}
      </div>
    ),
    [site, firstRun, messages, measurePlaza, free],
  )
  const ghosts = useMemo(
    () => (!showingTiles || !items || (items.length === 0 && !q && !site && !emptyFilter) ? <Ghosts loading={!showingTiles || (!items && !error)} plaza={plazaRect} /> : null),
    [items, q, site, error, plazaRect, showingTiles, emptyFilter],
  )
  const pickState = picking ? sel : null
  const { selected, moving } = edit
  const labelsShown = labelView.zoom > 0
  const sitePins = useMemo(() => labelsShown && items ? gallerySitePins(galleryTiles, items) : [], [labelsShown, items, galleryTiles])
  const siteLabels = useMemo(() => sitePins.length && !moving.length
    ? placeSiteLabels(sitePins, plazaBounds ? [...galleryTiles, plazaBounds] : galleryTiles, labelView.zoom, labelView.height)
    : [], [sitePins, galleryTiles, labelView, plazaBounds, moving.length])
  // A label frames the disc that holds most of its saves: a stray save can sit apart from its site's disc.
  const frameSite = useCallback((tile: string, animate: boolean) => {
    const fv = farRef.current
    if (!fv) return
    const held = new Map<Disc, number>()
    for (const key of sitePins.find((p) => p.tile === tile)?.keys ?? [tile]) {
      const of = fv.discOf(key)
      if (of) held.set(of, (held.get(of) ?? 0) + 1)
    }
    const d = [...held].reduce<[Disc, number] | null>((a, b) => (!a || b[1] > a[1] ? b : a), null)?.[0]
    if (!d) return
    if (farEnabled) {
      setDisc(d.key)
      return fv.enter(d, animate)
    }
    const area = boundsOf(d.tiles.map((i) => galleryTiles[i]!))
    if (area && canvas.current) frameGallery(canvas.current, area, animate)
  }, [farEnabled, galleryTiles, sitePins])
  // Enter on a focused save (and a keyboard click) follows the click rule of the far view.
  const fieldOpen = useCallback((item: CanvasItem) => (farEnabled && !picking && (far || disc) ? inspectTile(keyOf(item), false) : tileOpen(item)), [farEnabled, picking, far, disc, inspectTile, tileOpen])
  const keyboardSelect = useCallback((key: string, toggle: boolean) => {
    if (toggle || edit.gallery.tool === "arrow") edit.select(key, toggle)
  }, [edit.gallery.tool, edit.select])
  const renderWorld = useCallback(
    // The plaza comes first so the first-run prompt is the first stop when tabbing into the canvas.
    (rect: WorldRect) => (
      <>
        {plaza}
        <div ref={fieldRef} className="peer group/field">
          {items && showingTiles && <Field place={place} layout={layout} items={items} rect={rect} onOpen={fieldOpen} scoped={!!site} pick={pickState} pending={pending} selected={selected} moving={moving} onGallerySelect={keyboardSelect} onSiteMenu={site ? undefined : openChipSiteMenu} />}
          {moving.map((t) => (
            <div key={t.key} aria-hidden style={at(t)} className="pointer-events-none absolute hidden [translate:var(--landing-at)] rounded-md bg-ink-8/30 group-data-collision/field:block" />
          ))}
        </div>
        {siteLabels.length > 0 && (
          <GallerySiteLabels
            labels={siteLabels}
            zoom={labelView.zoom}
            height={labelView.height}
            visible={rect}
            selectedKeys={selectedSiteKeys}
            onFrame={frameSite}
            onToggleSelect={site ? undefined : toggleSiteSelect}
            onContextMenu={site ? undefined : openTagMenu}
            onDoubleClick={site ? undefined : deleteSiteTag}
          />
        )}
        {ghosts}
      </>
    ),
    [place, items, layout, fieldOpen, site, pickState, pending, ghosts, plaza, fieldRef, selected, moving, keyboardSelect, showingTiles, siteLabels, labelView, frameSite, selectedSiteKeys, toggleSiteSelect, openTagMenu, deleteSiteTag, openChipSiteMenu],
  )
  const canvasPlace = view === "canvas" && feedFilter !== null && !(site && !detail && siteData.error)
  const ready = canvasPlace && (!site || !!detail) && (!!items || !!error) && showingTiles
  const scene = { renderWorld, content, home }
  const presented = useRef<typeof scene | null>(null)
  const holding = canvasPlace && !ready && presented.current !== null
  const visibleScene = holding ? presented.current! : scene
  // In the far view the gallery hits what is drawn: a click on empty canvas leaves a framed disc, and box-select takes
  // the saves whose drawn thumbnails it touches.
  const gallery = {
    ...edit.gallery,
    enabled: !open && !picking && !holding,
    lensHit: far ? farView.hit : undefined,
    lensHold: far && lensOn ? farView.hold : undefined,
    lensCursor: far ? farView.cursor : undefined,
    onSelect: (id: string | null, toggle: boolean) => {
      if (id?.startsWith(DISC_HIT)) return
      if (!toggle && selectedSites.size) setSelectedSites(new Map())
      if (id === null && !toggle && disc) leaveDisc()
      edit.gallery.onSelect(id, toggle)
    },
    onMarquee: (r: WorldRect, add: boolean) => {
      const g = far ? farView.geometry() : null
      if (!g) return edit.gallery.onMarquee(r, add)
      const keys = farView.keys()
      const next = new Set(add ? edit.selected : [])
      for (let i = 0; i < keys.length; i++) {
        const hw = g.w[i]! / 2, hh = g.h[i]! / 2
        if (g.x[i]! - hw <= r.x + r.w && g.x[i]! + hw >= r.x && g.y[i]! - hh <= r.y + r.h && g.y[i]! + hh >= r.y) next.add(keys[i]!)
      }
      edit.changeSelection(next)
    },
  }
  const [positioned, setPositioned] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (!canvasPlace) presented.current = null
    else if (ready) presented.current = scene
  })
  useLayoutEffect(() => {
    if (!canvasPlace) {
      setPositioned(null)
      return
    }
    if (!ready || positioned === place) return
    const saved = landedByHistory() ? entry().view : undefined
    if (saved) canvas.current?.setView(saved)
    else canvas.current?.recenter({ animate: positioned !== null })
    setPositioned(place)
  }, [canvasPlace, ready, positioned, place])

  // "Show page" on a capture's receipt: bring that save into view where it sits, never moving the camera on its own. A place
  // that doesn't hold it (a filter, a search, another site) goes back to All saves first, and the save shows once loaded.
  const wanted = useWantedSave()
  const wantedHere = !!wanted && !!items?.some((it) => keyOf(it) === wanted)
  // Back to All saves once per request: a place the person moves to afterwards is theirs.
  const redirected = useRef<string | null>(null)
  useEffect(() => {
    if (!wanted) return
    if (!wantedHere) {
      if ((site || q || feedFilter !== "all") && redirected.current !== wanted) {
        redirected.current = wanted
        go("/")
      }
      return
    }
    if (open) close()
    if (view === "grid") {
      document.querySelector<HTMLElement>(`[data-save="${CSS.escape(wanted)}"]`)?.scrollIntoView({ block: "center", behavior: reducedMotion ? "auto" : "smooth" })
      document.querySelector<HTMLElement>(`[data-save="${CSS.escape(wanted)}"] button`)?.focus({ preventScroll: true })
      revealed(wanted)
      return
    }
    const tile = layout.tiles.find((t) => t.key === wanted)
    if (!tile || !canvas.current || !ready) return
    const { zoom } = canvas.current.getView()
    canvas.current.setView({ x: tile.x + tile.w / 2, y: tile.y + tile.h / 2, zoom: Math.max(zoom, 1) }, { animate: !reducedMotion })
    if (disc) setDisc(null)
    // The receipt that had the focus is gone: the page it showed takes it, once its tile mounts.
    const key = wanted
    let tries = 0
    const focus = () => {
      const el = fieldEl?.querySelector<HTMLElement>(`[data-gallery-tile="${CSS.escape(key)}"]`)
      if (el) el.focus({ preventScroll: true })
      else if (++tries < 30) requestAnimationFrame(focus)
    }
    requestAnimationFrame(focus)
    revealed(wanted)
  }, [wanted, wantedHere, site, q, feedFilter, open, close, view, layout, ready, reducedMotion, disc, fieldEl])

  const tokens = reference?.tokens ?? null
  const selectedPages = detail ? detail.pages.filter((p) => sel.pages.includes(p.id)) : []
  const setPageCollections = (pageIds: string[], cid: string, member: boolean) =>
    siteData.update((d) => ({
      ...d,
      pages: d.pages.map((p) => (pageIds.includes(p.id) ? { ...p, collectionIds: member ? [...new Set([...p.collectionIds, cid])] : p.collectionIds.filter((x) => x !== cid) } : p)),
    }))

  return (
    // overflow-clip, not hidden: a hidden box still scrolls to reveal a focused tile, which would shift the whole page.
    <div className="relative h-svh overflow-clip overscroll-none bg-background">
      {/* Chrome first in the DOM so Tab reaches it before hundreds of tiles; z-50 keeps it over the drop scrim (z-40). */}
      <TopBar
        floating
        login={login}
        query={query}
        onQuery={setQuery}
        scope={site ? {
          domain: domain ?? "Website",
          icon: reference?.favicon ?? null,
          details: reference ? <SiteScopeDetails key={site} site={siteData} onChange={reloadCanvas} /> : undefined,
          onLeave: leaveSite,
        } : undefined}
        back={back}
        actions={
          detail ? (
            <button
              type="button"
              aria-pressed={picking}
              title={picking ? "Done selecting" : "Select pages, recordings or tokens for a prompt"}
              onClick={() => (picking ? doneSelecting() : setSelecting(true))}
              className="press flex h-10 items-center gap-1.5 rounded-full bg-control/90 pr-3.5 pl-3 text-xs font-medium shadow-button backdrop-blur-md hover:bg-control-hover active:scale-[0.97] aria-pressed:bg-ink-4"
            >
              <SparklesIcon className="size-3.5 text-ink-10" />
              <span className="max-md:sr-only">{picking ? "Selecting" : "Select"}</span>
            </button>
          ) : undefined
        }
      />
      {/* Under the top bar (z-40, below its z-50) so search results open over a running capture's status. */}
      <div ref={measureStatus} className="pointer-events-none absolute inset-x-0 top-16 z-40 flex flex-col items-center gap-2 px-4 max-sm:top-28">
        {!site && <CaptureStatus className="pointer-events-auto" />}
        {reference && (reference.status !== "ready" || readyReceipt(reference).kind !== "done") && (
          <div className="pointer-events-auto max-w-full empty:hidden">
            <CapturePill r={reference} onChange={() => void siteData.reload()} />
          </div>
        )}
        <div className="pointer-events-auto w-full max-w-xl empty:hidden">
          <AgentBanner />
        </div>
      </div>
      {/* The dock is the way to every board and filter: it never waits on the counts, which fill in when they arrive. */}
      <BottomBar
        wide={view === "canvas" && !!feedFilter && chrome && !firstRun}
        note={chrome && view === "canvas" ? capped : undefined}
        dock={
          site ? (
            <FilterDock<SiteFilter> value={siteFilter} onChange={(f) => setParams({ filter: f === "pages" ? null : f, open: null })} counts={counts ?? null} site />
          ) : (
            <FilterDock<CanvasFilter> value={libraryFilter} onChange={(f) => setParams({ filter: f === "all" ? null : f, open: null })} counts={counts ?? null} />
          )
        }
        tools={feedFilter && chrome && (
          <div className="flex flex-wrap items-end gap-2">
            {!firstRun && <ViewSwitch />}
            {chrome && view === "canvas" && <CanvasTools tool={edit.gallery.tool} onToolChange={edit.gallery.onToolChange} movable={free} lens={farEnabled ? { on: lensPref, available: !reducedMotion, onToggle: () => setLensPref(!lensPref) } : undefined} />}
          </div>
        )}
        view={chrome && view === "canvas" && feedFilter && <Zoom canvas={canvas} sink={zoomSink} min={farView.floor} />}
        above={
          <>
            {!site && selectedSites.size > 0 && !picking && (
              <div
                role="toolbar"
                aria-label={`${selectedSites.size} ${selectedSites.size === 1 ? "website" : "websites"} selected`}
                data-no-pan
                className="pointer-events-auto flex h-10 max-w-full items-center gap-0.5 self-center rounded-full bg-primary py-1 pr-1 pl-3.5 shadow-menu"
              >
                <span className="pr-2 text-xs whitespace-nowrap text-primary-foreground/75 tabular-nums">
                  {selectedSites.size} {selectedSites.size === 1 ? "website" : "websites"} selected
                </span>
                <span aria-hidden className="mx-1 h-4 w-px bg-primary-foreground/20" />
                <button
                  type="button"
                  onClick={() => openDeleteSites([...selectedSites.values()])}
                  aria-keyshortcuts="Delete"
                  className="press flex h-8 items-center gap-1.5 rounded-full bg-primary-foreground px-3 text-xs text-(--red-11) hover:bg-primary-foreground/90 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary-foreground/60 [&_svg]:size-3.5"
                >
                  <Trash2Icon />
                  Delete
                </button>
                <button
                  type="button"
                  onClick={clearSelectedSites}
                  aria-keyshortcuts="Escape"
                  className="press flex h-8 items-center gap-1.5 rounded-full px-3 text-xs text-primary-foreground hover:bg-primary-foreground/12 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary-foreground/60"
                >
                  Clear
                </button>
              </div>
            )}
            {picking && detail && (
              <div data-selection-bar className="pointer-events-auto flex max-w-full items-center justify-center gap-2 self-center">
                {selectedPages.length > 0 && <SavePagesButton pages={selectedPages} onChange={setPageCollections} className="h-10 bg-control px-3.5 shadow-card ring-0 hover:bg-control-hover" />}
                <SelectionBar reference={detail.reference} pages={detail.pages} animations={detail.animations} selection={sel} onChange={setSel} onDone={doneSelecting} />
              </div>
            )}
            {free && storage.failed && (
              <div role="status" className="pointer-events-auto flex items-center gap-2 self-end rounded-full bg-control py-1 pr-1 pl-3 text-xs text-ink-11 shadow-button">
                Couldn’t load saved positions.
                <button type="button" className="press h-7 rounded-full px-3 hover:bg-ink-3" onClick={() => void storage.refresh()}>Try again</button>
              </div>
            )}
          </>
        }
      />

      {holding && <span role="status" aria-label="Loading" className="sr-only">Loading…</span>}
      {holding && free && plazaH === null && <div className="invisible" inert>{plaza}</div>}
      {site && !detail && !holding ? (
        // Until the site itself has loaded, every view (canvas, grid, Tokens) shows its state: loading, failed or gone.
        <div className="absolute inset-0 grid place-items-center px-4 text-center">
          {siteData.error ? (
            <div className="grid justify-items-center gap-3" role="alert">
              <p className="text-sm text-ink-12">{siteData.missing ? "This website doesn't exist" : "Couldn't load this website"}</p>
              <p className="text-xs text-ink-11">{siteData.missing ? "It may have been deleted." : "Check your connection and try again."}</p>
              <div className="flex gap-2">
                {!siteData.missing && (
                  <button type="button" onClick={() => void siteData.reload()} className="tactile press h-8 rounded-full px-3.5 text-xs">
                    Try again
                  </button>
                )}
                <button type="button" onClick={leaveSite} className="tactile press h-8 rounded-full px-3.5 text-xs">
                  Back to {backTo}
                </button>
              </div>
            </div>
          ) : (
            <Spinner className="size-5 text-muted-foreground" />
          )}
        </div>
      ) : site && filter === "tokens" ? (
        <div className="absolute inset-0 overflow-y-auto overscroll-none px-4 pt-24 pb-32 sm:px-6">
          <section aria-label={`Design tokens of ${domain ?? "this site"}`} className="mx-auto flex max-w-5xl flex-col gap-6 rounded-3xl bg-card p-5 shadow-card sm:p-6">
            {tokens ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-medium">Design tokens</h2>
                  {!sel.tokens && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelecting(true)
                        setSel((x) => ({ ...x, tokens: true }))
                      }}
                      className="tactile press flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium"
                    >
                      <SparklesIcon className="size-3.5 text-ink-10" />
                      Add tokens to prompt
                    </button>
                  )}
                </div>
                <TokensPanel tokens={tokens} />
              </>
            ) : (
              <p className="py-10 text-center text-sm text-ink-11" role="status">
                {busy ? "Design tokens appear when the first page is captured." : "No design tokens were captured for this site."}
              </p>
            )}
          </section>
        </div>
      ) : view === "grid" ? (
        <div className="absolute inset-0 overflow-y-auto overscroll-none px-4 pt-20 pb-28 sm:px-6" style={statusBottom ? { paddingTop: Math.max(80, statusBottom + 16) } : undefined}>
          {firstRun ? (
            <div className="mt-[12vh] flex flex-col items-center gap-3">
              <FirstRunPrompt />
              <CaptureLanding />
            </div>
          ) : items?.length === 0 && !q && !site && !emptyFilter ? (
            <div className="flex justify-center"><CaptureLanding /></div>
          ) : (
            <div className="flex flex-col gap-4">
              {!site && <div className="flex justify-center empty:hidden"><CaptureLanding /></div>}
              {(messages || caption) && <div className="flex flex-col items-center gap-2 text-2xs text-ink-10">{messages ?? caption}</div>}
              {!items ? (
                <MasonryGrid aspects={GHOST_ITEMS.map((g) => g.aspect)} columns={gridColumns}>
                  {(i, style) => <Skeleton key={GHOST_ITEMS[i]!.key} className="rounded-md" style={style} />}
                </MasonryGrid>
              ) : (
                <MasonryGrid aspects={[...items.map((it) => itemAspect(it)), ...pending.map(() => 16 / 10)]} columns={gridColumns}>
                  {(i, style) => {
                    const it = items[i]
                    if (!it) return (
                      <div key={`${PENDING_KEY}${i - items.length}`} style={style}>
                        <PendingTile p={pending[i - items.length]!} style={{ inset: 0 }} />
                      </div>
                    )
                    return (
                      <div key={keyOf(it)} data-save={keyOf(it)} style={style} className={cn(picking && !pickable(it) && "opacity-35")}>
                        <CanvasTile item={it} onOpen={tileOpen} scoped={!!site} checked={picking && pickable(it) ? isPicked(sel, it) : undefined} />
                      </div>
                    )
                  }}
                </MasonryGrid>
              )}
            </div>
          )}
        </div>
      ) : (
        <div inert={holding}>
          <InfiniteCanvas
            ref={canvas}
            tiled
            className="absolute inset-0"
            aria-label={`${title}. Drag or use the arrow keys to move, plus and minus to zoom, 0 to recenter.`}
            home={visibleScene.home}
            onViewChange={onViewChange}
            content={holding || positioned === place ? visibleScene.content : undefined}
            minZoom={farView.floor}
            onFrame={farView.frame}
            underlay={farEnabled ? <canvas ref={farView.canvasRef} role="presentation" className="pointer-events-none absolute inset-0 -z-10 size-full" /> : undefined}
            gallery={gallery}
          >
            {visibleScene.renderWorld}
          </InfiniteCanvas>
        </div>
      )}
      {/* Fades from the ground so the chrome floats over the field. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-10 h-20 bg-linear-to-b from-background to-transparent" />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-linear-to-t from-background to-transparent" />
      <DropOverlay />
      {!site && (
        <>
          <DropdownMenu open={siteMenuOpen} onOpenChange={setSiteMenuOpen}>
            <DropdownMenuContent anchor={siteMenuAnchor} align="start" sideOffset={4} className="w-56">
              {siteMenu && selectedSites.size > 1 && selectedSites.has(siteMenu.target.key) ? (
                <>
                  <DropdownMenuItem variant="destructive" onClick={() => openDeleteSites([...selectedSites.values()])}>
                    <Trash2Icon />
                    Delete {selectedSites.size} websites…
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={clearSelectedSites}>
                    <XIcon />
                    Clear selection
                  </DropdownMenuItem>
                </>
              ) : siteMenu ? (
                <>
                  {siteMenu.tile && (
                    <DropdownMenuItem onClick={() => frameSite(siteMenu.tile!, true)}>
                      <HugeiconsIcon icon={SearchAddIcon} className="size-4" />
                      Zoom to cluster
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => enterSite(siteMenu.target.referenceIds[0]!)}>
                    <ArrowUpRightIcon />
                    Open {siteMenu.target.name}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={() => openDeleteSites([siteMenu.target])}>
                    <Trash2Icon />
                    Delete {siteMenu.target.domain || siteMenu.target.name}…
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <DeleteSitesDialog
            sites={deletingSites}
            open={deleteSitesOpen}
            onOpenChange={setDeleteSitesOpen}
            onDeleted={(deletedKeys) => {
              const removed = new Set(deletedKeys)
              setSelectedSites((prev) => {
                const next = new Map(prev)
                for (const k of removed) next.delete(k)
                return next
              })
            }}
          />
        </>
      )}
      {openItem && (
        <ItemInspector
          item={openItem}
          onClose={close}
          position={index >= 0 ? { index, total: list.length } : undefined}
          onPrev={index > 0 ? () => setParams({ open: keyOf(list[index - 1]!) }) : undefined}
          onNext={index >= 0 && index < list.length - 1 ? () => setParams({ open: keyOf(list[index + 1]!) }) : undefined}
          prompt={site ? prompt : undefined}
        />
      )}
    </div>
  )
}
