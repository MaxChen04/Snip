import { useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { Link } from "wouter"
import { toast } from "sonner"
import { ArrowLeft, ArrowUpRightIcon, CheckIcon, CopyIcon, FileIcon, ImageIcon, PlayIcon, RefreshCwIcon, SparklesIcon } from "@/components/icons"
import { AssetLimitDialog, limitWithRoom } from "@/components/asset-storage"
import { notify } from "@/components/notify"
import { Skeleton } from "@/components/ui/skeleton"
import { SiteLink } from "@/components/canvas/tiles"
import { RELOAD_EVENT, reloadCanvas } from "@/components/canvas/types"
import { api, fileUrl, type AssetRole, type AssetStatusCounts, type AssetsStatus, type AssetStorage, type Page, type PageAsset, type Reference, type SiteAsset } from "@/lib/api"
import { saveAssetToImages } from "@/lib/images"
import { cn, formatBytes } from "@/lib/utils"

// The Assets tab: the images, icons and videos a capture kept from a page, one section of it, or a whole website. One verb,
// Save to Images, one asset at a time; there is deliberately no bulk download or export.

type Filter = "all" | "logo" | "icon" | "image" | "background" | "motion"
const FILTERS: { value: Filter; label: string; roles: AssetRole[] | null }[] = [
  { value: "all", label: "All", roles: null },
  { value: "logo", label: "Logos", roles: ["logo"] },
  { value: "icon", label: "Icons", roles: ["icon"] },
  { value: "image", label: "Images", roles: ["image"] },
  { value: "background", label: "Backgrounds", roles: ["background"] },
  { value: "motion", label: "Motion", roles: ["animation", "video"] },
]
const ROLE_LABEL: Record<AssetRole, string> = { logo: "Logo", icon: "Icon", image: "Image", background: "Background", animation: "Animation", video: "Video" }

/** Rasters the browser draws and the server takes as an image as they are. */
const RASTER = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]
const isSvg = (a: PageAsset) => a.mime === "image/svg+xml"
/**
 * What a tile shows: the preview, else the file itself when it is a raster or an SVG. An SVG only ever goes through <img src>,
 * which never runs its script, and is never put into the page.
 */
const pictureKey = (a: PageAsset) => a.thumbKey ?? (a.key && (RASTER.includes(a.mime) || isSvg(a)) ? a.key : null)
const canSave = (a: PageAsset) => !!a.thumbKey || (!!a.key && RASTER.includes(a.mime))
const canCopy = (a: PageAsset) => !!a.key && (isSvg(a) || RASTER.includes(a.mime))

const bytesText = (n: number) => (n < 1024 ? `${n} B` : formatBytes(n))
const sizeText = (a: PageAsset) => [a.width && a.height ? `${a.width} × ${a.height}` : null, a.bytes ? bytesText(a.bytes) : null].filter(Boolean).join(" · ")
const fileName = (a: PageAsset) => {
  try {
    return a.url ? decodeURIComponent(new URL(a.url).pathname.split("/").pop() ?? "") : ""
  } catch {
    return ""
  }
}
const nameOf = (a: PageAsset) => a.alt?.trim() || fileName(a).replace(/\.[a-z0-9]{1,5}$/i, "") || ROLE_LABEL[a.role]
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
const sectionLabel = (page: Page | undefined, i: number | null) => (i === null ? null : page?.sections[i] ? page.sections[i].label || page.sections[i].kind : `Section ${i + 1}`)

// One fetch per page, section or website view while the app is open; anything that changes material drops the lot.
const cache = new Map<string, Promise<unknown>>()
window.addEventListener(RELOAD_EVENT, () => cache.clear())
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  let p = cache.get(key) as Promise<T> | undefined
  if (!p) {
    p = load()
    cache.set(key, p)
    p.catch(() => cache.delete(key))
  }
  return p
}
// Files saved this session, to the image they became, by their hash so the same file on another page counts too. Saving again
// would only make a duplicate.
const saved = new Map<string, string>()
const fileOf = (a: PageAsset) => a.sha256 ?? a.id
/** An image was deleted: its asset can be saved again. */
export function forgetSavedImage(imageId: string) {
  for (const [k, v] of saved) if (v === imageId) saved.delete(k)
}

