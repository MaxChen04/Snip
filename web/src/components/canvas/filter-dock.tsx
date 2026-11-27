import { useLayoutEffect, useRef, useState } from "react"
import { ChevronDownIcon, FileIcon, GlobeIcon, GridIcon, ImageIcon, LayersIcon, PaletteIcon, PlayIcon, PlusIcon, SectionsIcon, type Icon } from "@/components/icons"
import { BoardsList } from "@/components/canvas/boards-list"
import { island, islandButton, IslandDivider, type Fit } from "@/components/canvas/bottom-bar"
import { CaptureForm } from "@/components/canvas/capture-card"
import type { CanvasFilter, SiteFilter } from "@/components/canvas/types"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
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

// Inside a site the dock means "of this site": Websites would show one tile and Images none, so they leave.
const SITE_FILTERS: { value: SiteFilter; label: string; icon: Icon; tip: string }[] = [
  { value: "all", label: "All", icon: GridIcon, tip: "Pages and sections of" },
  { value: "pages", label: "Pages", icon: FileIcon, tip: "Pages of" },
  { value: "sections", label: "Sections", icon: SectionsIcon, tip: "Sections of" },
  { value: "animations", label: "Animations", icon: PlayIcon, tip: "Recordings of" },
  { value: "tokens", label: "Tokens", icon: PaletteIcon, tip: "Design tokens of" },
]

export const countOf = (counts: LibraryTypeCounts, f: CanvasFilter) => (f === "all" ? counts.pages + counts.sections + counts.images : counts[f])

const filterButton = "press flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs whitespace-nowrap pointer-coarse:text-[15px] text-ink-11 hover:bg-ink-3 hover:text-foreground pointer-coarse:h-11 [&_svg]:size-[18px] [&_svg]:shrink-0"
const iconOnly = "w-10 justify-center px-0 pointer-coarse:w-11"
const tipClass = "h-8 gap-1.5 rounded-md bg-primary px-2.5 text-xs text-primary-foreground shadow-menu"

/** Arrow keys move between the dock's buttons (one tab stop, toolbar pattern). */
function rove(e: React.KeyboardEvent<HTMLElement>) {
  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
  if (!step) return
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")]
  const at = all.indexOf(document.activeElement as HTMLElement)
  // Portal events bubble through React even though the capture form is outside this toolbar.
  if (at < 0 || e.target !== document.activeElement) return
  all[(at + step + all.length) % all.length]?.focus()
  e.preventDefault()
}

/**
 * Bottom-centre dock: add (+), what the canvas shows, and the boards popover. Tooltips carry the count. Inside a site
 * (`site`) the filters are that site's, with its counts beside them. `fit` names the filters in full, keeps only the
 * chosen one's name, or folds them into one menu.
 */
