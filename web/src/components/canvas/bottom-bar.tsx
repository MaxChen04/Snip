import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export const island = "pointer-events-auto flex h-12 shrink-0 items-center gap-0.5 rounded-full bg-control p-1 shadow-menu pointer-coarse:h-[52px]"
export const islandButton =
  "press grid size-10 shrink-0 place-items-center rounded-full text-ink-11 hover:bg-ink-3 hover:text-foreground disabled:opacity-40 pointer-coarse:size-11 [&_svg]:size-[18px]"
export const IslandDivider = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-ink-5" />

/** Roomiest first; the bar uses the first step whose rows fit its own width. */
export const FITS = [
  { dock: "labels", zoom: "full", rows: 1, caption: "inline" },
  { dock: "icons", zoom: "full", rows: 1, caption: "inline" },
  { dock: "icons", zoom: "menu", rows: 1, caption: "inline" },
  { dock: "icons", zoom: "menu", rows: 1, caption: "in dock" },
  { dock: "icons", zoom: "menu", rows: 2, caption: "inline" },
  { dock: "menu", zoom: "menu", rows: 2, caption: "inline" },
  { dock: "menu", zoom: "menu", rows: 2, caption: "own row" },
] as const
export type Fit = (typeof FITS)[number]

const GAP = 12

/** Each row's islands plus its gaps (the dock row always has three columns); a caption on its own row wraps, so it doesn't count. */
function measure(bar: HTMLElement) {
  let need = 0
  const widths: number[] = []
  for (const row of bar.querySelectorAll<HTMLElement>("[data-row]")) {
    const islands = [...row.querySelectorAll<HTMLElement>("[data-island]:not([data-shrink])")]
    for (const el of islands) widths.push(el.offsetWidth)
    const gaps = row.dataset.row === "grid" ? 2 : Math.max(0, islands.length - 1)
    need = Math.max(need, islands.reduce((sum, el) => sum + el.offsetWidth, 0) + GAP * gaps)
  }
  return { need, widths: widths.join() }
}

/**
 * The canvas's bottom controls: the caption, the dock and the view controls. Steps through FITS by the bar's own width,
 * so nothing ever overlaps, and puts toasts above whatever it shows. A `count` caption can fold into the dock, which
 * then names the chosen filter's count (`fit.caption` is "in dock").
 */
export function BottomBar({ dock, view, caption, count, above }: {
  dock: (fit: Fit) => ReactNode
  view?: (fit: Fit) => ReactNode
  caption?: string
  /** The caption only repeats a count the dock can show. */
  count?: boolean
  above?: ReactNode
}) {
  const bar = useRef<HTMLDivElement>(null)
  const [level, setLevel] = useState(0)
  const [narrow, setNarrow] = useState(false)
  const at = useRef(0)
  const needs = useRef<{ need: number; widths: string }[]>([])
  at.current = level

  useLayoutEffect(() => {
    const el = bar.current!
    const step = () => {
      const width = el.clientWidth
      const pad = width < 640 ? 16 : 24
      const room = width - 2 * pad
      const l = at.current
      const m = measure(el)
      if (needs.current[l] && needs.current[l].widths !== m.widths) needs.current = []
      needs.current[l] = m
      setNarrow(pad === 16)
      if (m.need > room && l < FITS.length - 1) setLevel(l + 1)
      else if (l > 0 && (needs.current[l - 1]?.need ?? 0) <= room) setLevel(l - 1)
      document.body.style.setProperty("--toast-bottom", `${el.offsetHeight + GAP}px`)
    }
    step()
    const ro = new ResizeObserver(step)
    ro.observe(el)
    for (const island of el.querySelectorAll("[data-island]")) ro.observe(island)
    return () => ro.disconnect()
  })
  useLayoutEffect(() => () => void document.body.style.removeProperty("--toast-bottom"), [])

  const fit = FITS[level]!
  const pill = (wrap = false) =>
    caption && !(count && fit.caption === "in dock") && (
      <p data-island data-shrink={wrap || undefined} className={cn(island, "px-4 text-xs text-ink-11 pointer-coarse:text-[15px]", wrap ? "h-auto min-h-12 max-w-full shrink self-start rounded-3xl py-3.5 leading-5" : "whitespace-nowrap")}>
        {caption}
      </p>
    )
  const own = fit.caption === "own row"
  return (
    <div ref={bar} data-bottom-bar data-fit={level} className={cn("pointer-events-none absolute inset-x-0 bottom-0 z-50 flex flex-col gap-3", narrow ? "px-4 pb-4" : "px-6 pb-6")}>
      {above}
      {own && pill(true)}
      {fit.rows === 2 && ((caption && !own) || view) && (
        <div data-row="flex" className="flex items-end justify-between gap-3">
          {(!own && pill()) || <span />}
          {view?.(fit)}
        </div>
      )}
      <div data-row="grid" className="grid grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)] items-end gap-3">
        <div className="flex justify-start">{fit.rows === 1 && pill()}</div>
        {dock(fit)}
        <div className="flex justify-end">{fit.rows === 1 && view?.(fit)}</div>
      </div>
    </div>
  )
}
