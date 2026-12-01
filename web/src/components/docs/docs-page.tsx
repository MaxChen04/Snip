import { useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, MotionConfig, motion } from "motion/react"
import { ArrowRight, ChevronDownIcon, GithubIcon, SearchIcon } from "@/components/icons"
import { cn } from "@/lib/utils"
import { REPO_URL } from "@/lib/site"
import { SITE_URL, siteSeo, type DocPath } from "@/site/seo-copy"
import { display, gutter, Nav, rise, SiteFonts, SiteFooter, SiteLink, soft, spring, stagger } from "@/components/site/site-chrome"
import { ArrowLink, Blocks, face, kicker, paperVar, RichText } from "./docs-blocks"
import type { DocPage, DocSlug, Rich } from "./types"
import { install } from "./content/install"
import { use } from "./content/use"
import { connect } from "./content/connect"
import { cloud } from "./content/cloud"
import { privacy } from "./content/privacy"
import { develop } from "./content/develop"

const docPages: Record<DocSlug, DocPage> = { install, use, connect, cloud, privacy, develop }

/** Sidebar order; the pager follows it. */
const docGroups: { label: string; crumb: string; items: { slug: DocSlug; label: string }[] }[] = [
  { label: "Start here", crumb: "start here", items: [{ slug: "install", label: "Install Snip" }, { slug: "use", label: "Use Snip" }] },
  { label: "Connect", crumb: "connect", items: [{ slug: "connect", label: "Connect your agent" }, { slug: "cloud", label: "Cloud mode" }] },
  { label: "Under the hood", crumb: "under the hood", items: [{ slug: "privacy", label: "Privacy and security" }, { slug: "develop", label: "Develop Snip" }] },
]
const order = docGroups.flatMap((g) => g.items)
const groupOf = (slug: DocSlug) => docGroups.find((g) => g.items.some((i) => i.slug === slug))!
const labelOf = (slug: DocSlug) => order.find((i) => i.slug === slug)!.label
export const isDocSlug = (s: string | undefined): s is DocSlug => !!s && s in docPages
const href = (slug: DocSlug, hash = "") => `/docs/${slug}${hash ? `#${hash}` : ""}`

const factColor = { blue: "bg-(--dev-blue)", green: "bg-(--green-9)", yellow: "bg-(--video-yellow)", red: "bg-(--video-red)", lilac: "bg-(--play-lilac)" }

/** Every page and section title, for the sidebar search. */
const plain = (r?: Rich): string => (!r ? "" : typeof r === "string" ? r : r.map((x) => (typeof x === "string" ? x : "b" in x ? x.b : "code" in x ? x.code : "a" in x ? x.a : "")).join(""))
const searchIndex = order.flatMap(({ slug, label }) => [
  { slug, hash: "", title: label, page: label, text: `${docPages[slug].lede} ${plain(docPages[slug].intro)}`.toLowerCase() },
  ...docPages[slug].sections.map((s) => ({ slug, hash: s.id, title: s.title, page: label, text: plain(s.lede).toLowerCase() })),
])

