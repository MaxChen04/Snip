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

export const masonryCols: Record<GridSize, string> = {
  s: "columns-2 sm:columns-3 lg:columns-5 2xl:columns-6",
  m: "columns-1 sm:columns-2 lg:columns-4 2xl:columns-5",
  l: "columns-1 md:columns-2 xl:columns-3",
}
