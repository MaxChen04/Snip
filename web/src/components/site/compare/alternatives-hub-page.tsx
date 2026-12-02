import { useEffect, type ReactNode } from "react"
import { ArrowRight, ArrowUpRightIcon, CheckIcon, LayersIcon, SearchIcon } from "@/components/site/site-icons"
import { display, gutter, Nav, PaperButton, PrimaryButton, SiteFooter, SiteLink } from "@/components/site/site-chrome"
import { cn } from "@/lib/utils"
import { ALTERNATIVES_HUB_PATH, REPO_URL, SITE_URL, siteSeo } from "@/site/seo-copy"
import { ALTERNATIVES_HUB, COMPARE_DATA, COMPARE_SLUGS } from "./compare-data"

const mono = "font-(family-name:--gallery-mono)"
const body = "text-[17px] leading-[1.7] text-(--play-ink-soft)"
const cardPaper = (color: string) => ({ ["--pb-face" as string]: color })

/** Keep client-side route transitions inside the docs/compare entry synced with the prerendered head. */
function useHubMetadata() {
  useEffect(() => {
    const seo = siteSeo[ALTERNATIVES_HUB_PATH]
    const url = `${SITE_URL}${ALTERNATIVES_HUB_PATH}`
    document.title = seo.title
    const setMeta = (selector: string, value: string, attribute = "content") => document.querySelector(selector)?.setAttribute(attribute, value)
    setMeta('meta[name="description"]', seo.description)
    setMeta('meta[property="og:title"]', seo.title)
    setMeta('meta[property="og:description"]', seo.description)
    setMeta('meta[property="og:url"]', url)
    setMeta('meta[property="og:type"]', "website")
    setMeta('meta[name="twitter:title"]', seo.title)
    setMeta('meta[name="twitter:description"]', seo.description)
    setMeta('link[rel="canonical"]', url, "href")
  }, [])
}

function Kicker({ children }: { children: ReactNode }) {
  return <p className={cn(mono, "text-xs font-medium tracking-[1.5px] text-(--play-ink-soft) uppercase")}>{children}</p>
}

function ArrowLink({ href, children }: { href: string; children: string }) {
  return (
    <SiteLink href={href} className="site-link group inline-flex items-center gap-2 text-[15px] font-semibold text-(--dev-blue) underline decoration-(--dev-blue)/25 underline-offset-4 transition-colors hover:decoration-(--dev-blue)">
      {children}
      <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
    </SiteLink>
  )
}

const cardPapers = ["var(--dev-sky)", "var(--dev-butter)", "var(--dev-leaf)"] as const

