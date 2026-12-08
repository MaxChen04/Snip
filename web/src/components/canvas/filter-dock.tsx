import { useState } from "react"
import { FileIcon, GlobeIcon, GridIcon, ImageIcon, LayersIcon, PaletteIcon, PlayIcon, SectionsIcon, type Icon } from "@/components/icons"
import { BoardsList } from "@/components/canvas/boards-list"
import { island, islandButton, IslandDivider } from "@/components/canvas/bottom-bar"
import type { CanvasFilter, SiteFilter } from "@/components/canvas/types"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { LibraryTypeCounts } from "@/lib/api"
import { useCollections } from "@/lib/collections"
import { cn } from "@/lib/utils"

const FILTERS: { value: CanvasFilter; label: string; icon: Icon }[] = [
  { value: "all", label: "All", icon: GridIcon },
  { value: "websites", label: "Websites", icon: GlobeIcon },
  { value: "pages", label: "Pages", icon: FileIcon },
  { value: "sections", label: "Sections", icon: SectionsIcon },
  { value: "animations", label: "Animations", icon: PlayIcon },
  { value: "images", label: "Images", icon: ImageIcon },
]

// Inside a site Websites would show one tile and Images none, so they leave.
const SITE_FILTERS: { value: SiteFilter; label: string; icon: Icon }[] = [
  { value: "all", label: "All", icon: GridIcon },
  { value: "pages", label: "Pages", icon: FileIcon },
  { value: "sections", label: "Sections", icon: SectionsIcon },
  { value: "animations", label: "Animations", icon: PlayIcon },
  { value: "tokens", label: "Tokens", icon: PaletteIcon },
]

export const countOf = (counts: LibraryTypeCounts, f: CanvasFilter) => (f === "all" ? counts.pages + counts.sections + counts.animations + counts.images : counts[f])

const tipClass = "h-8 gap-1.5 rounded-md bg-primary px-2.5 text-xs text-primary-foreground shadow-menu"

/** Arrow keys move between the dock's buttons (one tab stop, toolbar pattern). */
function rove(e: React.KeyboardEvent<HTMLElement>) {
  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
  if (!step) return
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")]
  const at = all.indexOf(document.activeElement as HTMLElement)
  // Portal events bubble through React even though the boards popover is outside this toolbar.
  if (at < 0 || e.target !== document.activeElement) return
  all[(at + step + all.length) % all.length]?.focus()
  e.preventDefault()
}

/**
 * Bottom-centre dock: what the canvas shows, and the boards popover. Filters are icons; their tooltips name them
 * and carry the count. Inside a site (`site`) the filters are that site's.
 */
export function FilterDock<F extends CanvasFilter | SiteFilter>({
  value,
  onChange,
  counts,
  site,
  boardId,
}: {
  value: F
  onChange: (f: F) => void
  /** The canvas is scoped to one website. */
  site?: boolean
  /** For the tooltips; null while loading. */
  counts: LibraryTypeCounts | null
  boardId?: string
}) {
  const [boards, setBoards] = useState(false)
  const { collections, refresh } = useCollections()
  // Opening Boards reads them again: one may have been made elsewhere (an agent) since the app last read them.
  const openBoards = (open: boolean) => {
    setBoards(open)
    if (open) void refresh().catch(() => {})
  }
  const place = boardId ? (collections.find((c) => c.id === boardId)?.name ?? "Board") : "All saves"
  const filters = (site ? SITE_FILTERS : FILTERS).map(({ value: f, label, icon }) => ({
    value: f as F,
    label,
    icon,
    // A board's "all" is its members: websites, pages and images (sections and animations aren't board members).
    n: !counts || f === "tokens" ? null : boardId && f === "all" ? counts.websites + counts.pages + counts.images : countOf(counts, f),
  }))
  return (
    <div role="toolbar" aria-label="Filter saves" onKeyDown={rove} className={island}>
      {filters.map(({ value: f, label, icon: Glyph, n }) => {
        const on = value === f
        return (
          <Tooltip key={f}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-pressed={on}
                  aria-label={n === null ? label : `${label}, ${n}`}
                  tabIndex={on ? 0 : -1}
                  onClick={() => onChange(f as F)}
                  className={cn(islandButton, on && "bg-primary text-primary-foreground hover:bg-(--primary-hover) hover:text-primary-foreground")}
                />
              }
            >
              <Glyph />
            </TooltipTrigger>
            <TooltipContent sideOffset={10} className={tipClass}>
              <span>{label}</span>
              {n !== null && <span className="text-ink-9 tabular-nums">{n}</span>}
            </TooltipContent>
          </Tooltip>
        )
      })}
      <IslandDivider />
      <Popover open={boards} onOpenChange={openBoards}>
        <Tooltip>
          <TooltipTrigger render={<PopoverTrigger render={<button type="button" aria-label={`Boards, in ${place}`} tabIndex={-1} className={cn(islandButton, "data-popup-open:bg-ink-3 data-popup-open:text-foreground")} />} />}>
            <LayersIcon />
          </TooltipTrigger>
          <TooltipContent sideOffset={10} className={tipClass}>
            <span>Boards</span>
            <span className="max-w-48 truncate text-ink-9">{place}</span>
          </TooltipContent>
        </Tooltip>
        <PopoverContent side="top" sideOffset={12} className="w-auto p-1.5">
          <BoardsList activeId={boardId} onNavigate={() => setBoards(false)} />
        </PopoverContent>
      </Popover>
    </div>
  )
}
