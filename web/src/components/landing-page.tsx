import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react"
import { ArrowRight, PlusIcon } from "@/components/site/site-icons"
import { HeroAppWindow } from "@/components/site/hero-app-window"
import { WatchPoster } from "@/components/site/watch-poster"
import { cn } from "@/lib/utils"
import { PUBLIC_SITE } from "@/lib/site"
import { display, docsHref, gutter, Mascot, Nav, PaperButton, PrimaryButton, SiteFooter } from "@/components/site/site-chrome"
import { faqs, galleryComparison } from "@/site/seo-copy"

const art = (name: string) => `/site/${name}`

const lede = "text-[17px] leading-[1.55] text-(--play-ink-soft) md:text-lg"
const panelGutter = "site-gutter is-panel"
// Section title scale: 360 / 375–413 / 414+ phones, then desktop.
const sectionTitle = "text-[36px] min-[375px]:text-[40px] min-[414px]:text-[44px] md:text-[64px]"
const sectionPad = "pt-20 min-[375px]:pt-24 min-[414px]:pt-28 md:pt-[168px]"

export function LandingPage() {
  return (
    <div className="snip-site min-h-svh overflow-x-clip">
      <Nav />
      <main>
        <Hero />
        <WorksWith />
        <Statement />
        <Keepsakes />
        <Watch />
        <Places />
        <Comparison />
        <Faq />
      </main>
      <Closing />
      <SiteFooter />
    </div>
  )
}

const intro = "[font-family:var(--intro-display)]"

function AgentChip({ logo, name, size = "md" }: { logo: ReactNode; name: string; size?: "sm" | "md" }) {
  return (
    <span
      className={cn(
        "items-center gap-[5px] rounded-[7px] bg-(--ink-3) align-middle whitespace-nowrap text-(--dev-pencil)",
        intro,
        size === "sm" ? "mx-px inline-flex h-[25px] pr-2 pl-1.5 text-[15px] font-[550]" : "lift inline-flex h-8 gap-1.5 rounded-lg pr-2.5 pl-2 text-[15px] font-[550] md:h-[30px]",
      )}
    >
      {logo}
      {name}
    </span>
  )
}

const ClaudeLogo = ({ s = 15 }: { s?: number }) => <img src={art("claude.svg")} alt="" width={s} height={s} loading="lazy" decoding="async" />
const CodexLogo = ({ s = 15 }: { s?: number }) => <img src={art("codex.svg")} alt="" width={s} height={s} loading="lazy" decoding="async" />
const CursorLogo = ({ s = 13 }: { s?: number }) => (
  <svg viewBox="0 0 24 24" width={s} height={s} fill="currentColor" aria-hidden="true">
    <path d="M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23" />
  </svg>
)
const OpenCodeLogo = () => (
  <svg viewBox="128 96 256 320" width={13} height={16} aria-hidden="true">
    <path d="M320 224V352H192V224H320Z" fill="#cfceca" />
    <path fillRule="evenodd" clipRule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" fill="currentColor" />
  </svg>
)

