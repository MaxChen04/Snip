import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { AlertCircleIcon, CheckIcon, ChevronDownIcon, StopIcon, XIcon } from "@/components/icons"
import { navigate } from "wouter/use-browser-location"
import { CaptureControls, captureLabel, isStopped, readyReceipt } from "@/components/capture-controls"
import { diagnoseCaptureError, RetryCaptureButton } from "@/components/capture-retry"
import { DeleteSiteDialog } from "@/components/canvas/delete-site-dialog"
import { SiteIcon } from "@/components/site-icon"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { reloadCanvas } from "@/components/canvas/types"
import { LIVE_POLL, usePoll } from "@/hooks/use-poll"
import { api, DuplicateError, fileUrl, SIGNED_OUT, type CaptureMode, type Page, type Reference, type SavedPage } from "@/lib/api"
import { parseProgress } from "@/lib/capture-progress"
import { allReferences, dismissRun, setCaptureView, trackCapture, untrackCapture, useCaptureSession, useCaptureView } from "@/lib/capture-session"
import { cn } from "@/lib/utils"
import { hasWarning, warningText } from "@/lib/page-warnings"
import { WAITING } from "../../../shared/capture-errors"
import { enterSite } from "@/lib/scope"
import { markLanded, revealSave, saveOnScreen } from "@/lib/landed"
import { useCapturePreview } from "@/lib/prefs"
import { siteNameOf } from "../../../shared/labels"
import { addGoogleAccount, cancelSignIn, signsInByDefault, useAccounts } from "@/lib/accounts"

type Detail = { reference: Reference; pages: Page[] }

/** The capture the card shows: one that is capturing (the one started last), else the newest. */
const shown = (ids: string[], found: Record<string, Detail | undefined>) =>
  ids
    .filter((id) => found[id]?.reference.status === "capturing")
    .sort((a, b) => (found[a]!.reference.claimedAt ?? "").localeCompare(found[b]!.reference.claimedAt ?? ""))
    .at(-1) ?? ids.at(-1)

type CaptureOpts = { mode: CaptureMode; maxPages?: number; boardId?: string; allowDuplicate?: boolean }

/**
 * Start capturing one link and show its progress in the message drawer. A link that is already saved gets an
 * "Already saved" message (Open / Re-capture) and resolves null; any other failure throws.
 */
export async function captureLink(url: URL, opts: CaptureOpts): Promise<SavedPage | null> {
  try {
    const saved = await api.addReference({
      url: url.href,
      mode: opts.mode,
      maxPages: opts.mode === "crawl" ? (opts.maxPages ?? 25) : 1,
      collectionIds: opts.boardId ? [opts.boardId] : undefined,
      allowDuplicate: opts.allowDuplicate,
      // A Google page is captured with the Google account once one is added (the Add dialog can untick it).
      ...(signsInByDefault(url) ? { options: { signedIn: true } } : {}),
    })
    trackCapture(saved.reference.id)
    reloadCanvas()
    return saved
  } catch (err) {
    if (!(err instanceof DuplicateError)) throw err
    const { existing, page } = err
    // One id per saved site, so asking again replaces the toast rather than stacking another.
    toast("Already saved", {
      id: `saved-${existing.id}`,
      description: siteNameOf(existing),
      action: { label: "Open", onClick: () => enterSite(existing.id, page ? `page:${page.id}` : undefined) },
      cancel: {
        label: "Re-capture",
        onClick: () => void captureLink(url, { ...opts, allowDuplicate: true }).catch((e) => toast.error((e as Error).message)),
      },
    })
    return null
  }
}

