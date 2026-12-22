import { memo, useRef, useState, useSyncExternalStore, type AnchorHTMLAttributes, type CSSProperties, type FocusEvent, type PointerEvent, type Ref } from "react"
import { CheckIcon, ChevronRightIcon, TriangleAlertIcon } from "@/components/icons"
import { hasWarning, warningText } from "@/lib/page-warnings"
import { captureLabel } from "@/components/capture-controls"
import { SiteIcon } from "@/components/site-icon"
import { fileUrl } from "@/lib/api"
import { enterSite, siteHref } from "@/lib/scope"
import { useLanded } from "@/lib/landed"
import { cn } from "@/lib/utils"
import { isVideoKey, type RefSummary, type SectionItem } from "../../../shared/types"
import { CUT_FADE_FROM, isCutPage, type CanvasItem } from "@/components/canvas/types"
import { pageScreensSrc, subscribePageScreens } from "@/components/canvas/page-screens"
import { siteNameOf } from "../../../shared/labels"

/** The website an item belongs to. Uploaded images have none. */
export function siteOf(item: CanvasItem): string | null {
  switch (item.kind) {
    case "page":
      return item.page.referenceId
    case "section":
      return item.section.referenceId
    case "animation":
      return item.animation.referenceId
    case "website":
      return item.reference.id
    case "image":
      return null
  }
}

/**
 * A link into a website's scope on the canvas. A plain click enters the scope and remembers this place for Back; a
 * modified click opens the scope in a new tab or window like any link. `onSame` handles a click while already in it.
 */
