/**
 * The static stand-in for the Watch demo.
 *
 * Server-rendered with the rest of the home page so the section has real text
 * and an exact height on both mobile and desktop before any JavaScript runs.
 * It imports no atlas, no motion and no demo code, so the live WatchSnipWork
 * chunk stays off the initial home page entirely.
 */

const chapters = [
  {
    id: "capture",
    num: "01",
    short: "Paste once",
    title: "Paste once. Watch pages land.",
    desc: "Paste a link in search. Enter saves that page; Save linked pages reads the sitemap, then follows the site\u2019s own links, pricing first.",
  },
  { id: "lens", num: "02", short: "The lens", title: "Skim it all with the lens.", desc: "" },
  { id: "board", num: "03", short: "Boards", title: "Make a board of the good bits.", desc: "" },
  { id: "styles", num: "04", short: "Styles", title: "Read the styles it really uses.", desc: "" },
  { id: "agent", num: "05", short: "Agent", title: "Your agent asks. Snip answers.", desc: "" },
] as const

export function WatchPoster() {
  return (
    <div className="flex w-full flex-1 flex-col gap-6 lg:gap-8">
      <div className="flex w-full flex-1 min-h-0 flex-col gap-6 lg:flex-row">
        <div className="hidden w-[300px] shrink-0 flex-col justify-center gap-1 lg:flex">
          {chapters.map((c, i) => (
            <div key={c.num} className={"flex flex-col px-7 py-[18px]" + (i === 0 ? " gap-3 pt-6 pb-7" : " gap-1.5")}>
              <span className="[color:var(--dev-blue)] [font-family:var(--gallery-mono)] text-[13px] font-medium leading-none">{c.num}</span>
              <span className="[color:var(--play-display)] text-[22px] font-bold leading-[1.15] tracking-[-0.5px]">{c.title}</span>
              {i === 0 && (
                <span className="[color:var(--play-ink-soft)] [font-family:var(--font-sans)] text-base font-normal leading-[1.55]">{c.desc}</span>
              )}
            </div>
          ))}
        </div>
        <div
          className="relative block aspect-[1.1] flex-1 overflow-clip rounded-[20px] bg-(--dev-sky) [container-type:size] lg:aspect-auto lg:min-h-[480px] lg:rounded-[28px]"
        >
          <picture>
            <source srcSet="/site/stage.avif" type="image/avif" />
            <img
              src="/site/stage.webp"
              alt=""
              aria-hidden="true"
              width={1536}
              height={1024}
              loading="lazy"
              decoding="async"
              fetchPriority="low"
              className="pointer-events-none absolute inset-0 size-full object-cover object-left"
            />
          </picture>
          <picture>
            <source srcSet="/site/watch-poster.avif" type="image/avif" />
            <img
              src="/site/watch-poster.webp"
              alt="The Snip library window with linear.app typed in search, offering Save page (highlighted), Save linked pages and More options"
              width={1440}
              height={900}
              loading="lazy"
              decoding="async"
              className="absolute left-3 top-3 aspect-[1.6] w-[calc(100cqw_-_24px)] rounded-[12px] object-cover object-top shadow-[0_0_0_1px_rgb(33_32_28/0.12),0_2px_4px_var(--dev-shadow),0_24px_60px_var(--dev-shadow)] lg:left-6 lg:top-6 lg:w-[min(89.4cqw,calc((100cqh_-_164px)*1.6))]"
            />
          </picture>
        </div>
      </div>
      <div className="flex flex-col gap-4 lg:hidden">
        <div role="tablist" aria-label="Chapters" className="-mr-(--g) flex snap-x gap-2 overflow-x-auto pr-(--g) [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {chapters.map((c, i) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={i === 0}
              className="flex h-10 shrink-0 snap-start items-center gap-2 rounded-full px-4 text-sm leading-none font-semibold whitespace-nowrap aria-selected:[background-color:var(--dev-pencil)] aria-selected:[color:var(--ink-1)] aria-[selected=false]:[background-color:var(--collage-sheet)] aria-[selected=false]:[color:var(--play-ink-soft)] aria-[selected=false]:shadow-[inset_0_0_0_1px_var(--dev-fiber)]"
            >
              <span className={"[font-family:var(--gallery-mono)] text-xs font-medium " + (i === 0 ? "[color:var(--dev-sky)]" : "[color:var(--ink-11)]")}>{c.num}</span>
              {c.short}
            </button>
          ))}
        </div>
        <div className="pixel-box is-card flex flex-col gap-3 px-5 pt-5 pb-6">
          <div className="h-1 w-full overflow-hidden rounded-full [background-color:var(--dev-fiber)]">
            <div className="h-full rounded-full [background-color:var(--dev-blue)]" style={{ width: "0%" }} />
          </div>
          <div className="flex flex-col gap-2.5">
            <span className="[color:var(--dev-pencil)] [font-family:var(--play-display)] text-2xl font-bold leading-[1.1] tracking-[-0.7px]">{chapters[0].title}</span>
            <span className="[color:var(--play-ink-soft)] text-[15px] leading-[1.55]">{chapters[0].desc}</span>
          </div>
        </div>
      </div>
    </div>
  )
}