export type AssetsScope =
  | { kind: "page"; page: Page; section?: number }
  | { kind: "website"; reference: Reference; pages: Page[] | undefined }

export function AssetsPanel({
  scope,
  onFoundIn,
  onRecapture,
  readOnly,
}: {
  scope: AssetsScope
  /** Shows a section of this page in the inspector. */
  onFoundIn?: (section: number) => void
  /** Opens the re-capture confirm for the website; omitted while it can't be re-captured. */
  onRecapture?: () => void
  /** Nothing can be saved from it (the homepage's sample library): an asset shows what it is, without Save to Images. */
  readOnly?: boolean
}) {
  const [limitOpen, setLimitOpen] = useState(false)
  const [filter, setFilter] = useState<Filter>("all")
  const [open, setOpen] = useState<PageAsset | null>(null)
  const [, setVersion] = useState(0)
  const lastTile = useRef<string | null>(null)
  const list = useRef<HTMLDivElement>(null)

  const data = useAssets(scope, filter)
  // Assets left out by the limit: what to do next depends on the limit now, so it is asked for once one is seen.
  const limited = data.status === "limit" || (data.statuses.limit ?? 0) > 0
  // null while it loads; "failed" reads as full, the one state that never needs it.
  const [storage, setStorage] = useState<AssetStorage | "failed" | null>(null)
  const [turningOn, setTurningOn] = useState(false)
  useEffect(() => {
    if (!limited || readOnly) return
    let live = true
    api.assetStorage().then((s) => live && setStorage(s), () => live && setStorage("failed"))
    return () => {
      live = false
    }
  }, [limited, readOnly])
  const turnOn = async () => {
    if (turningOn) return
    setTurningOn(true)
    try {
      // Read the limit again first: one raised elsewhere since is kept, never replaced by the preset.
      const now = await api.assetStorage()
      const next = now.limitBytes > 0 ? now : await api.setAssetLimit(limitWithRoom(now.usedBytes))
      setStorage(next)
      if (now.limitBytes === 0) notify(`Assets turned on, up to ${formatBytes(next.limitBytes)}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setTurningOn(false)
    }
  }
  const limit: LimitState = !limited || storage === null ? "loading" : storage === "failed" ? "full" : storage.limitBytes === 0 ? "off" : storage.full ? "full" : "room"
  const actions = { limit, turningOn, onRecapture, onChangeLimit: () => setLimitOpen(true), onTurnOn: () => void turnOn() }
  const close = () => {
    // Back where the user was in the grid. The grid is committed first and its tile focused in the same task: the detail's
    // focused button is gone by then, and the dialog moves focus to itself if it still finds none when it checks.
    flushSync(() => setOpen(null))
    list.current?.querySelector<HTMLElement>(`[data-asset="${lastTile.current}"]`)?.focus()
  }

  let body: React.ReactNode
  if (data.error) {
    body = (
      <Empty title="Assets didn't load" text={data.error}>
        <button type="button" onClick={data.retry} className="tactile press mt-2 h-8 rounded-full px-3 text-xs">
          Try again
        </button>
      </Empty>
    )
  } else if (!data.loaded) {
    body = (
      <div className="grid grid-cols-3 gap-2 p-5">
        {Array.from({ length: 9 }, (_, i) => (
          <Skeleton key={i} className="aspect-square rounded-md" />
        ))}
      </div>
    )
  } else if (open) {
    body = (
      <AssetDetail
        asset={open}
        scope={scope}
        onBack={close}
        onFoundIn={onFoundIn}
        onSaved={() => setVersion((n) => n + 1)}
        readOnly={readOnly}
      />
    )
  } else {
    const counts = data.roleCounts
    const chips = FILTERS.filter((f) => f.roles === null || f.roles.some((r) => (counts[r] ?? 0) > 0))
    const items = scope.kind === "page" ? data.items.filter((a) => roleMatch(filter, a.role)) : data.items
    const notices = statusNotices(scope, data.status, data.statuses, data.items.length > 0, actions)
    body = (
      <div ref={list} className="flex flex-col gap-4 p-5">
        {notices}
        {data.items.length > 0 && chips.length > 2 && (
          <div role="radiogroup" aria-label="Show" className="tactile-track flex self-start overflow-x-auto [scrollbar-width:none]">
            {chips.map((f) => (
              <button
                key={f.value}
                type="button"
                role="radio"
                aria-checked={filter === f.value}
                onClick={() => setFilter(f.value)}
                className={cn("press h-7 shrink-0 rounded-full px-1.5 text-xs font-medium whitespace-nowrap text-ink-11 hover:text-foreground", filter === f.value && "tactile-chosen text-foreground")}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
        {scope.kind === "page" ? (
          <PageGroups page={scope.page} section={scope.section} items={items} onOpen={(a) => { lastTile.current = a.id; setOpen(a) }} />
        ) : (
          <>
            <Grid items={items} onOpen={(a) => { lastTile.current = a.id; setOpen(a) }} />
            {data.more && (
              <button type="button" onClick={data.more} disabled={data.loadingMore} className="tactile press h-8 self-center rounded-full px-3.5 text-xs disabled:opacity-60">
                {data.loadingMore ? "Loading…" : `Show more (${data.total - data.items.length} left)`}
              </button>
            )}
          </>
        )}
      </div>
    )
  }

  return (
    <>
      {body}
      <AssetLimitDialog open={limitOpen} onOpenChange={setLimitOpen} onSaved={setStorage} />
    </>
  )
}

const roleMatch = (f: Filter, role: AssetRole) => f === "all" || FILTERS.find((x) => x.value === f)!.roles!.includes(role)

type Loaded = {
  loaded: boolean
  error?: string
  retry: () => void
  items: (PageAsset | SiteAsset)[]
  total: number
  status: AssetsStatus | null
  statuses: AssetStatusCounts
  roleCounts: Partial<Record<AssetRole, number>>
  more?: () => void
  loadingMore: boolean
}

type SiteList = Awaited<ReturnType<typeof api.referenceAssets>>

/** A page's assets (filtered here, they are at most a few hundred), or a website's 100 at a time (filtered by the Worker). */
function useAssets(scope: AssetsScope, filter: Filter): Loaded {
  const [attempt, setAttempt] = useState(0)
  const id = scope.kind === "page" ? `page:${scope.page.id}:${scope.section ?? ""}` : `site:${scope.reference.id}`
  const roles = scope.kind === "website" ? FILTERS.find((f) => f.value === filter)!.roles : null
  const key = scope.kind === "page" ? id : `${id}:${roles?.join(",") ?? ""}`
  const [state, setState] = useState<{ key: string; page?: { status: AssetsStatus | null; items: PageAsset[] }; site?: SiteList; error?: string }>()
  // The unfiltered list's counts: a website's role filters stay put while one is chosen.
  const [siteTotals, setSiteTotals] = useState<{ id: string; statuses: AssetStatusCounts; roles: SiteList["roles"] }>()
  // Which list a "Show more" is loading for, so another filter's list isn't held up by it.
  const [loadingKey, setLoadingKey] = useState<string | null>(null)
  const loadingMore = loadingKey === key

  useEffect(() => {
    let live = true
    const load =
      scope.kind === "page"
        ? cached(key, () => api.pageAssets(scope.page.id, scope.section)).then((page) => live && setState({ key, page }))
        : cached(key, () => api.referenceAssets(scope.reference.id, { roles: roles ?? undefined })).then((site) => {
            if (!live) return
            setState({ key, site })
            if (!roles) setSiteTotals({ id, statuses: site.statuses, roles: site.roles })
          })
    load.catch((e: Error) => live && setState({ key, error: e.message }))
    return () => {
      live = false
    }
  }, [key, attempt])

  // A website's previous list stays up while another filter's loads, so the filters and grid don't blink away.
  const current = state?.key === key ? state : scope.kind === "website" && state?.site && state.key.startsWith(`${id}:`) ? state : undefined
  const totals = siteTotals?.id === id ? siteTotals : current?.site ? { statuses: current.site.statuses, roles: current.site.roles } : undefined
  const retry = () => setAttempt((n) => n + 1)
  if (!current || current.error) return { loaded: false, error: current?.error, retry, items: [], total: 0, status: null, statuses: {}, roleCounts: {}, loadingMore }
  if (current.page) {
    const roleCounts: Partial<Record<AssetRole, number>> = {}
    for (const a of current.page.items) roleCounts[a.role] = (roleCounts[a.role] ?? 0) + 1
    return { loaded: true, retry, items: current.page.items, total: current.page.items.length, status: current.page.status, statuses: {}, roleCounts, loadingMore }
  }
  const site = current.site!
  const more =
    site.nextOffset === null || scope.kind !== "website" || current.key !== key
      ? undefined
      : () => {
          setLoadingKey(key)
          api
            .referenceAssets(scope.reference.id, { roles: roles ?? undefined, offset: site.nextOffset! })
            .then((next) => {
              // A re-capture between pages can shift the list; an asset already shown is not shown twice.
              const have = new Set(site.items.map((a) => a.id))
              const merged = { ...next, items: [...site.items, ...next.items.filter((a) => !have.has(a.id))] }
              cache.set(key, Promise.resolve(merged))
              setState((s) => (s?.key === key ? { key, site: merged } : s))
            }, (e: Error) => toast.error(e.message))
            .finally(() => setLoadingKey((k) => (k === key ? null : k)))
        }
  return { loaded: true, retry, items: site.items, total: site.total, status: null, statuses: totals?.statuses ?? {}, roleCounts: totals?.roles ?? {}, more, loadingMore }
}

// ---------- Status ----------

/** Assets the limit left out: storage still loading, turned off on purpose (Keep none), still full, or room again since. */
type LimitState = "loading" | "off" | "full" | "room"

/** Why there is nothing, or less than the page had, in plain words with one next step. */
function statusNotices(
  scope: AssetsScope,
  status: AssetsStatus | null,
  statuses: AssetStatusCounts,
  hasItems: boolean,
  { limit, turningOn, onRecapture, onChangeLimit, onTurnOn }: { limit: LimitState; turningOn: boolean; onRecapture?: () => void; onChangeLimit: () => void; onTurnOn: () => void },
): React.ReactNode {
  // It captures the whole website again (there is no one-page recapture), and says so where a page is open.
  const again = onRecapture && <ActionButton onClick={onRecapture} icon={<RefreshCwIcon />}>{scope.kind === "page" ? "Re-capture site" : "Re-capture"}</ActionButton>
  const limitAction = {
    loading: null,
    off: <ActionButton onClick={onTurnOn} disabled={turningOn}>{turningOn ? "Turning on…" : "Turn on assets"}</ActionButton>,
    full: <ActionButton onClick={onChangeLimit}>Change limit</ActionButton>,
    room: again,
  }[limit]
  // "Room now" only when the step that uses it, Re-capture, is on offer.
  const room = again ? " There's room for them now." : ""
  if (scope.kind === "page") {
    const where = scope.section === undefined ? "page" : "section"
    if (status === null) return <Empty title="Assets weren't kept for pages captured before Snip collected them.">{again}</Empty>
    if (status === "limit") {
      if (hasItems) {
        const text = {
          loading: "Some assets on this page weren't kept.",
          off: "Some assets on this page weren't kept. Assets are turned off.",
          full: "Asset storage was full when this page was captured, so some assets weren't kept.",
          room: `Some assets on this page weren't kept.${room}`,
        }[limit]
        return <Notice text={text}>{limitAction}</Notice>
      }
      const title = {
        loading: "Assets weren't kept when this page was captured.",
        off: "Assets are turned off, so this page kept none.",
        full: "Asset storage was full when this page was captured.",
        room: `Assets weren't kept when this page was captured.${room}`,
      }[limit]
      return <Empty title={title}>{limitAction}</Empty>
    }
    return hasItems ? null : <Empty title={`No images, icons or videos were found on this ${where}.`} />
  }
  const n = (k: AssetsStatus | "none") => statuses[k] ?? 0
  const were = (c: number) => `${plural(c, "page")} ${c === 1 ? "was" : "were"}`
  const lines: React.ReactNode[] = []
  if (n("none")) lines.push(<Line key="none" text={`${were(n("none"))} captured before Snip kept assets. Re-capture to get them.`}>{again}</Line>)
  if (n("limit")) {
    const text = {
      loading: `${were(n("limit"))} captured without assets.`,
      off: `${were(n("limit"))} captured without assets. Assets are turned off.`,
      full: `${were(n("limit"))} captured while asset storage was full.`,
      room: `${were(n("limit"))} captured without assets.${room}`,
    }[limit]
    // One Re-capture captures the whole website again: the line above already offers it.
    lines.push(<Line key="limit" text={text}>{limit === "room" && n("none") ? null : limitAction}</Line>)
  }
  if (!hasItems && !lines.length) {
    return <Empty title={scope.pages?.length === 0 ? "No pages captured yet." : "No images, icons or videos were found on this site."} />
  }
  return lines.length ? <div className="flex flex-col gap-3 rounded-lg bg-ink-3 p-3 dark:bg-ink-2">{lines}</div> : null
}

