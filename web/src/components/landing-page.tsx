import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react"
import { AnimatePresence, MotionConfig, motion, useReducedMotion, useSpring } from "motion/react"
import { ArrowRight, PlusIcon } from "@/components/icons"
import { HeroAppWindow } from "@/components/site/hero-app-window"
import { cn } from "@/lib/utils"
import { PUBLIC_SITE } from "@/lib/site"
import { docsHref, display, gutter, Mascot, Nav, PaperButton, PrimaryButton, rise, SiteFonts, SiteFooter, soft, spring, stagger } from "@/components/site/site-chrome"

const art = (name: string) => `/site/${name}`
// Below the fold: its code loads after the hero.
const WatchSnipWork = lazy(() => import("@/components/site/watch-snip-work").then((m) => ({ default: m.WatchSnipWork })))


const inView = { initial: "hidden", whileInView: "shown", viewport: { once: true, margin: "0px 0px -12% 0px" } } as const

const lede = "text-[17px] leading-[1.55] text-(--play-ink-soft) md:text-lg"
const panelGutter = "site-gutter is-panel"
// Section title scale: 360 / 375–413 / 414+ phones, then desktop.
const sectionTitle = "text-[36px] min-[375px]:text-[40px] min-[414px]:text-[44px] md:text-[64px]"
const sectionPad = "pt-20 min-[375px]:pt-24 min-[414px]:pt-28 md:pt-[168px]"

export function LandingPage() {
  return (
    <MotionConfig reducedMotion="user">
      <SiteFonts />
      <div className="snip-site min-h-svh overflow-x-clip">
        <Nav />
        <main>
          <Hero />
          <WorksWith />
          <Statement />
          <Keepsakes />
          <Watch />
          <Places />
          <Faq />
        </main>
        <Closing />
        <SiteFooter />
      </div>
    </MotionConfig>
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

const ClaudeLogo = ({ s = 15 }: { s?: number }) => <img src={art("claude.svg")} alt="" width={s} height={s} />
const CodexLogo = ({ s = 15 }: { s?: number }) => <img src={art("codex.svg")} alt="" width={s} height={s} />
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
        <motion.div initial={{ opacity: 0, y: -6, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={spring} className="pixel-box is-ivory flex items-center gap-2 px-3.5 pt-2 pb-2.5 md:gap-2.5 md:px-4 md:pt-[9px] md:pb-[11px]">
          <span className={cn(intro, "text-[13px] leading-none font-medium text-(--play-ink-soft) md:text-sm")}>available on</span>
          <span className={cn(intro, "flex items-center gap-1.5 text-[13px] leading-none font-[450] md:text-sm")}>
            <svg viewBox="0 0 384 512" className="size-3.5" fill="currentColor" aria-hidden="true">
              <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
            </svg>
            macOS
          </span>
        </motion.div>

        <h1 className={cn(intro, "mt-6 flex items-center justify-center gap-2.5 text-[50px] leading-[0.95] font-[450] tracking-[-0.052em] whitespace-nowrap min-[375px]:text-[54px] min-[390px]:text-[56px] min-[414px]:text-[64px] md:mt-[30px] md:gap-3.5 md:text-[92px]")}>
          <motion.span initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ ...soft, delay: 0.05 }}>
            Meet
          </motion.span>
          <motion.span initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ ...soft, delay: 0.12 }}>
            Snip
          </motion.span>
          <HeadlineMascot />
        </h1>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...soft, delay: 0.22 }}
          className={cn(intro, "mt-5 max-w-[788px] text-[16px] leading-[1.75] font-[450] text-balance text-(--play-ink-soft) min-[414px]:mt-6 min-[414px]:text-[17px] md:mt-[22px] md:text-[17.5px] md:leading-[1.85]")}
        >
          The websites you admire, saved for the{" "}
          <span className="hidden sm:inline">
            <AgentChip size="sm" logo={<ClaudeLogo />} name="Claude Code" />, <AgentChip size="sm" logo={<CodexLogo />} name="Codex" /> or{" "}
            <AgentChip size="sm" logo={<CursorLogo />} name="Cursor" />
          </span>
          {/* Phones get plain names: chips wrap badly in a 320 px column. */}
          <span className="sm:hidden">Claude Code, Codex or Cursor</span> you already use. Snip keeps their pages,
          colors, fonts and motion, so your agent builds from real values.
        </motion.p>

        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ ...soft, delay: 0.3 }} className="relative mt-7 flex w-full flex-col gap-2.5 sm:mt-[30px] sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:justify-center">
          <CutLine />
          <PrimaryButton className="max-sm:h-12" />
          <PaperButton href={docsHref + (PUBLIC_SITE ? "/install" : "#setup")} className="max-sm:h-12">
            How to install
          </PaperButton>
        </motion.div>
      </div>

      <div className={cn("w-full", panelGutter)}>
        <div
          className="relative mx-auto flex max-w-[1312px] justify-center overflow-clip rounded-[24px] bg-cover bg-bottom px-3 pt-[72px] pb-3 sm:px-8 sm:pb-8 md:rounded-[36px] md:pt-[150px] md:pb-[38px] lg:px-[116px]"
          style={{ backgroundImage: `url(${art("hero-scene.webp")})` }}
        >
          <img src={art("cloud-blush.webp")} alt="" aria-hidden="true" className="drift absolute top-6 left-[4.5%] w-[120px] md:top-11 md:w-[200px]" />
          <img src={art("cloud-lemon.webp")} alt="" aria-hidden="true" className="drift is-slow absolute top-5 right-[7%] w-[110px] md:top-7 md:w-[168px]" />
          <img src={art("cloud-pocket.webp")} alt="" aria-hidden="true" className="drift absolute top-[86px] right-[27%] hidden w-[150px] md:block" />
          <motion.div
            initial={{ opacity: 0, y: 40, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: "spring", stiffness: 140, damping: 20, delay: 0.35 }}
            className="relative flex h-[420px] w-full max-w-[1080px] flex-col min-[375px]:h-[430px] min-[390px]:h-[440px] min-[414px]:h-[480px] sm:h-auto sm:aspect-[1080/592]"
          >
            <HeroAppWindow />
          </motion.div>
        </div>
        <p className="mx-auto mt-3 max-w-[1312px] text-center [font-family:var(--gallery-mono)] text-xs text-balance text-(--play-ink-soft)">
          <span className="[@media(pointer:coarse)]:hidden">Hover to lens, click a site to frame it, press / to search.</span>
          <span className="hidden [@media(pointer:coarse)]:inline">Tap a save to lens it. Tap a site to frame it.</span>
        </p>
      </div>
    </section>
  )
}

