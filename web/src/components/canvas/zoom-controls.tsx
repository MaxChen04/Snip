import { ChevronDownIcon, MaximizeIcon, MinusIcon, PlusIcon } from "@/components/icons"
import { islandButton } from "@/components/canvas/bottom-bar"
import { MAX_ZOOM, MIN_ZOOM } from "@/components/canvas/infinite-canvas"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

const key = "ml-auto pl-4 text-ink-9 tabular-nums"

/** Zoom out, the zoom level (click for 100%), zoom in, recenter; `compact` folds them behind the zoom level. */
export function ZoomControls({
  zoom,
  onZoom,
  onReset,
  onRecenter,
  min = MIN_ZOOM,
  compact,
}: {
  zoom: number
  /** The farthest zoom out (the home gallery's fits its library). */
  min?: number
  /** Multiply the zoom. */
  onZoom: (factor: number) => void
  /** Back to 100%. */
  onReset: () => void
  onRecenter: () => void
  compact?: boolean
}) {
  const pct = Math.round(zoom * 100)
  const out = zoom <= min + 0.001
  const into = zoom >= MAX_ZOOM - 0.001
  if (compact)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`Zoom options, ${pct}%`}
          className="press flex h-10 w-[76px] shrink-0 items-center justify-center gap-1 rounded-full text-xs text-foreground tabular-nums hover:bg-ink-3 data-popup-open:bg-ink-3 pointer-coarse:h-11 pointer-coarse:w-[84px] pointer-coarse:text-[15px] [&_svg]:size-3.5 [&_svg]:text-ink-10"
        >
          {pct}%
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" sideOffset={12} className="w-48">
          <DropdownMenuItem closeOnClick={false} disabled={into} onClick={() => onZoom(1.25)}>
            <PlusIcon />
            Zoom in<span className={key}>+</span>
          </DropdownMenuItem>
          <DropdownMenuItem closeOnClick={false} disabled={out} onClick={() => onZoom(1 / 1.25)}>
            <MinusIcon />
            Zoom out<span className={key}>−</span>
          </DropdownMenuItem>
          <DropdownMenuItem inset onClick={onReset}>
            Zoom to 100%
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onRecenter}>
            <MaximizeIcon />
            Recenter<span className={key}>0</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  return (
    <>
      <button type="button" aria-label="Zoom out" disabled={out} onClick={() => onZoom(1 / 1.25)} className={islandButton}>
        <MinusIcon />
      </button>
      <button type="button" aria-label={`Zoom ${pct}%, reset to 100%`} onClick={onReset} className="press h-10 w-12 shrink-0 rounded-full text-center text-xs text-foreground tabular-nums hover:bg-ink-3 pointer-coarse:h-11 pointer-coarse:w-14 pointer-coarse:text-[15px]">
        {pct}%
      </button>
      <button type="button" aria-label="Zoom in" disabled={into} onClick={() => onZoom(1.25)} className={islandButton}>
        <PlusIcon />
      </button>
      <button type="button" aria-label="Recenter" onClick={onRecenter} className={cn(islandButton, "[&_svg]:size-4")}>
        <MaximizeIcon />
      </button>
    </>
  )
}