/** One line for images that didn't upload. */
export const uploadFailureText = (failed: { name: string; error: string }[]) =>
  failed.length === 1 ? `Couldn't add ${failed[0].name}: ${failed[0].error}` : `Couldn't add ${failed.length} images. ${failed[0].error}`

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`

// ---------- The card ----------

const EXAMPLES = ["stripe.com", "linear.app", "vercel.com", "rauno.me"]
const RUNNING: Reference["status"][] = ["queued", "capturing", "paused"]

/** Empty library: the "Start your library" heading, and example sites until a capture starts. */
export function FirstRunPrompt({ className }: { className?: string }) {
  const ids = useCaptureSession()
  const tryExample = (site: string) => void captureLink(new URL(`https://${site}`), { mode: "single" }).catch((e) => toast.error((e as Error).message))
  return (
    <div data-no-pan className={cn("flex flex-col items-center gap-3", className)}>
      <div className="flex flex-col items-center gap-1.5 text-center">
        <h1 className="text-2xl text-ink-12">Start your library</h1>
        <p className="max-w-[440px] text-sm text-ink-11">Type or paste a site’s address in search above to save it. Snip keeps its pages, sections, colors and type here.</p>
      </div>
      {!ids.length && (
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <span className="pr-1 text-2xs text-ink-10">Try one</span>
          {EXAMPLES.map((site) => (
            <button key={site} type="button" onClick={() => tryExample(site)} className="tactile press h-7 rounded-full px-3 text-2xs">
              {site}
            </button>
          ))}
        </div>
      )}
      <GoogleAccountOffer />
    </div>
  )
}

/** First run in the Mac app: the optional step that adds a Google account, so Google pages are captured signed in. */
function GoogleAccountOffer() {
  const { available, google, signingIn, problem } = useAccounts()
  if (!available) return null
  return (
    <div className="flex min-h-7 flex-wrap items-center justify-center gap-x-2 gap-y-1 text-2xs text-ink-10">
      {signingIn ? (
        <>
          <Spinner aria-hidden className="size-3" />
          <span>Sign in in the Chrome window that opened. Snip continues by itself.</span>
          <button type="button" onClick={cancelSignIn} className="press h-7 rounded-full px-2 font-medium text-ink-11 hover:text-foreground">
            Cancel
          </button>
        </>
      ) : google ? (
        <>
          <CheckIcon className="size-3.5 text-ink-11" />
          <span>Google account added. Google pages you save are captured signed in.</span>
        </>
      ) : (
        <>
          <span>Saving Google pages you’re signed in to?</span>
          <button type="button" onClick={() => void addGoogleAccount()} className="tactile press h-7 rounded-full px-3 text-2xs font-medium text-foreground">
            Add Google account
          </button>
          {problem ? <span role="alert" className="basis-full text-center text-(--red-11)">{problem}</span> : null}
        </>
      )}
    </div>
  )
}

/**
 * The running capture's progress with pause/stop, as the message drawer's lower part: on every page of the app, so a capture
 * can always be seen and cancelled. Self-contained: it polls and fires reloadCanvas() as pages land. It renders nothing
 * while no capture runs.
 */