function ActionButton({ onClick, icon, disabled, children }: { onClick: () => void; icon?: React.ReactNode; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="tactile press flex h-8 shrink-0 items-center gap-1.5 self-start rounded-full px-3 text-xs whitespace-nowrap disabled:opacity-60 pointer-coarse:h-11 [&_svg]:size-3.5 [&_svg]:text-ink-10">
      {icon}
      {children}
    </button>
  )
}

/** One reason in a website's summary, with its next step beside it. */
function Line({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-xs text-pretty text-ink-11">
      <p className="min-w-0 flex-1">{text}</p>
      {children}
    </div>
  )
}

function Notice({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-ink-3 p-3 text-xs text-pretty text-ink-11">
      <p>{text}</p>
      {children}
    </div>
  )
}

function Empty({ title, text, children }: { title: string; text?: string; children?: React.ReactNode }) {
  return (
    <div className="grid place-items-center gap-1 px-8 py-12 text-center">
      <p className="max-w-64 text-xs text-pretty text-ink-11">{title}</p>
      {text && <p className="max-w-60 text-2xs text-pretty text-ink-10">{text}</p>}
      {children && <div className="mt-2 grid place-items-center">{children}</div>}
    </div>
  )
}

// ---------- Grid ----------

/** A page's assets under its sections, top to bottom; ones outside any section (icons, the page's image) come last. */
function PageGroups({ page, section, items, onOpen }: { page: Page; section?: number; items: PageAsset[]; onOpen: (a: PageAsset) => void }) {
  if (section !== undefined) return <Grid items={items} onOpen={onOpen} />
  const groups = new Map<number | null, PageAsset[]>()
  for (const a of items) groups.set(a.section, [...(groups.get(a.section) ?? []), a])
  const order = [...groups.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : a - b))
  return (
    <>
      {order.map((s) => (
        <section key={s ?? "rest"} aria-label={sectionLabel(page, s) ?? "Elsewhere on the page"} className="flex flex-col gap-2">
          <h3 className="flex items-baseline justify-between text-xs text-ink-11">
            {sectionLabel(page, s) ?? "Elsewhere on the page"}
            <span className="text-2xs text-ink-10 tabular-nums">{groups.get(s)!.length}</span>
          </h3>
          <Grid items={groups.get(s)!} onOpen={onOpen} />
        </section>
      ))}
    </>
  )
}

