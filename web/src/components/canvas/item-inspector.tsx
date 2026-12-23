import { useCallback, useEffect, useLayoutEffect, useId, useReducer, useRef, useState } from "react"
import { Link, useLocation } from "wouter"
import { useReducedMotion } from "motion/react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { toast } from "sonner"
import {
  ArrowLeft,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  FolderPlusIcon,
  ImageIcon,
  Link2,
  MaximizeIcon,
  MinimizeIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  SparklesIcon,
  Trash2Icon,
  XIcon,
} from "@/components/icons"
import { CollectionPicker } from "@/components/collection-picker"
import { notify } from "@/components/notify"
import { RecaptureDialog, trackRecapture } from "@/components/capture-retry"
import { trackCapture, untrackCapture } from "@/lib/capture-session"
import { CssPanel, HtmlPanel, ResizeHandle, useSidebarWidth } from "@/components/page-files"
import { DeviceSwitch, LiveClips, LiveSwitch, LiveTag, SchemeSwitch, usePageLook, type Device, type LiveReason, type PageLook } from "@/components/page-look"
import { SelectCheck } from "@/components/prompt-selection"
import { hasWarning, warningText } from "@/lib/page-warnings"
import { RecordingTile } from "@/components/recording-tile"
import { SiteIcon } from "@/components/site-icon"
import { TokensPanel } from "@/components/tokens-panel"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogOverlay, DialogPortal, DialogTitle, wrapTab } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { SiteLink, siteOf } from "@/components/canvas/tiles"
import { DeleteSiteDialog } from "@/components/canvas/delete-site-dialog"
import { AssetsPanel, forgetSavedImage } from "@/components/canvas/assets-panel"
import { RELOAD_EVENT, reloadCanvas, type CanvasItem } from "@/components/canvas/types"
import { NoteConflict, useNoteEditor } from "@/components/canvas/note-conflict"
import { api, fileUrl, NotFoundError, type Animation, type Page, type Reference, type SavedImage, type SectionItem } from "@/lib/api"
import { useCollections } from "@/lib/collections"
import { invalidateReferenceDetail, loadReferenceDetail, setReferenceDetail, type ReferenceDetail } from "@/lib/reference-detail"
import type { Entry } from "@/lib/scope"
import { cn } from "@/lib/utils"
import type { PageView, Scheme } from "../../../shared/selection"
import { isVideoKey, type ImageSource } from "../../../shared/types"
import { siteNameOf } from "../../../shared/labels"

type Detail = ReferenceDetail
export type PagePrompt = { views: Record<string, PageView>; onView: (pageId: string, view: PageView | null) => void }
type Tab = "sections" | "assets" | "palette" | "tokens" | "motion" | "html" | "css"

// Board membership changed here this session ("page:<id>", "reference:<id>", "image:<id>"), newer than the canvas's copy.
// A reload brings fresh copies, so this cache goes alongside the shared reference detail cache.
const memberships = new Map<string, string[]>()
window.addEventListener(RELOAD_EVENT, () => {
  memberships.clear()
})
/** The board took an item off itself or put it back ("page:<id>", "reference:<id>", "image:<id>"): a membership this session recorded follows. */
export function boardMembershipChanged(key: string, boardId: string, on: boolean) {
  const ids = memberships.get(key)
  if (ids) memberships.set(key, on ? [...new Set([...ids, boardId])] : ids.filter((x) => x !== boardId))
}

function useDetail(id: string | null) {
  const [state, setState] = useState<{ id: string; data?: Detail; error?: string; gone?: boolean }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!id) return
    let live = true
    setState({ id })
    loadReferenceDetail(id).then(
      (data) => live && setState({ id, data }),
      (e: Error) => live && setState({ id, error: e.message, gone: e instanceof NotFoundError }),
    )
    return () => {
      live = false
    }
  }, [id, attempt])
  // A library reload (a capture landing, another writer) reads the open item again, keeping what it shows meanwhile.
  useEffect(() => {
    if (!id) return
    let live = true
    const reread = () => void loadReferenceDetail(id).then((data) => live && setState((s) => (s?.id === id ? { id, data } : s)), () => {})
    window.addEventListener(RELOAD_EVENT, reread)
    return () => {
      live = false
      window.removeEventListener(RELOAD_EVENT, reread)
    }
  }, [id])
  const current = state?.id === id ? state : undefined
  const latest = useRef(current?.data)
  latest.current = current?.data
  /** Change the cached copy too, so it survives stepping away and back (works after unmount). */
  const update = (fn: (d: Detail) => Detail) => {
    if (!id || !latest.current) return
    const data = fn(latest.current)
    latest.current = data
    setReferenceDetail(id, data)
    setState({ id, data })
  }
  const retry = () => {
    if (id) invalidateReferenceDetail(id)
    setAttempt((n) => n + 1)
  }
  return { detail: current?.data, error: current?.error, gone: !!current?.gone, retry, update }
}

const savedOn = (iso: string) => {
  const d = new Date(iso)
  const year = d.getFullYear() !== new Date().getFullYear()
  return `saved ${d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(year && { year: "numeric" }) })}`
}
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
const motionLabel = (a: Animation) => a.label || (a.kind === "hover" ? "Hover effect" : "Scroll recording")
const isTyping = (el: HTMLElement) => el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|VIDEO)$/.test(el.tagName)

/**
 * Focus view for one item: preview on the left, details and actions on the right. It opens as a popup and grows to full
 * screen in place: every control keeps its spot, and full screen adds room, a resizable panel and the HTML and CSS tabs.
 */