/** The headline mascot leans toward the pointer and hops when clicked. */
function HeadlineMascot() {
  const ref = useRef<HTMLButtonElement>(null)
  const rotate = useSpring(0, { stiffness: 200, damping: 18 })
  const reduce = useReducedMotion()
  useEffect(() => {
    if (reduce || !matchMedia("(pointer: fine)").matches) return
    let frame = 0
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const r = ref.current?.getBoundingClientRect()
        if (r) rotate.set(Math.max(-12, Math.min(12, (e.clientX - (r.left + r.width / 2)) / 40)))
      })
    }
    window.addEventListener("pointermove", onMove, { passive: true })
    return () => {
      window.removeEventListener("pointermove", onMove)
      cancelAnimationFrame(frame)
    }
  }, [reduce, rotate])
  return (
    <motion.button
      ref={ref}
      type="button"
      aria-label="Say hi to Snip"
      initial={{ opacity: 0, scale: 0.4, rotate: -30 }}
      animate={{ opacity: 1, scale: 1, rotate: 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 14, delay: 0.28 }}
      whileHover={{ scale: 1.08 }}
      whileTap={{ scale: 0.92, y: -10 }}
      className="relative size-14 shrink-0 cursor-pointer rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-(--dev-blue) md:size-24"
    >
      <motion.span style={{ rotate }} className="block size-full">
        <Mascot className="size-full" />
      </motion.span>
    </motion.button>
  )
}

