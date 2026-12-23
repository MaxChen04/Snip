import { useEffect, useRef, useState } from "react"
import { placeInShortestColumns } from "./masonry"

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

/**
 * Typed `localStorage`-backed preference hook synchronized across hook instances via a window custom event,
 * and optionally across tabs via the `storage` event.
 */
export function useStoredPref<T, S extends string>(
  key: string,
  event: string,
  fallback: S,
  options: { crossTab?: boolean; decode: (raw: S) => T; encode: (value: T) => S },
): [T, (value: T) => void]
export function useStoredPref<T extends string>(
  key: string,
  event: string,
  fallback: T,
  options?: { crossTab?: boolean },
): [T, (value: T) => void]
export function useStoredPref<T, S extends string>(
  key: string,
  event: string,
  fallback: S,
  options?: { crossTab?: boolean; decode?: (raw: S) => T; encode?: (value: T) => S },
): [T, (value: T) => void] {
  const read = () => {
    const raw = readPref(key, fallback)
    return options?.decode ? options.decode(raw) : (raw as unknown as T)
  }
  const readRef = useRef(read)
  readRef.current = read
  const [value, setValue] = useState<T>(read)
  const crossTab = options?.crossTab ?? false
  useEffect(() => {
    const sync = () => setValue(readRef.current())
    window.addEventListener(event, sync)
    if (crossTab) window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener(event, sync)
      if (crossTab) window.removeEventListener("storage", sync)
    }
  }, [key, event, fallback, crossTab])
  return [
    value,
    (next) => {
      writePref(key, options?.encode ? options.encode(next) : String(next))
      window.dispatchEvent(new Event(event))
    },
  ]
}

const EVENT = "rs:grid"

export function useGridSize(): [GridSize, (g: GridSize) => void] {
  return useStoredPref<GridSize>("rs.grid", EVENT, "m")
}

/** Whether the running capture's preview is open over the gallery; Hide folds it and the choice is kept. */
export const useCapturePreview = () =>
  useStoredPref<boolean, "on" | "off">("rs.capture-preview", "rs:capture-preview", "on", { decode: (raw) => raw !== "off", encode: (on) => (on ? "on" : "off") })

export type HomeView = "canvas" | "grid"
const VIEW_EVENT = "rs:view"

/** Home as the infinite canvas or a scrolling grid; shared by every hook user, like useGridSize. */
export function useHomeView(): [HomeView, (v: HomeView) => void] {
  return useStoredPref<HomeView>("rs.view", VIEW_EVENT, "canvas")
}

const LENS_EVENT = "rs:lens"
const LENS_PREF = {
  crossTab: true,
  decode: (raw: "on" | "off") => raw === "on",
  encode: (on: boolean): "on" | "off" => (on ? "on" : "off"),
}

/** The fisheye lens on the zoomed-out home canvas: on unless the user turned it off; shared by every hook user. */
export function useLensPref(): [boolean, (on: boolean) => void] {
  return useStoredPref("rs.lens", LENS_EVENT, "on", LENS_PREF)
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
  return placeInShortestColumns(aspects.map((aspect) => width / aspect), columns, gap)
}
