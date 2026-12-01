/**
 * The static stand-in for the Watch demo.
 *
 * Server-rendered with the rest of the home page so the section has real text
 * and an exact height before any JavaScript runs. It imports no atlas, no
 * motion and no demo code, so the live WatchSnipWork chunk stays off the
 * initial home page entirely.
 */

const chapters = [
  ["01", "Paste once. Watch pages land."],
  ["02", "Skim it all with the lens."],
  ["03", "Make a board of the good bits."],
  ["04", "Read the styles it really uses."],
  ["05", "Your agent asks. Snip answers."],
] as const

export function WatchPoster() {
  return (
    <div className="flex w-full flex-1 flex-col gap-6 lg:gap-8">
      <div className="flex w-full flex-1 min-h-0 flex-col gap-6 lg:flex-row">
        <div className="hidden w-[300px] shrink-0 flex-col justify-center gap-1 lg:flex">
          {chapters.map(([num, title], i) => (
            <div key={num} className={"flex flex-col px-7 py-[18px]" + (i === 0 ? " gap-3 pt-6 pb-7" : " gap-1.5")}>
              <span className="[color:var(--dev-blue)] [font-family:var(--gallery-mono)] text-[13px] font-medium leading-none">{num}</span>
              <span className="[color:var(--play-display)] text-[22px] font-bold leading-[1.15] tracking-[-0.5px]">{title}</span>
            </div>
          ))}
        </div>
        <div
          className="relative block aspect-[1.1] flex-1 overflow-clip rounded-[20px] bg-cover bg-left bg-no-repeat [container-type:size] lg:aspect-auto lg:min-h-[480px] lg:rounded-[28px]"
          style={{ backgroundImage: 'url("/site/stage.webp")' }}
        >
          <picture>
            <source srcSet="/site/demo-preview.avif" type="image/avif" />
            <img
              src="/site/demo-preview.webp"
              alt="The Snip library window from the demo, with saved sites and their pages"
              width={1440}
              height={1250}
              loading="lazy"
              decoding="async"
              className="absolute left-3 top-3 aspect-[1.6] w-[calc(100cqw_-_24px)] rounded-[12px] object-cover object-top shadow-[0_0_0_1px_rgb(33_32_28/0.12),0_2px_4px_var(--dev-shadow),0_24px_60px_var(--dev-shadow)] lg:left-6 lg:top-6 lg:w-[min(89.4cqw,calc((100cqh_-_164px)*1.6))]"
            />
          </picture>
        </div>
      </div>
    </div>
  )
}