export function ItemInspector({
  item,
  onClose,
  onPrev,
  onNext,
  position,
  prompt,
  board,
  readOnly,
}: {
  item: CanvasItem
  onClose: () => void
  /** Step through the canvas's current list. Omitted at the ends. */
  onPrev?: () => void
  onNext?: () => void
  /** 0-based index in the current list and its length, for "38 of 142". */
  position?: { index: number; total: number }
  /** The prompt being picked inside a site: the full page view can add its page to it. */
  prompt?: PagePrompt
  /** The board this was opened on. Taking it off that board is the board's removal: it closes this, and says so with Undo. */
  board?: { id: string; remove: () => void }
  /** A library nothing can change (the homepage's sample): every control that would change it is left out. */
  readOnly?: boolean
}) {
  // Opens on the next frame so the enter transition runs; onClose waits for the exit transition. Closing one item
  // opened from another goes back to that one, which opens again.
  const [open, setOpen] = useState(false)
  const skipClose = useRef(false)
  useEffect(() => {
    skipClose.current = false
    setOpen(true)
  }, [item.kind, item.id])
  // Keep the same tab when stepping through items or expanding.
  const [tab, setTab] = useState<Tab>("sections")
  const [full, setFull] = useState(false)
  const fullButton = useRef<HTMLButtonElement>(null)

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    wrapTab(e)
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const t = e.target as HTMLElement
    // Menus and popovers portal out of the popup; tabs and fields use the arrows themselves.
    if (!e.currentTarget.contains(t) || isTyping(t) || t.closest('[role="tablist"], [role="radiogroup"], [role="separator"]') || e.defaultPrevented) return
    const step = e.key === "ArrowLeft" ? onPrev : onNext
    if (!step) return
    e.preventDefault()
    step()
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal={full}
      onOpenChange={(o, details) => {
        if (o) return
        // Escape steps back out of full screen first, the way it leaves a full-screen window.
        if (full && details.reason === "escape-key") {
          details.cancel()
          setFull(false)
          fullButton.current?.focus()
        } else setOpen(false)
      }}
      onOpenChangeComplete={(o) => !o && !skipClose.current && onClose()}
    >
      <DialogPortal>
        <DialogOverlay />
        {/* Both sizes start below the window controls of the Mac app (--chrome-top, 0 in a browser). */}
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          data-full={full || undefined}
          onKeyDown={onKeyDown}
          className={cn(
            "fixed inset-0 z-50 flex flex-col overflow-y-auto bg-card text-popover-foreground outline-none lg:flex-row lg:overflow-hidden",
            full
              ? "top-(--chrome-top)"
              : "top-(--chrome-top) m-auto sm:inset-4 sm:top-[max(1rem,var(--chrome-top))] sm:rounded-3xl sm:shadow-modal lg:inset-6 lg:top-[max(1.5rem,var(--chrome-top))] lg:h-[min(796px,calc(100svh-1.5rem-max(1.5rem,var(--chrome-top))))] lg:w-[min(1248px,calc(100vw-3rem))]",
          )}
        >
          <Body
            key={`${item.kind}:${item.id}`}
            item={item}
            close={() => setOpen(false)}
            skipCloseOnLeave={() => {
              skipClose.current = true
              setOpen(false)
            }}
            onPrev={onPrev}
            onNext={onNext}
            position={position}
            tab={tab}
            onTab={setTab}
            prompt={prompt}
            board={board}
            full={full}
            onFull={setFull}
            fullButton={fullButton}
            readOnly={readOnly}
          />
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  )
}