export function FilterDock<F extends CanvasFilter | SiteFilter>({
  value,
  onChange,
  counts,
  site,
  boardId,
  canAdd,
  glow,
  fit = "labels",
  countChosen,
}: {
  value: F
  onChange: (f: F) => void
  /** The domain of the website the canvas is scoped to. */
  site?: string
  /** For the tooltips and labels; null while loading. */
  counts: LibraryTypeCounts | null
  boardId?: string
  /** Show the + button: add a site (landing page or whole site) or upload images. */
  canAdd?: boolean
  /** Pulse the + button (an empty library): it is where everything starts. Stops while its popover is open. */
  glow?: boolean
  fit?: Fit["dock"]
  /** Name the chosen filter's count beside its label (the bar folded the saved count in). */
  countChosen?: boolean
}) {
  const [boards, setBoards] = useState(false)
  const [adding, setAdding] = useState(false)
  const { collections } = useCollections()
  const place = boardId ? (collections.find((c) => c.id === boardId)?.name ?? "Board") : "All saves"
  const filters = (site ? SITE_FILTERS : FILTERS).map(({ value: f, label, icon, ...rest }) => ({
    value: f as F,
    label,
    icon,
    tip: "tip" in rest ? `${rest.tip} ${site}` : label,
    // A board's "all" is its members: websites, pages and images (sections and animations aren't board members).
    n: !counts || f === "tokens" ? null : boardId && f === "all" ? counts.websites + counts.pages + counts.images : countOf(counts, f),
  }))
  const chosen = filters.find((x) => x.value === value) ?? filters[0]!
  const root = useRef<HTMLDivElement>(null)
  const focused = useRef(false)
  // A step that swaps the focused filter for the menu (or back) hands focus to the dock's tab stop.
  useLayoutEffect(() => {
    if (focused.current && (!document.activeElement || document.activeElement === document.body)) root.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
  }, [fit])
  return (
    <div
      ref={root}
      data-island
      role="toolbar"
      aria-label="Filter saves"
      onKeyDown={rove}
      onFocus={(e) => (focused.current = e.currentTarget.contains(e.target))}
      onBlur={(e) => (focused.current = !!e.relatedTarget && e.currentTarget.contains(e.relatedTarget as Node))}
      className={island}
    >
      {canAdd && (
        <>
          <Popover open={adding} onOpenChange={setAdding}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Add a site or images"
                        tabIndex={-1}
                        className={cn(
                          islandButton,
                          "bg-ink-3 text-foreground hover:bg-ink-4 data-popup-open:bg-ink-4 [&_svg]:transition-transform [&_svg]:duration-200 data-popup-open:[&_svg]:rotate-45",
                          glow && !adding && "bg-ink-5 hover:bg-ink-6 motion-safe:animate-[plus-glow_2s_ease-in-out_infinite]",
                        )}
                      />
                    }
                  />
                }
              >
                <PlusIcon />
              </TooltipTrigger>
              <TooltipContent sideOffset={10} className={tipClass}>
                Add a site or images
              </TooltipContent>
            </Tooltip>
            <PopoverContent side="top" sideOffset={12} className="w-auto rounded-2xl p-2">
              <CaptureForm boardId={boardId} onDone={() => setAdding(false)} />
            </PopoverContent>
          </Popover>
          <IslandDivider />
        </>
      )}
      {fit === "menu" ? (
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={`Showing ${chosen.label}${chosen.n === null ? "" : `, ${chosen.n}`}. Choose what to show`} tabIndex={0} className={cn(filterButton, "pr-2.5 text-foreground data-popup-open:bg-ink-3")}>
            <chosen.icon />
            <span>{chosen.label}</span>
            {site && chosen.n !== null && <span className="text-ink-9 tabular-nums">{chosen.n}</span>}
            <ChevronDownIcon className="size-3.5! text-ink-10" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center" sideOffset={12} className="w-56">
            <DropdownMenuRadioGroup value={value} onValueChange={(f) => onChange(f as F)}>
              {filters.map(({ value: f, label, icon: Glyph, tip, n }) => (
                <DropdownMenuRadioItem key={f} value={f} aria-label={n === null ? label : `${label}, ${n}`} title={tip}>
                  <Glyph />
                  {label}
                  {n !== null && <span className="ml-auto pl-4 text-ink-9 tabular-nums">{n}</span>}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : filters.map(({ value: f, label, icon: Glyph, tip, n }) => {
        const on = value === f
        const named = fit === "labels" || on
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
                  className={cn(filterButton, !named && iconOnly, on && "bg-primary text-primary-foreground hover:bg-(--primary-hover) hover:text-primary-foreground")}
                />
              }
            >
              <Glyph />
              {named && <span>{label}</span>}
              {named && (site || (on && countChosen)) && n !== null && <span className={cn("tabular-nums", on ? "opacity-60" : "text-ink-9")}>{n}</span>}
            </TooltipTrigger>
            <TooltipContent sideOffset={10} className={tipClass}>
              <span>{tip}</span>
              {n !== null && <span className="text-ink-9 tabular-nums">{n}</span>}
            </TooltipContent>
          </Tooltip>
        )
      })}
      <IslandDivider />
      <Popover open={boards} onOpenChange={setBoards}>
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
