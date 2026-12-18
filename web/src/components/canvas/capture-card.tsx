import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { AlertCircleIcon, CheckIcon, ChevronDownIcon, StopIcon, XIcon } from "@/components/icons"
import { CaptureControls, captureLabel, isStopped, readyReceipt } from "@/components/capture-controls"
import { diagnoseCaptureError, RetryCaptureButton } from "@/components/capture-retry"
import { SiteIcon } from "@/components/site-icon"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { reloadCanvas } from "@/components/canvas/types"
import { LIVE_POLL, usePoll } from "@/hooks/use-poll"
import { api, DuplicateError, fileUrl, type CaptureMode, type Page, type Reference, type SavedPage } from "@/lib/api"
import { parseProgress } from "@/lib/capture-progress"
import { cn } from "@/lib/utils"
import { hasWarning, warningText } from "@/lib/page-warnings"
import { WAITING } from "../../../shared/capture-errors"
import { enterSite } from "@/lib/scope"
import { markLanded, revealSave, saveOnScreen } from "@/lib/landed"
import { siteNameOf } from "../../../shared/labels"
import { addGoogleAccount, cancelSignIn, signsInByDefault, useAccounts } from "@/lib/accounts"

// ---------- Captures the card follows (one shows at a time; a dropped link joins them) ----------

let session: string[] = []
const listeners = new Set<() => void>()
const setSession = (next: string[]) => {
  session = next
  listeners.forEach((l) => l())
}
const track = (id: string) => setSession([...session.filter((x) => x !== id), id])
/** Show a capture started elsewhere (such as the New reference dialog) on the capture card. */
export const trackCapture = track
const untrack = (id: string) => session.includes(id) && setSession(session.filter((x) => x !== id))
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

// Captures already running when the app loads (started in another tab, the desktop app or an agent) join once
// per page load, behind the ones started here.
let adopted = false
/** Follow captures already running (once per load, or `again` when the library changed elsewhere, e.g. an agent queued one). */
export const adoptRunning = async (again = false) => {
  if (adopted && !again) return
  adopted = true
  // Not paused ones: a crawl paused days ago shouldn't take over the card on every load. Every page of each, so the card
  // counts the whole queue, not the first few of it.
  const lists = await Promise.all((["capturing", "queued"] as const).map((status) => allReferences(status).catch(() => [])))
  const running = lists.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const fresh = [...new Set(running.map((r) => r.id))].filter((id) => !session.includes(id))
  if (fresh.length) setSession([...fresh, ...session])
}

