import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react"
import { useLocation, useSearch } from "wouter"
import { toast } from "sonner"
import { ArrowRight, FileIcon, GlobeIcon, ImageIcon, MoreHorizontalIcon, PlusIcon, SearchIcon, TriangleAlertIcon, XIcon } from "@/components/icons"
import { currentBoard, SEARCH_LINK, useAddFlow } from "@/components/add-flow"
import { captureLink, uploadFailureText } from "@/components/canvas/capture-card"
import { RecaptureDialog, trackRecapture } from "@/components/capture-retry"
import { trackCapture } from "@/lib/capture-session"
import { RELOAD_EVENT, reloadCanvas } from "@/components/canvas/types"
import { notify } from "@/components/notify"
import { SiteIcon } from "@/components/site-icon"
import { Spinner } from "@/components/ui/spinner"
import { LIVE_POLL, usePoll } from "@/hooks/use-poll"
import { api, type Page, type Reference } from "@/lib/api"
import { useCollections } from "@/lib/collections"
import { findSites, NO_MATCH, type SiteMatch } from "@/lib/find-sites"
import { IMAGE_TYPE_NAMES, IMAGE_TYPES } from "../../shared/image-types"
import { uploadImages } from "@/lib/images"
import { hasWarning, warningText } from "@/lib/page-warnings"
import { enterSite } from "@/lib/scope"
import { isRunning, readQuery, type Intent } from "@/lib/search-intent"
import { extractUrls } from "@/lib/site-url"
import { cn } from "@/lib/utils"
import { pageLabel, siteNameOf } from "../../shared/labels"
import { signsInByDefault, useAccounts } from "@/lib/accounts"

/** The website the canvas is scoped to: a removable chip at the front of search. */
export type SearchScope = { domain: string; icon: string | null; details?: ReactNode; onLeave: () => void }

type Option = { key: string; icon: ReactNode; label: ReactNode; detail?: ReactNode; trail?: ReactNode; before?: ReactNode; running?: boolean; run: () => void }

/**
 * The field Escape just left, and when. A letter or digit typed straight after (as typing runs on) goes back to the field
 * and is typed there, so it never lands on a canvas shortcut (L, F, V, H); any other key, a pause, a pointer press, a
 * focus move or the window losing focus lets go. Listening from import puts this ahead of the canvas's own key
 * listeners, which mount later.
 */
const RESUME_MS = 1000
let resumeTo: { field: HTMLInputElement; at: number } | null = null
if (typeof window !== "undefined") {
  const onKey = (e: KeyboardEvent) => {
    const left = resumeTo
    if (!left || e.key === "Shift" || e.key === "CapsLock") return
    resumeTo = null
    if (performance.now() - left.at > RESUME_MS || !/^[\p{L}\p{N}]$/u.test(e.key) || e.metaKey || e.ctrlKey || e.altKey) return
    if (!left.field.isConnected || document.activeElement !== document.body) return
    left.field.focus()
    e.stopImmediatePropagation()
  }
  const forget = () => { resumeTo = null }
  window.addEventListener("keydown", onKey, true)
  window.addEventListener("pointerdown", forget, true)
  window.addEventListener("focusin", forget, true)
  window.addEventListener("blur", forget)
  import.meta.hot?.dispose(() => {
    window.removeEventListener("keydown", onKey, true)
    window.removeEventListener("pointerdown", forget, true)
    window.removeEventListener("focusin", forget, true)
    window.removeEventListener("blur", forget)
  })
}

/** The row Enter picks before the arrows move: the add row when the address isn't saved, else the first. */
const AUTO = "auto"
/** How many pages "Save linked pages" saves; More options (the Add dialog) asks for any other count. */
const LINKED_PAGES = 25
const pill = "flex h-10 items-center rounded-full bg-control/90 shadow-button backdrop-blur-md"
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
const shortUrl = (u: URL) => `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}${u.search}`

/**
 * Search, and the one way to add: a web address saves that page with Enter, or opens it when it is saved; saving the pages
 * it links to is the row below. Results sit on one surface with the field. The width never changes while typing; hover
 * and focus grow it a little on the spring.
 */
