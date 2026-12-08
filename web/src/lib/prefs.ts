import { useEffect, useState } from "react"

export type GridSize = "s" | "m" | "l"

export const readPref = <T extends string>(key: string, fallback: T): T => {
  try {
    return (localStorage.getItem(key) as T) || fallback
  } catch {
    return fallback
  }
}

export const writePref = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v)
  } catch {
    /* ignore */
  }
}

const EVENT = "rs:grid"

export function useGridSize(): [GridSize, (g: GridSize) => void] {
  const [grid, setGrid] = useState<GridSize>(() => readPref("rs.grid", "m"))
  useEffect(() => {
    const on = () => setGrid(readPref("rs.grid", "m"))
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  return [
    grid,
    (g) => {
      writePref("rs.grid", g)
      window.dispatchEvent(new Event(EVENT))
    },
  ]
}

export type HomeView = "canvas" | "grid"
const VIEW_EVENT = "rs:view"

/** Home as the infinite canvas or a scrolling grid; shared by every hook user, like useGridSize. */
export function useHomeView(): [HomeView, (v: HomeView) => void] {
  const [view, setView] = useState<HomeView>(() => readPref("rs.view", "canvas"))
  useEffect(() => {
    const on = () => setView(readPref("rs.view", "canvas"))
    window.addEventListener(VIEW_EVENT, on)
    return () => window.removeEventListener(VIEW_EVENT, on)
  }, [])
  return [
    view,
    (v) => {
      writePref("rs.view", v)
      window.dispatchEvent(new Event(VIEW_EVENT))
    },
  ]
}

const LENS_EVENT = "rs:lens"

/** The fisheye lens on the zoomed-out home canvas: on unless the user turned it off; shared by every hook user. */
export function useLensPref(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => readPref("rs.lens", "on") === "on")
  useEffect(() => {
    const sync = () => setOn(readPref("rs.lens", "on") === "on")
    window.addEventListener(LENS_EVENT, sync)
    window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener(LENS_EVENT, sync)
      window.removeEventListener("storage", sync)
    }
  }, [])
  return [
    on,
    (next) => {
      writePref("rs.lens", next ? "on" : "off")
      window.dispatchEvent(new Event(LENS_EVENT))
    },
  ]
}

/** Whether the system asks for reduced motion, kept current. */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches)
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)")
    const sync = () => setReduced(query.matches)
    query.addEventListener("change", sync)
    return () => query.removeEventListener("change", sync)
  }, [])
  return reduced
}

/** Grid columns per size, from the widest window down: [min window width, columns]. */
const GRID_COLUMNS: Record<GridSize, [number, number][]> = {
  s: [[1536, 6], [1024, 5], [640, 3], [0, 2]],
  m: [[1536, 5], [1024, 4], [640, 2], [0, 1]],
  l: [[1280, 3], [768, 2], [0, 1]],
}

const columnsAt = (size: GridSize, width: number) => GRID_COLUMNS[size].find(([min]) => width >= min)![1]

/** How many columns the Grid shows at this size in this window. */
export function useGridColumns(size: GridSize) {
  // The count, not the width, is the state: resizing re-renders only when a breakpoint is crossed.
  const [columns, setColumns] = useState(() => columnsAt(size, window.innerWidth))
  useEffect(() => {
    const on = () => setColumns(columnsAt(size, window.innerWidth))
    on()
    window.addEventListener("resize", on)
    return () => window.removeEventListener("resize", on)
  }, [size])
  return columns
}

/**
 * Masonry that reads left to right: each item goes to the shortest column so far (ties to the leftmost), so the newest
 * saves fill the top row first instead of running down the first column. `aspects` are width / height; returns each
 * item's column and top, and the tallest column's height, for columns `width` wide with `gap` between items.
 */
export function masonry(aspects: number[], columns: number, width: number, gap: number) {
  const heights = Array.from({ length: Math.max(1, columns) }, () => 0)
  const at = aspects.map((aspect) => {
    const column = heights.indexOf(Math.min(...heights))
    const top = heights[column]!
    heights[column] = top + width / aspect + gap
    return { column, top }
  })
  return { at, height: Math.max(0, Math.max(...heights) - gap) }
}
