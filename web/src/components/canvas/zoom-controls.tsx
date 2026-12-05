import { useEffect, useState, type RefObject } from "react"
import { MaximizeIcon, MinusIcon, PlusIcon } from "@/components/icons"
import { cornerButton, cornerIsland } from "@/components/canvas/bottom-bar"
import { MAX_ZOOM, MIN_ZOOM, type InfiniteCanvasHandle } from "@/components/canvas/infinite-canvas"
import { cn } from "@/lib/utils"

/** Bottom-right island: zoom out, the zoom level (click for 100%), zoom in, recenter. Holds its own zoom state, so zooming re-renders only it. */
export function Zoom({ canvas, sink, min = MIN_ZOOM }: {
  canvas: RefObject<InfiniteCanvasHandle | null>
  sink: RefObject<((zoom: number) => void) | null>
  /** The farthest zoom out (the home gallery's fits its library). */
  min?: number
}) {
  const [zoom, setZoom] = useState(() => canvas.current?.getView().zoom ?? 1)
  useEffect(() => {
    sink.current = setZoom
    return () => {
      sink.current = null
    }
  }, [sink])
  const pct = Math.round(zoom * 100)
  return (
    <div role="group" aria-label="Zoom" className={cornerIsland}>
      <button type="button" aria-label="Zoom out" disabled={zoom <= min + 0.001} onClick={() => canvas.current?.zoomBy(1 / 1.25, undefined, { animate: true })} className={cornerButton}>
        <MinusIcon />
      </button>
      <button type="button" aria-label={`Zoom ${pct}%, reset to 100%`} onClick={() => canvas.current?.setZoom(1, undefined, { animate: true })} className="press h-8 w-11 shrink-0 rounded-full text-center text-xs text-foreground tabular-nums hover:bg-ink-3 pointer-coarse:h-10 pointer-coarse:w-14 pointer-coarse:text-[15px]">
        {pct}%
      </button>
      <button type="button" aria-label="Zoom in" disabled={zoom >= MAX_ZOOM - 0.001} onClick={() => canvas.current?.zoomBy(1.25, undefined, { animate: true })} className={cornerButton}>
        <PlusIcon />
      </button>
      <button type="button" aria-label="Recenter" onClick={() => canvas.current?.recenter({ animate: true })} className={cn(cornerButton, "[&_svg]:size-3.5")}>
        <MaximizeIcon />
      </button>
    </div>
  )
}