export function DocsPage({ slug }: { slug: DocSlug }) {
  const page = docPages[slug]
  const seo = siteSeo[`/docs/${slug}` as DocPath]
  useEffect(() => {
    const url = `${SITE_URL}${seo.path}`
    document.title = seo.title
    const setMeta = (selector: string, value: string, attribute = "content") => document.querySelector(selector)?.setAttribute(attribute, value)
    setMeta('meta[name="description"]', seo.description)
    setMeta('meta[property="og:title"]', seo.title)
    setMeta('meta[property="og:description"]', seo.description)
    setMeta('meta[property="og:url"]', url)
    setMeta('meta[property="og:type"]', "article")
    setMeta('meta[name="twitter:title"]', seo.title)
    setMeta('meta[name="twitter:description"]', seo.description)
    setMeta('link[rel="canonical"]', url, "href")
  }, [seo])

  return (
    <MotionConfig reducedMotion="user">
      <SiteFonts />
      <div className="snip-site min-h-svh overflow-x-clip">
        <Nav />
        <PhoneDocsBar slug={slug} />
        <div className={cn("mx-auto flex w-full max-w-[1440px] items-start pt-6 pb-20 lg:pt-10 lg:pb-24", gutter)}>
          <aside className="sticky top-[96px] hidden max-h-[calc(100svh-112px)] w-[256px] shrink-0 overflow-y-auto pb-6 [scrollbar-width:none] lg:block">
            <Sidebar slug={slug} />
          </aside>
          {/* The article swaps with a slide and fade; the sidebar, nav and table of contents stay put. */}
          <AnimatePresence mode="wait" initial={false} onExitComplete={() => window.scrollTo({ top: 0 })}>
            <motion.main
              key={slug}
              initial={{ opacity: 0, y: 18, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -10, filter: "blur(2px)", transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } }}
              transition={soft}
              className="flex min-w-0 flex-1 gap-14 lg:ml-16"
            >
              <Article page={page} />
              <aside className="sticky top-[96px] hidden w-[216px] shrink-0 self-start xl:block">
                <Toc page={page} />
              </aside>
            </motion.main>
          </AnimatePresence>
        </div>
        <img
          src="/site/coast.webp"
          alt=""
          aria-hidden="true"
          width={1536}
          height={1024}
          loading="lazy"
          decoding="async"
          fetchPriority="low"
          className="h-[160px] w-full object-cover object-[50%_58%] md:h-[220px]"
        />
        <SiteFooter />
      </div>
    </MotionConfig>
  )
}

function Sidebar({ slug, onNavigate }: { slug: DocSlug; onNavigate?: () => void }) {
  return (
    <nav aria-label="Docs" className="flex w-full flex-col gap-8">
      <DocsSearch onNavigate={onNavigate} />
      <div className="flex flex-col gap-7">
        {docGroups.map((group) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            <span className={cn(kicker, "px-3 pb-2 text-(--play-ink-soft)")}>{group.label}</span>
            {group.items.map((item) => {
              const active = item.slug === slug
              return (
                <SiteLink
                  key={item.slug}
                  href={href(item.slug)}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "site-link relative isolate flex h-10 items-center justify-between px-3 text-[15px] leading-none text-(--dev-pencil) transition-[translate,color] duration-200",
                    active ? "font-semibold" : "hover:translate-x-1 hover:text-(--dev-blue)",
                  )}
                >
                  {/* One shared pill glides between items as you move through the docs. */}
                  {active && (
                    <motion.span layoutId="docs-sidebar-active" transition={spring} className="pixel-box is-ivory absolute inset-0 -z-10">
                      <span className="absolute top-1/2 right-3 size-2 -translate-y-1/2 bg-(--mascot-bookmark)" />
                    </motion.span>
                  )}
                  {item.label}
                </SiteLink>
              )
            })}
          </div>
        ))}
        <HelpCard />
      </div>
    </nav>
  )
}

function HelpCard() {
  return (
    <a href={`${REPO_URL}/issues/new`} className="group pixel-box mt-3 flex flex-col gap-2 pt-4 pr-7 pb-6 pl-5" style={face("paper")}>
      <img src="/site/docs/napping-snip.webp" alt="" loading="lazy" className="bob -ml-1 h-[81px] w-[150px] object-contain object-left" />
      <span className={cn(display, "text-[17px] leading-[1.2] tracking-[-0.3px]")}>Stuck?</span>
      <span className="text-sm text-(--play-ink-soft)">
        Open an issue on GitHub. Include the output of <code className="font-(family-name:--play-mono) text-[13px]">npm run doctor</code>.
      </span>
      <span className="pt-1">
        <ArrowLink>Open an issue</ArrowLink>
      </span>
    </a>
  )
}