/** Dotted cut line beside the hero buttons. Near the pointer the scissors follow it on a spring and the line starts to march. */
function CutLine() {
  const ref = useRef<HTMLDivElement>(null)
  const x = useSpring(0, { stiffness: 220, damping: 20 })
  const y = useSpring(0, { stiffness: 220, damping: 20 })
  const rotate = useSpring(-24, { stiffness: 220, damping: 18 })
  const [near, setNear] = useState(false)
  const reduce = useReducedMotion()
  useEffect(() => {
    if (reduce || !matchMedia("(pointer: fine)").matches) return
    let frame = 0
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const el = ref.current
        const row = el?.parentElement?.getBoundingClientRect()
        if (!el || !row) return
        const gap = Math.hypot(Math.max(row.left - e.clientX, 0, e.clientX - row.right), Math.max(row.top - e.clientY, 0, e.clientY - row.bottom))
        const close = gap < 160
        setNear(close)
        if (!close) {
          x.set(0)
          y.set(0)
          rotate.set(-24)
          return
        }
        const box = el.getBoundingClientRect()
        const nx = Math.max(-24, Math.min(130, e.clientX - box.left - 15))
        x.set(nx)
        y.set(Math.max(-16, Math.min(46, e.clientY - box.top - 17)))
        rotate.set(-24 + (nx / 130) * 34)
      })
    }
    window.addEventListener("pointermove", onMove, { passive: true })
    return () => {
      window.removeEventListener("pointermove", onMove)
      cancelAnimationFrame(frame)
    }
  }, [reduce, x, y, rotate])
  return (
    <div ref={ref} aria-hidden="true" className={cn("cut-line pointer-events-none absolute top-[calc(50%-44px)] right-full mr-3 hidden h-[72px] w-[156px] lg:block", near && "is-near")}>
      <svg viewBox="0 0 156 72" fill="none" className="absolute inset-0 size-full text-(--dev-pencil) opacity-50">
        <path d="M26 20 C 62 6, 98 66, 152 46" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="3 6" />
      </svg>
      <motion.img src={art("scissors.png")} alt="" style={{ x, y, rotate }} className="absolute top-0 left-0 h-[34px] w-[30px] [image-rendering:pixelated]" />
    </div>
  )
}

function WorksWith() {
  return (
    <section aria-label="Works with" className={cn("flex justify-center pt-10 min-[414px]:pt-12 md:pt-10", gutter)}>
      <motion.div {...inView} variants={stagger} className="flex flex-wrap items-center justify-center gap-2 md:gap-x-3">
        <motion.span variants={rise} className="mb-1 basis-full text-center [font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.6px] text-(--play-ink-soft) uppercase md:mr-1 md:mb-0 md:basis-auto md:text-[13px]">
          Works with
        </motion.span>
        {[
          [<ClaudeLogo s={16} key="c" />, "Claude Code"],
          [<CodexLogo s={16} key="x" />, "Codex"],
          [<OpenCodeLogo key="o" />, "OpenCode"],
          [<CursorLogo s={14} key="u" />, "Cursor"],
        ].map(([logo, name]) => (
          <motion.span key={name as string} variants={rise}>
            <AgentChip logo={logo} name={name as string} />
          </motion.span>
        ))}
        <motion.span variants={rise} className={cn(intro, "mt-1 basis-full text-center text-[15px] font-[450] whitespace-nowrap text-(--play-ink-soft) md:mt-0 md:ml-1 md:basis-auto")}>
          or any MCP client
        </motion.span>
      </motion.div>
    </section>
  )
}

function InlineArt({ src, className, delay }: { src: string; className: string; delay: number }) {
  return (
    <motion.img
      src={src}
      alt=""
      aria-hidden="true"
      initial={{ opacity: 0, scale: 0.5, rotate: -12 }}
      whileInView={{ opacity: 1, scale: 1, rotate: 0 }}
      viewport={{ once: true, margin: "0px 0px -15% 0px" }}
      transition={{ type: "spring", stiffness: 300, damping: 14, delay }}
      whileHover={{ scale: 1.12, rotate: -6, transition: spring }}
      className={cn("mx-1.5 inline-block align-middle", className)}
    />
  )
}

function Statement() {
  return (
    <section className={cn("flex justify-center py-16 min-[375px]:py-20 min-[414px]:py-24 md:py-[168px]", gutter)}>
      <p className="site-reveal max-w-[1120px] [font-family:var(--play-display)] text-[28px] leading-[1.22] font-semibold tracking-[-0.032em] text-pretty min-[375px]:text-[30px] min-[390px]:text-[32px] min-[414px]:text-[36px] md:text-[44px] lg:text-[54px]">
        Hand Snip a link <InlineArt src={art("globe.svg")} className="h-[1.1em] w-[1.1em] [image-rendering:pixelated]" delay={0} /> and it captures each page in its own browser{" "}
        <InlineArt src={art("monitor.webp")} className="h-[1.15em] w-auto" delay={0.1} />, then files the styles and the motion in a library{" "}
        <InlineArt src={art("notebook.webp")} className="h-[1.15em] w-auto" delay={0.2} /> your agent can read.
      </p>
    </section>
  )
}

