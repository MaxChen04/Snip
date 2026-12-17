import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronRightIcon, ClipboardIcon, CornerDownLeftIcon, FileIcon, GlobeIcon, NetworkIcon, XIcon } from "@/components/icons"
import { toast } from "sonner"
import { CollectionPicker } from "@/components/collection-picker"
import { notify } from "@/components/notify"
import { Dialog, DialogContent, DialogTitle, DialogClose, DialogDescription } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { api, DuplicateError, type CaptureMode, type CaptureOptions, type Reference } from "@/lib/api"
import { DESKTOP_WIDTHS } from "../../shared/types"
import { CRAWL_LIMITS, extractUrls, typedUrls } from "@/lib/site-url"
import { cn } from "@/lib/utils"
import { enterSite } from "@/lib/scope"
import { siteNameOf } from "../../shared/labels"
import { covers, useAccounts } from "@/lib/accounts"
import { bareHost } from "@/lib/search-intent"

const MODES: { value: CaptureMode; title: string; description: string; icon: typeof FileIcon }[] = [
  { value: "single", title: "Single page", description: "Just this URL", icon: FileIcon },
  { value: "crawl", title: "Crawl site", description: "Follow same-domain links", icon: NetworkIcon },
]

/**
 * What pasted text puts in the dialog: one link fills the field (the rest of a sentence is dropped), several are added
 * together, and text with no link stays as it was so it can be corrected.
 */
