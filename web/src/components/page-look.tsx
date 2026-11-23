import { useEffect, useMemo, useRef, useState } from "react"
import { MonitorIcon, SmartphoneIcon } from "@/components/icons"
import { Segmented } from "@/components/top-bar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { fileUrl, type Page } from "@/lib/api"
import { readPref, writePref } from "@/lib/prefs"
import { cn } from "@/lib/utils"
import type { PageSection } from "../../shared/types"
import type { PageView } from "../../shared/selection"

type Scheme = NonNullable<PageView["scheme"]>

// How a page's screenshot is shown in the item inspector, in its popup and in full screen: the switches above the preview,
// and the clips Live plays over the screenshot.

const LIVE_KEY = "snip.viewer.live"
const SCHEME_KEY = "snip.viewer.scheme"

/**
 * Live plays each moving section's clip over the screenshot; the other color scheme swaps in its own screenshot.
 * Clips are recorded only in the scheme the page was captured in, so they cannot play over the other one:
 * while the other scheme shows, nothing plays and Live reads Static. Choosing the other scheme saves that
 * choice and leaves the Live choice alone, so coming back to the captured scheme plays again. Choosing Live
 * while the other scheme shows brings back the captured scheme for this page only: the saved scheme is not
 * written, the next page opens in it again, and so does this one if you step away and return. Clicking the
 * scheme toggle on that page saves the choice and ends the hold.
 * `desktop` is false while a viewer shows the mobile screenshot, which has neither.
 */
export function usePageLook(page: Page | undefined, desktop: boolean, savedScheme?: Scheme) {
  // A page whose site has a theme for the other color scheme carries it as altScheme (desktop only).
  const alt = page?.altScheme ?? null
  const captured: Scheme | undefined = alt ? (alt.scheme === "dark" ? "light" : "dark") : undefined
  const [defaultScheme] = useState(() => readPref<string>(SCHEME_KEY, ""))
  const [schemeOverride, setSchemeOverride] = useState<string>()
  const schemePref = schemeOverride ?? savedScheme ?? defaultScheme
  // The page that Live pulled back to its captured scheme. Keyed by page, so another page never inherits it.
  const [heldFor, setHeldFor] = useState<string | null>(null)
  useEffect(() => setHeldFor(null), [page?.id])
  const prefersAlt = !!alt && heldFor !== page?.id && schemePref === alt.scheme
  const showAlt = desktop && prefersAlt

  // Off by default for people who ask for less motion.
  const [live, setLiveState] = useState(() => readPref(LIVE_KEY, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "0" : "1") === "1")
  // Clips load the first time Live is on, then stay: Static pauses them where they are, so the motion stops in place.
  const [clipsLoaded, setClipsLoaded] = useState(live)
  const setLive = (v: boolean) => {
    setLiveState(v)
    if (v) setClipsLoaded(true)
    writePref(LIVE_KEY, v ? "1" : "0")
  }
  // Neighbouring sections recorded together share one clip: draw each clip once, at its own top edge.
  const sections = page?.sections
  const clips = useMemo(
    () =>
      [...new Map((sections ?? []).flatMap((s) => (s.live ? [[s.live.key, { key: s.live.key, y: s.live.y ?? s.y, height: s.live.height }] as const] : []))).values()].map((c) => ({
        ...c,
        // A clip is at most a viewport tall. Where its sections run on below it, its bottom edge fades into the screenshot.
        feather: Math.max(...sections!.filter((s) => s.live?.key === c.key).map((s) => s.y + s.height)) - (c.y + c.height) > 8,
      })),
    [sections],
  )
  const hasClips = desktop && clips.length > 0
  const playing = hasClips && live && !showAlt

  return {
    /** The other scheme's capture while it is showing, otherwise null. */
    alt: showAlt ? alt : null,
    selectedScheme: prefersAlt ? alt.scheme : captured,
    capturedScheme: captured,
    clips,
    /** The clips are on the screenshot (once Live has been on); `playing` says whether they move. */
    shown: hasClips && clipsLoaded && !showAlt,
    playing,
    /** A section's image: the other scheme's crop while that shows, where it has one. */
    sectionKey: (s: PageSection, i: number) => (showAlt ? alt.sectionKeys[i] : null) ?? s.key,
    scheme:
      desktop && alt
        ? {
            value: showAlt ? alt.scheme : captured!,
            onChange: (v: string) => {
              if (v === (showAlt ? alt.scheme : captured)) return
              setSchemeOverride(v)
              writePref(SCHEME_KEY, v)
              setHeldFor(null)
            },
          }
        : null,
    live:
      hasClips
        ? {
            value: playing ? "live" : "static",
            onChange: (v: string) => {
              if (v === (playing ? "live" : "static")) return
              setLive(v === "live")
              if (v === "live" && showAlt) setHeldFor(page!.id)
            },
          }
        : null,
  }
}