const keepsakes = [
  ["keep-camera.png", "Screenshots and a copy", "Full-page shots at 1440 and 390 pixels wide, the other color scheme when the site has one, and a self-contained HTML snapshot."],
  ["keep-bands.png", "Sections", "The page cut into its bands, header to footer, each with its own crop and a short recorded clip when it moves."],
  ["keep-palette.png", "Styles", "The colors, fonts, font sizes, spacing, radii, shadows and transitions the page really uses, ranked, plus every CSS variable."],
  ["keep-film.png", "Motion", "A scroll recording, up to six hover recordings, and the durations and easings the browser logged as the page moved."],
]

function Keepsakes() {
  return (
    <section id="capture" className={cn("scroll-mt-20", panelGutter)}>
      <div
        className="mx-auto flex max-w-[1312px] justify-center overflow-clip rounded-[24px] bg-cover bg-bottom px-3 pt-8 pb-40 sm:px-6 md:rounded-[36px] md:pt-20 md:pb-[220px]"
        style={{ backgroundImage: `url(${art("jobs-scene.webp")})` }}
      >
        <div className="pixel-box flex w-full max-w-[1040px] flex-col gap-8 px-5 py-8 md:gap-10 md:px-14 md:py-[52px]">
          <div className="flex flex-col gap-3">
            <h2 className={cn(display, "text-[30px] leading-none tracking-[-0.038em] min-[375px]:text-[34px] min-[414px]:text-[38px] md:text-6xl")}>What Snip keeps on each page.</h2>
            <p className={cn(lede, "max-w-[640px] max-md:text-base")}>Four kinds of material come back with every capture, and they stay in your library after the live site changes.</p>
          </div>
          <motion.ul {...inView} variants={stagger} className="grid grid-cols-1 gap-x-12 gap-y-6 md:grid-cols-2 md:gap-y-8">
            {keepsakes.map(([icon, title, body]) => (
              <motion.li key={title} variants={rise} className="group flex items-start gap-4 md:gap-5">
                <img
                  src={art(icon)}
                  alt=""
                  width={96}
                  height={96}
                  className="size-16 shrink-0 transition-transform duration-300 ease-(--spring) [image-rendering:pixelated] group-hover:-translate-y-1 group-hover:-rotate-6 md:size-24"
                />
                <div className="flex flex-col gap-1 md:gap-1.5 md:pt-1.5">
                  <h3 className={cn(display, "text-xl leading-[1.15] tracking-[-0.4px] md:text-2xl md:tracking-[-0.6px]")}>{title}</h3>
                  <p className="text-[15px] leading-[1.5] text-(--play-ink-soft) md:text-base md:leading-[1.55]">{body}</p>
                </div>
              </motion.li>
            ))}
          </motion.ul>
        </div>
      </div>
    </section>
  )
}

function Watch() {
  return (
    <section id="watch" className={cn("mx-auto flex max-w-[1440px] scroll-mt-20 flex-col gap-6 min-[414px]:gap-7 md:gap-10", sectionPad, gutter)}>
      <h2 className={cn(display, "site-reveal leading-none tracking-[-0.04em]", sectionTitle)}>Watch Snip work.</h2>
      <div className="flex flex-col lg:h-[752px]">
        <Suspense fallback={<div className="aspect-[1.1] rounded-[20px] bg-(--dev-fiber)/40 lg:aspect-auto lg:flex-1 lg:rounded-[28px]" />}>
          <WatchSnipWork />
        </Suspense>
      </div>
    </section>
  )
}