function Body({
  item,
  close,
  skipCloseOnLeave,
  onPrev,
  onNext,
  position,
  tab: tabPref,
  onTab,
  prompt,
  board,
  full,
  onFull,
  fullButton,
  readOnly,
}: {
  item: CanvasItem
  close: () => void
  skipCloseOnLeave: () => void
  onPrev?: () => void
  onNext?: () => void
  position?: { index: number; total: number }
  tab: Tab
  onTab: (t: Tab) => void
  prompt?: PagePrompt
  board?: { id: string; remove: () => void }
  full: boolean
  onFull: (full: boolean) => void
  fullButton: React.Ref<HTMLButtonElement>
  readOnly?: boolean
}) {
  const [location, navigate] = useLocation()
  const { collections, refresh } = useCollections()
  const refId =
    item.kind === "image" ? null
    : item.kind === "website" ? item.reference.id
    : item.kind === "page" ? item.page.referenceId
    : item.kind === "section" ? item.section.referenceId
    : item.animation.referenceId
  const { detail, error, retry, update } = useDetail(refId)

  const pageId = item.kind === "page" ? item.page.id : item.kind === "section" ? item.section.pageId : item.kind === "animation" ? item.animation.pageId : null
  const page: Page | undefined = (pageId ? detail?.pages.find((p) => p.id === pageId) : undefined) ?? (item.kind === "page" ? item.page : undefined)
  const showsPage = item.kind === "page" || item.kind === "section"
  const animations = detail?.animations.filter((a) => (pageId ? a.pageId === pageId : true))
  // Pages captured before per-page tokens fall back to the site's.
  const tokens = page?.tokens ?? (detail?.reference ?? (item.kind === "website" ? item.reference : null))?.tokens ?? null
  // A section or recording learns its page from the fetch; until then the tabs would jump.
  const waitingForPage = !page && !!pageId && !detail

  // ---- Preview state shared by the screenshot and the Sections tab ----
  const hasDesktop = !!(page?.desktopKey ?? page?.desktopThumbKey)
  const hasMobile = !!(page?.mobileKey ?? page?.mobileThumbKey)
  const promptView = showsPage && pageId ? prompt?.views[pageId] : undefined
  const [deviceOverride, setDevice] = useState<Device>()
  const device = deviceOverride ?? promptView?.viewport ?? (hasDesktop || !hasMobile ? "desktop" : "mobile")
  const look = usePageLook(showsPage ? page : undefined, device === "desktop", promptView?.scheme)
  const setPromptView = prompt && showsPage && page ? (view: PageView | null) => prompt.onView(page.id, view) : undefined
  const viewNow = (viewport = device, scheme = look.selectedScheme, sections = promptView?.sections): PageView => ({
    viewport, ...(viewport === "desktop" && scheme ? { scheme } : {}), ...(sections?.length ? { sections } : {}),
  })
  const changeDevice = (next: Device) => {
    setDevice(next)
    if (promptView && next !== device) setPromptView?.(viewNow(next))
  }
  const initial = item.kind === "section" ? item.section.index : null
  const [active, setActive] = useState<number | null>(initial)
  const [hover, setHover] = useState<number | null>(null)
  const [scrollTo, setScrollTo] = useState<{ i: number; smooth: boolean } | null>(initial === null ? null : { i: initial, smooth: false })
  const pickSection = (i: number) => {
    setActive(i)
    changeDevice("desktop")
    setScrollTo({ i, smooth: true })
  }
  const keepScheme = (scheme: Scheme | undefined, viewport = device) => {
    if (promptView) setPromptView?.(viewNow(viewport, scheme))
  }
  // A scroll recording plays in the page preview where the middle of its first moving region has a live clip: the
  // section it falls in, else a neighbour's clip that covers it. Pinned regions are boxed on screen, not on the page.
  const canPlay = showsPage && hasDesktop && !!page?.sections.some((s) => s.live)
  const playsAt = (a: Animation) => {
    const e = a.meta?.keyFrames?.events?.[0]
    if (!canPlay || !page || a.kind !== "scroll" || a.viewport !== "desktop" || !e) return -1
    const y = (e.kind === "pinned" ? e.box[1] + e.scrollY[0] : e.box[1]) + e.box[3] / 2
    const own = page.sections.findIndex((s) => !!s.live && y >= s.y && y < s.y + s.height)
    return own >= 0 ? own : page.sections.findIndex((s) => !!s.live && y >= (s.live.y ?? s.y) && y < (s.live.y ?? s.y) + s.live.height)
  }
  const playInPage = (i: number) => {
    const scheme = look.play()
    setActive(i)
    setDevice("desktop")
    setScrollTo({ i, smooth: true })
    if (scheme || device !== "desktop") keepScheme(scheme, "desktop")
  }

  // ---- What this item is ----
  const info =
    item.kind === "page" ? { domain: item.page.reference.domain, icon: item.page.reference.favicon, title: item.page.title || item.page.path, path: item.page.path, url: item.page.url, at: item.page.createdAt }
    : item.kind === "section" ? { domain: item.section.reference.domain, icon: item.section.reference.favicon, title: item.section.label, path: item.section.path, url: item.section.url, at: item.section.createdAt }
    : item.kind === "animation" ? { domain: item.animation.reference.domain, icon: item.animation.reference.favicon, title: motionLabel(item.animation), path: page?.path, url: page?.url ?? detail?.reference.url, at: item.animation.createdAt }
    : item.kind === "website" ? { domain: item.reference.domain, icon: item.reference.favicon, title: siteNameOf(item.reference), path: undefined, url: item.reference.url, at: item.reference.createdAt }
    : { domain: undefined, icon: null, title: item.image.title || "Untitled image", path: undefined, url: fileUrl(item.image.key), at: item.image.createdAt }
  const meta =
    item.kind === "image" ? `${item.image.width} × ${item.image.height} · ${savedOn(info.at)}`
    : item.kind === "website" ? `Website · ${savedOn(info.at)}`
    : `${info.domain}${info.path && info.path !== "/" ? info.path : ""} · ${savedOn(info.at)}`
  const site = siteOf(item)
  const pageCount = item.kind === "website" ? item.reference.pageCount : detail?.reference.pageCount

  // ---- Boards: pages (sections and recordings save their page), websites and images ----
  const target =
    item.kind === "image" ? { kind: "image" as const, id: item.image.id, ids: item.image.collectionIds }
    : item.kind === "website" ? { kind: "reference" as const, id: item.reference.id, ids: (detail?.reference ?? item.reference).collectionIds }
    : page ? { kind: "page" as const, id: page.id, ids: page.collectionIds }
    : detail && !pageId ? { kind: "reference" as const, id: detail.reference.id, ids: detail.reference.collectionIds }
    : null
  const selected = target ? (memberships.get(`${target.kind}:${target.id}`) ?? target.ids) : []
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const toggling = useRef(false)
  const toggleBoard = async (cid: string, on: boolean) => {
    if (!target || toggling.current) return
    if (!on && cid === board?.id) return board.remove()
    toggling.current = true
    const key = `${target.kind}:${target.id}`
    const before = selected
    memberships.set(key, on ? [...new Set([...before, cid])] : before.filter((x) => x !== cid))
    rerender()
    try {
      if (target.kind === "page") await api.setPageMembership(cid, [target.id], on)
      else if (target.kind === "image") await api.setImageMembership(cid, [target.id], on)
      else await api.setMembership(target.id, cid, on)
      void refresh().catch(() => {})
      // The board being viewed gains or loses this item.
      if (location === `/b/${cid}`) reloadCanvas()
    } catch (e) {
      memberships.set(key, before)
      rerender()
      toast.error((e as Error).message)
    } finally {
      toggling.current = false
    }
  }
  const boards = collections.filter((c) => selected.includes(c.id))
  // Opens another item of this site in place, the way opening a tile does: closing it goes back here.
  const openHere = (key: string) => {
    const next = new URLSearchParams(window.location.search)
    next.set("open", key)
    navigate(`${window.location.pathname}?${next}`, { state: { opened: true } satisfies Entry })
  }
  // Sections and recordings aren't board members: their button saves their page, and says so.
  const pageBoards = target?.kind === "page" && item.kind !== "page"

  const copyLink = () => {
    const link = item.kind === "image" ? window.location.href : info.url
    if (!link) return
    navigator.clipboard?.writeText(link).then(
      () => notify("Copied link"),
      () => toast.error("Copy failed"),
    )
  }
  const [deleting, setDeleting] = useState(false)
  const [deletingPage, setDeletingPage] = useState(false)
  const [deletingPageBusy, setDeletingPageBusy] = useState(false)
  const [deletingSite, setDeletingSite] = useState(false)
  const deleteImage = async () => {
    if (item.kind !== "image") return
    try {
      await api.deleteImage(item.image.id)
      forgetSavedImage(item.image.id)
      reloadCanvas()
      void refresh().catch(() => {})
      notify("Deleted image")
      close()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const deletePageId = !readOnly && (item.kind === "page" || item.kind === "section" || item.kind === "animation") ? pageId : null
  const deleteSiteId = !readOnly && refId ? refId : null
  const siteDomain = detail?.reference.domain ?? (item.kind === "website" ? item.reference.domain : info.domain ?? "this website")
  const pageLabel = page?.path || (item.kind === "section" ? item.section.path : undefined) || "this page"
  const inSiteScope = !!refId && new URLSearchParams(window.location.search).get("site") === refId
  const leaveDeletedSite = () => {
    skipCloseOnLeave()
    navigate("/", { replace: true })
  }
  const deletePage = async () => {
    if (!deletePageId) return
    setDeletingPageBusy(true)
    try {
      const result = await api.deletePage(deletePageId)
      setDeletingPage(false)
      invalidateReferenceDetail()
      void refresh().catch(() => {})
      reloadCanvas()
      if (result.deletedReference) {
        if (refId) untrackCapture(refId)
        notify(`Deleted ${siteDomain}`)
        if (inSiteScope) leaveDeletedSite()
        else close()
      } else {
        notify(`Deleted ${pageLabel}`)
        close()
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setDeletingPageBusy(false)
    }
  }

  const [recapturing, setRecapturing] = useState(false)
  const recapturePending = useRef(false)
  const reference = detail?.reference
  const canRecapture = !readOnly && (reference?.status === "ready" || reference?.status === "failed")
  const recapture = async (onlyPage = false) => {
    if (!reference || recapturePending.current) return
    recapturePending.current = true
    try {
      if (onlyPage && page) {
        const options = reference.options || page.signedIn ? { ...reference.options, signedIn: !!page.signedIn } : null
        const saved = await api.addReference({ url: page.url, mode: "single", allowDuplicate: true, options })
        trackCapture(saved.reference.id)
      } else {
        await api.recapture(reference.id)
        trackRecapture(reference.id)
        trackCapture(reference.id)
      }
      notify("Re-capture queued")
      reloadCanvas()
      void refresh().catch(() => {})
      close()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      recapturePending.current = false
    }
  }
  const liveReason: LiveReason | null =
    !showsPage || look.live ? null
    : device === "mobile" ? { title: "Live plays in Desktop view", text: "Switch to Desktop to see whether this page has live clips." }
    : {
        title: "No live site available",
        text: canRecapture ? "Re-capture the site to record sections that move." : "This page was saved without live clips.",
        action: canRecapture ? (
          <Button variant="outline" size="sm" className="mt-1 self-start" onClick={() => setRecapturing(true)}>
            <RefreshCwIcon /> Re-capture site
          </Button>
        ) : undefined,
      }

  const pickForPrompt = setPromptView
    ? (i: number) => {
        const current = promptView?.sections ?? []
        const next = current.includes(i) ? current.filter((x) => x !== i) : [...current, i].sort((a, b) => a - b)
        setPromptView(viewNow("desktop", look.selectedScheme, next))
        setDevice("desktop")
      }
    : undefined

  const [panelWidth, setPanelWidth, commitPanelWidth] = useSidebarWidth()
  // Messages show over the inspector at the bottom right, so they stand beside its details rather than on the note.
  const details = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = details.current!
    const popup = el.closest<HTMLElement>('[data-slot="dialog-content"]')!
    const measure = () => {
      const beside = matchMedia("(min-width: 1024px)").matches
      document.body.style.setProperty("--details-room", beside ? `${el.offsetWidth + (innerWidth - popup.offsetWidth) / 2}px` : "0px")
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    ro.observe(popup)
    window.addEventListener("resize", measure)
    return () => {
      ro.disconnect()
      window.removeEventListener("resize", measure)
      document.body.style.removeProperty("--details-room")
    }
  }, [])
  const canFull = showsPage && !!(page?.desktopKey || page?.mobileKey)

  // ---- Tabs: only the ones with something in them; Motion shows its own empty state ----
  const tabs: { value: Tab; label: string }[] = []
  if (showsPage && page?.sections.length) tabs.push({ value: "sections", label: "Sections" })
  // A website keeps opening on its Tokens or Motion: its Assets tab comes last, so opening one doesn't list every asset it has.
  if (showsPage && page) tabs.push({ value: "assets", label: "Assets" })
  if (item.kind === "image" && item.image.palette.length) tabs.push({ value: "palette", label: "Colors" })
  if (tokens) tabs.push({ value: "tokens", label: "Tokens" })
  if (refId) {
    // A recording's own motion comes first.
    const motion = { value: "motion" as const, label: "Motion" }
    if (item.kind === "animation") tabs.unshift(motion)
    else tabs.push(motion)
  }
  if (item.kind === "website") tabs.push({ value: "assets", label: "Assets" })
  if (full && showsPage && page?.snapshotKey) tabs.push({ value: "html", label: "HTML" })
  if (full && showsPage && page?.stylesKey) tabs.push({ value: "css", label: "CSS" })
  const tab = tabs.some((t) => t.value === tabPref) ? tabPref : tabs[0]?.value

  const pressable = "press flex h-9 items-center gap-1.5 rounded-md text-xs tracking-[-0.01em] pointer-coarse:h-11"

  return (
    <>
      <div className="absolute top-3 right-3 z-20 flex items-center gap-2 sm:top-5 sm:right-5">
        {(canFull || full) && (
          <button
            ref={fullButton}
            type="button"
            aria-label={full ? "Exit full screen" : "Full screen"}
            title={full ? "Exit full screen (Esc)" : "Full screen"}
            onClick={() => onFull(!full)}
            className="tactile press grid size-8 place-items-center rounded-full pointer-coarse:size-11 [&_svg]:size-4 [&_svg]:text-ink-11"
          >
            {full ? <MinimizeIcon /> : <MaximizeIcon />}
          </button>
        )}
        <CloseButton className="tactile" />
      </div>
      {/* Preview */}
      <section className={cn("flex h-[62svh] shrink-0 flex-col gap-3 bg-ink-3 p-3 sm:gap-4 sm:p-5 lg:h-auto lg:min-w-0 lg:flex-1 dark:bg-ink-1", full && "h-[68svh]")}>
        <div className={cn("flex min-h-8 shrink-0 flex-wrap items-center gap-2 max-lg:pr-10 pointer-coarse:min-h-11 pointer-coarse:max-lg:pr-12", (canFull || full) && "max-lg:pr-20 pointer-coarse:max-lg:pr-24")}>
          {showsPage && hasDesktop && hasMobile && (
            <DeviceSwitch value={device} onChange={changeDevice} />
          )}
          {showsPage && (!readOnly || !liveReason) && <LiveSwitch look={look} reason={liveReason} onCapturedScheme={(scheme) => keepScheme(scheme)} />}
          <SchemeSwitch look={look} onChange={(scheme) => { if (promptView) setPromptView?.(viewNow(device, scheme)) }} />
          <span className="flex-1" />
          {(onPrev || onNext || position) && (
            <div className="flex items-center gap-1">
              <StepButton label="Previous" keys="ArrowLeft" onClick={onPrev}>
                <ArrowLeft />
              </StepButton>
              {position && (
                <span className="px-1.5 text-2xs text-ink-10 tabular-nums">
                  {position.index + 1} of {position.total}
                </span>
              )}
              <StepButton label="Next" keys="ArrowRight" onClick={onNext}>
                <ChevronRightIcon />
              </StepButton>
            </div>
          )}
        </div>

        {item.kind === "image" ? (
          <ImagePreview image={item.image} />
        ) : item.kind === "animation" ? (
          <AnimationPreview a={item.animation} />
        ) : item.kind === "website" ? (
          <WebsitePreview reference={item.reference} pages={detail?.pages} failed={!!error} />
        ) : page ? (
          <PagePreview page={page} look={look} device={device} active={active} hover={hover} onHover={setHover} onPick={setActive} scrollTo={scrollTo} />
        ) : item.kind === "section" ? (
          <SectionStill section={item.section} />
        ) : null}
      </section>

      {/* Details */}
      {full && <ResizeHandle width={panelWidth} onDrag={setPanelWidth} onCommit={commitPanelWidth} />}
      <aside
        ref={details}
        style={{ "--panel-width": `${full ? panelWidth : 392}px` } as React.CSSProperties}
        className="flex flex-col border-t border-line lg:w-(--panel-width) lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      >
        <div className="flex shrink-0 flex-col gap-3 px-5 pt-5 pb-4">
          <div className={cn("flex min-h-8 items-center gap-2 lg:pr-10 pointer-coarse:min-h-11 pointer-coarse:lg:pr-12", (canFull || full) && "lg:pr-20 pointer-coarse:lg:pr-24")}>
            {site && info.domain ? (
              <SiteLink
                id={site}
                onSame={close}
                title={`Show everything from ${info.domain}`}
                className="tactile press flex h-7 min-w-0 items-center gap-1.5 rounded-full pr-2 pl-1.5 text-xs text-ink-11 transition-colors duration-150 ease-out hover:text-ink-12"
              >
                <SiteIcon domain={info.domain} icon={info.icon} className="size-4 rounded-sm" />
                <span className="truncate">{info.domain}</span>
                {pageCount !== undefined && <span className="shrink-0 text-ink-10">· {plural(pageCount, "page")}</span>}
                <ChevronRightIcon className="size-3.5 shrink-0 text-ink-10" />
              </SiteLink>
            ) : (
              <>
                <ImageIcon className="size-4 text-ink-10" />
                <span className="truncate text-xs text-ink-11">{item.kind === "image" && item.image.source ? "Saved from a page" : "Uploaded image"}</span>
              </>
            )}
          </div>
          <div className="grid gap-1">
            <DialogTitle className="line-clamp-2 text-xl leading-7 tracking-tight text-balance text-ink-12">{info.title}</DialogTitle>
            <DialogDescription className="truncate text-xs text-ink-10">{meta}</DialogDescription>
            {showsPage && !!page && hasWarning(page) && <p className="text-xs text-pretty text-ink-11">{warningText(page)}</p>}
            {showsPage && page?.warnings?.some((w) => w === "incomplete" || w === "partial") && canRecapture && (
              <Button variant="outline" size="sm" className="w-fit self-start" onClick={() => void recapture(true)}>
                <RefreshCwIcon /> Re-capture page
              </Button>
            )}
            {item.kind === "image" && item.image.source && <ImageFrom source={item.image.source} />}
          </div>
          <div className="flex items-center gap-2 pt-1">
            {!readOnly && (
              <Popover>
                <PopoverTrigger
                  disabled={!target}
                  className={cn(pressable, "flex-1 justify-center bg-primary px-3 text-primary-foreground shadow-primary hover:bg-(--primary-hover) disabled:opacity-60 data-popup-open:bg-(--primary-hover)")}
                >
                  <FolderPlusIcon className="size-4" />
                  {pageBoards ? "Add page to board" : "Add to board"}
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80 p-2">
                  <CollectionPicker className="max-h-72" selected={selected} onToggle={(cid, on) => void toggleBoard(cid, on)} />
                </PopoverContent>
              </Popover>
            )}
            {info.url && (
              <a href={info.url} target="_blank" rel="noreferrer" title="Opens in a new tab" className={cn(pressable, "tactile px-3.5", readOnly && "flex-1 justify-center")}>
                {item.kind === "image" ? "Open" : "Visit"}
                <ArrowUpRightIcon className="size-3.5 text-ink-10" />
              </a>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="More actions"
                className="tactile press grid size-9 shrink-0 place-items-center rounded-md data-popup-open:bg-control-hover pointer-coarse:size-11"
              >
                <MoreHorizontalIcon className="size-4 text-ink-11" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onClick={copyLink}>
                  <Link2 /> Copy link
                </DropdownMenuItem>
                {setPromptView && (
                  <DropdownMenuItem onClick={() => setPromptView(promptView ? null : viewNow())}>
                    <SparklesIcon /> {promptView ? "Remove from prompt" : "Add to prompt"}
                  </DropdownMenuItem>
                )}
                {!readOnly && (item.kind === "image" || deletePageId || deleteSiteId) && <DropdownMenuSeparator />}
                {!readOnly && item.kind === "image" && (
                  <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
                    <Trash2Icon /> Delete image
                  </DropdownMenuItem>
                )}
                {deletePageId && (
                  <DropdownMenuItem variant="destructive" onClick={() => setDeletingPage(true)}>
                    <Trash2Icon /> Delete page
                  </DropdownMenuItem>
                )}
                {deleteSiteId && (
                  <DropdownMenuItem variant="destructive" onClick={() => setDeletingSite(true)}>
                    <Trash2Icon /> Delete website
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {boards.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {pageBoards && <span className="text-2xs text-ink-10">Page is on</span>}
              {boards.map((c) => (
                <Link
                  key={c.id}
                  href={`/b/${c.id}`}
                  className="flex h-6 max-w-full items-center truncate rounded-full bg-ink-3 px-2.5 text-2xs text-ink-11 transition-colors duration-150 ease-out hover:bg-ink-4 hover:text-ink-12"
                >
                  {c.name}
                </Link>
              ))}
            </div>
          )}
        </div>

        {error && (
          <div className="mx-5 mb-4 flex shrink-0 items-center gap-2 rounded-md bg-ink-3 py-1.5 pr-1.5 pl-3 text-2xs text-ink-11">
            <span className="min-w-0 flex-1">Couldn't load this site's details.</span>
            <button type="button" onClick={retry} className="tactile press h-7 shrink-0 rounded-full px-2.5 text-2xs">
              Try again
            </button>
          </div>
        )}

        {waitingForPage && !error ? (
          <div className="flex flex-col gap-3 border-t border-line p-5">
            <Skeleton className="h-6 w-48 rounded-md" />
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 rounded-md" />
            ))}
          </div>
        ) : (
          // flex-col and h-10 are explicit: Base UI marks orientation with data-orientation, so the primitive's
          // data-horizontal styles never apply.
          tab && (
            <Tabs value={tab} onValueChange={(v) => onTab(v as Tab)} className={cn("min-h-0 flex-1 flex-col gap-0", (tab === "html" || tab === "css") && "min-h-56")}>
              <TabsList variant="line" className="h-10 w-full shrink-0 justify-start gap-1.5 overflow-x-auto rounded-none border-b border-line px-3 [scrollbar-width:none]">
                {tabs.map((t) => (
                  <TabsTrigger key={t.value} value={t.value} className="h-10">
                    {t.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {page && (
                <TabsContent value="sections" className="min-h-0 overflow-y-auto">
                  <SectionList page={page} look={look} active={device === "desktop" ? active : null} hover={hover} onHover={setHover} onSelect={pickSection} picked={promptView?.sections ?? []} onPick={full ? pickForPrompt : undefined} />
                </TabsContent>
              )}
              {(showsPage && page) || item.kind === "website" ? (
                <TabsContent value="assets" className="min-h-0 overflow-y-auto">
                  <AssetsPanel
                    scope={item.kind === "website" ? { kind: "website", reference: detail?.reference ?? item.reference, pages: detail?.pages } : { kind: "page", page: page!, section: item.kind === "section" ? item.section.index : undefined }}
                    onFoundIn={showsPage ? pickSection : undefined}
                    onRecapture={canRecapture ? () => setRecapturing(true) : undefined}
                    readOnly={readOnly}
                  />
                </TabsContent>
              ) : null}
              {item.kind === "image" && (
                <TabsContent value="palette" className="min-h-0 overflow-y-auto">
                  <Palette colors={item.image.palette} />
                </TabsContent>
              )}
              {tokens && (
                <TabsContent value="tokens" className="min-h-0 overflow-y-auto p-5">
                  <TokensPanel tokens={tokens} compact />
                </TabsContent>
              )}
              <TabsContent value="motion" className="min-h-0 overflow-y-auto">
                <MotionList animations={animations} current={item.kind === "animation" ? item.id : undefined} failed={!!error} playsAt={playsAt} onPlay={playInPage} onOpen={openHere} />
              </TabsContent>
              {full && showsPage && page?.snapshotKey && <TabsContent value="html" className="flex min-h-0 flex-col"><HtmlPanel fileKey={page.snapshotKey} /></TabsContent>}
              {full && showsPage && page?.stylesKey && <TabsContent value="css" className="flex min-h-0 flex-col"><CssPanel fileKey={page.stylesKey} /></TabsContent>}
            </Tabs>
          )
        )}

        {refId && !error && !readOnly && (
          <div className="flex shrink-0 flex-col gap-2 border-t border-line p-5 lg:mt-auto">
            {detail ? (
              <Notes reference={detail.reference} onChange={(notes) => update((d) => ({ ...d, reference: { ...d.reference, notes } }))} />
            ) : (
              <>
                <Skeleton className="h-4 w-28 rounded-sm" />
                <Skeleton className="h-16 rounded-md" />
              </>
            )}
          </div>
        )}
      </aside>

      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete this image?</DialogTitle>
            <DialogDescription>It comes off every board too. This can't be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button
              variant="destructive-confirm"
              onClick={() => {
                setDeleting(false)
                void deleteImage()
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {deletePageId && (
        <Dialog open={deletingPage} onOpenChange={(next) => !deletingPageBusy && setDeletingPage(next)}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle className="text-(--red-11)">Delete {pageLabel}?</DialogTitle>
              <DialogDescription>
                {pageCount === 1
                  ? `This is the only saved page of ${siteDomain}, so deleting it deletes the entire website, including its recordings, design tokens and board tiles. This can't be undone.`
                  : "Its sections, recordings and board tiles are removed. If it's the only page left, the website is deleted too. This can't be undone."}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" disabled={deletingPageBusy} />}>Cancel</DialogClose>
              <Button variant="destructive-confirm" disabled={deletingPageBusy} onClick={() => void deletePage()}>
                {deletingPageBusy ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {deleteSiteId && (
        <DeleteSiteDialog
          site={{ id: deleteSiteId, domain: siteDomain, pageCount }}
          open={deletingSite}
          onOpenChange={setDeletingSite}
          onDeleted={() => {
            invalidateReferenceDetail()
            if (inSiteScope) leaveDeletedSite()
            else close()
          }}
        />
      )}
      {reference && <RecaptureDialog domain={reference.domain} pageCount={reference.pageCount} open={recapturing} onOpenChange={setRecapturing} onConfirm={() => void recapture()} />}
    </>
  )
}

/** Where an image saved from a page's assets came from, linking back to that page and section. */
function ImageFrom({ source }: { source: ImageSource }) {
  const { detail, error, gone, retry } = useDetail(source.referenceId)
  const page = detail?.pages.find((p) => p.id === source.pageId)
  const section = page && source.section !== null ? page.sections[source.section] : undefined
  if (gone || (detail && !page)) return <p className="text-xs text-ink-10">From a page that's no longer saved</p>
  if (error) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-ink-10">
        Couldn't load where this came from.
        <button type="button" onClick={retry} className="press underline underline-offset-2 hover:text-ink-12">
          Try again
        </button>
      </p>
    )
  }
  if (!page) return <Skeleton className="h-5 w-48 rounded-sm" />
  const label = [page.title || page.path, section ? section.label || section.kind : null].filter(Boolean).join(" · ")
  return (
    <p className="flex min-w-0 items-center gap-1 text-xs text-ink-10">
      From
      <SiteLink
        id={source.referenceId}
        open={section ? `section:${page.id}:${source.section}` : `page:${page.id}`}
        title={`Open ${label}`}
        className="min-w-0 truncate text-ink-11 underline decoration-ink-6 underline-offset-2 hover:text-ink-12 hover:decoration-ink-10"
      >
        {label}
      </SiteLink>
    </p>
  )
}

function CloseButton({ className }: { className?: string }) {
  return (
    <DialogClose aria-label="Close" className={cn("press grid size-8 shrink-0 place-items-center rounded-full text-ink-11 pointer-coarse:size-11", className)}>
      <XIcon className="size-4" />
    </DialogClose>
  )
}

function StepButton({ label, keys, onClick, children }: { label: string; keys: string; onClick?: () => void; children: React.ReactNode }) {
  // aria-disabled, not disabled: a disabled button drops focus, and the arrow keys need it inside the dialog.
  return (
    <button
      type="button"
      aria-label={label}
      aria-keyshortcuts={keys}
      aria-disabled={!onClick || undefined}
      onClick={onClick}
      className="tactile press relative grid size-8 place-items-center rounded-full after:absolute after:-inset-1.5 aria-disabled:pointer-events-none aria-disabled:opacity-40 [&_svg]:size-4 [&_svg]:text-ink-11"
    >
      {children}
    </button>
  )
}

// ---------- Previews ----------

/** Fills the pane and contains a w×h box in it, sized before the media loads and never past its natural size. */
const stage = "grid min-h-0 flex-1 place-items-center [container-type:size]"
const fit = (w: number, h: number): React.CSSProperties => ({ width: `min(100cqw, ${(w / h) * 100}cqh, ${w}px)`, aspectRatio: `${w} / ${h}` })
const frame = "min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-xl bg-surface-top shadow-card"

function PagePreview({
  page,
  look,
  device,
  active,
  hover,
  onHover,
  onPick,
  scrollTo,
}: {
  page: Page
  look: PageLook
  device: Device
  active: number | null
  hover: number | null
  onHover: (i: number | null) => void
  onPick: (i: number) => void
  /** A new value scrolls that section into view. */
  scrollTo: { i: number; smooth: boolean } | null
}) {
  const box = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()
  const src = device === "desktop" ? (look.alt?.desktopKey ?? page.desktopKey ?? page.desktopThumbKey) : (page.mobileKey ?? page.mobileThumbKey)
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const loaded = !!src && loadedSrc === src
  const W = page.desktopWidth
  // Sections are measured on the full desktop screenshot in CSS px; cqw maps them onto it as displayed.
  const sections = device === "desktop" && page.desktopKey && W ? page.sections : []

  // Each scrollTo scrolls once. A new screenshot (the other color scheme) loads again but must not pull the view back
  // to the last section picked; the mobile screenshot resets this, so coming back to desktop still lands on it.
  const scrolled = useRef<typeof scrollTo>(null)
  useEffect(() => {
    if (device !== "desktop") scrolled.current = null
    const el = scrollTo && loaded ? box.current?.querySelector<HTMLElement>(`[data-section="${scrollTo.i}"]`) : null
    if (!box.current || !el || scrolled.current === scrollTo) return
    scrolled.current = scrollTo
    const top = el.getBoundingClientRect().top - box.current.getBoundingClientRect().top + box.current.scrollTop - 32
    box.current.scrollTo({ top, behavior: scrollTo?.smooth && !reduce ? "smooth" : "auto" })
  }, [scrollTo, loaded])

  if (!src) return <div className={cn(frame, "grid place-items-center text-xs text-ink-10")}>No {device} screenshot</div>

  if (device === "mobile") {
    return (
      <div ref={box} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <img src={fileUrl(src)} alt={page.title ?? page.path} className="mx-auto block w-[390px] max-w-full rounded-3xl shadow-card" />
      </div>
    )
  }

  return (
    <div ref={box} className={frame}>
      <div className="relative @container" onMouseLeave={() => onHover(null)}>
        <img
          key={src}
          src={fileUrl(src)}
          alt={page.title ?? page.path}
          onLoad={() => setLoadedSrc(src)}
          className={cn("block w-full", !loaded && "skeleton")}
          style={!loaded && W && page.desktopHeight && page.desktopKey ? { aspectRatio: `${W} / ${page.desktopHeight}` } : undefined}
        />
        <LiveClips page={page} look={look} />
        {W
          ? sections.map((s, i) => {
            const on = i === active
            const hot = i === hover && !on
            return (
              <div
                key={s.key}
                data-section={i}
                aria-hidden
                onMouseEnter={() => onHover(i)}
                onClick={() => onPick(i)}
                className={cn("absolute inset-x-0 cursor-pointer -outline-offset-2", on ? "z-10 outline-2 outline-note" : hot && "outline-[1.5px] outline-note/70")}
                style={{ top: `${(s.y / W) * 100}cqw`, height: `${(s.height / W) * 100}cqw` }}
              >
                {(on || hot) && (
                  <span
                    className={cn(
                      "pointer-events-none absolute left-0 flex h-6 items-center bg-note px-2 text-2xs whitespace-nowrap text-note-ink tabular-nums",
                      // The first section starts at the top edge, where a tab above it would be cut off.
                      i === 0 ? "top-0 rounded-br-md" : "bottom-full rounded-t-md",
                    )}
                  >
                    {s.label}
                    {on && ` · ${W} × ${Math.round(s.height)}`}
                  </span>
                )}
              </div>
            )
          })
          : null}
      </div>
    </div>
  )
}

/** A section shown on its own while its page loads (or if the page is gone). */
function SectionStill({ section }: { section: SectionItem }) {
  return (
    <div className={frame}>
      <img src={fileUrl(section.key)} alt={section.label} className="block w-full" />
    </div>
  )
}

function AnimationPreview({ a }: { a: Animation }) {
  const src = fileUrl(a.gifKey)
  const box = "rounded-xl bg-surface-top shadow-card"
  return (
    <div className={stage}>
      {isVideoKey(a.gifKey) ? (
        <video
          key={src}
          src={src}
          poster={fileUrl(a.meta?.frames[0]?.key)}
          aria-label={motionLabel(a)}
          controls
          loop
          muted
          autoPlay
          playsInline
          disablePictureInPicture
          className={box}
          style={fit(a.width, a.height)}
        />
      ) : (
        <img src={src} alt={motionLabel(a)} className={box} style={fit(a.width, a.height)} />
      )}
    </div>
  )
}

function ImagePreview({ image }: { image: SavedImage }) {
  return (
    <div className={stage}>
      <img
        src={fileUrl(image.key)}
        alt={image.title ?? ""}
        // The thumbnail shows underneath until the original arrives.
        className="max-h-full max-w-full rounded-lg bg-cover shadow-card"
        style={{ ...(image.width && image.height ? fit(image.width, image.height) : {}), backgroundImage: `url(${fileUrl(image.thumbKey)})` }}
      />
    </div>
  )
}

function WebsitePreview({ reference, pages, failed }: { reference: Reference; pages: Page[] | undefined; failed: boolean }) {
  const cover = reference.coverKey ?? reference.previewKeys[0] ?? pages?.[0]?.desktopThumbKey
  return (
    <>
      <div className="min-h-0 flex-1 overflow-hidden rounded-xl bg-surface-top shadow-card">
        {cover ? (
          <img src={fileUrl(cover)} alt={siteNameOf(reference)} className="size-full object-cover object-top" />
        ) : (
          <div className="grid size-full place-items-center text-xs text-ink-10">No cover yet</div>
        )}
      </div>
      {!failed && (pages === undefined || pages.length > 0) && (
        <div className="-mx-3 flex shrink-0 gap-3 overflow-x-auto px-3 pb-1 sm:-mx-5 sm:px-5">
          {pages
            ? pages.map((p) => (
                <SiteLink key={p.id} id={reference.id} open={`page:${p.id}`} className="group w-36 shrink-0 rounded-md">
                  <img
                    src={fileUrl(p.desktopThumbKey ?? p.mobileThumbKey)}
                    alt=""
                    loading="lazy"
                    className="aspect-[16/10] w-full rounded-md bg-ink-4 object-cover object-top shadow-card transition-[scale] duration-150 ease-out group-active:scale-[0.98]"
                  />
                  <span className="mt-1 block truncate text-2xs text-ink-11 group-hover:text-ink-12">{p.title || p.path}</span>
                </SiteLink>
              ))
            : [0, 1, 2, 3].map((i) => <Skeleton key={i} className="aspect-[16/10] w-36 shrink-0 rounded-md" />)}
        </div>
      )}
    </>
  )
}

// ---------- Tabs ----------

function SectionList({
  page,
  look,
  active,
  hover,
  onHover,
  onSelect,
  picked,
  onPick,
}: {
  page: Page
  look: PageLook
  active: number | null
  hover: number | null
  onHover: (i: number | null) => void
  onSelect: (i: number) => void
  picked: number[]
  onPick?: (i: number) => void
}) {
  return (
    <ol className="flex flex-col gap-1 p-3">
      {page.sections.map((s, i) => (
        <li key={s.key} className="group relative isolate">
          {onPick && <SelectCheck on={picked.includes(i)} active={picked.length > 0} label={`Add section ${s.label} to the prompt`} onToggle={() => onPick(i)} className="top-1/2 right-2 left-auto -translate-y-1/2 pointer-coarse:size-11 pointer-coarse:opacity-100" />}
          <button
            type="button"
            aria-current={i === active || undefined}
            onClick={() => onSelect(i)}
            onMouseEnter={() => onHover(i)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(i)}
            onBlur={() => onHover(null)}
            className={cn(
              "flex h-16 w-full items-center gap-3 rounded-md px-2 text-left transition-colors duration-150 ease-out focus-visible:-outline-offset-2",
              onPick && "pr-10 pointer-coarse:pr-14",
              i === active ? "bg-ink-4" : i === hover ? "bg-ink-3" : "hover:bg-ink-3",
            )}
          >
            <img
              src={fileUrl(look.sectionKey(s, i))}
              alt=""
              loading="lazy"
              className="h-11 w-[72px] shrink-0 rounded-sm bg-ink-4 object-cover object-top outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
            />
            <span className="grid min-w-0">
              <span className="truncate text-xs text-ink-12">{s.label}</span>
              <span className="flex items-baseline gap-1.5 text-2xs text-ink-10 tabular-nums">
                {page.desktopWidth ? `${page.desktopWidth} × ${Math.round(s.height)}` : s.kind}
                {s.live && <LiveTag />}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ol>
  )
}

/** Dark ink on light swatches, white on dark ones. Palette entries are "#rrggbb". */
const isLight = (hex: string) => {
  const n = parseInt(hex.slice(1, 7), 16)
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150
}

function Palette({ colors }: { colors: string[] }) {
  const [copied, setCopied] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = (c: string) => {
    // The tick shows on the click, before the clipboard answers.
    setCopied(c)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(null), 1200)
    navigator.clipboard?.writeText(c).catch(() => {
      setCopied(null)
      toast.error("Copy failed")
    })
  }
  return (
    <div className="grid grid-cols-3 gap-3 p-5">
      {colors.map((c) => (
        <button key={c} type="button" onClick={() => copy(c)} aria-label={`Copy ${c}`} className="press min-w-0 rounded-lg text-left">
          <span className="grid aspect-[4/3] place-items-center rounded-lg shadow-button" style={{ background: c }}>
            {copied === c && <CheckIcon className={cn("size-4", isLight(c) ? "text-black/70" : "text-white")} />}
          </span>
          <span className="mt-1.5 block truncate font-mono text-2xs text-ink-11 uppercase">{c}</span>
        </button>
      ))}
    </div>
  )
}

function MotionList({ animations, current, failed, playsAt, onPlay, onOpen }: { animations: Animation[] | undefined; current?: string; failed: boolean; playsAt: (a: Animation) => number; onPlay: (section: number) => void; onOpen: (key: string) => void }) {
  if (!animations) {
    if (failed) return <Empty title="Recordings didn't load" text="Try again above." />
    return (
      <div className="grid grid-cols-2 gap-3 p-5">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="aspect-video rounded-lg" />
        ))}
      </div>
    )
  }
  if (!animations.length) return <Empty title="No motion recorded" text="Scroll and hover recordings show up here when a capture finds them." />
  return (
    <ul className="grid grid-cols-2 gap-x-3 gap-y-4 p-5">
      {animations.map((a) => {
        const at = playsAt(a)
        return (
          <li key={a.id} className={cn("min-w-0 rounded-lg", a.id === current && "ring-2 ring-note ring-offset-2 ring-offset-card")}>
            {a.id === current ? (
              <RecordingTile a={a} bare />
            ) : (
              <SiteLink id={a.referenceId} open={`animation:${a.id}`} onSame={() => onOpen(`animation:${a.id}`)} aria-label={`Open recording: ${motionLabel(a)}`} title="Open recording" className="press block rounded-lg">
                <RecordingTile a={a} bare />
              </SiteLink>
            )}
            <p className="mt-1.5 truncate text-2xs text-ink-11">
              {motionLabel(a)}
              {a.label && <span className="text-ink-10"> · {a.kind === "hover" ? "Hover" : "Scroll"}</span>}
            </p>
            {at >= 0 && (
              <button type="button" onClick={() => onPlay(at)} aria-label={`Play ${motionLabel(a)} in page`} className="tactile press mt-1.5 h-7 rounded-full px-2.5 text-2xs">
                Play in page
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="grid place-items-center gap-1 px-8 py-12 text-center">
      <p className="text-xs text-ink-11">{title}</p>
      <p className="max-w-60 text-2xs text-pretty text-ink-10">{text}</p>
    </div>
  )
}

// ---------- Notes ----------

/**
 * "Website note": the one note on the website, shown from any of its items, saved shortly after typing stops, on blur,
 * and on the way out. A save goes over the note as it was read, so a newer note another writer (an agent) saved meanwhile
 * is never silently replaced: the field shows the newer note and keeps the person's text beside it to use or discard.
 */
function Notes({ reference, onChange }: { reference: Reference; onChange: (notes: string | null) => void }) {
  const id = useId()
  const editor = useNoteEditor({
    referenceId: reference.id,
    notes: reference.notes,
    onChange,
    onCommit: reloadCanvas,
    optimistic: true,
    debounceMs: 800,
    saveOnUnmount: true,
  })

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-2xs text-ink-10">
          Website note
        </label>
        <span aria-live="polite" className={cn("flex items-center gap-1.5 text-2xs text-ink-10", editor.status === "failed" && "text-(--red-11)")}>
          {editor.status === "saving" && "Saving…"}
          {editor.status === "saved" && "Saved"}
          {editor.status === "failed" && (
            <>
              Couldn't save
              <button type="button" onClick={() => void editor.save()} className="press underline underline-offset-2 hover:text-ink-12">
                Retry
              </button>
            </>
          )}
        </span>
      </div>
      <textarea
        id={id}
        value={editor.value}
        onChange={(e) => editor.setValue(e.target.value)}
        onBlur={() => void editor.save()}
        maxLength={2000}
        rows={2}
        placeholder="What to borrow from it"
        className="well field-sizing-content max-h-40 min-h-16 w-full resize-none rounded-md p-3 text-xs leading-snug text-ink-12 outline-none placeholder:text-ink-10 pointer-coarse:text-base"
      />
      {editor.mine !== null && <NoteConflict mine={editor.mine} onUse={editor.useMine} onDiscard={editor.discardMine} />}
    </>
  )
}