function Grid({ items, onOpen }: { items: (PageAsset | SiteAsset)[]; onOpen: (a: PageAsset) => void }) {
  return (
    <ul className="grid grid-cols-3 gap-2">
      {items.map((a) => (
        <li key={a.id} className="min-w-0">
          <Tile asset={a} onOpen={() => onOpen(a)} />
        </li>
      ))}
    </ul>
  )
}

function Tile({ asset: a, onOpen }: { asset: PageAsset | SiteAsset; onOpen: () => void }) {
  const isSaved = saved.has(fileOf(a))
  const used = "pages" in a && a.pages > 1 ? `Used on ${a.pages} pages` : null
  const facts = [ROLE_LABEL[a.role], sizeText(a), used].filter(Boolean).join(" · ")
  return (
    <button
      type="button"
      data-asset={a.id}
      onClick={onOpen}
      aria-label={`${nameOf(a)}. ${facts}${isSaved ? ". Saved to Images" : ""}`}
      title={[a.alt, facts].filter(Boolean).join("\n")}
      className="group press relative block aspect-square w-full overflow-hidden rounded-md bg-ink-3 focus-visible:outline-offset-2 dark:bg-ink-2"
    >
      <span className="grid size-full place-items-center p-2">
        <Picture asset={a} />
      </span>
      {/* Role, size and alt on hover and keyboard focus; the detail repeats them for touch. */}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 grid bg-linear-to-t from-black/70 to-transparent px-1.5 pt-4 pb-1 text-left text-white opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-visible:opacity-100">
        <span className="truncate text-2xs">{ROLE_LABEL[a.role]}{a.width && a.height ? ` · ${a.width}×${a.height}` : ""}</span>
        <span className="truncate text-2xs text-white/80">{[a.bytes ? bytesText(a.bytes) : null, used, a.alt].filter(Boolean).join(" · ")}</span>
      </span>
      {isSaved && (
        <span title="Saved to Images" className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-(--green-3) text-(--green-11) shadow-badge">
          <CheckIcon className="size-3" />
        </span>
      )}
    </button>
  )
}