async function allReferences(status: Reference["status"]) {
  const all: Reference[] = []
  let cursor: string | null = null
  do {
    const page: { items: Reference[]; nextCursor: string | null } | null = await api.references({ status }, cursor, 100).catch(() => null)
    if (!page) break
    all.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return all
}

type Detail = { reference: Reference; pages: Page[] }

/** The capture the card shows: one that is capturing (the one started last), else the newest. */
const shown = (ids: string[], found: Record<string, Detail | undefined>) =>
  ids
    .filter((id) => found[id]?.reference.status === "capturing")
    .sort((a, b) => (found[a]!.reference.claimedAt ?? "").localeCompare(found[b]!.reference.claimedAt ?? ""))
    .at(-1) ?? ids.at(-1)

type CaptureOpts = { mode: CaptureMode; maxPages?: number; boardId?: string; allowDuplicate?: boolean }

/**
 * Start capturing one link and show its progress on the capture card. A link that is already saved gets an
 * "Already saved" toast (Open / Re-capture) and resolves null; any other failure throws.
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
    track(saved.reference.id)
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

// The capture the status card shows, so the pages landing at the canvas origin follow the same one.
let front: Detail | null = null
const frontListeners = new Set<() => void>()
const setFront = (next: Detail | null) => {
  if (next === front) return
  front = next
  frontListeners.forEach((l) => l())
}
const subscribeFront = (l: () => void) => {
  frontListeners.add(l)
  return () => void frontListeners.delete(l)
}

/** Empty library: the "Start your library" heading, and example sites until a capture starts. */
export function FirstRunPrompt({ className }: { className?: string }) {
  const ids = useSyncExternalStore(subscribe, () => session)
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
 * The running capture's progress with pause/stop. It sits fixed in the viewport under search, in Canvas and Grid alike, so
 * a capture can always be seen and cancelled wherever the canvas was moved. Self-contained: it polls and fires
 * reloadCanvas() as pages land. It renders nothing while no capture runs.
 */
export function CaptureStatus({ className }: { className?: string }) {
  // Every capture the card follows is polled while any runs; it shows the one capturing, whichever was started last here.
  const ids = useSyncExternalStore(subscribe, () => session)
  const [details, setDetails] = useState<Record<string, Detail>>({})
  const cur = shown(ids, details)
  const more = ids.length - 1 + ids.reduce((n, id) => n + (details[id]?.reference.pending?.length ?? 0), 0)
  // The rest of the queue, opened from "+N more": what runs now first, then what waits, in the order it will run.
  const [queueOpen, setQueueOpen] = useState(false)
  const rest = ids.filter((id) => id !== cur).sort((a, b) => queueOrder(details[a]?.reference) - queueOrder(details[b]?.reference) || (details[a]?.reference.createdAt ?? "").localeCompare(details[b]?.reference.createdAt ?? ""))
  useEffect(() => { if (more <= 0) setQueueOpen(false) }, [more])
  const seen = useRef(new Map<string, Reference>())
  // The pages each capture's website already had when the card first saw it waiting: the rest are the ones it landed.
  const before = useRef(new Map<string, Set<string>>())
  const view = cur ? details[cur] : undefined
  const r = view?.reference
  const running = !!cur && (!r || RUNNING.includes(r.status))

  /** Reload the canvas when a capture lands a page or finishes, and mark the pages it landed; drop finished captures the card is not showing. */
  const note = ({ reference: ref, pages }: Detail, front: string | undefined) => {
    const last = seen.current.get(ref.id) ?? { pageCount: 0, status: "queued" }
    seen.current.set(ref.id, ref)
    if (!before.current.has(ref.id)) before.current.set(ref.id, new Set(ref.status === "queued" ? pages.map((p) => p.id) : []))
    markLanded(landedPages(pages, before.current.get(ref.id)!).map((p) => `page:${p.id}`))
    if (ref.pageCount > last.pageCount || (ref.status === "ready" && last.status !== "ready")) reloadCanvas()
    if (ref.id === front || RUNNING.includes(ref.status)) return
    untrack(ref.id)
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
      if (/not found/i.test(e.message)) untrack(id)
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

  useEffect(() => void adoptRunning(), [])
  useEffect(() => {
    // Load when a capture joins; usePoll keeps them fresh after that.
    void poll().catch(() => {})
  }, [ids])
  usePoll(poll, running || more > 0, r?.status === "paused" ? undefined : LIVE_POLL)
  useEffect(() => setFront(view ?? null), [view])
  useEffect(() => () => setFront(null), [])

  // A finished capture whose page is on the screen stays for a moment with its result, then the card goes back to idle.
  // One that landed out of view (the person moved on) keeps its receipt, with Show page, until they show or dismiss it.
  // One that stopped or failed keeps its receipt until dismissed: what it kept is not a finish.
  const finished = r?.status === "ready" && readyReceipt(r).kind === "done"
  const newest = cur ? landedPages(view?.pages ?? [], before.current.get(cur) ?? new Set()).at(-1) : undefined
  const newestKey = newest ? `page:${newest.id}` : undefined
  useEffect(() => {
    if (!finished || !r) return
    let dismiss: ReturnType<typeof setTimeout> | undefined
    // The gallery reloads when the capture finishes: give the new tile a moment to mount before looking for it.
    const look = setTimeout(() => {
      if (!newestKey || saveOnScreen(newestKey)) dismiss = setTimeout(() => untrack(r.id), 4500)
    }, 1500)
    return () => {
      clearTimeout(look)
      clearTimeout(dismiss)
    }
  }, [finished, r?.id, newestKey])

  if (!cur) return null

  return (
    <div data-no-pan data-capture-status className={cn("surface-raised w-[520px] max-w-[calc(100vw-2rem)] rounded-3xl bg-card p-2 shadow-modal", className)}>
      <Status
        r={r}
        pages={view?.pages ?? []}
        more={more}
        queueOpen={queueOpen && more > 0}
        onQueue={() => setQueueOpen((o) => !o)}
        onChange={() => poll().catch(() => {})}
        onShow={newestKey && r ? () => {
          revealSave(newestKey)
          untrack(r.id)
        } : undefined}
        onOpen={(id) => enterSite(id)}
        onDismiss={r ? () => untrack(r.id) : undefined}
      />
      {queueOpen && more > 0 && (
        <ul id="capture-queue" aria-label="Capture queue" className="mt-1 flex max-h-64 flex-col gap-0.5 overflow-y-auto border-t-[0.5px] border-border pt-1.5">
          {rest.map((id) => {
            const ref = details[id]?.reference
            return (
              <li key={id}>
                <button type="button" disabled={!ref} onClick={() => ref && enterSite(ref.id)} className="press flex h-9 w-full items-center gap-2 rounded-[14px] px-1.5 text-left text-xs hover:bg-ink-3">
                  {ref ? <SiteIcon domain={ref.domain} icon={ref.favicon} /> : <Spinner aria-hidden className="size-3.5" />}
                  <span className="min-w-0 flex-1 truncate text-ink-12">{ref?.domain ?? "Loading…"}</span>
                  {ref && <span className="flex shrink-0 items-center gap-1.5 text-2xs text-ink-10">{ref.status === "capturing" && <Spinner aria-hidden className="size-3" />}{queueStatus(ref)}</span>}
                </button>
              </li>
            )
          })}
          {ids.flatMap((id) => details[id]?.reference.pending?.map((url, index) => (
            <li key={`${id}-${index}`}>
              <button type="button" onClick={() => enterSite(id)} className="press flex h-9 w-full items-center gap-2 rounded-[14px] px-1.5 text-left text-xs hover:bg-ink-3">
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

/** The pages of the shown capture as they land, at the canvas origin where they will join the field. */
export function CaptureLanding() {
  const d = useSyncExternalStore(subscribeFront, () => front)
  return d ? <Landing r={d.reference} pages={d.pages} /> : null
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
  onDismiss?: () => void
}) {
  const moreNote =
    more > 0 ? (
      <button type="button" aria-expanded={queueOpen} aria-controls={queueOpen ? "capture-queue" : undefined} onClick={onQueue} title={queueOpen ? "Hide the capture queue" : "Show the whole capture queue"} className="press flex h-7 shrink-0 items-center gap-0.5 rounded-full px-2 text-ink-10 hover:bg-ink-3 hover:text-foreground">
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
        <div role={failed ? "alert" : "status"} className="flex items-start gap-2 px-1.5 py-1 text-xs">
          {failed ? (
            <AlertCircleIcon className="mt-[7px] size-3.5 shrink-0 text-(--red-11)" />
          ) : (
            <span className="mt-1 grid size-5 shrink-0 place-items-center rounded-full bg-ink-3 text-ink-11">
              <StopIcon className="size-3" />
            </span>
          )}
          <span className="min-w-0 py-1.5 text-ink-12" title={failed ? diagnoseCaptureError(r.error)?.fix : undefined}>
            {receipt.text}
          </span>
          {moreNote}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {failed && <RetryCaptureButton id={r.id} error={r.error} onRetried={onChange} className="h-7 px-3 text-xs" />}
            <button type="button" onClick={() => onOpen(r.id)} className="tactile press h-7 shrink-0 rounded-full px-3 text-xs">
              View
            </button>
            <button type="button" aria-label="Dismiss" onClick={() => untrack(r.id)} className="press grid size-7 place-items-center rounded-full text-ink-10 hover:bg-ink-3 hover:text-foreground active:scale-[0.92]">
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
      <div role="status" className="flex items-center gap-2 px-1.5 py-1 text-xs">
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-(--green-3) text-(--green-11)">
          <CheckIcon className="size-3" />
        </span>
        <span className={cn("min-w-0 text-ink-12", !warning && "truncate")}>
          {warning && !r.keptPages ? `Saved ${plural(n, "page")}. ${warning}` : warning ? `${receipt.text}. ${warning}` : receipt.text}
        </span>
        {moreNote}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {onShow ? (
            <button type="button" onClick={onShow} className="tactile press h-7 shrink-0 rounded-full px-3 text-xs">
              {n === 1 ? "Show page" : "Show newest page"}
            </button>
          ) : (
            <button type="button" onClick={() => onOpen(r.id)} className="tactile press h-7 shrink-0 rounded-full px-3 text-xs">
              Open website
            </button>
          )}
          {onDismiss && (
            <button type="button" aria-label="Dismiss" onClick={onDismiss} className="press grid size-7 place-items-center rounded-full text-ink-10 hover:bg-ink-3 hover:text-foreground active:scale-[0.92]">
              <XIcon className="size-3.5" />
            </button>
          )}
        </span>
      </div>
    )
  }

  if (r.status === "failed") {
    const diagnosis = diagnoseCaptureError(r.error)
    const stopped = isStopped(r)
    return (
      <div role={stopped ? "status" : "alert"} className="flex items-start gap-2 px-1.5 py-1 text-xs">
        {stopped ? (
          <span className="mt-1 grid size-5 shrink-0 place-items-center rounded-full bg-ink-3 text-ink-11">
            <StopIcon className="size-3" />
          </span>
        ) : (
          <AlertCircleIcon className="mt-[7px] size-3.5 shrink-0 text-(--red-11)" />
        )}
        <span className="min-w-0 py-1.5 text-ink-12" title={stopped ? undefined : diagnosis ? `${diagnosis.summary} ${diagnosis.fix}` : undefined}>
          {diagnosis?.summary ?? `Couldn't capture ${r.domain}`}
        </span>
        {moreNote}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <RetryCaptureButton id={r.id} error={r.error} onRetried={onChange} className="h-7 px-3 text-xs" />
          <button type="button" aria-label="Dismiss" onClick={() => untrack(r.id)} className="press grid size-7 place-items-center rounded-full text-ink-10 hover:bg-ink-3 hover:text-foreground active:scale-[0.92]">
            <XIcon className="size-3.5" />
          </button>
        </span>
      </div>
    )
  }

  // The agent has gone quiet: no spinner and no bar, which would say it is working.
  if (r.quietSince) {
    return (
      <div className="flex items-start gap-2 px-1.5 py-1">
        <p role="status" className="min-w-0 flex-1 py-1 text-xs text-ink-11">
          {captureLabel(r)} {moreNote}
        </p>
        <CaptureControls r={r} onChange={onChange} className="gap-1" />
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
      <div className="flex min-h-7 items-center gap-2 text-xs max-sm:flex-wrap">
        <p aria-live="polite" className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
          <span className="truncate text-ink-12">{title}</span>
          {r.status === "queued" && <span className="truncate text-ink-10">{r.domain}</span>}
          {meta && <span className={cn("min-w-0 truncate text-ink-10 tabular-nums", r.mode === "crawl" && "shrink-0")}>{meta}</span>}
          {moreNote}
        </p>
        <CaptureControls r={r} onChange={onChange} className="ml-auto gap-1" />
      </div>
      <div className="h-1">{(fraction !== null || r.status === "capturing") && <Progress value={fraction} paused={paused} label="Capturing" />}</div>
    </div>
  )
}

/** The latest pages that landed, the page being captured, and how many are still queued. */
function Landing({ r, pages }: { r: Reference; pages: Page[] }) {
  const landed = pages.filter((pg) => pg.desktopThumbKey ?? pg.mobileThumbKey).slice(-2)
  const p = parseProgress(r)
  // Nothing is capturing or waiting behind a page while the agent is quiet.
  const quiet = !!r.quietSince
  const queued = r.mode === "crawl" && p?.total && !quiet ? p.total - p.n : 0
  const capturing = r.status === "capturing" && r.control !== "stop" && !quiet
  if (!landed.length && !capturing && !queued) return null
  // Three of these and their gaps come to the card's 520 px, so the row stays between the canvas columns.
  const tile = "h-[105px] w-[168px] shrink-0 rounded-md"
  return (
    <div className="flex gap-2" aria-hidden>
      {landed.map((pg) => (
        <div key={pg.id} className={cn(tile, "relative overflow-hidden bg-card shadow-card motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-300")}>
          <img src={fileUrl(pg.desktopThumbKey ?? pg.mobileThumbKey)} alt="" draggable={false} className="size-full object-cover object-top" />
          <span className="tactile absolute bottom-1.5 left-1.5 flex h-6 max-w-[calc(100%-12px)] items-center gap-1 rounded-full pr-2 pl-1.5 text-2xs">
            <CheckIcon className="size-3 shrink-0" />
            <span className="truncate">{pg.path}</span>
          </span>
        </div>
      ))}
      {/* The page being captured and the pages behind it are both pages still to come, so they look the same. */}
      {capturing && (
        <Skeleton className={tile}>
          <span className="max-w-full truncate">{p?.path ?? "Starting…"}</span>
        </Skeleton>
      )}
      {queued > 0 && <Skeleton className={tile}>{queued} more queued</Skeleton>}
    </div>
  )
}