export function SearchField({ query, onQuery, scope }: { query: string; onQuery: (q: string) => void; scope?: SearchScope }) {
  const inputId = useId()
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const { addReference } = useAddFlow()
  const { collections } = useCollections()
  const [focused, setFocused] = useState(false)
  /**
   * Just saved: search keeps focus so the next link can be typed straight away, but its results stay shut so the capture
   * card and the receipt under it can be seen. Typing, the arrows, a pointer press on the field or leaving it opens them again.
   * A save made in a dialog is quiet when the dialog hands focus back, within a second of the save; any later focus is not.
   * On a touch screen search lets go instead, so the on-screen keyboard does not cover the card.
   */
  const [quiet, setQuiet] = useState(false)
  const quietReturnBy = useRef(0)
  const [recent, setRecent] = useState<Reference[] | null>(null)
  const [found, setFound] = useState<{ query: string; board: string | null; match: SiteMatch } | null>(null)
  /** The chosen row by its key, so a reread that reorders the rows keeps the same row chosen; null is none. */
  const [active, setActive] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const accounts = useAccounts()
  const [error, setError] = useState<string | null>(null)
  /** The query Enter was pressed on before its lookup answered; the preferred row runs once it does. */
  const [pending, setPending] = useState<string | null>(null)
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null)
  const intent = useMemo(() => readQuery(query), [query])
  const board = currentBoard()
  const boardName = board ? (collections.find((c) => c.id === board)?.name ?? "this board") : undefined
  // The gallery's type filter (at home or on a board: a site scope has its own) narrows the word results the same way.
  const search = new URLSearchParams(useSearch())
  const filter = (!scope && (search.get("filter") as ResultFilter | null)) || "all"
  const [, navigate] = useLocation()
  const showAll = () => {
    const next = new URLSearchParams(location.search)
    next.delete("filter")
    const qs = next.toString()
    navigate(`${location.pathname}${qs ? `?${qs}` : ""}`, { replace: true, state: history.state })
  }

  // Typing goes back to the results, with the first one ready for Enter when the query is an address.
  useEffect(() => {
    setError(null)
    setPending(null)
    setActive(intent.kind === "link" || intent.kind === "links" ? AUTO : null)
  }, [query, intent.kind])

  const searches = intent.kind === "link" || (intent.kind === "words" && !scope)
  useEffect(() => {
    if (!searches) return
    const ctl = new AbortController()
    const t = setTimeout(() => findSites(intent, query, ctl.signal, board).catch(() => NO_MATCH).then((match) => !ctl.signal.aborted && setFound({ query, board: board ?? null, match })), 120)
    return () => {
      clearTimeout(t)
      ctl.abort()
    }
  }, [query, intent, scope, board])

  // The rows as last read. A change to the library (a capture landing, a rename, another writer) reads them again in
  // place, keeping the query, focus and the chosen row; a reread that fails keeps the rows it had. While search is
  // closed the rows are only marked stale and read again on focus.
  const latest = useRef({ query, intent, searches, board })
  latest.current = { query, intent, searches, board }
  const rereading = useRef<Promise<void> | null>(null)
  const again = useRef(false)
  const stale = useRef(false)
  const shown = useRef<string | null>(null)
  const reread = (): Promise<void> => {
    const { query: q, intent: i, searches: on, board: b } = latest.current
    if (!on) return Promise.resolve()
    if (rereading.current) {
      again.current = true
      return rereading.current
    }
    rereading.current = findSites(i, q, undefined, b)
      .then((m) => {
        if (latest.current.query !== q || latest.current.board !== b) return
        // The row the person sees highlighted stays the one Enter runs, even when the rows reorder under it.
        setActive((a) => (a === AUTO && shown.current ? shown.current : a))
        setFound({ query: q, board: b ?? null, match: m })
      }, () => {})
      .finally(() => {
        rereading.current = null
        if (again.current) {
          again.current = false
          void reread()
        }
      })
    return rereading.current
  }
  const focusedRef = useRef(focused)
  focusedRef.current = focused
  useEffect(() => {
    const changed = () => (focusedRef.current ? void reread() : (stale.current = true))
    window.addEventListener(RELOAD_EVENT, changed)
    return () => window.removeEventListener(RELOAD_EVENT, changed)
  }, [])

  const loadRecent = () =>
    void api.references({ status: "ready" }, null, 8).then((p) => setRecent(p.items.filter((r, i, a) => a.findIndex((x) => x.domain === r.domain) === i).slice(0, 5)), () => setRecent([]))

  const done = () => {
    onQuery("")
    if (matchMedia("(pointer: coarse)").matches) input.current?.blur()
    else if (document.activeElement === input.current) setQuiet(true)
  }
  /** Done, from a dialog: quiet as the dialog hands focus back. */
  const doneInDialog = () => {
    quietReturnBy.current = performance.now() + 1000
    done()
  }

  const start = async (fn: () => Promise<unknown>) => {
    if (busy) return
    const asked = query
    setBusy(true)
    setError(null)
    try {
      await fn()
      // Something typed meanwhile is the next thing to find or save, so it stays.
      if (input.current?.value === asked) done()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  // Saving linked pages from a saved page, or a saved site's address, is a new run of that website, not a duplicate.
  const capture = (url: URL, mode: "single" | "crawl") => void start(() => captureLink(url, { mode, maxPages: LINKED_PAGES, boardId: board, allowDuplicate: mode === "crawl" ? true : undefined }))
  // Asked first, as everywhere else a website is captured again: its pages stay until each is saved again.
  const [recapturing, setRecapturing] = useState<Reference | null>(null)
  const recaptureNow = async (r: Reference) => {
    try {
      await api.recapture(r.id)
      trackRecapture(r.id)
      trackCapture(r.id)
      notify("Re-capture queued")
      reloadCanvas()
      done()
    } catch (err) {
      quietReturnBy.current = 0
      setQuiet(false)
      toast.error((err as Error).message)
    }
  }
  const recapture = (r: Reference) => (r.pageCount ? setRecapturing(r) : void recaptureNow(r))

  // A link pasted anywhere else in the app comes here (add-flow), so it gets the same rows as one typed in.
  useEffect(() => {
    if (scope) return
    const onLink = (e: Event) => {
      e.preventDefault()
      onQuery((e as CustomEvent<string>).detail)
      setQuiet(false)
      input.current?.focus()
    }
    window.addEventListener(SEARCH_LINK, onLink)
    return () => window.removeEventListener(SEARCH_LINK, onLink)
  }, [scope, onQuery])

  const upload = async (files: File[]) => {
    if (!files.length) return
    setUploading({ done: 0, total: files.length })
    const { uploaded, failed } = await uploadImages(files, { collectionId: board, onProgress: (d, total) => setUploading({ done: d, total }) })
    setUploading(null)
    if (uploaded.length) {
      reloadCanvas()
      notify(`Added ${plural(uploaded.length, "image")}`)
    }
    if (failed.length) toast.error(uploadFailureText(failed))
  }

  const match = found?.query === query && found.board === (board ?? null) ? found.match : null
  const { caption, options, preferred = 0 } = resultOptions({
    intent,
    scope,
    match,
    board: boardName,
    filter,
    showAll,
    recent,
    uploading,
    signedIn: intent.kind === "link" && signsInByDefault(intent.url, accounts),
    capture,
    recapture,
    // Saved, the dialog's links leave search as a single save does, and the dialog hands focus back to a quiet field;
    // something typed meanwhile stays.
    moreOptions: (url) => addReference(board, url.href, () => input.current?.value === query && doneInDialog()),
    addLinks: (urls) => {
      const asked = query
      addReference(board, urls.map((u) => u.href).join(" "), () => input.current?.value === asked && doneInDialog())
    },
    pickFiles: () => filePicker.current?.click(),
    leave: () => input.current?.blur(),
    searchInstead: onQuery,
  })
  const open = focused && !quiet && (!!caption || options.length > 0)
  const at = active === AUTO ? (options.length ? preferred : -1) : active === null ? -1 : options.findIndex((o) => o.key === active)
  shown.current = open && at >= 0 ? options[at]!.key : null
  // A row that says a capture is running is only true until it finishes, so it is read again while it is shown.
  usePoll(reread, focused && options.some((o) => o.running), LIVE_POLL)

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === "Escape") {
      e.preventDefault()
      e.currentTarget.blur()
      resumeTo = { field: e.currentTarget, at: performance.now() }
    } else if (quiet && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault()
      setQuiet(false)
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && options.length) {
      e.preventDefault()
      const step = e.key === "ArrowDown" ? 1 : -1
      setActive(options[at < 0 ? (step > 0 ? 0 : options.length - 1) : (at + step + options.length) % options.length]!.key)
    } else if (e.key === "Enter" && open && at >= 0) {
      e.preventDefault()
      options[at]!.run()
    } else if (e.key === "Enter" && intent.kind === "link" && !match) {
      e.preventDefault()
      setPending(query)
    }
  }

  useEffect(() => {
    if (pending === null || !match) return
    setPending(null)
    if (pending === query && at >= 0) options[at]!.run()
  }, [pending, match])

  return (
    <div className={cn("snip-toolbar-search relative h-10 w-full min-w-0", scope && "pointer-coarse:h-11")}>
      {/* Open in a narrow window, the surface widens past the field so results stay readable. */}
      <div
        className={cn(
          "absolute top-0 left-1/2 w-full -translate-x-1/2 origin-[50%_20px] transition-[scale,width] duration-(--spring-duration) ease-(--spring-ease) motion-safe:hover:scale-[1.02] motion-safe:has-[input:focus]:scale-[1.02]",
          open && "w-[max(100%,min(380px,100vw-2rem))]",
        )}
      >
        {open && (
          <div className="absolute inset-x-0 top-0 rounded-[20px] bg-popover pt-10 shadow-menu motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150" onMouseDown={(e) => e.preventDefault()}>
            <div className="flex flex-col gap-0.5 p-1.5 pt-1">
              {caption && <p className="px-2.5 py-1.5 text-2xs text-ink-10">{caption}</p>}
              <div role="listbox" id={listId} aria-label="Search results" className="flex flex-col gap-0.5">
                {options.map((o, i) => [
                  o.before && (
                    <p key={`${o.key}-before`} role="none" className="px-2.5 pt-1.5 pb-0.5 text-2xs text-ink-10">
                      {o.before}
                    </p>
                  ),
                  <div
                    key={o.key}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === at}
                    onMouseEnter={() => setActive(o.key)}
                    onClick={o.run}
                    className={cn("flex min-h-10 cursor-pointer items-center gap-2.5 rounded-[14px] px-2.5 py-1.5 text-xs text-ink-12", i === at && "bg-ink-3")}
                  >
                    <span className="grid size-5 shrink-0 place-items-center text-ink-11 [&_svg]:size-4">{o.icon}</span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{o.label}</span>
                      {o.detail && <span title={typeof o.detail === "string" ? o.detail : undefined} className="truncate text-2xs text-ink-10">{o.detail}</span>}
                    </span>
                    {o.trail && <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-2xs text-ink-10">{o.trail}</span>}
                  </div>,
                ])}
              </div>
              {busy && (
                <p role="status" className="flex items-center gap-1.5 px-2.5 py-1.5 text-2xs text-ink-10">
                  <Spinner aria-hidden className="size-3" /> Starting…
                </p>
              )}
              {error && (
                <p role="alert" className="px-2.5 py-1.5 text-2xs text-(--red-11)">
                  {error}
                </p>
              )}
            </div>
          </div>
        )}
        <div className={cn(pill, "relative w-full min-w-0 gap-2 px-3", open && "bg-transparent shadow-none backdrop-blur-none", scope && "pointer-coarse:h-11")}>
          {scope ? (
            <span className="-ml-1.5 flex h-7 max-w-[55%] shrink-0 items-center rounded-full bg-ink-3 pr-1 text-2xs font-medium text-foreground pointer-coarse:h-11 pointer-coarse:pr-0">
              {scope.details ?? (
                <span className="flex min-w-0 items-center gap-1.5 px-1.5">
                  <SiteIcon domain={scope.domain} icon={scope.icon} />
                  <span className="truncate max-md:sr-only">{scope.domain}</span>
                </span>
              )}
              <button
                type="button"
                onClick={scope.onLeave}
                aria-label={`Leave ${scope.domain}`}
                title="Leave this site"
                className="press grid size-5 shrink-0 place-items-center rounded-full text-ink-10 hover:bg-ink-5 hover:text-foreground active:scale-[0.92] pointer-coarse:size-11"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ) : (
            <label htmlFor={inputId} className="flex h-full items-center">
              <SearchIcon aria-hidden className="size-3.5 shrink-0 text-ink-9" />
            </label>
          )}
          <input
            ref={input}
            id={inputId}
            data-search
            value={query}
            onFocus={(e) => {
              setFocused(true)
              const back = performance.now() < quietReturnBy.current
              quietReturnBy.current = 0
              if (back && matchMedia("(pointer: coarse)").matches) return e.currentTarget.blur()
              setQuiet(back)
              if (!scope) loadRecent()
              if (stale.current) {
                stale.current = false
                void reread()
              }
            }}
            onBlur={() => {
              setFocused(false)
              setQuiet(false)
            }}
            onPointerDown={() => setQuiet(false)}
            onChange={(e) => {
              setQuiet(false)
              onQuery(e.target.value)
            }}
            onPaste={(e) => {
              // Pasted text with links in it (a sentence, a list) gives up just its links.
              const text = e.clipboardData.getData("text")
              const links = /https?:\/\//i.test(text) && !e.currentTarget.value ? extractUrls(text) : []
              if (!links.length) return
              e.preventDefault()
              setQuiet(false)
              onQuery(links.map((u) => u.href).join(" "))
            }}
            onKeyDown={onKeyDown}
            placeholder={scope ? `Search ${scope.domain}` : "Search saves or paste a link"}
            aria-label={scope ? `Search in ${scope.domain} by page title, path or section` : "Search your saves by site, page title, path or section, or enter a link to save"}
            aria-keyshortcuts="/"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && at >= 0 ? `${listId}-${at}` : undefined}
            autoComplete="off"
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-ink-10 pointer-coarse:text-base"
          />
          {query && (
            <button type="button" onClick={() => onQuery("")} aria-label="Clear search" className="press grid size-5 place-items-center rounded-full bg-control text-ink-10 shadow-button hover:text-foreground active:scale-[0.92]">
              <XIcon className="size-3" />
            </button>
          )}
        </div>
      </div>
      <RecaptureDialog
        domain={recapturing?.domain ?? ""}
        pageCount={recapturing?.pageCount ?? 0}
        open={!!recapturing}
        onOpenChange={(o) => !o && setRecapturing(null)}
        onConfirm={() => {
          // The dialog hands focus back to search as it closes: quiet, as after any save.
          quietReturnBy.current = performance.now() + 1000
          if (recapturing) void recaptureNow(recapturing)
        }}
      />
      <input
        ref={filePicker}
        type="file"
        multiple
        hidden
        accept={IMAGE_TYPES.join(",")}
        onChange={(e) => {
          void upload([...(e.target.files ?? [])])
          e.target.value = ""
        }}
      />
    </div>
  )
}

