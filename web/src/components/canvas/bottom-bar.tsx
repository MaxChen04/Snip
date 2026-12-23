import { useLayoutEffect, useRef, type ReactNode } from "react"
import { cn } from "@/lib/utils"

/** On a phone narrower than about 370px the dock's seven buttons close up and narrow a little, so the whole dock fits inside the gutters. */
export const island = "pointer-events-auto flex h-12 shrink-0 items-center gap-0.5 rounded-full bg-control p-1 shadow-menu pointer-coarse:h-[52px] @max-[339px]:gap-0"
export const islandButton =
  "press grid size-10 shrink-0 place-items-center rounded-full text-ink-11 hover:bg-ink-3 hover:text-foreground disabled:opacity-40 pointer-coarse:size-11 @max-[339px]:w-[38px] @max-[339px]:pointer-coarse:w-[38px] [&_svg]:size-[18px]"
/** The corner islands (tools, zoom) sit a size below the dock. */
export const cornerIsland = "pointer-events-auto flex h-10 shrink-0 items-center gap-0.5 rounded-full bg-control p-1 shadow-menu pointer-coarse:h-12"
export const cornerButton =
  "press grid size-8 shrink-0 place-items-center rounded-full text-ink-11 hover:bg-control-hover hover:text-foreground disabled:opacity-40 pointer-coarse:size-10 [&_svg]:size-4"
/** The room the message drawer takes at the right: its 24px inset, 360px width and a gap. */
const DRAWER_ROOM = 396
export const IslandDivider = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-ink-5 @max-[339px]:mx-0.5" />

/**
 * The canvas's bottom controls: tools bottom-left, the dock in the middle, zoom bottom-right, and an optional note above.
 * The dock stays centred while the corners leave room and slides aside when they don't; in a narrow window the corners
 * move up a row, and when tools and zoom don't fit side by side zoom wraps onto its own row at the right instead of covering them.
 * The message drawer stands above it, at the right.
 */
export function BottomBar({ dock, tools, view, note, above, wide }: {
  dock: ReactNode
  tools?: ReactNode
  /** The corners hold more (the view switch beside the canvas tools), so they move up a row in a wider window. */
  wide?: boolean
  view?: ReactNode
  note?: string
  above?: ReactNode
}) {
  const bar = useRef<HTMLDivElement>(null)
  const sizes = useRef<ResizeObserver>(null)
  useLayoutEffect(() => {
    const el = bar.current!
    // A centred notice above the controls lifts the drawer only when the two would touch.
    const ro = new ResizeObserver(() => {
      const drawer = el.getBoundingClientRect().right - DRAWER_ROOM
      const above = [...el.children].slice(0, -1).filter((c) => c.getBoundingClientRect().right > drawer)
      const top = Math.min(...[...above, el.lastElementChild!].map((c) => c.getBoundingClientRect().top))
      document.body.style.setProperty("--toast-bottom", `${Math.round(el.getBoundingClientRect().bottom - top) + 12}px`)
    })
    sizes.current = ro
    ro.observe(el)
    return () => {
      ro.disconnect()
      document.body.style.removeProperty("--toast-bottom")
    }
  }, [])
  // A notice can widen toward the drawer without the bar growing taller.
  useLayoutEffect(() => {
    for (const c of bar.current!.children) sizes.current!.observe(c)
  })
  return (
    <div ref={bar} data-bottom-bar className="@container pointer-events-none absolute inset-x-0 bottom-0 z-50 flex flex-col gap-3 px-4 pb-4 sm:px-6 sm:pb-6">
      {above}
      {note && <p className="pointer-events-auto max-w-full self-center rounded-3xl bg-control px-4 py-2.5 text-center text-xs leading-5 text-ink-11 shadow-menu pointer-coarse:text-[15px]">{note}</p>}
      <div className={cn("grid grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)] items-end gap-3", wide ? "@max-[760px]:flex @max-[760px]:flex-wrap" : "@max-[660px]:flex @max-[660px]:flex-wrap")}>
        <div className="flex justify-start">{tools}</div>
        <div className={cn("flex min-w-0 justify-center", wide ? "@max-[760px]:order-last @max-[760px]:basis-full" : "@max-[660px]:order-last @max-[660px]:basis-full")}>{dock}</div>
        <div className="ml-auto flex justify-end">{view}</div>
      </div>
    </div>
  )
}
