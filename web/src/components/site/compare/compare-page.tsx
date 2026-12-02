import { useEffect, type ReactNode } from "react"
import { ArrowRight, ArrowUpRightIcon, CheckIcon, LayersIcon, SearchIcon } from "@/components/site/site-icons"
import { display, gutter, Nav, PaperButton, PrimaryButton, SiteFooter, SiteLink } from "@/components/site/site-chrome"
import { cn } from "@/lib/utils"
import { SITE_URL, siteSeo } from "@/site/seo-copy"
import { COMPARE_DATA, COMPARE_SLUGS, type ComparePageData, type CompareSlug } from "./compare-data"

export type { CompareSlug }
export { isCompareSlug } from "./compare-data"

const mono = "font-(family-name:--gallery-mono)"
const body = "text-[17px] leading-[1.7] text-(--play-ink-soft)"
const cardPaper = (color: string) => ({ ["--pb-face" as string]: color })

/** The same metadata contract as DocsPage, so a client-side route change updates the head correctly. */
function useCompareMetadata(data: ComparePageData) {
  useEffect(() => {
    const seo = siteSeo[data.path]
    const url = `${SITE_URL}${data.path}`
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
  }, [data.path])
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

function Hero({ data }: { data: ComparePageData }) {
  return (
    <section className={cn("mx-auto w-full max-w-[1440px] pt-8 pb-14 md:pt-14 md:pb-20", gutter)}>
      <nav aria-label="Breadcrumb" className={cn(mono, "flex flex-wrap items-center gap-2 text-xs tracking-[0.3px] text-(--play-ink-soft)")}>
        <SiteLink href="/" className="site-link hover:text-(--dev-pencil)">
          Home
        </SiteLink>
        <span aria-hidden="true">/</span>
        <SiteLink href="/alternatives" className="site-link hover:text-(--dev-pencil)">
          Alternatives
        </SiteLink>
        <span aria-hidden="true">/</span>
        <span aria-current="page" className="font-medium text-(--dev-pencil)">
          {data.tool}
        </span>
      </nav>

      <div className="mt-9 grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_370px] lg:gap-16">
        <div className="min-w-0">
          <Kicker>{data.eyebrow}</Kicker>
          <h1 className={cn(display, "mt-3 max-w-[820px] text-[46px] leading-[0.95] tracking-[-0.055em] min-[414px]:text-[54px] sm:text-[68px] lg:text-[84px]")}>{data.title}</h1>
          <p className="mt-6 max-w-[680px] text-[20px] leading-[1.5] text-(--play-ink-soft) sm:text-[23px]">{data.lede}</p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <PaperButton href="/docs/install">
              Install Snip
              <ArrowRight className="size-4" aria-hidden="true" />
            </PaperButton>
            <SiteLink href="/docs/use" className="site-btn is-paper">
              See how capture works
            </SiteLink>
          </div>
          <p className="mt-4 text-sm leading-[1.55] text-(--play-ink-soft)">
            Free to self-host. No account for local mode.{" "}
            <a href={data.toolUrl} target="_blank" rel="noopener noreferrer" className="site-link font-medium text-(--dev-blue) underline decoration-(--dev-blue)/25 underline-offset-4">
              Visit {data.tool}
            </a>
          </p>
        </div>

        <aside className="pixel-box is-card p-6 sm:p-7" style={cardPaper("var(--dev-sky)")}>
          <div className="flex items-start justify-between gap-4">
            <div>
              <Kicker>The short version</Kicker>
              <p className={cn(display, "mt-2 text-[25px] leading-[1.08] tracking-[-0.04em]")}>Two different jobs.</p>
            </div>
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-(--dev-paper) text-(--dev-blue)">
              <LayersIcon className="size-5" aria-hidden="true" />
            </span>
          </div>
          <dl className="mt-6 flex flex-col gap-5">
            <div className="border-t border-(--dev-pencil)/12 pt-4">
              <dt className={cn(mono, "text-[11px] font-medium tracking-[1.3px] text-(--play-ink-soft) uppercase")}>{data.tool}</dt>
              <dd className="mt-1.5 text-[15px] leading-[1.55] text-(--dev-pencil)">{data.shortVersion.tool}</dd>
            </div>
            <div className="border-t border-(--dev-pencil)/12 pt-4">
              <dt className={cn(mono, "text-[11px] font-medium tracking-[1.3px] text-(--dev-blue) uppercase")}>Snip</dt>
              <dd className="mt-1.5 text-[15px] leading-[1.55] text-(--dev-pencil)">{data.shortVersion.snip}</dd>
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
  )
}

function ToolSection({ data }: { data: ComparePageData }) {
  return (
    <section className="border-y border-(--dev-fiber) bg-(--dev-paper)">
      <div className={cn("mx-auto grid w-full max-w-[1440px] gap-10 py-14 md:py-20 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-20", gutter)}>
        <div>
          <Kicker>Why {data.tool} works</Kicker>
          <h2 className={cn(display, "mt-3 max-w-[440px] text-[36px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>A strong first pass, before the exact page.</h2>
          <p className={cn(body, "mt-5 max-w-[470px]")}>
            The best comparison starts by respecting the other tool. {data.tool} is useful for a specific part of the work, and naming that part makes the choice clearer.
          </p>
          <div className="mt-7 flex flex-col gap-3">
            {data.toolStrengths.map((point, i) => (
              <div key={point.title} className="flex items-start gap-3">
                <span className={cn(mono, "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-(--dev-pencil) text-[11px] font-medium text-(--dev-paper)")} aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <p className="text-[15px] leading-[1.6] text-(--play-ink-soft)">
                  <strong className="font-semibold text-(--dev-pencil)">{point.title}.</strong> {point.body}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <div className="pixel-box is-card p-6 sm:p-8" style={cardPaper("var(--dev-butter)")}>
            <div className="flex items-center gap-3">
              <span className="grid size-9 place-items-center rounded-full bg-(--dev-paper) text-(--dev-pencil)">
                <SearchIcon className="size-[18px]" aria-hidden="true" />
              </span>
              <Kicker>Where Snip starts</Kicker>
            </div>
            <h2 className={cn(display, "mt-4 text-[30px] leading-[1.05] tracking-[-0.04em] sm:text-[38px]")}>The exact page, not a stand-in.</h2>
            <p className="mt-4 text-[16px] leading-[1.65] text-(--dev-pencil)">
              Snip is a local-first capture library for the site in front of you. It keeps the screenshot, the styles and the motion together, then exposes them to a coding agent over MCP.
            </p>
            <ul className="mt-5 flex flex-col gap-3">
              {data.snipDifferences.map((point) => (
                <li key={point} className="flex items-start gap-2.5 text-[15px] leading-[1.6] text-(--play-ink-soft)">
                  <CheckIcon className="mt-0.5 size-4 shrink-0 text-(--green-9)" aria-hidden="true" />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1">
            <ArrowLink href="/docs/connect">Connect your agent</ArrowLink>
            <ArrowLink href="/docs/privacy">How privacy works</ArrowLink>
          </div>
        </div>
      </div>
    </section>
  )
}

function ComparisonTable({ data }: { data: ComparePageData }) {
  return (
    <section className={cn("mx-auto w-full max-w-[1440px] py-14 md:py-20", gutter)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Kicker>Line by line</Kicker>
          <h2 className={cn(display, "mt-2 text-[36px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>{data.tool} vs Snip</h2>
        </div>
        <p className="max-w-[430px] text-sm leading-[1.6] text-(--play-ink-soft)">A practical comparison, not a feature-count contest. Each row asks what you are trying to do.</p>
      </div>

      <div className="pixel-box is-card mt-8 overflow-hidden" style={cardPaper("var(--dev-paper)")}>
        <div className="overflow-x-auto">
          <table className="block w-full border-collapse text-left md:table md:min-w-[760px]">
            <caption className="sr-only">Feature comparison between {data.tool} and Snip</caption>
            <thead className="hidden md:table-header-group">
              <tr className={cn(mono, "border-b border-(--dev-fiber) text-[11px] font-medium tracking-[1.3px] text-(--play-ink-soft) uppercase")}>
                <th scope="col" className="w-[22%] px-5 py-4 font-medium sm:px-7">
                  Question
                </th>
                <th scope="col" className="w-[39%] px-5 py-4 font-medium sm:px-7">
                  {data.tool}
                </th>
                <th scope="col" className="w-[39%] px-5 py-4 font-medium text-(--dev-blue) sm:px-7">
                  Snip
                </th>
              </tr>
            </thead>
            <tbody className="block md:table-row-group">
              {data.rows.map((row) => (
                <tr key={row.label} className="block border-b border-(--dev-fiber) last:border-0 md:table-row">
                  <th scope="row" className="block px-5 pt-4 pb-1 align-top text-[14px] leading-[1.45] font-semibold text-(--dev-pencil) sm:px-7 md:table-cell md:py-5">
                    {row.label}
                  </th>
                  <td className="block px-5 py-1 align-top text-[14px] leading-[1.55] text-(--play-ink-soft) sm:px-7 md:table-cell md:py-5">
                    <span className={cn(mono, "mb-1 block text-[10px] font-medium tracking-[1.2px] text-(--play-ink-soft) uppercase md:hidden")}>{data.tool}</span>
                    {row.tool}
                  </td>
                  <td className="block bg-(--dev-sky)/45 px-5 pt-2 pb-4 align-top text-[14px] leading-[1.55] text-(--dev-pencil) sm:px-7 md:table-cell md:py-5">
                    <span className={cn(mono, "mb-1 block text-[10px] font-medium tracking-[1.2px] text-(--dev-blue) uppercase md:hidden")}>Snip</span>
                    {row.snip}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

function PickCards({ data }: { data: ComparePageData }) {
  const cards = [
    {
      kicker: `When to pick ${data.tool}`,
      title: "When the catalog is the point.",
      points: data.pickTool,
      paper: "var(--dev-sheet, #fffdf7)",
      icon: SearchIcon,
    },
    {
      kicker: "When to pick Snip",
      title: "When the page is the point.",
      points: data.pickSnip,
      paper: "var(--dev-leaf)",
      icon: CheckIcon,
    },
    {
      kicker: "Using both together",
      title: "Discover, then capture.",
      points: data.together,
      paper: "var(--dev-butter)",
      icon: LayersIcon,
    },
  ] as const

  return (
    <section className={cn("mx-auto w-full max-w-[1440px] pb-14 md:pb-20", gutter)}>
      <div className="grid gap-4 lg:grid-cols-3">
        {cards.map((card) => {
          const Icon = card.icon
          return (
            <div key={card.kicker} className="pixel-box is-card flex h-full flex-col p-6 sm:p-7" style={cardPaper(card.paper)}>
              <div className="flex items-center justify-between gap-4">
                <Kicker>{card.kicker}</Kicker>
                <span className="grid size-8 place-items-center rounded-full bg-(--dev-paper) text-(--dev-pencil)">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
              </div>
              <h2 className={cn(display, "mt-4 text-[27px] leading-[1.06] tracking-[-0.04em]")}>{card.title}</h2>
              <ul className="mt-5 flex flex-col gap-3">
                {card.points.map((point) => (
                  <li key={point} className="flex items-start gap-2.5 text-[14px] leading-[1.6] text-(--play-ink-soft)">
                    <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-(--dev-pencil)" aria-hidden="true" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Workflow({ data }: { data: ComparePageData }) {
  return (
    <section className="border-y border-(--dev-fiber) bg-(--dev-paper)">
      <div className={cn("mx-auto w-full max-w-[1440px] py-14 md:py-20", gutter)}>
        <div className="grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-20">
          <div>
            <Kicker>The Snip workflow</Kicker>
            <h2 className={cn(display, "mt-3 text-[36px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>From a URL to evidence an agent can use.</h2>
            <p className={cn(body, "mt-5 max-w-[440px]")}>
              The goal is not more screenshots. It is a reference that still answers a question after the page changes, the browser closes or the next teammate opens the file.
            </p>
          </div>
          <ol className="flex flex-col gap-0">
            {data.workflow.map((step, i) => (
              <li key={step.title} className="grid grid-cols-[44px_minmax(0,1fr)] gap-4 border-t border-(--dev-fiber) py-5 first:border-0 first:pt-0 sm:grid-cols-[56px_minmax(0,1fr)] sm:gap-6">
                <span className={cn(mono, "text-[12px] font-medium tracking-[0.8px] text-(--dev-blue)")} aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div>
                  <h3 className="text-[19px] leading-[1.2] font-semibold tracking-[-0.02em] text-(--dev-pencil)">{step.title}</h3>
                  <p className="mt-1.5 text-[15px] leading-[1.65] text-(--play-ink-soft)">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}

function Faq({ data }: { data: ComparePageData }) {
  return (
    <section className={cn("mx-auto w-full max-w-[1000px] py-14 md:py-20", gutter)}>
      <Kicker>Questions, answered</Kicker>
      <h2 className={cn(display, "mt-3 text-[36px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>{data.tool} and Snip, together.</h2>
      <div className="mt-8 flex flex-col">
        {data.faqs.map((item, i) => (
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
  )
}

function Cta({ data }: { data: ComparePageData }) {
  return (
    <section className={cn("mx-auto w-full max-w-[1440px] pb-14 md:pb-20", gutter)}>
      <div className="pixel-box p-7 sm:p-10 md:p-12" style={cardPaper("var(--dev-sky)")}>
        <div className="grid items-center gap-8 md:grid-cols-[minmax(0,1fr)_auto] md:gap-12">
          <div>
            <Kicker>Start with one real site</Kicker>
            <h2 className={cn(display, "mt-3 max-w-[650px] text-[34px] leading-[1.02] tracking-[-0.045em] sm:text-[46px]")}>Keep the reference that made you stop scrolling.</h2>
            <p className="mt-4 max-w-[620px] text-[16px] leading-[1.65] text-(--play-ink-soft)">
              Install Snip, capture a page you already care about, and ask your agent what the page is made of. The local library is free; cloud mode is there when you need it.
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
          <ArrowLink href="/docs/connect">Connect Claude Code, Cursor, Codex or OpenCode</ArrowLink>
          <ArrowLink href="/docs/use">Capture a site, styles and motion</ArrowLink>
        </div>
      </div>
    </section>
  )
}

function CrossLinks({ data }: { data: ComparePageData }) {
  const others = COMPARE_SLUGS.filter((slug) => slug !== data.slug).map((slug) => COMPARE_DATA[slug])
  return (
    <section className={cn("mx-auto w-full max-w-[1440px] pb-16 md:pb-24", gutter)}>
      <div className="grid gap-10 border-t border-(--dev-fiber) pt-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <Kicker>Keep comparing</Kicker>
          <h2 className={cn(display, "mt-2 text-[30px] leading-[1.05] tracking-[-0.04em]")}>The right tool depends on the question.</h2>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            {others.map((other) => (
              <SiteLink key={other.slug} href={other.path} className="site-link group flex items-start justify-between gap-4 rounded-xl border border-(--dev-fiber) bg-(--dev-paper) p-4 transition-colors hover:border-(--dev-pencil)/25 hover:bg-(--ink-2)">
                <span>
                  <span className={cn(mono, "block text-[10px] font-medium tracking-[1.3px] text-(--play-ink-soft) uppercase")}>Compare</span>
                  <span className="mt-1 block text-[17px] font-semibold text-(--dev-pencil)">Snip vs {other.tool}</span>
                </span>
                <ArrowUpRightIcon className="mt-1 size-4 shrink-0 text-(--play-ink-soft) transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
              </SiteLink>
            ))}
          </div>
        </div>
        <div className="md:pl-8">
          <Kicker>Go deeper</Kicker>
          <h2 className={cn(display, "mt-2 text-[30px] leading-[1.05] tracking-[-0.04em]")}>See how Snip fits the work.</h2>
          <div className="mt-5 grid gap-2 sm:grid-cols-2">
            {[
              ["All alternatives", "/alternatives"],
              ["Install Snip", "/docs/install"],
              ["Use Snip", "/docs/use"],
              ["Connect your agent", "/docs/connect"],
              ["Privacy and security", "/docs/privacy"],
              ["Developer guide", "/docs/develop"],
              ["llms.txt", "/llms.txt"],
            ].map(([label, href]) => (
              <ArrowLink key={href} href={href}>
                {label}
              </ArrowLink>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

export function ComparePage({ slug }: { slug: CompareSlug }) {
  const data = COMPARE_DATA[slug]
  useCompareMetadata(data)
  return (
    <div className="snip-site min-h-svh overflow-x-clip">
      <Nav />
      <main>
        <Hero data={data} />
        <ToolSection data={data} />
        <ComparisonTable data={data} />
        <PickCards data={data} />
        <Workflow data={data} />
        <Faq data={data} />
        <Cta data={data} />
        <CrossLinks data={data} />
      </main>
      <SiteFooter />
    </div>
  )
}