function siteOption(r: Reference, leave: () => void, label?: ReactNode): Option {
  return {
    key: `site-${r.id}`,
    icon: <SiteIcon domain={r.domain} icon={r.favicon} />,
    label: label ?? r.domain,
    running: r.status === "queued" || r.status === "capturing",
    detail: siteNameOf(r) !== r.domain.replace(/^www\./, "") ? siteNameOf(r) : undefined,
    // Waiting is Queued, as the site and the capture card say; only a capture that is running spins.
    trail: r.status === "capturing" ? (
      <>
        <Spinner aria-hidden className="size-3" /> Capturing
      </>
    ) : r.status === "queued" ? (
      "Queued"
    ) : r.status === "paused" ? (
      "Paused"
    ) : r.status === "failed" ? (
      "Capture failed"
    ) : (
      "Open"
    ),
    run: () => {
      leave()
      enterSite(r.id)
    },
  }
}

/** Says a word was corrected, with the query as typed one click away (its corrected words quoted, so search keeps them). */
function correctedLine(m: SiteMatch, searchInstead: (q: string) => void) {
  if (!m.corrected || !m.instead) return null
  const instead = m.instead
  return (
    <>
      Showing results for <span className="text-ink-12">{m.corrected}</span>. Search instead for{" "}
      <button type="button" className="cursor-pointer text-ink-12 underline decoration-ink-8 underline-offset-2 hover:decoration-ink-12" onClick={() => searchInstead(instead)}>
        {instead.replace(/"/g, "")}
      </button>
    </>
  )
}

/**
 * A page row's subtitle. A page the capture agent flagged (a sign-in wall instead of the page, blank, cut off) says what
 * the inspector says, in place of why it matched, so the result is as honest as the page it opens.
 */
function flagged(page: Page, detail: string, where?: string): Pick<Option, "detail" | "trail"> {
  if (!hasWarning(page)) return { detail }
  const text = warningText(page)
  return { detail: [text, where].filter(Boolean).join(" · "), trail: <TriangleAlertIcon aria-hidden className="size-3.5" /> }
}

/** Saved sites, then pages with why each matched, leaving out the rows already shown above them. */
function libraryOptions(m: SiteMatch, leave: () => void, skipSite?: string, skipPage?: string): Option[] {
  const sites = m.sites.filter((s) => s.id !== skipSite).slice(0, 4).map((s) => siteOption(s, leave))
  const pages = m.pages
    .filter((h) => h.page.id !== skipPage)
    .slice(0, 5)
    .map((h): Option => {
      const where = `${h.reference.domain.replace(/^www\./, "")}${h.page.path === "/" ? "" : h.page.path}`
      return {
        key: `page-${h.page.id}`,
        icon: <SiteIcon domain={h.reference.domain} icon={h.reference.favicon} />,
        label: pageLabel(h.page, h.reference),
        ...flagged(h.page, [...h.reasons, where].join(" · "), where),
        run: () => (leave(), enterSite(h.reference.id, `page:${h.page.id}`)),
      }
    })
  return [...sites, ...pages]
}

/** The gallery type filters word results follow; the rest (all, sections, animations) keep both lists. */
type ResultFilter = "all" | "websites" | "pages" | "sections" | "animations" | "images"

function resultOptions(o: {
  intent: Intent
  scope?: SearchScope
  board?: string
  filter: ResultFilter
  showAll: () => void
  match: SiteMatch | null
  recent: Reference[] | null
  uploading: { done: number; total: number } | null
  signedIn: boolean
  capture: (url: URL, mode: "single" | "crawl") => void
  recapture: (r: Reference) => void
  moreOptions: (url: URL) => void
  addLinks: (urls: URL[]) => void
  pickFiles: () => void
  leave: () => void
  searchInstead: (q: string) => void
}): { caption: ReactNode; options: Option[]; preferred?: number } {
  const { intent, scope, match, leave } = o
  if (intent.kind === "links")
    return { caption: null, options: [{ key: "links", icon: <PlusIcon />, label: `Save ${intent.urls.length} links`, detail: intent.urls.map(shortUrl).join(", "), trail: <ArrowRight className="size-3.5" />, run: () => o.addLinks(intent.urls) }] }

  if (intent.kind === "link") {
    if (!match) return { caption: "Checking your library…", options: [] }
    const url = intent.url
    const where = o.board ? `To ${o.board}` : undefined
    const savePage: Option = { key: "save-page", icon: <PlusIcon />, label: "Save page", detail: shortUrl(url), trail: where, run: () => o.capture(url, "single") }
    const saveLinked: Option = { key: "save-linked", icon: <GlobeIcon />, label: "Save linked pages", detail: `Up to ${LINKED_PAGES} pages, from ${shortUrl(url)}`, trail: where, run: () => o.capture(url, "crawl") }
    const more: Option = { key: "more", icon: <MoreHorizontalIcon />, label: "More options", detail: "Another page count, sign-in or board", run: () => o.moreOptions(url) }
    const signedIn = o.signedIn ? "Saves signed in with your Google account" : null
    if (match.failed) return { caption: signedIn ?? "Couldn't check your library, so this page may already be saved.", options: [savePage, saveLinked, more], preferred: -1 }
    const same = match.site?.exact ? match.site.reference : undefined
    const saved = match.saved
    if (intent.path && saved?.page) {
      // A saved address opens its page: the same check that would answer "Already saved" to an add.
      const p = saved.page
      const at = `${saved.reference.domain.replace(/^www\./, "")}${p.path}`
      const site = same ?? saved.reference
      const options: Option[] = [
        { key: "page", icon: <FileIcon />, label: "Open saved page", ...flagged(p, `${pageLabel(p, saved.reference)} · ${at}`, at), trail: hasWarning(p) ? <><TriangleAlertIcon aria-hidden className="size-3.5" /> Open</> : "Open", run: () => (leave(), enterSite(saved.reference.id, `page:${p.id}`)) },
        saveLinked,
        more,
        siteOption(site, leave),
        ...libraryOptions(match, leave, site.id, p.id),
      ]
      return { caption: correctedLine(match, o.searchInstead) ?? signedIn, options, preferred: 0 }
    }
    if (same) {
      const site = siteOption(same, leave)
      const options: Option[] = []
      // A new address saves that page with Enter, whether or not the site is busy (its run waits its turn); the site is the row
      // below. A path already on its way (saved, waiting or being captured) isn't offered again.
      if (intent.path) options.push(...(saved ? [site, saveLinked, more] : isRunning(same) ? [savePage, site, saveLinked, more] : [savePage, saveLinked, more, site]))
      else {
        // The site's address opens the site; its own page is offered when it was never saved (a site first saved from a page).
        options.push(site, ...(saved ? [] : [savePage]), saveLinked, more)
        if (!isRunning(same)) options.push({ key: "again", icon: <PlusIcon />, label: `Re-capture ${same.domain}`, detail: "Captures the whole website again", run: () => o.recapture(same) })
      }
      options.push(...libraryOptions(match, leave, same.id))
      return { caption: correctedLine(match, o.searchInstead) ?? signedIn, options, preferred: 0 }
    }
    const mentions = libraryOptions(match, leave)
    if (mentions[0]) mentions[0] = { ...mentions[0], before: "In your library" }
    return { caption: correctedLine(match, o.searchInstead) ?? signedIn, options: [savePage, saveLinked, more, ...mentions], preferred: 0 }
  }

  if (intent.kind === "refused") return { caption: intent.error, options: [] }

  if (scope) return { caption: intent.kind === "empty" ? `Searches page titles, paths and section names in ${scope.domain}. Remove the chip to search everything.` : null, options: [] }

  if (intent.kind === "words") {
    if (!match) return { caption: null, options: [] }
    if (match.failed) return { caption: "Couldn't search your library. Try again in a moment.", options: [] }
    if (o.filter === "images")
      return { caption: "Matching images are in the gallery.", options: [{ key: "show-all", icon: <SearchIcon />, label: "Search websites and pages", run: o.showAll }] }
    const sites = o.filter === "pages" ? { ...match, sites: [] } : match
    const options = libraryOptions(o.filter === "websites" ? { ...sites, pages: [] } : sites, leave)
    const kind = o.filter === "websites" ? "Websites" : o.filter === "pages" ? "Pages" : null
    const header = kind && o.board ? `${kind} on ${o.board}` : kind ?? (o.board && `On ${o.board}`)
    if (options[0] && header) options[0] = { ...options[0], before: header }
    const none = o.board ? `Nothing on ${o.board} matches.` : "Nothing saved matches. To save a new site, type its address, like stripe.com."
    return { caption: options.length ? correctedLine(match, o.searchInstead) : none, options }
  }

  const upload: Option = {
    key: "upload",
    icon: <ImageIcon />,
    label: o.uploading ? `Uploading ${Math.min(o.uploading.done + 1, o.uploading.total)} of ${o.uploading.total}…` : "Upload images",
    detail: IMAGE_TYPE_NAMES,
    run: o.pickFiles,
  }
  return {
    caption: "Search by site, page title, path or section. Paste a link to save a new site.",
    options: [...(o.recent ?? []).map((s) => siteOption(s, leave)), upload],
  }
}