export type PageLook = ReturnType<typeof usePageLook>

/** The switches above a page's preview share one size. */
const switchSize = "[&_button]:h-7 [&_button]:px-3 pointer-coarse:[&_button]:h-11 pointer-coarse:[&_button]:min-w-11"

export type Device = "desktop" | "mobile"

/** The desktop or the mobile screenshot. */
export function DeviceSwitch({ value, onChange }: { value: Device; onChange: (d: Device) => void }) {
  return (
    <Segmented<Device>
      value={value}
      onChange={onChange}
      className={switchSize}
      options={[
        { value: "desktop", title: "Desktop", label: <span className="flex items-center gap-1.5"><MonitorIcon className="size-3.5" /><span className="max-sm:sr-only">Desktop</span></span> },
        { value: "mobile", title: "Mobile", label: <span className="flex items-center gap-1.5"><SmartphoneIcon className="size-3.5" /><span className="max-sm:sr-only">Mobile</span></span> },
      ]}
    />
  )
}

/** Why nothing can play: said by the greyed-out Live option, with the one thing that would help, if any. */
export type LiveReason = { title: string; text: string; action?: React.ReactNode }

/**
 * Static or Live, shown for every page at the same place and size. Where nothing can play, Live is greyed out and inert,
 * and hovering, keyboard-focusing or tapping it opens a popover that says why.
 */
export function LiveSwitch({ look, reason, onCapturedScheme }: { look: PageLook; reason: LiveReason | null; onCapturedScheme: (scheme: Scheme) => void }) {
  const [open, setOpen] = useState(false)
  const unavailable = !!reason
  useEffect(() => {
    if (!unavailable) setOpen(false)
  }, [unavailable])
  return (
    <Segmented
      value={look.live?.value ?? "static"}
      onChange={(v) => {
        look.live?.onChange(v)
        if (v === "live" && look.alt && look.capturedScheme) onCapturedScheme(look.capturedScheme)
      }}
      className={switchSize}
      options={[
        { value: "static", label: "Static", title: "Static screenshot" },
        reason
          ? {
              value: "live",
              label: "Live",
              disabled: true,
              description: reason.title,
              wrap: (button) => (
                <Popover open={open} onOpenChange={setOpen}>
                  <PopoverTrigger render={button} openOnHover delay={150} closeDelay={150} onFocus={(e) => e.currentTarget.matches(":focus-visible") && setOpen(true)} />
                  <PopoverContent aria-label={reason.title} align="start" initialFocus={false} className="w-64 gap-1.5 p-3 max-md:w-72">
                    <p className="text-sm leading-5 text-ink-12 max-md:text-[15px]">{reason.title}</p>
                    <p className="text-xs leading-4 text-pretty text-ink-11 max-md:text-[15px] max-md:leading-5">{reason.text}</p>
                    {reason.action}
                  </PopoverContent>
                </Popover>
              ),
            }
          : { value: "live", label: "Live", title: "Play sections that move, as recorded" },
      ]}
    />
  )
}