function Hero() {
  return (
    <section id="top" className="flex flex-col items-center">
      <div className={cn("flex w-full flex-col items-center pt-6 pb-10 text-center min-[414px]:pt-8 min-[414px]:pb-12 md:pt-2 md:pb-16", gutter)}>
        <div className="pixel-pill is-ivory flex items-center gap-2 px-3.5 pt-2 pb-2.5 md:gap-2.5 md:px-4 md:pt-[9px] md:pb-[11px]">
          <span className={cn(intro, "text-[13px] leading-none font-medium text-(--play-ink-soft) md:text-sm")}>available on</span>
          <span className={cn(intro, "flex items-center gap-1.5 text-[13px] leading-none font-[450] md:text-sm")}>
            <svg viewBox="0 0 384 512" className="size-3.5" fill="currentColor" aria-hidden="true">
              <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
            </svg>
            macOS
          </span>
        </div>

        <h1 className={cn(intro, "mt-6 flex items-center justify-center gap-2.5 text-[50px] leading-[0.95] font-[450] tracking-[-0.052em] whitespace-nowrap min-[375px]:text-[54px] min-[390px]:text-[56px] min-[414px]:text-[64px] md:mt-[30px] md:gap-3.5 md:text-[92px]")}>
          <span>Meet Snip</span>
          <HeadlineMascot />
        </h1>

        <p className={cn(intro, "mt-5 max-w-[788px] text-[16px] leading-[1.75] font-[450] text-balance text-(--play-ink-soft) min-[414px]:mt-6 min-[414px]:text-[17px] md:mt-[22px] md:text-[17.5px] md:leading-[1.85]")}>
          A local-first agentic design gallery for the{" "}
          <span className="hidden sm:inline">
            <AgentChip size="sm" logo={<ClaudeLogo />} name="Claude Code" />, <AgentChip size="sm" logo={<CodexLogo />} name="Codex" /> or{" "}
            <AgentChip size="sm" logo={<CursorLogo />} name="Cursor" />
          </span>
          {/* Phones get plain names: chips wrap badly in a 320 px column. */}
          <span className="sm:hidden">Claude Code, Codex or Cursor</span> you already use. Snip captures the websites
          you admire, including their pages, styles, tokens and motion, and serves them over a local design gallery MCP.
        </p>

        <div className="relative mt-7 flex w-full flex-col gap-2.5 sm:mt-[30px] sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:justify-center">
          <CutLine />
          <PrimaryButton className="max-sm:h-12" />
          <PaperButton href={PUBLIC_SITE ? docsHref : "/guide#setup"} className="max-sm:h-12">
            How to install
          </PaperButton>
        </div>
      </div>

      <div className={cn("w-full", panelGutter)}>
        <div className="relative mx-auto flex max-w-[1312px] justify-center overflow-clip rounded-[24px] px-3 pt-[72px] pb-3 sm:px-8 sm:pb-8 md:rounded-[36px] md:pt-[150px] md:pb-[38px] lg:px-[116px]">
          {/* The hero scene is the LCP image: a real <picture>, discovered in the HTML, decoded at high priority. */}
          <picture>
            <source
              type="image/avif"
              srcSet="/site/hero-scene-640.avif 640w, /site/hero-scene-960.avif 960w, /site/hero-scene-1280.avif 1280w, /site/hero-scene-1920.avif 1920w"
              sizes="(min-width: 1440px) 1312px, 100vw"
            />
            <img
              src="/site/hero-scene-1920.webp"
              srcSet="/site/hero-scene-640.webp 640w, /site/hero-scene-960.webp 960w, /site/hero-scene-1280.webp 1280w, /site/hero-scene-1920.webp 1920w"
              sizes="(min-width: 1440px) 1312px, 100vw"
              alt=""
              aria-hidden="true"
              width={1920}
              height={1200}
              loading="eager"
              fetchPriority="high"
              decoding="sync"
              className="pointer-events-none absolute inset-0 size-full object-cover object-bottom"
            />
          </picture>
          <img src={art("cloud-blush.webp")} alt="" aria-hidden="true" width={240} height={80} loading="eager" decoding="async" fetchPriority="low" className="drift absolute top-6 left-[4.5%] w-[120px] md:top-11 md:w-[200px]" />
          <img src={art("cloud-lemon.webp")} alt="" aria-hidden="true" width={240} height={80} loading="eager" decoding="async" fetchPriority="low" className="drift is-slow absolute top-5 right-[7%] w-[110px] md:top-7 md:w-[168px]" />
          <img src={art("cloud-pocket.webp")} alt="" aria-hidden="true" width={420} height={96} loading="lazy" decoding="async" fetchPriority="low" className="drift absolute top-[86px] right-[27%] hidden w-[150px] md:block" />
          <div className="relative flex h-[420px] w-full max-w-[1080px] flex-col min-[375px]:h-[430px] min-[390px]:h-[440px] min-[414px]:h-[480px] sm:aspect-[1080/592] sm:h-auto">
            <HeroAppWindow />
          </div>
        </div>
        <p className="mx-auto mt-3 max-w-[1312px] text-center [font-family:var(--gallery-mono)] text-xs text-balance text-(--play-ink-soft)">
          <span className="[@media(pointer:coarse)]:hidden">Hover to lens, click a site to frame it, press / to search.</span>
          <span className="hidden [@media(pointer:coarse)]:inline">Tap a save to lens it. Tap a site to frame it.</span>
        </p>
      </div>
    </section>
  )
}