export function AlternativesHubPage() {
  useHubMetadata()
  const comparisons = COMPARE_SLUGS.map((slug) => COMPARE_DATA[slug])

  return (
    <div className="snip-site min-h-svh overflow-x-clip">
      <Nav />
      <main>
        <section className={cn("mx-auto w-full max-w-[1440px] pt-8 pb-14 md:pt-14 md:pb-20", gutter)}>
          <nav aria-label="Breadcrumb" className={cn(mono, "flex flex-wrap items-center gap-2 text-xs tracking-[0.3px] text-(--play-ink-soft)")}>
            <SiteLink href="/" className="site-link hover:text-(--dev-pencil)">
              Home
            </SiteLink>
            <span aria-hidden="true">/</span>
            <span aria-current="page" className="font-medium text-(--dev-pencil)">
              Alternatives
            </span>
          </nav>

          <div className="mt-9 grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_370px] lg:gap-16">
            <div className="min-w-0">
              <Kicker>{ALTERNATIVES_HUB.eyebrow}</Kicker>
              <h1 className={cn(display, "mt-3 max-w-[860px] text-[44px] leading-[0.95] tracking-[-0.055em] min-[414px]:text-[52px] sm:text-[66px] lg:text-[82px]")}>
                {ALTERNATIVES_HUB.title}
              </h1>
              <p className="mt-6 max-w-[700px] text-[20px] leading-[1.5] text-(--play-ink-soft) sm:text-[23px]">{ALTERNATIVES_HUB.lede}</p>
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <PaperButton href="/docs/install">
                  Install Snip
                  <ArrowRight className="size-4" aria-hidden="true" />
                </PaperButton>
                <SiteLink href="/docs/connect" className="site-btn is-paper">
                  Explore design gallery MCP
                </SiteLink>
              </div>
            </div>

            <aside className="pixel-box is-card p-6 sm:p-7" style={cardPaper("var(--dev-sky)")}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Kicker>Quick orientation</Kicker>
                  <p className={cn(display, "mt-2 text-[25px] leading-[1.08] tracking-[-0.04em]")}>Catalog vs capture.</p>
                </div>
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-(--dev-paper) text-(--dev-blue)">
                  <LayersIcon className="size-5" aria-hidden="true" />
                </span>
              </div>
              <dl className="mt-6 flex flex-col gap-5">
                <div className="border-t border-(--dev-pencil)/12 pt-4">
                  <dt className={cn(mono, "text-[11px] font-medium tracking-[1.3px] text-(--play-ink-soft) uppercase")}>Hosted galleries</dt>
                  <dd className="mt-1.5 text-[15px] leading-[1.55] text-(--dev-pencil)">Browse curated screens, flows and moodboards when you are exploring a direction.</dd>
                </div>
                <div className="border-t border-(--dev-pencil)/12 pt-4">
                  <dt className={cn(mono, "text-[11px] font-medium tracking-[1.3px] text-(--dev-blue) uppercase")}>Snip</dt>
                  <dd className="mt-1.5 text-[15px] leading-[1.55] text-(--dev-pencil)">Capture any live website locally and hand its exact styles, tokens and motion to your agent over MCP.</dd>
                </div>
              </dl>
              <div className="mt-6 grid grid-cols-3 gap-2 border-t border-(--dev-pencil)/12 pt-4">
                {[
                  ["Free", "self-host"],
                  ["17", "MCP tools"],
                  ["Local", "by default"],
                ].map(([big, small]) => (
                  <div key={small} className="flex flex-col gap-0.5">
                    <span className={cn(display, "text-[21px] leading-none tracking-[-0.03em]")}>{big}</span>
                    <span className="text-[11px] leading-[1.3] text-(--play-ink-soft)">{small}</span>
                  </div>
                ))}
              </div>
            </aside>
          </div>
        </section>

        <section className="border-y border-(--dev-fiber) bg-(--dev-paper)">
          <div className={cn("mx-auto w-full max-w-[1440px] py-14 md:py-20", gutter)}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <Kicker>Deep dives</Kicker>
                <h2 className={cn(display, "mt-2 text-[36px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>Compare Snip side by side</h2>
              </div>
              <p className="max-w-[440px] text-sm leading-[1.6] text-(--play-ink-soft)">Each guide covers what the other tool does well, where Snip differs, and how to use both together.</p>
            </div>

            <div className="mt-8 grid gap-5 lg:grid-cols-3">
              {comparisons.map((item, i) => (
                <article key={item.slug} className="pixel-box is-card flex h-full flex-col justify-between p-6 sm:p-7" style={cardPaper(cardPapers[i % cardPapers.length])}>
                  <div>
                    <div className="flex items-center justify-between gap-4">
                      <Kicker>{item.tool} alternative</Kicker>
                      <span className="grid size-8 place-items-center rounded-full bg-(--dev-paper) text-(--dev-pencil)">
                        <SearchIcon className="size-4" aria-hidden="true" />
                      </span>
                    </div>
                    <h3 className={cn(display, "mt-4 text-[27px] leading-[1.06] tracking-[-0.04em]")}>Snip vs {item.tool}</h3>
                    <p className="mt-3 text-[15px] leading-[1.6] text-(--dev-pencil)">{item.summary}</p>
                    <dl className="mt-5 flex flex-col gap-3 border-t border-(--dev-pencil)/12 pt-4 text-[14px] leading-[1.55]">
                      <div>
                        <dt className={cn(mono, "text-[10px] font-medium tracking-[1.2px] text-(--play-ink-soft) uppercase")}>{item.tool}</dt>
                        <dd className="mt-0.5 text-(--play-ink-soft)">{item.shortVersion.tool}</dd>
                      </div>
                      <div>
                        <dt className={cn(mono, "text-[10px] font-medium tracking-[1.2px] text-(--dev-blue) uppercase")}>Snip</dt>
                        <dd className="mt-0.5 text-(--dev-pencil)">{item.shortVersion.snip}</dd>
                      </div>
                    </dl>
                  </div>
                  <div className="mt-6 pt-2">
                    <SiteLink href={item.path} className="site-link group inline-flex items-center gap-2 text-[15px] font-semibold text-(--dev-blue) underline decoration-(--dev-blue)/25 underline-offset-4 transition-colors hover:decoration-(--dev-blue)">
                      Read Snip vs {item.tool}
                      <ArrowUpRightIcon className="size-4 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
                    </SiteLink>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className={cn("mx-auto w-full max-w-[1440px] py-14 md:py-20", gutter)}>
          <div className="grid gap-10 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-16">
            <div className="flex flex-col gap-4">
              <Kicker>Why another category exists</Kicker>
              <h2 className={cn(display, "text-[34px] leading-[1.02] tracking-[-0.045em] sm:text-[44px]")}>What makes an agentic design gallery different.</h2>
              {ALTERNATIVES_HUB.intro.map((paragraph) => (
                <p key={paragraph} className={body}>
                  {paragraph}
                </p>
              ))}
            </div>

            <div className="pixel-box is-card flex flex-col justify-between p-6 sm:p-8" style={cardPaper("var(--dev-butter)")}>
              <div>
                <Kicker>License and self-hosting</Kicker>
                <h2 className={cn(display, "mt-3 text-[28px] leading-[1.05] tracking-[-0.04em] sm:text-[34px]")}>{ALTERNATIVES_HUB.openSourceHeading}</h2>
                <div className="mt-4 flex flex-col gap-4">
                  {ALTERNATIVES_HUB.openSourceBody.map((paragraph) => (
                    <p key={paragraph} className="text-[15px] leading-[1.65] text-(--dev-pencil)">
                      {paragraph}
                    </p>
                  ))}
                </div>
                <ul className="mt-5 flex flex-col gap-2.5 text-[14.5px] leading-[1.55] text-(--dev-pencil)">
                  {[
                    "Free to download, self-host, modify and fork, including at work",
                    "Local-first by default with zero telemetry in the app or your own Cloudflare mode",
                    "Full code, capture agent and MCP server on GitHub",
                  ].map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <CheckIcon className="mt-0.5 size-4 shrink-0 text-(--green-9)" aria-hidden="true" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-(--dev-pencil)/12 pt-4">
                <a href={`${REPO_URL}/blob/main/LICENSE`} className="site-link text-sm font-semibold text-(--dev-blue) underline decoration-(--dev-blue)/25 underline-offset-4">
                  Read the LICENSE on GitHub
                </a>
                <ArrowLink href="/docs/develop">Build from source</ArrowLink>
              </div>
            </div>
          </div>
        </section>

        <section className={cn("mx-auto w-full max-w-[1440px] pb-14 md:pb-20", gutter)}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <Kicker>At a glance</Kicker>
              <h2 className={cn(display, "mt-2 text-[36px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>Snip vs Mobbin, Cosmos and Refero</h2>
            </div>
            <p className="max-w-[430px] text-sm leading-[1.6] text-(--play-ink-soft)">A side-by-side summary across the four tools, focused on workflow, agent access and ownership.</p>
          </div>

          <div className="pixel-box is-card mt-8 overflow-hidden" style={cardPaper("var(--dev-paper)")}>
            <div className="overflow-x-auto">
              <table className="block w-full border-collapse text-left lg:table lg:min-w-[920px]">
                <caption className="sr-only">Comparison matrix of Snip, Mobbin, Cosmos and Refero</caption>
                <thead className="hidden lg:table-header-group">
                  <tr className={cn(mono, "border-b border-(--dev-fiber) text-[11px] font-medium tracking-[1.3px] text-(--play-ink-soft) uppercase")}>
                    <th scope="col" className="w-[16%] px-5 py-4 font-medium">
                      Dimension
                    </th>
                    <th scope="col" className="w-[24%] px-5 py-4 font-medium text-(--dev-blue)">
                      Snip
                    </th>
                    <th scope="col" className="w-[20%] px-5 py-4 font-medium">
                      Mobbin
                    </th>
                    <th scope="col" className="w-[20%] px-5 py-4 font-medium">
                      Cosmos
                    </th>
                    <th scope="col" className="w-[20%] px-5 py-4 font-medium">
                      Refero
                    </th>
                  </tr>
                </thead>
                <tbody className="block lg:table-row-group">
                  {ALTERNATIVES_HUB.matrixRows.map((row) => (
                    <tr key={row.label} className="block border-b border-(--dev-fiber) last:border-0 lg:table-row">
                      <th scope="row" className="block px-5 pt-4 pb-1 align-top text-[14px] leading-[1.45] font-semibold text-(--dev-pencil) lg:table-cell lg:py-5">
                        {row.label}
                      </th>
                      <td className="block bg-(--dev-sky)/45 px-5 py-2 align-top text-[14px] leading-[1.55] text-(--dev-pencil) lg:table-cell lg:py-5">
                        <span className={cn(mono, "mb-1 block text-[10px] font-medium tracking-[1.2px] text-(--dev-blue) uppercase lg:hidden")}>Snip</span>
                        {row.snip}
                      </td>
                      <td className="block px-5 py-1.5 align-top text-[14px] leading-[1.55] text-(--play-ink-soft) lg:table-cell lg:py-5">
                        <span className={cn(mono, "mb-1 block text-[10px] font-medium tracking-[1.2px] text-(--play-ink-soft) uppercase lg:hidden")}>Mobbin</span>
                        {row.mobbin}
                      </td>
                      <td className="block px-5 py-1.5 align-top text-[14px] leading-[1.55] text-(--play-ink-soft) lg:table-cell lg:py-5">
                        <span className={cn(mono, "mb-1 block text-[10px] font-medium tracking-[1.2px] text-(--play-ink-soft) uppercase lg:hidden")}>Cosmos</span>
                        {row.cosmos}
                      </td>
                      <td className="block px-5 pt-1.5 pb-4 align-top text-[14px] leading-[1.55] text-(--play-ink-soft) lg:table-cell lg:py-5">
                        <span className={cn(mono, "mb-1 block text-[10px] font-medium tracking-[1.2px] text-(--play-ink-soft) uppercase lg:hidden")}>Refero</span>
                        {row.refero}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className={cn("mx-auto w-full max-w-[1000px] pb-14 md:pb-20", gutter)}>
          <Kicker>Questions, answered</Kicker>
          <h2 className={cn(display, "mt-3 text-[36px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>Choosing a design gallery alternative.</h2>
          <div className="mt-8 flex flex-col">
            {ALTERNATIVES_HUB.faqs.map((item, i) => (
              <details key={item.question} open={i === 0} className="group border-t border-(--dev-fiber) py-1 last:border-b">
                <summary className="flex cursor-pointer list-none items-start justify-between gap-5 py-5 text-left text-[17px] leading-[1.35] font-semibold tracking-[-0.015em] text-(--dev-pencil) [&::-webkit-details-marker]:hidden">
                  <span>{item.question}</span>
                  <span className="mt-1 grid size-6 shrink-0 place-items-center rounded-full bg-(--ink-3) text-(--dev-pencil) transition-transform duration-200 group-open:rotate-45" aria-hidden="true">
                    <span className="text-[17px] leading-none">+</span>
                  </span>
                </summary>
                <p className="max-w-[760px] pb-5 text-[16px] leading-[1.7] text-(--play-ink-soft)">{item.answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section className={cn("mx-auto w-full max-w-[1440px] pb-16 md:pb-24", gutter)}>
          <div className="pixel-box p-7 sm:p-10 md:p-12" style={cardPaper("var(--dev-sky)")}>
            <div className="grid items-center gap-8 md:grid-cols-[minmax(0,1fr)_auto] md:gap-12">
              <div>
                <Kicker>Start local</Kicker>
                <h2 className={cn(display, "mt-3 max-w-[650px] text-[34px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>Build a design gallery your agent can actually query.</h2>
                <p className="mt-4 max-w-[620px] text-[16px] leading-[1.65] text-(--play-ink-soft)">
                  Install Snip on macOS, capture a real site, and connect Claude Code, Cursor, Codex or OpenCode over the local 17-tool design gallery MCP server.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 md:flex-col md:items-stretch">
                <PrimaryButton />
                <PaperButton href="/docs/install">Read the install guide</PaperButton>
                <SiteLink href="/llms.txt" className="site-link px-1 text-center text-sm font-medium text-(--dev-blue) underline decoration-(--dev-blue)/25 underline-offset-4">
                  For your agent: llms.txt
                </SiteLink>
              </div>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-(--dev-pencil)/12 pt-4">
              <ArrowLink href="/docs/connect">Connect your coding agent (MCP)</ArrowLink>
              <ArrowLink href="/docs/use">Capture sites, styles and motion</ArrowLink>
              <ArrowLink href="/docs/privacy">Privacy and zero app telemetry</ArrowLink>
              <SiteLink href="/alternatives.md" className="site-link [font-family:var(--gallery-mono)] text-sm font-medium text-(--dev-blue) underline decoration-(--dev-blue)/25 underline-offset-4">
                alternatives.md
              </SiteLink>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