/** Contained in its box, and a small icon at most twice its own size rather than blown up to fill a tile. */
function Picture({ asset: a, className }: { asset: PageAsset; className?: string }) {
  const key = pictureKey(a)
  const [failed, setFailed] = useState(false)
  if (!key || failed) {
    const Glyph = a.role === "video" || a.role === "animation" ? PlayIcon : a.mime.startsWith("image/") ? ImageIcon : a.mime.includes("json") || a.mime.includes("riv") ? SparklesIcon : FileIcon
    return (
      <span className={cn("grid place-items-center text-ink-10", className)}>
        <Glyph className="size-5" />
      </span>
    )
  }
  return (
    <img
      src={fileUrl(key)}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      className={cn("max-h-full max-w-full object-contain", className)}
      style={{ width: a.width ? `min(100%, ${Math.max(a.width * 2, 32)}px)` : "100%" }}
    />
  )
}

// ---------- Detail ----------

function AssetDetail({
  asset: a,
  scope,
  onBack,
  onFoundIn,
  onSaved,
  readOnly,
}: {
  asset: PageAsset | SiteAsset
  scope: AssetsScope
  onBack: () => void
  onFoundIn?: (section: number) => void
  onSaved: () => void
  readOnly?: boolean
}) {
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => back.current?.focus(), [])
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const imageId = saved.get(fileOf(a))

  const page = scope.kind === "page" ? scope.page : scope.pages?.find((p) => p.id === a.pageId)
  const section = sectionLabel(page, a.section)
  const used = "pages" in a && a.pages > 1 ? `Used on ${a.pages} pages` : null

  const save = async () => {
    if (saving || imageId) return
    setSaving(true)
    try {
      const image = await saveAssetToImages(a, nameOf(a))
      saved.set(fileOf(a), image.id)
      onSaved()
      reloadCanvas()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const copy = () => {
    if (!a.key) return
    const url = fileUrl(a.key)!
    // The tick shows on the click, before the clipboard answers.
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1200)
    const done = isSvg(a)
      ? // A promised ClipboardItem keeps the click's permission to write while the file loads (Safari drops it across an await).
        navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": fetch(url).then(async (r) => {
              if (!r.ok) throw new Error(`Couldn't load the SVG (${r.status})`)
              return new Blob([await r.text()], { type: "text/plain" })
            }),
          }),
        ])
      : navigator.clipboard.write([
          new ClipboardItem({
            "image/png": fetch(url).then((r) => {
              if (!r.ok) throw new Error(`Couldn't load the image (${r.status})`)
              return r.blob().then(toPng)
            }),
          }),
        ])
    done.catch(() => {
      setCopied(false)
      toast.error("Copy failed")
    })
  }

  // In a page, the section is shown here; in a website, its page opens with that section.
  const foundIn =
    scope.kind === "page" ? (
      a.section !== null && onFoundIn ? (
        <button type="button" onClick={() => onFoundIn(a.section!)} className="press truncate text-left text-ink-12 underline decoration-ink-6 underline-offset-2 hover:decoration-ink-10">
          {section}
        </button>
      ) : (
        <span className="text-ink-12">{section ?? "Elsewhere on the page"}</span>
      )
    ) : (
      <SiteLink
        id={a.referenceId}
        open={a.section !== null && page?.sections[a.section] ? `section:${a.pageId}:${a.section}` : `page:${a.pageId}`}
        className="truncate text-ink-12 underline decoration-ink-6 underline-offset-2 hover:decoration-ink-10"
      >
        {[page ? page.title || page.path : "A page", section].filter(Boolean).join(" · ")}
      </SiteLink>
    )

  const pressable = "press flex h-9 items-center justify-center gap-1.5 rounded-md text-xs tracking-[-0.01em] pointer-coarse:h-11"
  return (
    <div className="flex flex-col gap-4 p-5">
      <button ref={back} type="button" onClick={onBack} className="press -ml-1 flex h-7 items-center gap-1 self-start rounded-full pr-2 pl-1 text-xs text-ink-11 hover:text-ink-12">
        <ArrowLeft className="size-4" /> All assets
      </button>
      <div className="grid h-44 place-items-center overflow-hidden rounded-lg bg-ink-3 p-4 dark:bg-ink-2">
        <Picture asset={a} className="max-h-36" />
      </div>
      <div className="grid gap-1">
        <h3 className="line-clamp-2 text-base text-ink-12">{nameOf(a)}</h3>
        <p className="text-xs text-ink-10 tabular-nums">{[ROLE_LABEL[a.role], sizeText(a), used].filter(Boolean).join(" · ")}</p>
      </div>
      {(!readOnly || canCopy(a) || a.url) && (
        <div className="flex items-center gap-2">
          {readOnly ? null : imageId ? (
            <Link href={`/?filter=images&open=${encodeURIComponent(`image:${imageId}`)}`} title="Open it in Images" className={cn(pressable, "tactile min-w-0 flex-1 px-3 whitespace-nowrap")}>
              <CheckIcon className="size-4 text-(--green-11)" /> Saved to Images
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !canSave(a)}
              title={canSave(a) ? undefined : "This asset has no picture to save"}
              className={cn(pressable, "min-w-0 flex-1 bg-primary px-3 whitespace-nowrap text-primary-foreground shadow-primary hover:bg-(--primary-hover) disabled:opacity-60")}
            >
              <ImageIcon className="size-4" />
              {saving ? "Saving…" : "Save to Images"}
            </button>
          )}
          {canCopy(a) && (
            <button type="button" onClick={copy} aria-label={isSvg(a) ? "Copy SVG code" : "Copy image"} title={isSvg(a) ? "Copy SVG code" : "Copy image"} className={cn(pressable, "tactile w-9 shrink-0 pointer-coarse:w-11")}>
              {copied ? <CheckIcon className="size-4 text-ink-11" /> : <CopyIcon className="size-4 text-ink-11" />}
            </button>
          )}
          {a.url && (
            <a href={a.url} target="_blank" rel="noreferrer" title="Opens in a new tab" className={cn(pressable, "tactile shrink-0 px-3")}>
              Open source
              <ArrowUpRightIcon className="size-3.5 text-ink-10" />
            </a>
          )}
        </div>
      )}
      {!readOnly && !imageId && !canSave(a) && (
        <p className="-mt-2 text-2xs text-pretty text-ink-10">{canCopy(a) ? "This one has no picture Snip can save. Copy it instead." : "This one has no picture Snip can save."}</p>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-ink-10">Found in</dt>
        <dd className="min-w-0 truncate">{foundIn}</dd>
        {a.alt && (
          <>
            <dt className="text-ink-10">Alt text</dt>
            <dd className="min-w-0 text-pretty text-ink-11">{a.alt}</dd>
          </>
        )}
        {a.url && (
          <>
            <dt className="text-ink-10">Source</dt>
            <dd className="min-w-0 truncate">
              <a href={a.url} target="_blank" rel="noreferrer" title={a.url} className="text-ink-11 hover:text-ink-12">
                {a.url.replace(/^https?:\/\//, "")}
              </a>
            </dd>
          </>
        )}
      </dl>
    </div>
  )
}

/** The clipboard takes PNG everywhere; other rasters are redrawn into one. */
async function toPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob
  const bmp = await createImageBitmap(blob)
  const canvas = document.createElement("canvas")
  canvas.width = bmp.width
  canvas.height = bmp.height
  canvas.getContext("2d")!.drawImage(bmp, 0, 0)
  bmp.close()
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No PNG"))), "image/png"))
}