/** The headline mascot leans toward the pointer and hops when clicked. Plain rAF + CSS, no motion library. */
function HeadlineMascot() {
  const ref = useRef<HTMLButtonElement>(null)
  const lean = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!matchMedia("(pointer: fine)").matches || matchMedia("(prefers-reduced-motion: reduce)").matches) return
    let frame = 0
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const r = ref.current?.getBoundingClientRect()
        if (r && lean.current) lean.current.style.rotate = `${Math.max(-12, Math.min(12, (e.clientX - (r.left + r.width / 2)) / 40))}deg`
      })
    }
    window.addEventListener("pointermove", onMove, { passive: true })
    return () => {
      window.removeEventListener("pointermove", onMove)
      cancelAnimationFrame(frame)
    }
  }, [])
  return (
    <button
      ref={ref}
      type="button"
      aria-label="Say hi to Snip"
      className="relative size-14 shrink-0 cursor-pointer rounded-xl outline-none transition-transform duration-200 ease-(--spring) hover:scale-[1.08] active:-translate-y-2 active:scale-90 focus-visible:ring-2 focus-visible:ring-(--dev-blue) md:size-24"
    >
      <span ref={lean} className="block size-full">
        <Mascot className="size-full" />
      </span>
    </button>
  )
}

/** Dotted cut line beside the hero buttons. Near the pointer the scissors follow it, and the line starts to march. */
function CutLine() {
  const ref = useRef<HTMLDivElement>(null)
  const scissors = useRef<HTMLImageElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!matchMedia("(pointer: fine)").matches || matchMedia("(prefers-reduced-motion: reduce)").matches) return
    let frame = 0
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const el = ref.current
        const row = el?.parentElement?.getBoundingClientRect()
        if (!el || !row || !scissors.current) return
        const gap = Math.hypot(Math.max(row.left - e.clientX, 0, e.clientX - row.right), Math.max(row.top - e.clientY, 0, e.clientY - row.bottom))
        const close = gap < 160
        setNear((was) => (was === close ? was : close))
        const box = el.getBoundingClientRect()
        const nx = close ? Math.max(-24, Math.min(130, e.clientX - box.left - 15)) : 0
        const ny = close ? Math.max(-16, Math.min(46, e.clientY - box.top - 17)) : 0
        scissors.current.style.translate = `${nx}px ${ny}px`
        scissors.current.style.rotate = `${close ? -24 + (nx / 130) * 34 : -24}deg`
      })
    }
    window.addEventListener("pointermove", onMove, { passive: true })
    return () => {
      window.removeEventListener("pointermove", onMove)
      cancelAnimationFrame(frame)
    }
  }, [])
  return (
    <div ref={ref} aria-hidden="true" className={cn("cut-line pointer-events-none absolute top-[calc(50%-44px)] right-full mr-3 hidden h-[72px] w-[156px] lg:block", near && "is-near")}>
      <svg viewBox="0 0 156 72" fill="none" className="absolute inset-0 size-full text-(--dev-pencil) opacity-50">
        <path d="M26 20 C 62 6, 98 66, 152 46" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="3 6" />
      </svg>
      <img
        ref={scissors}
        src={art("scissors.webp")}
        alt=""
        width={128}
        height={144}
        loading="eager"
        decoding="async"
        className="absolute top-0 left-0 h-[34px] w-[30px] transition-transform duration-200 ease-(--spring) [image-rendering:pixelated]"
      />
    </div>
  )
}

function WorksWith() {
  return (
    <section aria-label="Works with" className={cn("flex justify-center pt-10 min-[414px]:pt-12 md:pt-10", gutter)}>
      <div className="site-reveal flex flex-wrap items-center justify-center gap-2 md:gap-x-3">
        <span className="mb-1 basis-full text-center [font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.6px] text-(--play-ink-soft) uppercase md:mr-1 md:mb-0 md:basis-auto md:text-[13px]">
          Works with
        </span>
        {[
          [<ClaudeLogo s={16} key="c" />, "Claude Code"],
          [<CodexLogo s={16} key="x" />, "Codex"],
          [<OpenCodeLogo key="o" />, "OpenCode"],
          [<CursorLogo s={14} key="u" />, "Cursor"],
        ].map(([logo, name]) => (
          <span key={name as string}>
            <AgentChip logo={logo} name={name as string} />
          </span>
        ))}
        <span className={cn(intro, "mt-1 basis-full text-center text-[15px] font-[450] whitespace-nowrap text-(--play-ink-soft) md:mt-0 md:ml-1 md:basis-auto")}>
          or any MCP client
        </span>
      </div>
    </section>
  )
}