/** Filters page and section titles; / focuses it, arrows move, Enter opens. */
function DocsSearch({ onNavigate }: { onNavigate?: () => void }) {
  const [q, setQ] = useState("")
  const [hi, setHi] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const results = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? searchIndex
          .filter((r) => r.title.toLowerCase().includes(t) || r.page.toLowerCase().includes(t) || r.text.includes(t))
          // Title matches first, then matches in the text.
          .sort((a, b) => Number(!a.title.toLowerCase().includes(t)) - Number(!b.title.toLowerCase().includes(t)))
          .slice(0, 7) : []
  }, [q])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest("input, textarea, [contenteditable]")
      if (e.key === "/" && !typing && input.current?.offsetParent) {
        e.preventDefault()
        input.current.focus()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  const go = (r: (typeof searchIndex)[number]) => {
    setQ("")
    input.current?.blur()
    onNavigate?.()
    const target = href(r.slug, r.hash)
    if (location.pathname === `/docs/${r.slug}` && r.hash) {
      history.replaceState(null, "", target)
      document.getElementById(r.hash)?.scrollIntoView({ behavior: "smooth", block: "start" })
    } else {
      // Routed navigation so the article transition plays; the hash is applied once it has entered.
      history.pushState(null, "", target)
      dispatchEvent(new PopStateEvent("popstate"))
    }
  }
  return (
    <div className="relative">
      <label className="pixel-box relative flex h-11 w-full items-center justify-between gap-2.5 pr-2.5 pl-4 has-[input:focus]:[--pb-ink:var(--dev-blue)]">
        <SearchIcon className="size-[17px] shrink-0 text-(--play-ink-soft)" />
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setHi(0)
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault()
              setHi((h) => Math.min(h + 1, results.length - 1))
            } else if (e.key === "ArrowUp") {
              e.preventDefault()
              setHi((h) => Math.max(h - 1, 0))
            } else if (e.key === "Enter" && results[hi]) go(results[hi])
            else if (e.key === "Escape") {
              setQ("")
              input.current?.blur()
            }
          }}
          placeholder="Search the docs"
          aria-label="Search the docs"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls="docs-search-results"
          className="min-w-0 flex-1 bg-transparent text-[15px] leading-none text-(--dev-pencil) outline-none placeholder:text-(--play-ink-soft)"
        />
        <kbd className="grid h-6 min-w-6 place-items-center rounded-md border border-(--dev-fiber) bg-(--ink-3) px-1.5 font-(family-name:--gallery-mono) text-[13px] font-medium max-lg:hidden">/</kbd>
      </label>
      <AnimatePresence>
        {results.length > 0 && (
          <motion.ul
            id="docs-search-results"
            role="listbox"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
            transition={spring}
            className="absolute inset-x-0 top-[calc(100%+6px)] z-30 flex origin-top flex-col rounded-xl bg-(--card) p-1.5 shadow-[0_0_0_1px_var(--dev-fiber),0_18px_36px_-12px_var(--dev-shadow)]"
          >
            {results.map((r, i) => (
              <li key={r.slug + r.hash} role="option" aria-selected={i === hi}>
                <button
                  type="button"
                  onMouseEnter={() => setHi(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => go(r)}
                  className={cn("flex w-full flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-left", i === hi && "bg-(--ink-3)")}
                >
                  <span className="text-sm font-medium text-(--dev-pencil)">{r.title}</span>
                  {r.hash && <span className="text-xs text-(--play-ink-soft)">{r.page}</span>}
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  )
}

function Article({ page }: { page: DocPage }) {
  // A link like /docs/install#update lands on its section once the article has entered.
  useEffect(() => {
    const raw = location.hash.slice(1)
    if (!raw) return
    let id = raw
    try {
      id = decodeURIComponent(raw)
    } catch {
      // A malformed percent escape (for example #100%) must not crash the docs page.
    }
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }))
  }, [page])
  const group = groupOf(page.slug)
  const at = order.findIndex((i) => i.slug === page.slug)
  const next = order[at + 1]
  const prev = order[at - 1]
  return (
    <article className="flex w-full max-w-[720px] min-w-0 flex-col">
      <motion.header initial="hidden" animate="shown" variants={stagger} className="flex w-full flex-col">
        <motion.p variants={rise} className="flex items-center gap-2 font-(family-name:--gallery-mono) text-[13px] leading-none text-(--play-ink-soft)">
          <span>docs</span>
          <span className="text-(--ink-10)">/</span>
          <span>{group.crumb}</span>
          <span className="text-(--ink-10)">/</span>
          <span className="font-medium text-(--dev-pencil)">{page.slug}</span>
        </motion.p>
        <div className="mt-4 flex w-full items-center justify-between gap-4 sm:gap-6">
          <motion.div variants={rise} className="flex flex-1 flex-col gap-4 sm:gap-5">
            <h1 className="font-(family-name:--intro-display) text-[44px] leading-[0.95] font-[450] tracking-[-0.05em] min-[414px]:text-[50px] sm:text-[60px] lg:text-[76px]">{page.title}</h1>
            <p className="max-w-[430px] text-[17px] leading-[1.55] text-(--play-ink-soft) sm:text-[19px]">{page.lede}</p>
          </motion.div>
          {page.art && (
            <motion.img
              variants={{ hidden: { opacity: 0, scale: 0.6, rotate: -8 }, shown: { opacity: 1, scale: 1, rotate: 0, transition: { type: "spring", stiffness: 240, damping: 14 } } }}
              whileHover={{ rotate: -4, scale: 1.04 }}
              src={page.art}
              alt=""
              width={480}
              height={480}
              className="size-24 shrink-0 object-contain max-[374px]:hidden min-[414px]:size-28 sm:size-40 lg:size-[236px]"
            />
          )}
        </div>
        {page.facts && (
          <motion.div variants={rise} className="mt-4 flex flex-wrap items-center gap-2 lg:mt-2">
            {page.facts.map((f) => (
              <span key={f.label} className="flex h-[30px] items-center gap-2 rounded-[7px] bg-(--ink-3) px-2.5 text-sm leading-none font-medium whitespace-nowrap">
                <span className={cn("size-2 shrink-0", factColor[f.color])} />
                {f.label}
              </span>
            ))}
          </motion.div>
        )}
      </motion.header>

      {page.intro && (
        <p className="max-w-[680px] pt-8 text-base leading-[1.7] text-(--play-ink-soft) md:pt-10 md:text-[17px]">
          <RichText text={page.intro} />
        </p>
      )}
      {page.introNode && <div className="mt-8">{page.introNode}</div>}

      {page.sections.map((section, i) => (
        <section
          key={section.id}
          id={section.id}
          data-toc
          className={cn("flex w-full scroll-mt-28 gap-4 border-t border-(--dev-fiber) pt-10 md:gap-6 md:pt-12", i === 0 ? "mt-10 md:mt-12" : "mt-12 md:mt-14")}
        >
          {section.step && (
            <motion.span
              initial={{ scale: 0.6, rotate: -10, opacity: 0 }}
              whileInView={{ scale: 1, rotate: 0, opacity: 1 }}
              viewport={{ once: true, margin: "0px 0px -15% 0px" }}
              transition={{ type: "spring", stiffness: 300, damping: 15 }}
              style={face(section.paper)}
              className={cn(display, "pixel-box grid size-10 shrink-0 place-items-center pb-1 text-lg md:size-12 md:text-[22px]")}
            >
              {section.step}
            </motion.span>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-4 md:pt-1">
            <h2 className={cn(display, "text-[26px] leading-[1.1] tracking-[-0.9px] md:text-[32px] md:tracking-[-1.1px]")}>
              <a href={`#${section.id}`} className="group/h relative">
                {section.title}
                <span aria-hidden="true" className="ml-2 text-(--dev-fiber) opacity-0 transition-opacity group-hover/h:opacity-100">
                  #
                </span>
              </a>
            </h2>
            {section.lede && (
              <p className="max-w-[600px] text-base leading-[1.65] text-(--play-ink-soft) md:text-[17px]">
                <RichText text={section.lede} />
              </p>
            )}
            <Blocks blocks={section.blocks} id={`${page.slug}-${section.id}`} />
          </div>
        </section>
      ))}

      {page.next && (
        <section id="next" data-toc className="mt-12 flex w-full scroll-mt-28 flex-col gap-4 border-t border-(--dev-fiber) pt-10 md:mt-14 md:pt-12">
          <h2 className={cn(display, "text-[26px] leading-[1.1] tracking-[-0.9px] md:text-[32px]")}>Next</h2>
          <motion.div initial="hidden" whileInView="shown" viewport={{ once: true }} variants={stagger} className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-3">
            {page.next.map((card) => (
              <motion.div key={card.slug} variants={rise}>
                <SiteLink href={href(card.slug)} className="group pixel-box is-card flex h-full min-h-[268px] flex-col p-1 transition-transform duration-300 ease-(--spring) hover:-translate-y-1">
                  <span className="pixel-pocket flex h-[112px] w-full items-center justify-center" style={{ backgroundColor: paperVar[card.paper] }}>
                    <img src={card.art} alt="" loading="lazy" className="h-24 w-[124px] object-contain transition-transform duration-300 ease-(--spring) group-hover:scale-110 group-hover:-rotate-3" />
                  </span>
                  <span className="flex flex-1 flex-col gap-2 pt-4 pr-6 pb-7 pl-5">
                    <span className={cn(display, "text-xl leading-[1.15] tracking-[-0.5px]")}>{card.title}</span>
                    <span className="text-[14.5px] leading-[1.55] text-(--play-ink-soft)">{card.text}</span>
                    <span className="mt-auto pt-2">
                      <ArrowLink>Read the page</ArrowLink>
                    </span>
                  </span>
                </SiteLink>
              </motion.div>
            ))}
          </motion.div>
        </section>
      )}

      <nav aria-label="Pager" className="mt-12 flex w-full flex-col-reverse gap-4 border-t border-(--dev-fiber) pt-8 sm:flex-row sm:items-center sm:justify-between md:mt-14">
        <a href={`${REPO_URL}/edit/main/web/src/components/docs/content/${page.slug}.tsx`} className="site-link flex items-center gap-2 text-[14.5px] font-medium text-(--play-ink-soft) transition-colors hover:text-(--dev-pencil)">
          <GithubIcon className="size-4" />
          Edit this page on GitHub
        </a>
        <div className="flex gap-3 max-sm:flex-col">
          {prev && <PagerLink slug={prev.slug} dir="prev" />}
          {next && <PagerLink slug={next.slug} dir="next" />}
        </div>
      </nav>
    </article>
  )
}

function PagerLink({ slug, dir }: { slug: DocSlug; dir: "prev" | "next" }) {
  return (
    <SiteLink
      href={href(slug)}
      className={cn(
        "group pixel-box is-card flex flex-col gap-1.5 pt-4 pb-6 transition-transform duration-300 ease-(--spring) hover:-translate-y-1 sm:min-w-[220px]",
        dir === "next" ? "items-end pr-8 pl-6 text-right" : "items-start pr-6 pl-8",
      )}
    >
      <span className={cn(kicker, "text-(--play-ink-soft)")}>{dir === "next" ? "Next" : "Previous"}</span>
      <span className={cn(display, "flex items-center gap-2 text-[19px] leading-none tracking-[-0.4px]", dir === "prev" && "flex-row-reverse")}>
        {labelOf(slug)}
        <ArrowRight className={cn("size-[18px] transition-transform duration-300 ease-(--spring)", dir === "next" ? "group-hover:translate-x-1" : "rotate-180 group-hover:-translate-x-1")} />
      </span>
    </SiteLink>
  )
}

/** Tracks the section nearest the top of the viewport. */
function useActiveSection(page: DocPage) {
  const ids = useMemo(() => [...page.sections.map((s) => s.id), ...(page.next ? ["next"] : [])], [page])
  const [active, setActive] = useState(ids[0])
  useEffect(() => {
    setActive(ids[0])
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let current = ids[0]
        for (const id of ids) {
          const el = document.getElementById(id)
          if (el && el.getBoundingClientRect().top < 160) current = id
        }
        // At the very bottom, the last section wins even if it never reaches the top.
        if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) current = ids[ids.length - 1]
        setActive(current)
      })
    }
    update()
    addEventListener("scroll", update, { passive: true })
    return () => {
      removeEventListener("scroll", update)
      cancelAnimationFrame(frame)
    }
  }, [ids])
  return active
}