const readLinks = (text: string) => {
  const found = extractUrls(text)
  return found.length > 1 ? { url: "", bulk: found } : { url: found[0]?.href ?? text.trim(), bulk: [] }
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
/** How many websites these links are on: a site's pages are saved into its one website, as the Worker groups them. */
const websitesOf = (urls: URL[]) => new Set(urls.map((u) => bareHost(u.hostname))).size
const shortUrl = (u: URL) => u.hostname + (u.pathname === "/" ? "" : u.pathname) + u.search

export function AddReferenceDialog({
  open,
  onOpenChange,
  onCreated,
  onSaved,
  defaultCollection,
  defaultUrl,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  /** Once every link it was given is saved, so whatever handed them over can let go of them. */
  onSaved?: () => void
  /** Each reference as it is created, including the ones saved before a bulk add fails part way. */
  onCreated?: (r: Reference) => void
  defaultCollection?: string
  defaultUrl?: string
}) {
  // Handed over as it is, because what was typed in the capture card is not a sentence to pick links out of; several
  // valid addresses are added together, as if pasted.
  const initial = useMemo(() => {
    const { urls } = typedUrls(defaultUrl ?? "")
    return urls.length > 1 ? { url: "", bulk: urls } : { url: (defaultUrl ?? "").trim(), bulk: [] }
  }, [defaultUrl])
  const [url, setUrl] = useState(initial.url)
  // Several pasted links are added together, each into its website.
  const [bulk, setBulk] = useState<URL[]>(initial.bulk)
  const [mode, setMode] = useState<CaptureMode>("single")
  const [maxPages, setMaxPages] = useState(25)
  const [selected, setSelected] = useState<string[]>(defaultCollection ? [defaultCollection] : [])
  const [notes, setNotes] = useState("")
  const [showOptions, setShowOptions] = useState(false)
  const [colorScheme, setColorScheme] = useState<"light" | "dark">("light")
  const [desktopWidth, setDesktopWidth] = useState<number>(1440)
  // On by default: once a Google account is added, Google pages are captured with it unless this is unticked.
  const [useAccount, setUseAccount] = useState(true)
  const accounts = useAccounts()
  const [duplicate, setDuplicate] = useState<Reference | null>(null)
  // What the Worker said when it refused the address that was sent.
  const [refused, setRefused] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  // Typed addresses are all added, or none: one that is not an address is said so.
  const typed = useMemo(() => typedUrls(url), [url])
  const links = bulk.length ? bulk : typed.urls
  const error = typed.error ?? refused
  useEffect(() => {
    setDuplicate(null)
    setRefused(null)
  }, [url])
  // Closing unmounts the dialog. A submit still running then finishes sending, but closes nothing: that would close a newer dialog.
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => void (gone.current = true)
  }, [])

  // Only the Mac app's own gallery can use the account, and only on the pages it signs in to.
  const signsIn = (u: URL) => accounts.available && covers(accounts.google, u)
  const offerAccount = links.some(signsIn)
  const optionsFor = (u: URL): CaptureOptions => ({ colorScheme, desktopWidth, signedIn: useAccount && signsIn(u) })
  const body = (u: URL, allowDuplicate = false) => ({
    url: u.href,
    mode,
    maxPages: mode === "crawl" ? maxPages : 1,
    collectionIds: selected,
    notes: notes.trim() || undefined,
    options: optionsFor(u),
    allowDuplicate,
  })

  const submitBulk = async () => {
    let added = 0
    let saved = 0
    // The websites the added links went into, as the Worker answered: two pages of one site are one website.
    const websites = new Set<string>()
    const failed: URL[] = []
    let lastError = ""
    for (const u of links) {
      try {
        const { reference } = await api.addReference(body(u))
        onCreated?.(reference)
        websites.add(reference.id)
        added++
      } catch (err) {
        if (err instanceof DuplicateError) saved++
        else {
          failed.push(u)
          lastError = (err as Error).message
        }
      }
    }
    const summary = [added && `Added ${plural(added, mode === "crawl" ? "link" : "page")} from ${plural(websites.size, "website")}`, saved && `${saved} already saved`].filter(Boolean).join(", ")
    if (added) window.dispatchEvent(new Event("rs:reload"))
    if (failed.length) {
      // Keep the ones that failed in the dialog so they can be retried as they were.
      setUrl("")
      setBulk(failed)
      toast.error(`${summary ? `${summary}. ` : ""}${failed.length} couldn't be added: ${lastError}`)
      return
    }
    if (!gone.current) onOpenChange(false)
    onSaved?.()
    notify(summary)
  }

  const submit = async (e?: React.FormEvent, allowDuplicate = false) => {
    e?.preventDefault()
    if (submitting || !links.length) return
    setSubmitting(true)
    setRefused(null)
    try {
      if (bulk.length || links.length > 1) return await submitBulk()
      const { reference: ref } = await api.addReference(body(links[0], allowDuplicate))
      onCreated?.(ref)
      window.dispatchEvent(new Event("rs:reload"))
      if (!gone.current) onOpenChange(false)
      onSaved?.()
      notify(mode === "crawl" ? `Crawling ${links[0].hostname}` : "Added 1 reference", {
        action: { label: "View", onClick: () => enterSite(ref.id) },
      })
    } catch (err) {
      if (err instanceof DuplicateError) setDuplicate(err.existing)
      else setRefused((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  const take = (text: string) => {
    const next = readLinks(text)
    setUrl(next.url)
    setBulk(next.bulk)
  }

  const paste = async () => {
    try {
      take(await navigator.clipboard.readText())
    } catch {
      /* clipboard blocked: the field is still focusable */
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent initialFocus={field} showCloseButton={false} className="flex max-h-[calc(100svh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[460px]">
        <form onSubmit={submit} className="flex min-h-0 flex-col">
          <div className="flex items-center justify-between px-5 pt-5 pb-4">
            <DialogTitle className="text-base font-medium">New reference</DialogTitle>
            <DialogDescription className="sr-only">Paste a website; your capture agent saves screenshots, styles and animations.</DialogDescription>
            <DialogClose className="press -mr-1.5 grid size-7 place-items-center rounded-md text-ink-10 hover:bg-ink-3 hover:text-foreground active:scale-[0.92]" aria-label="Close">
              <XIcon className="size-4" />
            </DialogClose>
          </div>

          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-4">
            {/* URL, or several pasted at once */}
            {bulk.length ? (
              <div className="well flex flex-col gap-2 rounded-lg p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium">
                    {plural(bulk.length, "link")} · {plural(websitesOf(bulk), "website")}
                  </span>
                  <button type="button" onClick={() => setBulk([])} className="press text-2xs text-ink-11 hover:text-foreground">
                    Clear
                  </button>
                </div>
                <ul className="flex max-h-32 flex-col gap-1.5 overflow-y-auto">
                  {bulk.map((u) => (
                    <li key={u.href} className="flex items-center gap-2 text-xs text-ink-11">
                      <GlobeIcon className="size-5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{shortUrl(u)}</span>
                      <button type="button" aria-label={`Remove ${shortUrl(u)}`} onClick={() => setBulk((b) => b.filter((x) => x.href !== u.href))} className="press ml-auto grid size-5 shrink-0 place-items-center rounded-full text-ink-10 hover:text-foreground">
                        <XIcon className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="text-2xs text-ink-10">Links on the same website are saved into it together. Ones already saved are skipped.</p>
              </div>
            ) : (
            <div>
              <label className="well flex h-12 items-center gap-3 rounded-lg px-3.5">
                <GlobeIcon className="size-5 shrink-0 text-muted-foreground" />
                <input
                  ref={field}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Website URL"
                  placeholder="Paste one or more website URLs"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onPaste={(e) => {
                    const text = e.clipboardData.getData("text")
                    if (!extractUrls(text).length) return
                    e.preventDefault()
                    take(text)
                  }}
                  className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-ink-10"
                />
                {url ? (
                  <button type="button" onClick={() => setUrl("")} aria-label="Clear" className="press grid size-6 place-items-center rounded-full bg-control text-ink-10 shadow-button hover:text-foreground active:scale-[0.92]">
                    <XIcon className="size-3" />
                  </button>
                ) : (
                  <button type="button" onClick={paste} className="tactile press flex h-7 items-center gap-1 rounded-full pr-2.75 pl-2.25 text-xs font-medium">
                    <ClipboardIcon className="size-3.5 text-ink-9" /> Paste
                  </button>
                )}
              </label>
              {duplicate ? (
                <div className="mt-2 flex items-center gap-2 rounded-lg bg-ink-2 px-3 py-2 text-xs dark:bg-ink-3">
                  <span className="min-w-0 flex-1 truncate text-ink-11">
                    Already saved as <span className="font-medium text-foreground">{siteNameOf(duplicate)}</span>
                  </span>
                  <button type="button" onClick={() => { onOpenChange(false); enterSite(duplicate.id) }} className="tactile press h-7 rounded-full px-2.75 font-medium">
                    Open
                  </button>
                  <button type="button" onClick={() => submit(undefined, true)} className="press h-7 rounded-full px-2 font-medium text-ink-11 hover:text-foreground">
                    Re-capture
                  </button>
                </div>
              ) : (
              <p className={cn("mt-1.5 min-h-4 px-1 text-2xs text-ink-10", error && "text-(--red-11)")}>
                {error ??
                  (mode === "crawl"
                    ? `Follows links on ${links.length === 1 ? links[0].hostname : "the same domain"}, desktop and mobile`
                    : "Desktop and mobile screenshots, styles and motion")}
              </p>
              )}
            </div>
            )}

            {/* Mode */}
            <div role="radiogroup" aria-label="Capture" className="grid grid-cols-2 gap-2">
              {MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  role="radio"
                  aria-checked={mode === m.value}
                  onClick={() => setMode(m.value)}
                  className={cn(
                    "press relative flex flex-col items-start gap-0.5 rounded-lg bg-ink-2 p-3 text-left transition-colors hover:bg-ink-3 active:scale-[0.99] dark:bg-ink-3 dark:hover:bg-ink-4",
                    mode === m.value && "bg-ink-3 dark:bg-ink-4 dark:shadow-[0_0_0_0.5px_var(--ink-8)]",
                  )}
                >
                  <m.icon className="mb-2 size-4 text-ink-11" />
                  <span className="text-xs font-medium">{m.title}</span>
                  <span className="text-2xs text-ink-11">{m.description}</span>
                  {/* The filled mark, not the fill, tells selected from hovered. */}
                  <span
                    aria-hidden
                    className={cn(
                      "absolute top-3 right-3 grid size-[18px] place-items-center rounded-full ring-[1.5px] ring-ink-6 ring-inset",
                      mode === m.value && "bg-surface-top ring-0 shadow-button dark:bg-ink-6",
                    )}
                  >
                    {mode === m.value && <span className="size-2 rounded-full bg-ink-12" />}
                  </span>
                </button>
              ))}
            </div>

            {mode === "crawl" && (
              <div className="flex items-center gap-2.5 px-1">
                <span className="text-xs text-ink-11">Up to</span>
                <div className="tactile-track flex">
                  {CRAWL_LIMITS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setMaxPages(n)}
                      className={cn(
                        "press h-7 min-w-11 rounded-full px-2.5 text-xs font-medium text-ink-11 tabular-nums hover:text-foreground",
                        maxPages === n && "tactile-chosen",
                      )}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-ink-11">pages</span>
              </div>
            )}

            {/* Note */}
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={2000}
              rows={2}
              aria-label="Note"
              placeholder="Note (optional): what to borrow from it"
              className="well min-h-14 w-full resize-none rounded-lg px-3 py-2.5 text-sm outline-none placeholder:text-ink-10 pointer-coarse:text-base"
            />

            {offerAccount && (
              <label className="flex cursor-pointer items-start gap-2.5 px-1">
                <input type="checkbox" checked={useAccount} onChange={(e) => setUseAccount(e.target.checked)} className="mt-0.5 size-3.5 accent-(--ink-12)" />
                <span className="grid">
                  <span className="text-xs">Use my Google account</span>
                  <span className="text-2xs text-ink-10">Captures the page as you see it signed in. Agents and exports skip it until you allow it.</span>
                </span>
              </label>
            )}

            {/* Capture options */}
            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                aria-expanded={showOptions}
                onClick={() => setShowOptions((o) => !o)}
                className="press flex items-center gap-1 self-start px-1 text-xs font-medium text-ink-11 hover:text-foreground"
              >
                <ChevronRightIcon className={cn("size-3.5 transition-transform", showOptions && "rotate-90")} />
                Capture options
                {!showOptions && (colorScheme === "dark" || desktopWidth !== 1440) && (
                  <span className="font-normal text-ink-10">
                    · {[colorScheme === "dark" && "Dark", desktopWidth !== 1440 && `${desktopWidth}px`].filter(Boolean).join(", ")}
                  </span>
                )}
              </button>
              {showOptions && (
                <div className="flex flex-col gap-2.5 px-1">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-ink-11">Color scheme</span>
                    <div className="tactile-track flex">
                      {(["light", "dark"] as const).map((v) => (
                        <button key={v} type="button" onClick={() => setColorScheme(v)} className={cn("press h-7 min-w-14 rounded-full px-2.5 text-xs font-medium text-ink-11 capitalize hover:text-foreground", colorScheme === v && "tactile-chosen")}>
                          {v}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-ink-11">Desktop width</span>
                    <div className="tactile-track flex">
                      {DESKTOP_WIDTHS.map((w) => (
                        <button key={w} type="button" onClick={() => setDesktopWidth(w)} className={cn("press h-7 min-w-14 rounded-full px-2.5 text-xs font-medium text-ink-11 tabular-nums hover:text-foreground", desktopWidth === w && "tactile-chosen")}>
                          {w}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Boards */}
            <div className="flex min-h-0 flex-col gap-1.5">
              <span className="px-1 text-xs font-medium text-ink-11">Save to</span>
              <CollectionPicker
                className="max-h-56"
                selected={selected}
                onToggle={(id, on) => setSelected((s) => (on ? [...new Set([...s, id])] : s.filter((x) => x !== id)))}
              />
            </div>
          </div>

          <div className="border-t-[0.5px] border-border p-3">
            <button
              type="submit"
              disabled={!links.length || submitting}
              className="press flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-sm font-medium tracking-[-0.01em] text-primary-foreground shadow-primary hover:bg-(--primary-hover) disabled:opacity-60 disabled:active:scale-100 dark:disabled:bg-ink-4 dark:disabled:text-ink-8 dark:disabled:opacity-100 dark:disabled:shadow-none"
            >
              {submitting ? <Spinner aria-hidden className="size-3.5" /> : null}
              {submitting ? "Saving…" : links.length > 1 ? `Save ${links.length} links` : mode === "crawl" ? "Crawl and save" : "Save reference"}
              {!submitting && (
                <kbd className="grid size-[18px] place-items-center rounded-xs bg-primary-foreground/15">
                  <CornerDownLeftIcon className="size-3" />
                </kbd>
              )}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