function InlineArt({ src, className, width, height }: { src: string; className: string; width: number; height: number }) {
  return <img src={src} alt="" aria-hidden="true" width={width} height={height} loading="lazy" decoding="async" className={cn("mx-1.5 inline-block align-middle transition-transform duration-300 ease-(--spring) hover:scale-110 hover:-rotate-6", className)} />
}

function Statement() {
  return (
    <section className={cn("flex justify-center py-16 min-[375px]:py-20 min-[414px]:py-24 md:py-[168px]", gutter)}>
      <p className="site-reveal max-w-[1120px] [font-family:var(--play-display)] text-[28px] leading-[1.22] font-semibold tracking-[-0.032em] text-pretty min-[375px]:text-[30px] min-[390px]:text-[32px] min-[414px]:text-[36px] md:text-[44px] lg:text-[54px]">
        Hand Snip a link <InlineArt src={art("globe.svg")} width={64} height={64} className="h-[1.1em] w-[1.1em] [image-rendering:pixelated]" /> and it captures each page in its own browser{" "}
        <InlineArt src={art("monitor.webp")} width={157} height={180} className="h-[1.15em] w-auto" />, then files the styles and the motion in a library{" "}
        <InlineArt src={art("notebook.webp")} width={248} height={180} className="h-[1.15em] w-auto" /> your agent can read.
      </p>
    </section>
  )
}

const keepsakes = [
  ["keep-camera.webp", "Screenshots and a copy", "Full-page shots at 1440 and 390 pixels wide, the other color scheme when the site has one, and a self-contained HTML snapshot."],
  ["keep-bands.webp", "Sections", "The page cut into its bands, header to footer, each with its own crop and a short recorded clip when it moves."],
  ["keep-palette.webp", "Styles", "The colors, fonts, font sizes, spacing, radii, shadows and transitions the page really uses, ranked, plus every CSS variable."],
  ["keep-film.webp", "Motion", "A scroll recording, up to six hover recordings, and the durations and easings the browser logged as the page moved."],
]