export function SiteLink({
  id,
  open,
  onSame,
  ref,
  onClick,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { id: string; open?: string; onSame?: () => void; ref?: Ref<HTMLAnchorElement> }) {
  return (
    <a
      ref={ref}
      href={siteHref(id, open)}
      onClick={(e) => {
        onClick?.(e)
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        if (onSame && new URLSearchParams(location.search).get("site") === id && location.pathname === "/") onSame()
        else enterSite(id, open)
      }}
      {...props}
    />
  )
}

export type SiteChipTarget = { id: string; domain: string; name: string }

/** Where an item came from, for the hover chip. Uploaded images have none. */
function source(item: CanvasItem): { domain: string; icon: string | null; path?: string; site: string; name: string } | null {
  const site = siteOf(item)
  if (!site) return null
  const named = (ref: RefSummary, path?: string) => ({ domain: ref.domain, icon: ref.favicon, path: !path || path === "/" ? undefined : path.replace(/^\//, ""), site, name: ref.domain ? siteNameOf(ref) : "Website" })
  switch (item.kind) {
    case "page":
      return named(item.page.reference, item.page.path)
    case "section":
      return named(item.section.reference, item.section.path)
    case "animation":
      return named(item.animation.reference, item.animation.label ?? undefined)
    case "website":
      return named(item.reference)
    case "image":
      return null
  }
}

/** A tile's accessible name. */
export function tileLabel(item: CanvasItem) {
  switch (item.kind) {
    case "page":
      return item.page.title || `${item.page.reference.domain}${item.page.path}`
    case "section":
      return `${item.section.label} · ${item.section.reference.domain}`
    case "animation":
      return `${item.animation.kind === "scroll" ? "Scroll" : "Hover"} recording · ${item.animation.label || item.animation.reference.domain}`
    case "image":
      return item.image.title || "Image"
    case "website":
      return siteNameOf(item.reference)
  }
}

const img = "size-full object-cover"
// A function, not a component: hundreds of tiles each skip a fiber for it. `fit` is the whole object-fit and position.
const thumb = (src: string | null | undefined, fit = "object-cover") =>
  src ? <img src={fileUrl(src)} alt="" loading="lazy" decoding="async" draggable={false} className={`size-full ${fit} in-data-drawn:hidden`} /> : null

/** A recording's still; its video plays while the tile is hovered or focused. */
function AnimationMedia({ a, live }: { a: Extract<CanvasItem, { kind: "animation" }>["animation"]; live: boolean }) {
  // Hover recordings are small element crops: letterbox them instead of upscaling.
  const small = a.kind === "hover" && a.width < 480
  const fit = small ? "object-contain p-4" : "object-top"
  const stillFit = small ? fit : "object-cover object-top"
  const still = a.meta?.frames[0]?.key ?? (isVideoKey(a.gifKey) ? null : a.gifKey)
  return (
    <>
      {still ? (
        thumb(still, stillFit)
      ) : (
        <video src={fileUrl(a.gifKey)} muted playsInline preload="metadata" className={cn(img, fit, "in-data-drawn:hidden")} />
      )}
      {live && isVideoKey(a.gifKey) && <video src={fileUrl(a.gifKey)} autoPlay muted loop playsInline className={cn(img, fit, "absolute inset-0")} />}
    </>
  )
}

/**
 * The file a section tile draws: on the home gallery its thumbnail where one exists (it zooms too many tiles to decode full
 * crops), else the full crop, which is all a board, the inspector and the page viewer show.
 */
const sectionSrc = (s: SectionItem, home?: boolean) => (home && s.thumbKey) || s.key

/**
 * The image a home tile shows and how it fits, for the far view, which draws the same file on a canvas (see far-layer.ts):
 * "top" is object-cover object-top, "center" object-cover, "contain" a small hover recording letterboxed in its tile.
 */
export function homeImage(item: CanvasItem): { src: string; fit: "top" | "center" | "contain"; fade?: boolean } | null {
  const image = (key: string | null | undefined, fit: "top" | "center" | "contain") => {
    const src = key ? fileUrl(key) : undefined
    return src ? { src, fit } : null
  }
  switch (item.kind) {
    case "page": {
      const screens = pageScreensSrc(item.page)
      const shown = screens ? { src: screens, fit: "top" as const } : image(item.page.desktopThumbKey ?? item.page.mobileThumbKey, "top")
      return shown && isCutPage(item) ? { ...shown, fade: true } : shown
    }
    case "section":
      return image(sectionSrc(item.section, true), "top")
    case "animation": {
      const a = item.animation
      return image(a.meta?.frames[0]?.key ?? (isVideoKey(a.gifKey) ? null : a.gifKey), a.kind === "hover" && a.width < 480 ? "contain" : "top")
    }
    case "image":
      return image(item.image.thumbKey, "center")
    case "website":
      return image(item.reference.coverKey ?? item.reference.previewKeys[0], "top")
  }
}

function Media({ item, live, home }: { item: CanvasItem; live: boolean; home?: boolean }) {
  // On the home canvas a long page shows its first screens, cut from the full capture (see page-screens.ts).
  const screens = useSyncExternalStore(subscribePageScreens, () => (home && item.kind === "page" ? pageScreensSrc(item.page) : undefined))
  switch (item.kind) {
    case "page": {
      if (screens) return <img src={screens} alt="" decoding="async" draggable={false} className="size-full object-cover object-top in-data-drawn:hidden" />
      return thumb(item.page.desktopThumbKey ?? item.page.mobileThumbKey, "object-cover object-top")
    }
    case "section":
      return thumb(sectionSrc(item.section, home), "object-cover object-top")
    case "animation":
      return <AnimationMedia a={item.animation} live={live} />
    case "image":
      return thumb(item.image.thumbKey)
    case "website": {
      const r = item.reference
      const cover = r.coverKey ?? r.previewKeys[0]
      const status = r.status === "ready" ? null : (captureLabel(r, true) ?? (r.status === "failed" ? "Capture failed" : r.status === "queued" ? "Queued" : "Capturing"))
      return (
        <>
          {cover ? (
            thumb(cover, "object-cover object-top")
          ) : (
            <span className="grid size-full place-items-center bg-ink-2">
              <SiteIcon domain={r.domain} icon={r.favicon} className="size-6 rounded-md" />
            </span>
          )}
          {status && <span className="absolute top-2 left-2 rounded-full bg-control px-2 py-0.5 text-2xs text-ink-11 shadow-button">{status}</span>}
        </>
      )
    }
  }
}

/** One saved item as a canvas tile. It fills its parent; the caller positions and sizes it. Click opens it (onOpen). */
export const CanvasTile = memo(function CanvasTile({
  item,
  onOpen,
  dimmed,
  tabIndex,
  faceStyle,
  scoped,
  checked,
}: {
  item: CanvasItem
  onOpen: (item: CanvasItem) => void
  /** Inside this item's site: the hover chip names the page instead of linking to the site. */
  scoped?: boolean
  /** Selecting for a prompt: whether this tile is picked. Undefined when not selectable. */
  checked?: boolean
  /** Doesn't match the board's filter: faded, still usable. */
  dimmed?: boolean
  /** -1 when a wrapper takes focus instead (the board canvas's selectable items). */
  tabIndex?: number
  /** Inline style for the tile face (the board's per-item look: radius, clip, blur, flip). */
  faceStyle?: CSSProperties
}) {
  const [live, setLive] = useState(false)
  const src = source(item)
  const name = tileLabel(item)
  // A page the capture agent flagged (blank, cut off) says so on its tile.
  const warning = item.kind === "page" && hasWarning(item.page) ? warningText(item.page) : ""
  const fresh = useLanded(`${item.kind}:${item.id}`) && checked === undefined
  // ink-3, not surface-top: a quiet placeholder until the image loads, and letterboxing that stays dark in dark mode.
  const face = "relative block size-full cursor-pointer overflow-hidden rounded-md bg-ink-3 shadow-card transition-[scale,opacity,box-shadow] duration-150 ease-out active:scale-[0.99] motion-reduce:active:scale-100"
  const inner = (
    <>
      <Media item={item} live={live} />
      <span className="pointer-events-none absolute inset-0 bg-black/0 transition-colors duration-150 ease-out group-hover:bg-black/[0.03]" />
    </>
  )
  return (
    <div
      className={cn("group relative size-full select-none", dimmed && "opacity-35")}
      onPointerEnter={(e) => e.pointerType === "mouse" && setLive(true)}
      onPointerLeave={() => setLive(false)}
      onFocus={() => setLive(true)}
      onBlur={() => setLive(false)}
    >
      <button type="button" aria-label={name} aria-description={[fresh && "Just saved", warning].filter(Boolean).join(". ") || undefined} aria-pressed={checked} tabIndex={tabIndex} onClick={() => onOpen(item)} className={cn(face, "text-left", checked && "ring-2 ring-ink-12 ring-offset-2 ring-offset-background")} style={faceStyle}>
        {inner}
        {checked !== undefined && <SelectBadge on={checked} />}
        {fresh && <NewBadge />}
        {warning && <WarningBadge text={warning} />}
      </button>
      {/* Mounted only while hovered or focused, so hundreds of tiles don't each carry a hidden chip and favicon. */}
      {src && live && checked === undefined && (
        <div className="pointer-events-none absolute inset-x-2 bottom-2 flex motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200">
          <SourceChip src={src} scoped={scoped} />
        </div>
      )}
    </div>
  )
})

/**
 * The chip on the hovered or focused tile: where an item came from, a link to that site in Snip. Shared by every kind of
 * tile. Out of the Tab order, so Tab walks tile to tile; from the keyboard the inspector's site link goes to the same place.
 */
function SourceChip({
  src,
  scoped,
  ref,
  onLeave,
  onSiteMenu,
}: {
  src: NonNullable<ReturnType<typeof source>>
  scoped?: boolean
  ref?: Ref<HTMLAnchorElement>
  onLeave?: (e: PointerEvent | FocusEvent) => void
  onSiteMenu?: (site: SiteChipTarget, point: { x: number; y: number }) => void
}) {
  // Inside the site already: the chip just names the page.
  if (scoped)
    return (
      <span className="tactile flex h-7 max-w-full items-center rounded-full px-2.5 text-2xs font-medium">
        <span className="truncate">/{src.path ?? ""}</span>
      </span>
    )
  return (
    <SiteLink
      ref={ref}
      id={src.site}
      tabIndex={-1}
      draggable={false}
      data-no-pan=""
      aria-label={`Show everything from ${src.domain}`}
      title={`Show everything from ${src.domain}`}
      onPointerLeave={onLeave}
      onBlur={onLeave}
      onContextMenu={
        onSiteMenu
          ? (event) => {
              event.preventDefault()
              event.stopPropagation()
              const rect = event.currentTarget.getBoundingClientRect()
              const point =
                event.clientX === 0 && event.clientY === 0
                  ? { x: rect.left + rect.width / 2, y: rect.bottom }
                  : { x: event.clientX, y: event.clientY }
              onSiteMenu({ id: src.site, domain: src.domain, name: src.name }, point)
            }
          : undefined
      }
      className="tactile press pointer-events-auto flex h-7 max-w-full items-center gap-1.5 rounded-full pr-2 pl-1.5 text-2xs font-medium"
    >
      <SiteIcon domain={src.domain} icon={src.icon} />
      <span className="truncate">
        {src.domain}
        {src.path && <span className="text-ink-10"> / {src.path}</span>}
      </span>
      <ChevronRightIcon className="size-3 shrink-0 text-ink-10" />
    </SiteLink>
  )
}

/** The badge on a page the capture agent flagged (blank, cut off). */
const WarningBadge = ({ text }: { text: string }) => (
  <span title={text} className="absolute top-2 right-2 z-10 grid size-6 place-items-center rounded-full bg-control/90 text-ink-11 shadow-button in-data-far:hidden">
    <TriangleAlertIcon className="size-3.5" />
  </span>
)

/** A save a capture just landed, until it is opened: the same check chip it carried in the landing row. */
const NewBadge = () => (
  <span aria-hidden data-new-save className="tactile pointer-events-none absolute top-2 left-2 z-10 flex h-6 items-center gap-1 rounded-full pr-2 pl-1.5 text-2xs in-data-far:hidden">
    <CheckIcon className="size-3 shrink-0" />
    New
  </span>
)

const SelectBadge = ({ on }: { on: boolean }) => (
  <span
    aria-hidden
    className={cn(
      "absolute top-2 left-2 z-10 grid size-6 place-items-center rounded-full shadow-button",
      on ? "bg-primary text-primary-foreground shadow-primary" : "bg-control/90 ring-1 ring-ink-6",
    )}
  >
    {on && <CheckIcon className="size-3.5" strokeWidth={3} />}
  </span>
)

// The home tile's face. `in-data-far` (set on the world layer while zoomed far out) drops shadows, hover wash and
// transitions nobody sees. Only `scale` transitions: a box-shadow transition on hundreds of tiles stalls the zoom back in.
const CUT_FADE = `linear-gradient(to bottom, #000 ${CUT_FADE_FROM * 100}%, transparent)`

const HOME_FACE =
  "absolute cursor-pointer overflow-hidden rounded-md bg-ink-3 text-left shadow-card select-none transition-[scale] duration-150 ease-out active:scale-[0.99] motion-reduce:active:scale-100 " +
  "after:pointer-events-none after:absolute after:inset-0 after:bg-black/0 after:transition-colors after:duration-150 after:ease-out hover:after:bg-black/[0.03] " +
  "in-data-far:shadow-[0_0_0_1px_var(--ink-5)] in-data-far:transition-none in-data-far:after:hidden in-data-far:rounded-none in-data-far:overflow-visible " +
  // Below reading size the far view draws the tiles (see far-layer.ts): the button stays, invisible, for focus and screen
  // readers. Just past it the drawing stays under the tiles while their images load, so they need no placeholder.
  "in-data-drawn:pointer-events-none in-data-drawn:opacity-0! in-data-drawn:bg-transparent in-data-drawn:shadow-none in-data-band:bg-transparent"

/**
 * A tile of the home field: it positions itself and holds just its image, two DOM elements, so a zoomed-out field of a
 * thousand tiles stays light.
 */
export const HomeTile = memo(function HomeTile({
  item,
  x,
  y,
  w,
  h,
  onOpen,
  scoped,
  checked,
  dim,
  selected,
  moving,
  galleryKey,
  onGallerySelect,
  onSiteMenu,
}: {
  item: CanvasItem
  /** Inside this item's site: the hover chip names the page instead of linking to the site. */
  scoped?: boolean
  /** Selecting for a prompt: whether this tile is picked. Undefined when not selectable. */
  checked?: boolean
  /** Selecting, and this kind can't go in a prompt. */
  dim?: boolean
  /** Position and size in world px. */
  x: number
  y: number
  w: number
  h: number
  /** Click opens it. */
  onOpen: (item: CanvasItem) => void
  selected?: boolean
  moving?: boolean
  galleryKey?: string
  onGallerySelect?: (key: string, toggle: boolean) => void
  onSiteMenu?: (site: SiteChipTarget, point: { x: number; y: number }) => void
}) {
  const [live, setLive] = useState(false)
  const face = useRef<HTMLButtonElement>(null)
  const chip = useRef<HTMLAnchorElement>(null)
  const name = tileLabel(item)
  const warning = item.kind === "page" && hasWarning(item.page) ? warningText(item.page) : ""
  const fresh = useLanded(`${item.kind}:${item.id}`) && checked === undefined && !dim
  // Pointer or focus moving between the tile and its chip (a sibling element) keeps the chip.
  const leave = (e: PointerEvent | FocusEvent) => {
    const to = e.relatedTarget
    if (!(to instanceof Node) || !(face.current?.contains(to) || chip.current?.contains(to))) setLive(false)
  }
  const shared = {
    "aria-label": name,
    "aria-description": [fresh && "Just saved", warning].filter(Boolean).join(". ") || undefined,
    style: { left: x, top: y, width: w, height: h, cursor: galleryKey ? "inherit" : undefined, maskImage: isCutPage(item) ? CUT_FADE : undefined },
    className: cn(
      HOME_FACE,
      galleryKey && "group active:scale-100",
      moving && "z-30 [translate:var(--drag-at)] shadow-dialog",
      checked && "ring-2 ring-ink-12 ring-offset-2 ring-offset-background",
      dim && "opacity-35",
    ),
    onPointerEnter: (e: PointerEvent) => e.pointerType === "mouse" && setLive(true),
    onPointerLeave: leave,
    onFocus: () => setLive(true),
    onBlur: leave,
  }
  // Called, not rendered as <Media />: one fewer element and fiber for each of hundreds of tiles.
  const media = Media({ item, live, home: true })
  const tile = (
    <button
      ref={face}
      type="button"
      data-gallery-tile={galleryKey}
      data-no-pan={galleryKey ? undefined : ""}
      data-moving={moving || undefined}
      onClick={(event) => {
        if (!galleryKey || !event.detail) onOpen(item)
      }}
      onKeyDown={(event) => {
        if (!galleryKey || event.defaultPrevented) return
        if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault()
          if (!event.repeat) onOpen(item)
        } else if (event.key === " " && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault()
          if (!event.repeat) onGallerySelect?.(galleryKey, true)
        }
      }}
      aria-pressed={galleryKey ? selected : checked}
      {...shared}
    >
      {media}
      {galleryKey && selected && (
        <span
          aria-hidden
          data-gallery-selection
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
          style={{ boxShadow: "inset 0 0 0 calc(0.2px / var(--gallery-zoom, 1)) white" }}
        />
      )}
      {checked !== undefined && <SelectBadge on={checked} />}
      {fresh && <NewBadge />}
      {warning && <WarningBadge text={warning} />}
      {galleryKey && live && (
        <span aria-hidden className="pointer-events-none absolute inset-x-2 top-2 hidden w-fit max-w-[calc(100%-1rem)] truncate rounded-full bg-control px-2 py-0.5 text-2xs text-foreground underline decoration-double underline-offset-2 group-focus-visible:block">{name}</span>
      )}
    </button>
  )
  const src = live && checked === undefined && !dim && !moving ? source(item) : null
  if (!src) return tile
  return (
    <>
      {tile}
      <div className="pointer-events-none absolute in-data-far:hidden in-data-drawn:hidden" style={{ left: x, top: y, width: w, height: h }}>
        <div className="absolute inset-x-2 bottom-2 flex motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200">
          <SourceChip src={src} scoped={scoped} ref={chip} onLeave={leave} onSiteMenu={onSiteMenu} />
        </div>
      </div>
    </>
  )
})