/** Light or Dark, when the page's site has a theme for the other color scheme. */
export function SchemeSwitch({ look, onChange }: { look: PageLook; onChange: (scheme: Scheme) => void }) {
  if (!look.scheme) return null
  return (
    <Segmented<Scheme>
      value={look.scheme.value}
      onChange={(v) => {
        if (look.scheme?.value === v) return
        look.scheme?.onChange(v)
        onChange(v)
      }}
      className={switchSize}
      options={[
        { value: "light", label: "Light", title: "Light mode" },
        { value: "dark", label: "Dark", title: "Dark mode" },
      ]}
    />
  )
}

/** The page's clips, laid over its screenshot at their own positions. Goes inside the box that wraps the image. */
export function LiveClips({ page, look }: { page: Page; look: PageLook }) {
  const height = page.desktopHeight
  if (!look.shown || !height) return null
  return look.clips.map((c) => (
    <LiveClip
      key={c.key}
      src={fileUrl(c.key)!}
      playing={look.playing}
      feather={c.feather}
      style={{ top: `${(c.y / height) * 100}%`, height: `${(c.height / height) * 100}%` }}
    />
  ))
}

/** The element that scrolls this one. An observer only honors its margin when this is its root. */
const scrollParent = (el: HTMLElement) => {
  for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p
  return null
}

/**
 * One section's recorded clip, laid over its place in the screenshot. Its source is attached once it is within a
 * screen of the visible area, and kept: a long page fetches only the clips you get near, and scrolling away and
 * back loads nothing again. Plays only while on screen and `playing`; otherwise it holds its frame. Hidden until
 * its first frame is decoded, then faded in, and only then played: captures paste that frame into the screenshot,
 * so the swap shows nothing and the motion starts from the still.
 */
function LiveClip({ src, style, playing, feather }: { src: string; style: React.CSSProperties; playing: boolean; feather: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  const [near, setNear] = useState(false)
  const [ready, setReady] = useState(false)
  const shown = useRef(false)
  const visible = useRef(false)
  const want = useRef(playing)
  want.current = playing
  const sync = () => {
    const video = ref.current
    if (!video) return
    if (shown.current && visible.current && want.current) video.play().catch(() => {})
    else video.pause()
  }
  useEffect(() => {
    const video = ref.current!
    const root = scrollParent(video)
    let load: IntersectionObserver | undefined
    let io: IntersectionObserver | undefined
    // Until the screenshot has loaded the clips sit squeezed into a box with no height, all at its top, and would all
    // count as near. Start watching once they have a real size.
    const size = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.height <= 0) return
      size.disconnect()
      load = new IntersectionObserver(([e]) => {
        if (!e?.isIntersecting) return
        setNear(true)
        load!.disconnect()
      }, { root, rootMargin: "100% 0px" })
      io = new IntersectionObserver(([e]) => {
        visible.current = !!e?.isIntersecting
        sync()
      }, { root, rootMargin: "200px" })
      load.observe(video)
      io.observe(video)
    })
    size.observe(video)
    return () => {
      size.disconnect()
      load?.disconnect()
      io?.disconnect()
    }
  }, [])
  useEffect(sync, [playing])
  useEffect(() => {
    if (!ready) return
    const t = setTimeout(() => {
      shown.current = true
      sync()
    }, 200) // the fade below
    return () => clearTimeout(t)
  }, [ready])
  return (
    <video
      ref={ref}
      src={near ? src : undefined}
      muted
      loop
      playsInline
      preload="auto"
      aria-hidden
      onLoadedData={() => setReady(true)}
      className={cn(
        "pointer-events-none absolute inset-x-0 w-full object-cover object-top transition-opacity duration-200",
        ready ? "opacity-100" : "opacity-0",
        feather && "[mask-image:linear-gradient(to_bottom,black_calc(100%-48px),transparent)]",
      )}
      style={style}
    />
  )
}

/** Marks a section that moves. */
export function LiveTag() {
  return (
    <span className="font-medium text-primary" title="This section moves; turn on Live to play it">
      Live
    </span>
  )
}