const places = [
  {
    art: "place-desk.webp",
    paper: "bg-(--dev-sky)",
    kicker: "The capture desk",
    title: "Captures run on your Mac",
    body: "A capture agent drives its own Chromium and records each page from your machine. Close the lid and queued links simply wait.",
  },
  {
    art: "place-index.webp",
    paper: "bg-(--dev-butter)",
    kicker: "The index room",
    title: "A library you own",
    body: "Every page, crop, clip and token lands in Snip’s library folder on this Mac. No account to make, nothing uploaded.",
  },
  {
    art: "place-cloud.webp",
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
        <h2 className={cn(display, "max-w-[820px] leading-none tracking-[-0.04em]", sectionTitle)}>
          All yours, <br className="max-md:hidden" />
          on your computer or cloud
        </h2>
        <p className={cn(lede, "max-w-[440px] max-md:text-base")}>Snip works from a desk on your Mac and keeps everything in your own library. The cloud is a second home you can add later.</p>
      </div>
      <motion.div {...inView} variants={stagger} className="grid grid-cols-1 gap-5 md:grid-cols-3 md:gap-6">
        {places.map((p) => (
          <motion.article key={p.title} variants={rise} whileHover={{ y: -6, rotate: -0.4, transition: spring }} className="group pixel-box is-card flex flex-col p-1">
            <div className={cn("pixel-pocket relative aspect-[1.6] w-full overflow-clip md:aspect-[4/3]", p.paper)}>
              <img src={art(p.art)} alt="" loading="lazy" className="size-full object-cover transition-transform duration-500 ease-(--ease-out-quint) group-hover:scale-[1.04]" />
              {p.cloud && <img src={art("cloud-pocket.webp")} alt="" aria-hidden="true" className="drift is-slow absolute top-[9%] left-[8%] w-[150px]" />}
            </div>
            <div className="flex flex-col gap-2 px-5 pt-5 pb-6 md:gap-2.5 md:px-6 md:pt-6 md:pb-8">
              <p className="[font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-(--dev-blue) uppercase">{p.kicker}</p>
              <h3 className={cn(display, "text-2xl leading-[1.1] tracking-[-0.7px] md:text-[28px] md:tracking-[-0.8px]")}>{p.title}</h3>
              <p className="text-[15px] leading-[1.55] text-(--play-ink-soft) md:text-base">{p.body}</p>
            </div>
          </motion.article>
        ))}
      </motion.div>
    </section>
  )
}

const faqs: { q: string; a: ReactNode }[] = [
  {
    q: "Does anyone else see the sites I capture?",
    a: "No. Snip runs on your Mac and keeps the library there, and the capture agent browses from your machine, so no shared server sees your list. Turn on cloud mode and the copy lives in your own Cloudflare account, still yours alone.",
  },
  {
    q: "Does it cost anything?",
    a: "No. Snip runs on your Mac. If you turn on cloud mode, it fits in Cloudflare’s free plan: R2 gives you 10 GB of storage, roughly 3,000 to 6,000 captured pages depending on page length and motion. R2 has to be switched on once, and Cloudflare asks for a card at that point even though the plan is free.",
  },
  {
    q: "Does my laptop need to stay on?",
    a: "Only while capturing. Queued URLs wait until the agent is running. In cloud mode the gallery stays available from any browser while the Mac is off, and captures queued meanwhile show “Waiting for the capture agent” until it wakes.",
  },
  {
    q: "Can it capture pages behind a login?",
    a: "Yes, with a saved sign-in. Sign in once in a Playwright browser, point the capture agent at that file, and tick “Use my saved sign-in” when you add the page. Otherwise captures show what an anonymous browser sees. Cookie banners with an obvious Accept button are dismissed automatically.",
  },
  {
    q: "Can I hand the setup to my AI agent?",
    a: (
      <>
        Yes.{" "}
        <a href="/llms.txt" className="site-link font-medium text-(--dev-blue) underline-offset-4 hover:underline">
          Point your agent at our llms.txt
        </a>{" "}
        and it can install Snip on your Mac for you, then connect it to your library through the MCP endpoint. Turning on cloud mode is an optional second step.
      </>
    ),
  },
  {
    q: "Is this legal?",
    a: "We believe so. Snip is built for personal use: keeping screenshots and references for you and your agent while you design, not for republishing other people’s sites. Laws differ by country and use, so check what applies to you.",
  },
]