const tocLabel = (page: DocPage, id: string) => {
  const s = page.sections.find((x) => x.id === id)
  return s ? (s.step ? `${s.step}. ${s.title}` : s.title) : "Next"
}

function Toc({ page, onNavigate }: { page: DocPage; onNavigate?: () => void }) {
  const active = useActiveSection(page)
  const ids = [...page.sections.map((s) => s.id), ...(page.next ? ["next"] : [])]
  return (
    <nav aria-label="On this page" className="flex w-full flex-col gap-3 pt-1">
      <span className={cn(kicker, "text-(--play-ink-soft)")}>On this page</span>
      <ul className="flex flex-col border-l border-(--dev-fiber)">
        {ids.map((id) => (
          <li key={id} className="relative">
            {active === id && <motion.span layoutId={`toc-marker-${onNavigate ? "phone" : "rail"}`} transition={spring} className="absolute top-[9px] -left-0.5 h-4 w-[3px] bg-(--mascot-bookmark)" />}
            <a
              href={`#${id}`}
              onClick={onNavigate}
              className={cn("site-link block py-[7px] pl-4 text-sm leading-[1.35] transition-colors", active === id ? "font-semibold text-(--dev-pencil)" : "text-(--play-ink-soft) hover:text-(--dev-pencil)")}
            >
              {tocLabel(page, id)}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** Phones and tablets: a sticky bar under the nav with the page picker and "On this page". */
function PhoneDocsBar({ slug }: { slug: DocSlug }) {
  const [open, setOpen] = useState<"pages" | "toc" | null>(null)
  const page = docPages[slug]
  const active = useActiveSection(page)
  useEffect(() => setOpen(null), [slug])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null)
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [open])
  const close = () => setOpen(null)
  return (
    <div className="sticky top-[calc(56px+env(safe-area-inset-top))] z-40 min-[414px]:top-[calc(64px+env(safe-area-inset-top))] md:top-[calc(76px+env(safe-area-inset-top))] lg:hidden">
      <div className={cn("flex h-12 items-center gap-2 border-y border-(--dev-fiber) bg-(--dev-paper)/90 backdrop-blur-md", gutter)}>
        <button type="button" aria-expanded={open === "pages"} onClick={() => setOpen(open === "pages" ? null : "pages")} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span className={cn(kicker, "shrink-0 text-(--play-ink-soft)")}>Docs</span>
          <span className="truncate text-[15px] font-semibold">{labelOf(slug)}</span>
          <ChevronDownIcon className={cn("size-4 shrink-0 transition-transform duration-300 ease-(--spring)", open === "pages" && "rotate-180")} />
        </button>
        <button
          type="button"
          aria-expanded={open === "toc"}
          onClick={() => setOpen(open === "toc" ? null : "toc")}
          className="flex max-w-[45%] items-center gap-1.5 rounded-full bg-(--ink-3) px-3 py-1.5 text-[13px] font-medium"
        >
          <span className="truncate">{tocLabel(page, active)}</span>
          <ChevronDownIcon className={cn("size-3.5 shrink-0 transition-transform duration-300 ease-(--spring)", open === "toc" && "rotate-180")} />
        </button>
      </div>
      <AnimatePresence>
        {open && (
          <>
            <motion.button
              type="button"
              aria-label="Close"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={close}
              className="fixed inset-0 top-[inherit] -z-10 h-svh w-full bg-(--dev-pencil)/20"
            />
            <motion.div
              key={open}
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8, transition: { duration: 0.14 } }}
              transition={soft}
              className={cn("absolute inset-x-0 top-full max-h-[70svh] overflow-y-auto border-b border-(--dev-fiber) bg-(--dev-paper) pt-5 pb-6 shadow-[0_24px_40px_-24px_var(--dev-shadow)]", gutter)}
            >
              {open === "pages" ? <Sidebar slug={slug} onNavigate={close} /> : <Toc page={page} onNavigate={close} />}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  )
}
