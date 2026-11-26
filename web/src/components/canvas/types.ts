import type { AnimationWithRef, PageWithRef, Reference, SavedImage, SectionItem } from "@/lib/api"

/** What the canvas filter dock can show. "all" is pages, sections and images (websites repeat pages; animations have their own filter). */
export type CanvasFilter = "all" | "websites" | "pages" | "sections" | "animations" | "images"
/** What the dock shows inside one website's scope. "all" is its pages and sections. */
export type SiteFilter = "all" | "pages" | "sections" | "animations" | "tokens"

/** One piece of saved material as the canvas, the inspector and boards pass it around. */
export type CanvasItem =
  | { kind: "page"; id: string; page: PageWithRef }
  | { kind: "section"; id: string; section: SectionItem }
  | { kind: "animation"; id: string; animation: AnimationWithRef }
  | { kind: "image"; id: string; image: SavedImage }
  | { kind: "website"; id: string; reference: Reference }

/** Which filter an item belongs to, for dimming on boards and counting. */
export const filterOf: Record<CanvasItem["kind"], Exclude<CanvasFilter, "all">> = {
  page: "pages",
  section: "sections",
  animation: "animations",
  image: "images",
  website: "websites",
}

/** A screen of a page: 16:10 at the capture's width. */
const SCREEN = 16 / 10
/** The most of a page the home canvas shows, in screens. A page longer than this is cut there and fades out. */
export const PAGE_SCREENS = 2

/** How many screens tall a page's desktop capture is (1 when its size is unknown). */
export const pageScreens = (page: PageWithRef) => (page.desktopWidth && page.desktopHeight ? (page.desktopHeight * SCREEN) / page.desktopWidth : 1)

/** A page the home canvas cuts at PAGE_SCREENS: its tile fades out into the canvas from this far down (the DOM tile and the far view alike). */
export const isCutPage = (item: CanvasItem) => item.kind === "page" && pageScreens(item.page) > PAGE_SCREENS
export const CUT_FADE_FROM = 0.78

/**
 * Natural aspect (width / height) of an item's thumbnail, so layouts can size tiles before images load. A page shows its
 * first screen; on the home canvas (tall) it shows up to PAGE_SCREENS of itself at its own aspect.
 */
export function itemAspect(item: CanvasItem, tall = false): number {
  switch (item.kind) {
    case "page":
      return tall ? SCREEN / Math.min(PAGE_SCREENS, Math.max(1, pageScreens(item.page))) : SCREEN
    case "section":
      return item.section.width && item.section.height ? Math.max(0.4, Math.min(4, item.section.width / item.section.height)) : SCREEN
    case "animation":
      return item.animation.width && item.animation.height ? Math.max(0.4, Math.min(4, item.animation.width / item.animation.height)) : SCREEN
    case "image":
      return item.image.width && item.image.height ? Math.max(0.4, Math.min(4, item.image.width / item.image.height)) : 1
    case "website":
      return SCREEN
  }
}

/** Fired on window after anything adds or removes material (captures, uploads, deletes), so open canvases refetch. */
export const RELOAD_EVENT = "rs:reload"
export const reloadCanvas = () => window.dispatchEvent(new Event(RELOAD_EVENT))