export function CaptureStatus() {
  // Every capture the card follows is polled while any runs; it shows the one capturing, whichever was started last here.
  const ids = useCaptureSession()
  const [details, setDetails] = useState<Record<string, Detail>>({})
  const cur = shown(ids, details)
  const more = ids.length - 1 + ids.reduce((n, id) => n + (details[id]?.reference.pending?.length ?? 0), 0)
  // The rest of the queue, opened from "+N more": what runs now first, then what waits, in the order it will run.
  const [queueOpen, setQueueOpen] = useState(false)
  const rest = ids.filter((id) => id !== cur).sort((a, b) => queueOrder(details[a]?.reference) - queueOrder(details[b]?.reference) || (details[a]?.reference.createdAt ?? "").localeCompare(details[b]?.reference.createdAt ?? ""))
  useEffect(() => { if (more <= 0) setQueueOpen(false) }, [more])
  const seen = useRef(new Map<string, Reference>())
  // The pages each capture's website already had when the card first saw it: the rest are the ones it landed.
  const before = useRef(new Map<string, Set<string>>())
  const view = cur ? details[cur] : undefined
  const r = view?.reference
  const running = !!cur && (!r || RUNNING.includes(r.status))

  /** Reload the canvas when a capture lands a page or finishes, and mark the pages it landed; drop finished captures the card is not showing. */
  const note = ({ reference: ref, pages }: Detail, front: string | undefined) => {
    const last = seen.current.get(ref.id) ?? { pageCount: 0, status: "queued" }
    seen.current.set(ref.id, ref)
    if (!before.current.has(ref.id)) before.current.set(ref.id, new Set(pages.filter((p) => ref.status === "queued" || !isFromRun(p, ref)).map((p) => p.id)))
    markLanded(landedPages(pages, before.current.get(ref.id)!).map((p) => `page:${p.id}`))
    if (ref.pageCount > last.pageCount || (ref.status === "ready" && last.status !== "ready")) reloadCanvas()
    if (ref.id === front || RUNNING.includes(ref.status)) return
    untrackCapture(ref.id)
    // The card only keeps the receipt of the capture it shows, so one that ended behind another says so here.
    if (ref.status === "ready" && !ref.error && ref.stopped) toast(readyReceipt(ref).text, { action: { label: "Open", onClick: () => enterSite(ref.id) } })
    if (isStopped(ref)) toast(`Stopped ${ref.domain} before any pages were saved`)
    if (ref.status === "ready" && ref.error)
      toast.error(readyReceipt(ref).text, { action: { label: "Open", onClick: () => enterSite(ref.id) } })
    if (ref.status === "failed" && !isStopped(ref))
      toast.error(`Couldn't capture ${ref.domain}`, {
        description: diagnoseCaptureError(ref.error)?.summary,
        action: { label: "Open", onClick: () => enterSite(ref.id) },
      })
  }

  const poll = async () => {
    if (!ids.length) return
    const gone = (id: string) => (e: Error) => {
      if (/not found/i.test(e.message)) untrackCapture(id)
      throw e
    }
    // Each capture by id, so one past the newest 50 references still finishes and leaves the card.
    const waiting = new Map((ids.length > 1 ? await allReferences("queued") : []).map((ref) => [ref.id, ref]))
    const got = await Promise.all(ids.map((id) => {
      const reference = waiting.get(id)
      if (reference && id !== cur && !reference.pageCount) return { reference, pages: [] }
      return api.reference(id).catch(gone(id)).catch(() => null)
    }))
    const fresh: Record<string, Detail> = {}
    got.forEach((d, i) => {
      if (d) fresh[ids[i]] = d
    })
    const front = shown(ids, fresh)
    for (const d of Object.values(fresh)) note(d, front)
    setDetails((prev) => ({ ...prev, ...fresh }))
  }

  useEffect(() => {
    // Load when a capture joins; usePoll keeps them fresh after that.
    void poll().catch(() => {})
  }, [ids])
  usePoll(poll, running || more > 0, r?.status === "paused" ? undefined : LIVE_POLL)

  // The preview holds the pages this run saved: the shown capture's, or the latest of each when several run at once.
  const landedOf = (d: Detail) => landedPages(d.pages, before.current.get(d.reference.id) ?? new Set()).filter((p) => isFromRun(p, d.reference))
  const previewed = useMemo(() => {
    const capturing = ids.map((id) => details[id]).filter((d) => d?.reference.status === "capturing" && !d.reference.quietSince) as Detail[]
    const show = capturing.length > 1 ? [...capturing].sort((a, b) => Number(b.reference.id === cur) - Number(a.reference.id === cur)).slice(0, PREVIEW_TILES) : view ? [view] : []
    return show.map((d) => ({ reference: d.reference, pages: landedOf(d) }))
  }, [ids, details, cur, view])
  // It is temporary: once nothing runs it stays for a moment with what was saved, however long the receipt does.
  const [previewOver, setPreviewOver] = useState(false)
  useEffect(() => {
    setPreviewOver(false)
    if (running) return
    const timer = setTimeout(() => setPreviewOver(true), PREVIEW_LINGERS)
    return () => clearTimeout(timer)
  }, [running, cur])
  // Before the paint, so the website's own notice and this status are never both on screen.
  useLayoutEffect(() => setCaptureView(r ? { reference: r, preview: previewOver ? [] : previewed } : null), [r, previewed, previewOver])
  useEffect(() => () => setCaptureView(null), [])

  // A finished capture whose page is on the screen stays for a moment with its result, then the card goes back to idle.
  // One that landed out of view (the person moved on) keeps its receipt, with Show page, until they show or dismiss it.
  // One that stopped or failed keeps its receipt until dismissed: what it kept is not a finish.
  const finished = r?.status === "ready" && readyReceipt(r).kind === "done"
  const newest = view && landedOf(view).at(-1)
  const newestKey = newest ? `page:${newest.id}` : undefined
  useEffect(() => {
    if (!finished || !r) return
    let dismiss: ReturnType<typeof setTimeout> | undefined
    // The gallery reloads when the capture finishes: give the new tile a moment to mount before looking for it.
    const look = setTimeout(() => {
      if (!newestKey || saveOnScreen(newestKey)) dismiss = setTimeout(() => untrackCapture(r.id), 4500)
    }, 1500)
    return () => {
      clearTimeout(look)
      clearTimeout(dismiss)
    }
  }, [finished, r?.id, newestKey])

  // Kept here, so the question stays about the website it was asked for when the drawer goes on to the next capture.
  const [deleting, setDeleting] = useState<Reference | null>(null)
  useEffect(() => {
    const close = () => setDeleting(null)
    window.addEventListener(SIGNED_OUT, close)
    return () => window.removeEventListener(SIGNED_OUT, close)
  }, [])
  const confirmDelete = deleting && <DeleteSiteDialog site={{ id: deleting.id, domain: deleting.domain }} open onOpenChange={(open) => { if (!open) setDeleting(null) }} />
  if (!cur) return confirmDelete
  const dismiss = () => {
    if (!r) return
    dismissRun(r)
    untrackCapture(r.id)
  }

  return (
    <div data-capture-status>
      <Status
        r={r}
        pages={view?.pages ?? []}
        more={more}
        queueOpen={queueOpen && more > 0}
        onQueue={() => setQueueOpen((o) => !o)}
        onChange={() => poll().catch(() => {})}
        onShow={newestKey && r ? () => {
          // Only the gallery can show it: a board, the guide or the passkeys page goes back to All saves first.
          if (location.pathname !== "/") navigate("/")
          revealSave(newestKey)
          untrackCapture(r.id)
        } : undefined}
        onOpen={(id) => enterSite(id)}
        onDelete={setDeleting}
        onDismiss={dismiss}
      />
      {confirmDelete}
      {queueOpen && more > 0 && (
        <ul id="capture-queue" aria-label="Capture queue" className="mt-1 flex max-h-[min(16rem,40svh)] flex-col gap-0.5 overflow-y-auto border-t-[0.5px] border-border pt-1.5">
          {rest.map((id) => {
            const ref = details[id]?.reference
            return (
              <li key={id}>
                <button type="button" disabled={!ref} onClick={() => ref && enterSite(ref.id)} className="press flex h-9 w-full pointer-coarse:h-11 items-center gap-2 rounded-[14px] px-1.5 text-left text-xs hover:bg-ink-3">
                  {ref ? <SiteIcon domain={ref.domain} icon={ref.favicon} /> : <Spinner aria-hidden className="size-3.5" />}
                  <span className="min-w-0 flex-1 truncate text-ink-12">{ref?.domain ?? "Loading…"}</span>
                  {ref && <span className="flex shrink-0 items-center gap-1.5 text-2xs text-ink-10">{ref.status === "capturing" && <Spinner aria-hidden className="size-3" />}{queueStatus(ref)}</span>}
                </button>
              </li>
            )
          })}
          {ids.flatMap((id) => details[id]?.reference.pending?.map((url, index) => (
            <li key={`${id}-${index}`}>
              <button type="button" onClick={() => enterSite(id)} className="press flex h-9 w-full pointer-coarse:h-11 items-center gap-2 rounded-[14px] px-1.5 text-left text-xs hover:bg-ink-3">
                <span className="min-w-0 flex-1 truncate">{url.replace(/^https?:\/\//, "")}</span>
                <span className="text-2xs text-ink-10">Queued</span>
              </button>
            </li>
          )) ?? [])}
        </ul>
      )}
    </div>
  )
}

const PREVIEW_TILES = 3
const PREVIEW_LINGERS = 6000

/** A page saved by the capture's current run: a website captured again still has its earlier pages. */
const isFromRun = (p: Page, r: Reference) => (p.savedRun ?? 1) === r.captureRun

/** `path` is the page's; `site` is set when each frame is a different website and has to name it. */
type Tile = { key: string; thumb?: string | null; path: string; site?: Reference }

/** One capture: the latest pages it saved and the page being captured. Several: the latest of each, by website. */
function previewTiles(preview: { reference: Reference; pages: Page[] }[]): Tile[] {
  const latest = ({ reference: r, pages }: (typeof preview)[number]): Tile[] => {
    const p = parseProgress(r)
    const landed = pages.filter((pg) => pg.desktopThumbKey ?? pg.mobileThumbKey).map((pg) => ({ key: pg.id, thumb: pg.desktopThumbKey ?? pg.mobileThumbKey, path: pg.path }))
    const capturing = r.status === "capturing" && r.control !== "stop" && !r.quietSince
    const next = capturing ? [{ key: "capturing", path: p?.path ?? "Starting…" }] : []
    return [...landed.slice(next.length - PREVIEW_TILES), ...next]
  }
  if (preview.length < 2) return preview.flatMap(latest)
  return preview.map((d) => {
    const tiles = latest(d)
    return { ...(tiles.findLast((t) => t.thumb) ?? tiles[0] ?? { path: "" }), key: d.reference.id, site: d.reference }
  })
}

/**
 * The pages a running capture is saving, as loose frames at the bottom right behind the message drawer, which overlaps their
 * lower edge. They stand on the drawer as messages come and go, until there is no room above and the drawer covers more of
 * them. One website is named once, above its frames, as the gallery names a group; with several, each frame names its own.
 * Hide folds them to a Show preview button in the same place; the capture and its status go on.
 */
export function CapturePreview() {
  const view = useCaptureView()
  const [shown, setShown] = useCapturePreview()
  const tiles = useMemo(() => previewTiles(view?.preview ?? []), [view])
  const present = tiles.length > 0
  useLayoutEffect(() => {
    // Room under the Grid's last row, so it can be scrolled clear of the preview.
    document.body.style.setProperty("--preview-height", present && shown ? "14rem" : "0px")
  }, [present, shown])
  if (!view || !present) return null
  const { reference: r } = view.preview[0]!
  return (
    <div
      data-capture-preview={shown ? "shown" : "hidden"}
      className={cn(
        // What shows between the frames is the gallery, and takes the pointer.
        "pointer-events-none fixed right-6 z-30 flex max-w-[calc(100vw-3rem)] flex-col gap-2 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-200 sm:right-8 [@media(max-height:519px)]:hidden",
        // Three frames reach past the drawer, so each is wide enough for its name or path.
        tiles.length > 2 ? "w-112" : "w-86",
        shown
          ? "bottom-[calc(var(--toast-bottom,24px)+min(var(--drawer-height,68px),100svh-var(--toast-bottom,24px)-18rem)-0.75rem)]"
          : "bottom-[calc(var(--toast-bottom,24px)+var(--drawer-height,52px)+0.5rem)]",
      )}
    >
      <div className="flex items-center gap-2">
        {shown && !tiles[0]!.site && (
          <button type="button" title={`Open ${r.domain}`} onClick={() => new URLSearchParams(location.search).get("site") !== r.id && enterSite(r.id)} className="tactile press pointer-events-auto flex h-7 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs pointer-coarse:h-11 pointer-coarse:px-3 pointer-coarse:text-[15px]">
            <SiteIcon domain={r.domain} icon={r.favicon} className="size-3.5" />
            <span className="truncate">{r.domain}</span>
          </button>
        )}
        <button
          type="button"
          aria-expanded={shown}
          aria-label={shown ? "Hide preview" : "Show preview"}
          onClick={() => setShown(!shown)}
          className="tactile press pointer-events-auto ml-auto h-7 shrink-0 rounded-full px-3 text-xs pointer-coarse:h-11 pointer-coarse:text-[15px]"
        >
          {shown ? "Hide" : "Show preview"}
        </button>
      </div>
      {shown && (
        <div aria-hidden className="grid auto-cols-fr grid-flow-col gap-2">
          {tiles.map((t) => <PreviewFrame key={t.key} t={t} single={tiles.length === 1} />)}
        </div>
      )}
    </div>
  )
}

function PreviewFrame({ t, single }: { t: Tile; single: boolean }) {
  return (
    <div
      title={t.site ? `${t.site.domain} ${t.path}` : t.path}
      className={cn(
        "pointer-events-auto relative min-w-0 overflow-hidden rounded-md bg-card shadow-menu",
        // A page still to come takes less room than one there is to look at.
        !single ? "aspect-[16/10]" : t.thumb ? "aspect-video max-sm:aspect-[5/2]" : "aspect-[7/2]",
      )}
    >
      {t.thumb ? (
        <img src={fileUrl(t.thumb)} alt="" draggable={false} className="size-full object-cover object-top motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-300" />
      ) : (
        <Skeleton className={cn("size-full rounded-none px-1.5 pb-3", t.site && "pt-5")}>
          <span className="max-w-full truncate">{t.path}</span>
        </Skeleton>
      )}
      {t.site ? (
        <span className="tactile pointer-events-none absolute top-0.5 left-0.5 flex h-5 max-w-[calc(100%-4px)] items-center gap-1 rounded-full pr-1.5 pl-1 text-2xs">
          <SiteIcon domain={t.site.domain} icon={t.site.favicon} className="size-3" />
          <span className="truncate">{t.site.domain}</span>
        </span>
      ) : t.thumb ? (
        // Above the edge the drawer covers.
        <span className="tactile pointer-events-none absolute bottom-4 left-1 flex h-5 max-w-[calc(100%-8px)] items-center gap-1 rounded-full px-1.5 text-2xs">
          <CheckIcon className="size-3 shrink-0" />
          <span className="truncate">{t.path}</span>
        </span>
      ) : null}
    </div>
  )
}

/** The pages a capture saved that its website did not have before (`had`), oldest first. */
const landedPages = (pages: Page[], had: Set<string>) => pages.filter((p) => !had.has(p.id))

const QUEUE_ORDER: Reference["status"][] = ["capturing", "queued", "paused", "failed", "ready"]
const queueOrder = (r: Reference | undefined) => (r ? QUEUE_ORDER.indexOf(r.status) : QUEUE_ORDER.length)
/** A capture's place in the queue in one word: waiting is Queued, never Capturing. */
const queueStatus = (r: Reference) =>
  r.status === "capturing" ? "Capturing" : r.status === "queued" ? "Queued" : r.status === "paused" ? "Paused" : isStopped(r) ? "Stopped" : r.status === "failed" ? "Failed" : "Saved"

function Status({
  r,
  pages,
  more,
  queueOpen,
  onQueue,
  onChange,
  onShow,
  onOpen,
  onDelete,
  onDismiss,
}: {
  r: Reference | undefined
  pages: Page[]
  more: number
  /** The rest of the queue is listed under the card. */
  queueOpen: boolean
  onQueue: () => void
  onChange: () => void | Promise<void>
  /** Brings the newest page it landed into view in the gallery. */
  onShow?: () => void
  onOpen: (id: string) => void
  onDelete: (r: Reference) => void
  onDismiss: () => void
}) {
  const moreNote =
    more > 0 ? (
      <button type="button" aria-expanded={queueOpen} aria-controls={queueOpen ? "capture-queue" : undefined} onClick={onQueue} title={queueOpen ? "Hide the capture queue" : "Show the whole capture queue"} className="press flex h-7 shrink-0 items-center gap-0.5 rounded-full px-2 text-ink-10 pointer-coarse:min-h-11 hover:bg-ink-3 hover:text-foreground">
        +{more} more
        <ChevronDownIcon aria-hidden className={cn("size-3 transition-transform", queueOpen && "rotate-180")} />
      </button>
    ) : null
  if (!r) {
    return (
      <div className="flex h-9 items-center gap-2 px-1.5 text-xs text-ink-10">
        <Spinner aria-hidden className="size-3.5" />
        Starting…
      </div>
    )
  }

  if (r.status === "ready") {
    const n = r.pageCount || pages.length
    const receipt = readyReceipt(r, n)
    // A capture that didn't finish says what it kept and stays until dismissed; a finished one says what it saved and goes.
    if (receipt.kind !== "done") {
      const failed = receipt.kind === "failed"
      return (
        <div role={failed ? "alert" : "status"} className="flex flex-wrap items-start gap-x-2 px-1.5 py-1 text-xs">
          {failed ? (
            <AlertCircleIcon className="mt-[7px] size-3.5 shrink-0 text-(--red-11)" />
          ) : (
            <span className="mt-1 grid size-5 shrink-0 place-items-center rounded-full bg-ink-3 text-ink-11">
              <StopIcon className="size-3" />
            </span>
          )}
          <div className="min-w-[60%] flex-1 py-1.5 text-ink-12">
            <p>{receipt.text}</p>
            {failed && <p className="text-ink-11">{diagnoseCaptureError(r.error)?.fix}</p>}
          </div>
          {moreNote}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {failed && <RetryCaptureButton id={r.id} error={r.error} onRetried={onChange} className="h-7 px-3 text-xs pointer-coarse:min-h-11" />}
            <button type="button" onClick={() => onOpen(r.id)} className="tactile press h-7 shrink-0 rounded-full px-3 text-xs pointer-coarse:min-h-11">
              View
            </button>
            <button type="button" aria-label="Dismiss" onClick={onDismiss} className="press grid size-7 place-items-center rounded-full text-ink-10 hover:bg-ink-3 hover:text-foreground active:scale-[0.92] pointer-coarse:size-11">
              <XIcon className="size-3.5" />
            </button>
          </span>
        </div>
      )
    }
    // What the capture agent noticed about the pages it saved: one page says it in full, several point at the website.
    const flagged = pages.filter(hasWarning)
    const warning = flagged.length > 1 ? `${flagged.length} of ${n} pages have a warning. Open the website to see which.` : flagged[0] ? warningText(flagged[0]) : null
    return (
      <div role="status" className="flex flex-wrap items-start gap-x-2 px-1.5 py-1 text-xs">
        <span className="mt-1 grid size-5 shrink-0 place-items-center rounded-full bg-(--green-3) text-(--green-11)">
          <CheckIcon className="size-3" />
        </span>
        <span className="min-w-[45%] flex-1 py-1 text-ink-12 wrap-anywhere">
          {warning && !r.keptPages ? `Saved ${plural(n, "page")}. ${warning}` : warning ? `${receipt.text}. ${warning}` : receipt.text}
        </span>
        {moreNote}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {onShow ? (
            <button type="button" onClick={onShow} className="tactile press h-7 shrink-0 rounded-full px-3 text-xs pointer-coarse:min-h-11">
              {n === 1 ? "Show page" : "Show newest page"}
            </button>
          ) : (
            <button type="button" onClick={() => onOpen(r.id)} className="tactile press h-7 shrink-0 rounded-full px-3 text-xs pointer-coarse:min-h-11">
              Open website
            </button>
          )}
          <button type="button" aria-label="Dismiss" onClick={onDismiss} className="press grid size-7 place-items-center rounded-full text-ink-10 hover:bg-ink-3 hover:text-foreground active:scale-[0.92] pointer-coarse:size-11">
            <XIcon className="size-3.5" />
          </button>
        </span>
      </div>
    )
  }

  if (r.status === "failed") {
    const diagnosis = diagnoseCaptureError(r.error)
    const stopped = isStopped(r)
    return (
      <div role={stopped ? "status" : "alert"} className="flex flex-wrap items-start gap-x-2 px-1.5 py-1 text-xs">
        {stopped ? (
          <span className="mt-1 grid size-5 shrink-0 place-items-center rounded-full bg-ink-3 text-ink-11">
            <StopIcon className="size-3" />
          </span>
        ) : (
          <AlertCircleIcon className="mt-[7px] size-3.5 shrink-0 text-(--red-11)" />
        )}
        <div className="min-w-[60%] flex-1 py-1.5 text-ink-12">
          <p>{stopped && diagnosis ? diagnosis.summary : `Couldn't capture ${r.domain}`}</p>
          {!stopped && diagnosis && (
            <div className="text-ink-11">
              <p>{diagnosis.summary}</p>
              <p>{diagnosis.fix}</p>
            </div>
          )}
        </div>
        {moreNote}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <RetryCaptureButton id={r.id} error={r.error} onRetried={onChange} className="h-7 px-3 text-xs pointer-coarse:min-h-11" />
          {stopped && (
            <button type="button" onClick={() => onDelete(r)} className="tactile press h-7 shrink-0 rounded-full px-3 text-xs text-(--red-11) pointer-coarse:min-h-11">
              Delete
            </button>
          )}
          <button type="button" aria-label="Dismiss" onClick={onDismiss} className="press grid size-7 place-items-center rounded-full text-ink-10 hover:bg-ink-3 hover:text-foreground active:scale-[0.92] pointer-coarse:size-11">
            <XIcon className="size-3.5" />
          </button>
        </span>
      </div>
    )
  }

  // The agent has gone quiet: no spinner and no bar, which would say it is working.
  if (r.quietSince) {
    return (
      <div className="flex flex-wrap items-start gap-x-2 px-1.5 py-1">
        <p role="status" className="min-w-[60%] flex-1 py-1 text-xs text-ink-11">
          {captureLabel(r)} {moreNote}
        </p>
        <CaptureControls r={r} onChange={onChange} className="ml-auto gap-1" />
      </div>
    )
  }

  const p = parseProgress(r)
  const paused = r.status === "paused"
  // A queued capture says what the Worker says, as the reference page does.
  const title = r.status === "queued" ? (r.progress ?? WAITING) : `${r.mode === "crawl" ? "Crawling" : "Capturing"} ${r.domain}`
  const meta = captureLabel(r, true) ?? (p ? (r.mode !== "crawl" ? p.path : p.total ? `${p.n} of ${p.total} pages` : `Page ${p.n}`) : null)
  // Share of pages finished, so the last page reads 92%, not 100%, while it is still being captured; null (an
  // indeterminate bar) for a single page or a crawl that has not found its total.
  const fraction = paused ? r.pageCount / Math.max(1, r.maxPages) : p?.total && r.mode === "crawl" ? (p.n - 1) / p.total : null
  return (
    <div className="flex flex-col gap-2 px-1.5 py-1">
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <p aria-live="polite" className="flex min-w-0 basis-full items-center gap-2">
          <span className="truncate text-ink-12">{title}</span>
          {r.status === "queued" && <span className="truncate text-ink-10">{r.domain}</span>}
          {meta && <span className={cn("min-w-0 truncate text-ink-10 tabular-nums", r.mode === "crawl" && "shrink-0")}>{meta}</span>}
        </p>
        {moreNote}
        <CaptureControls r={r} onChange={onChange} className="ml-auto gap-1" />
      </div>
      <div className="h-1">{(fraction !== null || r.status === "capturing") && <Progress value={fraction} paused={paused} label="Capturing" />}</div>
    </div>
  )
}