function Faq() {
  const [open, setOpen] = useState(0)
  return (
    <section id="faq" className={cn("mx-auto flex max-w-[1440px] scroll-mt-20 flex-col gap-8 pb-20 min-[375px]:pb-24 min-[414px]:gap-9 min-[414px]:pb-28 md:gap-10 md:pb-[168px] lg:flex-row lg:gap-16", gutter)}>
      <div className="site-reveal flex w-full shrink-0 flex-col gap-4 md:gap-[18px] lg:w-[400px]">
        <img src={art("faq-sprite.webp")} alt="" width={904} height={512} loading="lazy" className="bob h-auto w-[220px] md:w-[316px]" />
        <h2 className={cn(display, "leading-none tracking-[-0.04em]", sectionTitle, "md:text-[56px]")}>Before you snip.</h2>
        <p className="text-base leading-[1.55] md:text-[17px] text-(--play-ink-soft)">Snip naps between captures. Here are the short answers; the docs have the long ones.</p>
        <a href={docsHref} className="site-link group inline-flex w-fit items-center gap-2 pt-1 text-base font-semibold text-(--dev-blue)">
          Read the docs
          <ArrowRight className="size-4 transition-transform duration-300 ease-(--spring) group-hover:translate-x-1" />
        </a>
      </div>
      <motion.ul {...inView} variants={stagger} className="flex flex-1 flex-col border-b border-(--dev-fiber)">
        {faqs.map((f, i) => {
          const isOpen = open === i
          return (
            <motion.li key={f.q} variants={rise} className="border-t border-(--dev-fiber)">
              <h3>
                <button
                  type="button"
                  id={`faq-q-${i}`}
                  aria-expanded={isOpen}
                  aria-controls={`faq-a-${i}`}
                  onClick={() => setOpen(isOpen ? -1 : i)}
                  className="group flex min-h-11 w-full cursor-pointer items-center justify-between gap-4 py-5 text-left md:gap-6 md:py-[26px] outline-none focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-(--dev-blue)"
                >
                  <span className="text-[17px] leading-[1.35] font-semibold tracking-[-0.2px] transition-transform duration-300 ease-(--spring) group-hover:translate-x-1 md:text-xl">{f.q}</span>
                  <motion.span
                    animate={{ rotate: isOpen ? 135 : 0 }}
                    transition={spring}
                    className="grid size-9 shrink-0 place-items-center rounded-full transition-colors duration-150 group-hover:bg-(--dev-fiber)/60 md:size-8"
                  >
                    <PlusIcon className="size-5" />
                  </motion.span>
                </button>
              </h3>
              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div
                    id={`faq-a-${i}`}
                    role="region"
                    aria-labelledby={`faq-q-${i}`}
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1, transition: { height: { type: "spring", stiffness: 260, damping: 30 }, opacity: { duration: 0.25, delay: 0.05 } } }}
                    exit={{ height: 0, opacity: 0, transition: { height: { duration: 0.22, ease: [0.23, 1, 0.32, 1] }, opacity: { duration: 0.12 } } }}
                    className="overflow-hidden"
                  >
                    <motion.p initial={{ y: -6 }} animate={{ y: 0 }} exit={{ y: -6 }} transition={soft} className="max-w-[640px] pb-5 text-[15px] leading-[1.6] text-(--play-ink-soft) md:pb-[26px] md:text-base">
                      {f.a}
                    </motion.p>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.li>
          )
        })}
      </motion.ul>
    </section>
  )
}

function Closing() {
  return (
    <section
      className="relative flex min-h-[600px] flex-col items-center overflow-clip bg-cover bg-bottom md:aspect-[5/3] md:max-h-[940px] md:min-h-[660px]"
      style={{ backgroundImage: `url(${art("coast.webp")})` }}
    >
      <motion.div {...inView} variants={stagger} className={cn("flex w-full max-w-[1184px] flex-col items-center gap-4 pt-20 text-center md:gap-5 md:pt-[160px]", gutter)}>
        <motion.h2 variants={rise} className={cn("[font-family:var(--play-display)] text-[40px] leading-[0.98] font-semibold tracking-[-0.044em] text-balance text-(--dev-paper) min-[375px]:text-[46px] min-[414px]:text-[52px] md:text-[92px]")}>
          What will you snip first?
        </motion.h2>
        <motion.p variants={rise} className="max-w-[620px] text-lg leading-[1.45] text-(--dev-paper) md:text-[22px]">
          {PUBLIC_SITE ? "Install Snip, paste your first link, and let it do the filing." : "Sign in, paste your first link, and let it do the filing."}
        </motion.p>
        <motion.div variants={rise} className="flex w-full flex-col gap-2.5 pt-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:justify-center sm:gap-3 sm:pt-2">
          <PrimaryButton className="max-sm:h-12" />
          <PaperButton href={docsHref} className="max-sm:h-12">
            Read the docs
            <ArrowRight className="site-btn-arrow size-4" />
          </PaperButton>
        </motion.div>
      </motion.div>
    </section>
  )
}