function Keepsakes() {
  return (
    <section id="capture" className={cn("scroll-mt-20", panelGutter)}>
      <div className="relative mx-auto flex max-w-[1312px] justify-center overflow-clip rounded-[24px] px-3 pt-8 pb-40 sm:px-6 md:rounded-[36px] md:pt-20 md:pb-[220px]">
        <img
          src={art("jobs-scene.webp")}
          alt=""
          aria-hidden="true"
          width={1536}
          height={1024}
          loading="lazy"
          decoding="async"
          fetchPriority="low"
          className="pointer-events-none absolute inset-0 size-full object-cover object-bottom"
        />
        <div className="pixel-box relative z-10 flex w-full max-w-[1040px] flex-col gap-8 px-5 py-8 md:gap-10 md:px-14 md:py-[52px]">
          <div className="flex flex-col gap-3">
            <h2 className={cn(display, "text-[30px] leading-none tracking-[-0.038em] min-[375px]:text-[34px] min-[414px]:text-[38px] md:text-6xl")}>What Snip keeps on each page.</h2>
            <p className={cn(lede, "max-w-[640px] max-md:text-base")}>Four kinds of material come back with every capture, and they stay in your library after the live site changes.</p>
          </div>
          <ul className="grid grid-cols-1 gap-x-12 gap-y-6 md:grid-cols-2 md:gap-y-8">
            {keepsakes.map(([icon, title, body]) => (
              <li key={title} className="group flex items-start gap-4 md:gap-5">
                <img
                  src={art(icon)}
                  alt=""
                  width={192}
                  height={192}
                  loading="lazy"
                  decoding="async"
                  className="size-16 shrink-0 transition-transform duration-300 ease-(--spring) [image-rendering:pixelated] group-hover:-translate-y-1 group-hover:-rotate-6 md:size-24"
                />
                <div className="flex flex-col gap-1 md:gap-1.5 md:pt-1.5">
                  <h3 className={cn(display, "text-xl leading-[1.15] tracking-[-0.4px] md:text-2xl md:tracking-[-0.6px]")}>{title}</h3>
                  <p className="text-[15px] leading-[1.5] text-(--play-ink-soft) md:text-base md:leading-[1.55]">{body}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

/**
 * The demo is a separate chunk: the poster renders on the server and through
 * hydration, then the real component is imported once the section is within
 * half a viewport. No atlas or demo code is part of the first home paint.
 */
function WatchIsland() {
  const ref = useRef<HTMLDivElement>(null)
  const [Live, setLive] = useState<ComponentType | null>(null)
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return
    let cancelled = false
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        io.disconnect()
        import("@/components/site/watch-snip-work").then((m) => {
          if (!cancelled) setLive(() => m.WatchSnipWork)
        })
      },
      { rootMargin: "50% 0px" },
    )
    io.observe(ref.current)
    return () => {
      cancelled = true
      io.disconnect()
    }
  }, [])
  return (
    <div ref={ref} className="flex min-h-[480px] flex-1 flex-col">
      {Live ? <Live /> : <WatchPoster />}
    </div>
  )
}

function Watch() {
  return (
    <section id="watch" className={cn("mx-auto flex max-w-[1440px] scroll-mt-20 flex-col gap-6 min-[414px]:gap-7 md:gap-10", sectionPad, gutter)}>
      <h2 className={cn(display, "site-reveal tracking-[-0.04em]", sectionTitle, "leading-none")}>Watch Snip work.</h2>
      <div className="flex flex-col lg:h-[752px]">
        <WatchIsland />
      </div>
    </section>
  )
}

const places = [
  {
    art: "place-desk",
    paper: "bg-(--dev-sky)",
    kicker: "The capture desk",
    title: "Captures run on your Mac",
    body: "A capture agent drives its own Chromium and records each page from your machine. Close the lid and queued links simply wait.",
  },
  {
    art: "place-index",
    paper: "bg-(--dev-butter)",
    kicker: "The index room",
    title: "A library you own",
    body: "Every page, crop, clip and token lands in Snip’s library folder on this Mac. No account to make, nothing uploaded.",
  },
  {
    art: "place-cloud",
    paper: "bg-(--dev-leaf)",
    kicker: "The cloud post · optional",
    title: "Your own cloud",
    body: "Copy the library to your Cloudflare account to open it from any browser, signed in with a passkey. It fits the free plan.",
    cloud: true,
  },
]

function Places() {
  return (
    <section id="places" className={cn("mx-auto flex max-w-[1440px] scroll-mt-20 flex-col gap-8 pb-20 min-[375px]:pb-24 min-[414px]:gap-9 min-[414px]:pb-28 md:gap-10 md:pb-[168px]", sectionPad, gutter)}>
      <div className="site-reveal flex flex-col justify-between gap-4 md:gap-6 lg:flex-row lg:items-end lg:gap-12">
        <h2 className={cn(display, "max-w-[820px] tracking-[-0.04em]", sectionTitle, "leading-none")}>
          All yours, <br className="max-md:hidden" />
          on your computer or cloud
        </h2>
        <p className={cn(lede, "max-w-[440px] max-md:text-base")}>Snip works from a desk on your Mac and keeps everything in your own library. The cloud is a second home you can add later.</p>
      </div>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3 md:gap-6">
        {places.map((p) => (
          <article key={p.title} className="group pixel-box is-card flex flex-col p-1 transition-transform duration-300 ease-(--spring) hover:-translate-y-1.5 hover:-rotate-[0.4deg]">
            <div className={cn("pixel-pocket relative aspect-[1.6] w-full overflow-clip md:aspect-[4/3]", p.paper)}>
              <picture>
                <source type="image/avif" srcSet={`${art(p.art)}-640.avif 640w, ${art(p.art)}-960.avif 960w`} sizes="(min-width: 768px) 33vw, 100vw" />
                <img
                  src={`${art(p.art)}-960.webp`}
                  srcSet={`${art(p.art)}-640.webp 640w, ${art(p.art)}-960.webp 960w`}
                  sizes="(min-width: 768px) 33vw, 100vw"
                  alt=""
                  width={960}
                  height={720}
                  loading="lazy"
                  decoding="async"
                  className="absolute inset-0 size-full object-cover transition-transform duration-500 ease-(--ease-out-quint) group-hover:scale-[1.04]"
                />
              </picture>
              {p.cloud && (
                <img src={art("cloud-pocket.webp")} alt="" aria-hidden="true" width={420} height={96} loading="lazy" decoding="async" className="drift is-slow absolute top-[9%] left-[8%] w-[150px]" />
              )}
            </div>
            <div className="flex flex-col gap-2 px-5 pt-5 pb-6 md:gap-2.5 md:px-6 md:pt-6 md:pb-8">
              <p className="[font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-(--dev-blue) uppercase">{p.kicker}</p>
              <h3 className={cn(display, "text-2xl leading-[1.1] tracking-[-0.7px] md:text-[28px] md:tracking-[-0.8px]")}>{p.title}</h3>
              <p className="text-[15px] leading-[1.55] text-(--play-ink-soft) md:text-base">{p.body}</p>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

/** Where Snip differs from the hosted galleries people usually compare it with. Copy comes from seo-copy.ts. */
function Comparison() {
  return (
    <section aria-labelledby="compare" className={cn("mx-auto flex max-w-[1440px] flex-col gap-8 pb-20 min-[375px]:pb-24 min-[414px]:gap-9 min-[414px]:pb-28 md:gap-10 md:pb-[168px]", gutter)}>
      <div className="site-reveal flex max-w-[820px] flex-col gap-4">
        <p className="[font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-(--dev-blue) uppercase">Compare</p>
        <h2 id="compare" className={cn(display, "tracking-[-0.04em]", sectionTitle, "leading-none")}>
          {galleryComparison.heading}
        </h2>
        <p className={cn(lede, "max-md:text-base")}>{galleryComparison.intro}</p>
      </div>
      <div className="flex flex-col border-b border-(--dev-fiber)">
        <div className="hidden gap-6 border-t border-(--dev-fiber) py-3 md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.1fr)]">
          <span className="[font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-(--play-ink-soft) uppercase">What matters</span>
          <span className="[font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-(--play-ink-soft) uppercase">Hosted galleries</span>
          <span className="[font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-(--dev-blue) uppercase">Snip</span>
        </div>
        {galleryComparison.rows.map((row) => (
          <div key={row.label} className="grid gap-2 border-t border-(--dev-fiber) py-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.1fr)] md:gap-6">
            <span className="text-[15px] leading-[1.5] font-semibold text-(--dev-pencil) md:text-base">{row.label}</span>
            <span className="text-[15px] leading-[1.55] text-(--play-ink-soft)">
              <span className="[font-family:var(--gallery-mono)] text-[11px] tracking-[1.2px] text-(--play-ink-soft) uppercase md:hidden">Galleries · </span>
              {row.galleries}
            </span>
            <span className="text-[15px] leading-[1.55] text-(--dev-pencil)">
              <span className="[font-family:var(--gallery-mono)] text-[11px] tracking-[1.2px] text-(--dev-blue) uppercase md:hidden">Snip · </span>
              {row.snip}
            </span>
          </div>
        ))}
      </div>
      {PUBLIC_SITE && (
        <div className="flex flex-wrap gap-3">
          {[
            ["All alternatives", "/alternatives"],
            ["Snip vs Mobbin", "/alternatives/mobbin"],
            ["Snip vs Cosmos", "/alternatives/cosmos"],
            ["Snip vs Refero", "/alternatives/refero"],
          ].map(([label, href]) => (
            <a key={href} href={href} className="site-link inline-flex items-center gap-1.5 rounded-full bg-(--ink-3) px-3.5 py-2 text-sm font-semibold text-(--dev-pencil) transition-colors hover:bg-(--dev-fiber)/70">
              {label}
              <ArrowRight className="size-3.5" />
            </a>
          ))}
        </div>
      )}
    </section>
  )
}

/** Native details/summary: every answer is in the raw HTML and matches the FAQPage JSON-LD. */
function Faq() {
  return (
    <section id="faq" className={cn("mx-auto flex max-w-[1440px] scroll-mt-20 flex-col gap-8 pb-20 min-[375px]:pb-24 min-[414px]:gap-9 min-[414px]:pb-28 md:gap-10 md:pb-[168px] lg:flex-row lg:gap-16", gutter)}>
      <div className="site-reveal flex w-full shrink-0 flex-col gap-4 md:gap-[18px] lg:w-[400px]">
        <img src={art("faq-sprite.webp")} alt="" width={904} height={512} loading="lazy" decoding="async" className="bob h-auto w-[220px] md:w-[316px]" />
        <h2 className={cn(display, "tracking-[-0.04em]", sectionTitle, "md:text-[56px] leading-none")}>Before you snip.</h2>
        <p className="text-base leading-[1.55] md:text-[17px] text-(--play-ink-soft)">Snip naps between captures. Here are the short answers; the docs have the long ones.</p>
        <a href={docsHref} className="site-link group inline-flex w-fit items-center gap-2 pt-1 text-base font-semibold text-(--dev-blue)">
          Read the docs
          <ArrowRight className="size-4 transition-transform duration-300 ease-(--spring) group-hover:translate-x-1" />
        </a>
      </div>
      <div className="flex flex-1 flex-col border-b border-(--dev-fiber)">
        {faqs.map((f, i) => (
          <details key={f.question} open={i === 0} className="faq-item group border-t border-(--dev-fiber)">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 py-5 outline-none focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-(--dev-blue) md:gap-6 md:py-[26px] [&::-webkit-details-marker]:hidden">
              <span className="text-[17px] leading-[1.35] font-semibold tracking-[-0.2px] transition-transform duration-300 ease-(--spring) group-hover:translate-x-1 md:text-xl">{f.question}</span>
              <span className="grid size-9 shrink-0 place-items-center rounded-full transition-colors duration-150 group-hover:bg-(--dev-fiber)/60 md:size-8">
                <PlusIcon className="faq-plus size-5 transition-transform duration-300 ease-(--spring)" />
              </span>
            </summary>
            <p className="max-w-[640px] pb-5 text-[15px] leading-[1.6] text-(--play-ink-soft) md:pb-[26px] md:text-base">{f.answer}</p>
          </details>
        ))}
      </div>
    </section>
  )
}

function Closing() {
  return (
    <section className="relative flex min-h-[600px] flex-col items-center overflow-clip md:aspect-[5/3] md:max-h-[940px] md:min-h-[660px]">
      <picture>
        <source type="image/avif" srcSet="/site/coast.avif" />
        <img
          src={art("coast.webp")}
          alt=""
          aria-hidden="true"
          width={1536}
          height={1024}
          loading="lazy"
          decoding="async"
          className="pointer-events-none absolute inset-0 size-full object-cover object-bottom"
        />
      </picture>
      <div className={cn("relative z-10 flex w-full max-w-[1184px] flex-col items-center gap-4 pt-20 text-center md:gap-5 md:pt-[160px]", gutter)}>
        <h2 className={cn("[font-family:var(--play-display)] text-[40px] leading-[0.98] font-semibold tracking-[-0.044em] text-balance text-(--dev-paper) min-[375px]:text-[46px] min-[414px]:text-[52px] md:text-[92px]")}>
          What will you snip first?
        </h2>
        <p className="max-w-[620px] text-lg leading-[1.45] text-(--dev-paper) md:text-[22px]">
          {PUBLIC_SITE ? "Install Snip, paste your first link, and let it do the filing." : "Sign in, paste your first link, and let it do the filing."}
        </p>
        <div className="flex w-full flex-col gap-2.5 pt-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:justify-center sm:gap-3 sm:pt-2">
          <PrimaryButton className="max-sm:h-12" />
          <PaperButton href={docsHref} className="max-sm:h-12">
            Read the docs
            <ArrowRight className="site-btn-arrow size-4" />
          </PaperButton>
        </div>
      </div>
    </section>
  )
}
