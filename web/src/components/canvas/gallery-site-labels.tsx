import { memo, useEffect, useRef } from "react"
import { SearchAddIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { SiteIcon } from "@/components/site-icon"
import { boundsOf } from "./gallery-editing"
import { MAX_ZOOM, type InfiniteCanvasHandle, type WorldRect } from "./infinite-canvas"
import type { Placement } from "./home-layout"
import { clustersOf } from "./far-view"
import type { CanvasItem } from "./types"
import { siteNameOf } from "../../../shared/labels"
import { cn } from "@/lib/utils"

export const SITE_LABEL_ZOOM = 0.3
const DOUBLE_CLICK_DELAY = 220

export function frameGallery(canvas: InfiniteCanvasHandle, area: WorldRect | undefined, animate = false) {
  if (!area) return canvas.recenter()
  const { width, height } = canvas.getView()
  const zoom = Math.min(MAX_ZOOM, (width * 0.86) / area.w, (height * 0.74) / area.h)
  canvas.setView({ x: area.x + area.w / 2, y: area.y + area.h / 2, zoom }, { animate })
}

const siteOfTile = (item: CanvasItem | undefined) => {
  if (!item || item.kind === "image") return null
  const r = item.kind === "website" ? item.reference : item.kind === "page" ? item.page.reference : item.kind === "section" ? item.section.reference : item.animation.reference
  const pageId = item.kind === "page" ? item.id : item.kind === "section" ? item.section.pageId : item.kind === "animation" ? item.animation.pageId : null
  const refPageCount = item.kind === "website" ? item.reference.pageCount : null
  return {
    key: r.domain || r.id,
    id: r.id,
    name: r.domain ? siteNameOf(r) : "Website",
    domain: r.domain,
    icon: r.favicon,
    pageId,
    refPageCount,
  }
}

export type SitePin = {
  key: string
  name: string
  domain: string
  icon: string | null
  referenceIds: string[]
  pageCount: number
  count: number
  /** A tile of its main cluster, and all of them: the label frames the disc that holds most of them. */
  tile: string
  keys: string[]
  anchorX: number
  width: number
  area: WorldRect
}


export function gallerySitePins(tiles: readonly Placement[], items: readonly CanvasItem[]): SitePin[] {
  const sites = new Map<string, {
    name: string
    domain: string
    icon: string | null
    referenceIds: Set<string>
    pageIds: Map<string, Set<string>>
    refPageCounts: Map<string, number>
    tiles: Placement[]
  }>()
  for (const tile of tiles) {
    const site = siteOfTile(items[tile.index])
    if (!site) continue
    let existing = sites.get(site.key)
    if (!existing) {
      existing = {
        name: site.name,
        domain: site.domain,
        icon: site.icon,
        referenceIds: new Set(),
        pageIds: new Map(),
        refPageCounts: new Map(),
        tiles: [],
      }
      sites.set(site.key, existing)
    }
    existing.referenceIds.add(site.id)
    if (site.pageId) {
      let pages = existing.pageIds.get(site.id)
      if (!pages) {
        pages = new Set()
        existing.pageIds.set(site.id, pages)
      }
      pages.add(site.pageId)
    }
    if (site.refPageCount !== null) existing.refPageCounts.set(site.id, site.refPageCount)
    existing.tiles.push(tile)
  }
  const pins: SitePin[] = []
  for (const [key, { name, domain, icon, referenceIds, pageIds, refPageCounts, tiles }] of sites) {
    const main = clustersOf(tiles).reduce((a, b) => (b.length > a.length ? b : a))
    const top = main.reduce((a, b) => b.y < a.y ? b : a)
    const area = boundsOf(main)!
    let pageCount = 0
    for (const refId of referenceIds) {
      pageCount += Math.max(refPageCounts.get(refId) ?? 0, pageIds.get(refId)?.size ?? 0)
    }
    pins.push({
      key,
      name,
      domain,
      icon,
      referenceIds: [...referenceIds],
      pageCount,
      count: main.length,
      tile: top.key,
      keys: main.map((t) => t.key),
      anchorX: top.x + top.w / 2,
      width: Math.min(184, Math.max(84, 64 + name.length * 7)),
      area,
    })
  }
  return pins.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

export type SiteLabel = SitePin & { box: WorldRect; width: number }
type Label = SiteLabel
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const intersects = (a: WorldRect, b: WorldRect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

function clearOffset(lo: number, hi: number, preferred: number, blocked: [number, number][]) {
  if (blocked.every(([a, b]) => preferred <= a || preferred >= b)) return preferred
  let best: number | undefined
  let start = lo
  const check = (end: number) => {
    const candidate = clamp(preferred, start, end)
    if (best === undefined || Math.abs(candidate - preferred) < Math.abs(best - preferred)) best = candidate
  }
  for (const [a, b] of blocked.sort(([x], [y]) => x - y)) {
    if (b <= start) continue
    if (a >= start) check(Math.min(a, hi))
    start = b
    if (start > hi) return best
  }
  check(hi)
  return best
}

export function placeSiteLabels(pins: readonly SitePin[], tiles: readonly WorldRect[], zoom: number, height: number): Label[] {
  const obstacles = [...tiles]
  const labels: Label[] = []
  const gap = 5 / zoom
  for (const pin of pins) {
    const { area, anchorX } = pin
    const width = height === 44 ? Math.min(180, Math.ceil(pin.width * 1.2)) : pin.width
    const w = width / zoom, h = height / zoom
    const rails = [
      { axis: "x", fixed: area.y - h - gap, desired: anchorX - w / 2 },
      { axis: "y", fixed: area.x - w - gap, desired: area.y },
      { axis: "y", fixed: area.x + area.w + gap, desired: area.y },
      { axis: "x", fixed: area.y + area.h + gap, desired: anchorX - w / 2 },
    ] as const
    let best: WorldRect | undefined
    let distance = Infinity
    for (const { axis, fixed, desired } of rails) {
      const horizontal = axis === "x"
      const side = horizontal ? "y" : "x"
      const length = horizontal ? w : h
      const depth = horizontal ? h : w
      const lo = area[axis] - length / 2
      const hi = lo + (horizontal ? area.w : area.h)
      const preferred = clamp(desired, lo, hi)
      const blocked: [number, number][] = []
      for (const other of obstacles) {
        if (fixed >= other[side] + (horizontal ? other.h : other.w) + gap || fixed + depth <= other[side] - gap) continue
        const a = other[axis] - length - gap
        const b = other[axis] + (horizontal ? other.w : other.h) + gap
        if (a < hi && b > lo) blocked.push([a, b])
      }
      const offset = clearOffset(lo, hi, preferred, blocked)
      if (offset === undefined) continue
      const box = horizontal ? { x: offset, y: fixed, w, h } : { x: fixed, y: offset, w, h }
      if (fixed === rails[0].fixed && horizontal && offset === preferred) {
        best = box
        break
      }
      const score = Math.hypot(box.x + w / 2 - anchorX, box.y + h / 2 - area.y)
      if (score < distance) {
        best = box
        distance = score
      }
    }
    if (best) {
      obstacles.push(best)
      labels.push({ ...pin, width, box: best })
    }
  }
  return labels
}

export const GallerySiteLabels = memo(function GallerySiteLabels({
  labels,
  zoom,
  height,
  visible,
  selectedKeys,
  onFrame,
  onToggleSelect,
  onContextMenu,
  onDoubleClick,
  readOnly,
}: {
  labels: readonly Label[]
  zoom: number
  height: number
  visible: WorldRect
  selectedKeys?: ReadonlySet<string>
  /** Zoom to the disc of a label's site (by one of its tiles). */
  onFrame: (tile: string, animate: boolean) => void
  onToggleSelect?: (label: SiteLabel) => void
  onContextMenu?: (label: SiteLabel, point: { x: number; y: number }) => void
  onDoubleClick?: (label: SiteLabel) => void
  readOnly?: boolean
}) {
  const pendingFrame = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clearPendingFrame = () => {
    if (pendingFrame.current !== undefined) {
      clearTimeout(pendingFrame.current)
      pendingFrame.current = undefined
    }
  }
  useEffect(() => clearPendingFrame, [])

  const interactiveDelete = !readOnly && (!!onDeleteEnabled(onDoubleClick, onContextMenu, onToggleSelect))
  return labels.filter(({ box }) => intersects(box, visible)).map((label) => {
    const { key, name, domain, icon, box, width, tile, count } = label
    const selected = !readOnly && !!selectedKeys?.has(key)
    return (
      <button
        key={key}
        type="button"
        data-no-pan
        data-site-label={key}
        data-selected={selected || undefined}
        aria-pressed={!readOnly && onToggleSelect ? selected : undefined}
        aria-label={`Zoom to ${name}, ${count} ${count === 1 ? "save" : "saves"}`}
        title={`Zoom to ${domain && domain !== name ? `${name} · ${domain}` : name}`}
        onClick={(event) => {
          if (!readOnly && onToggleSelect && (event.shiftKey || event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            event.stopPropagation()
            clearPendingFrame()
            onToggleSelect(label)
            return
          }
          if (event.detail === 0) {
            clearPendingFrame()
            onFrame(tile, false)
            return
          }
          if (!interactiveDelete || !onDoubleClick) {
            onFrame(tile, true)
            return
          }
          if (event.detail >= 2) {
            clearPendingFrame()
            return
          }
          // Delay single-click zoom briefly so a double-click can open delete without zooming the label away first.
          clearPendingFrame()
          pendingFrame.current = setTimeout(() => {
            pendingFrame.current = undefined
            onFrame(tile, true)
          }, DOUBLE_CLICK_DELAY)
        }}
        onDoubleClick={
          !readOnly && onDoubleClick
            ? (event) => {
                event.preventDefault()
                event.stopPropagation()
                clearPendingFrame()
                onDoubleClick(label)
              }
            : undefined
        }
        onContextMenu={
          !readOnly && onContextMenu
            ? (event) => {
                event.preventDefault()
                event.stopPropagation()
                clearPendingFrame()
                const rect = event.currentTarget.getBoundingClientRect()
                const point =
                  event.clientX === 0 && event.clientY === 0
                    ? { x: rect.left + rect.width / 2, y: rect.bottom }
                    : { x: event.clientX, y: event.clientY }
                onContextMenu(label, point)
              }
            : undefined
        }
        className={cn(
          "press absolute z-20 flex items-center gap-1.5 rounded-full px-2 text-xs peer-data-reflowing:hidden peer-data-settling:hidden",
          selected ? "bg-primary text-primary-foreground shadow-primary hover:bg-(--primary-hover)" : "tactile text-foreground",
        )}
        style={{
          left: box.x,
          top: box.y,
          width,
          height,
          fontSize: height === 44 ? 15 : undefined,
          transformOrigin: "top left",
          transform: `scale(${1 / zoom})`,
        }}
      >
        <SiteIcon domain={domain} icon={icon} className={cn("size-3.5 shrink-0", selected && !icon && "bg-primary-foreground/15 text-primary-foreground")} />
        <span className="truncate">{name}</span>
        {/* A camera move, not a way into the website: the magnifier says so, beside the chip's chevron that opens one. */}
        <HugeiconsIcon icon={SearchAddIcon} aria-hidden className={cn("ml-auto size-3.5 shrink-0", selected ? "text-primary-foreground/75" : "text-ink-10")} />
      </button>
    )
  })
})

const onDeleteEnabled = (
  onDoubleClick?: (label: SiteLabel) => void,
  onContextMenu?: (label: SiteLabel, point: { x: number; y: number }) => void,
  onToggleSelect?: (label: SiteLabel) => void,
) => onDoubleClick || onContextMenu || onToggleSelect
