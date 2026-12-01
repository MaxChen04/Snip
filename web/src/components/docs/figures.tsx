import { ArrowRight, FileIcon, GlobeIcon } from "@/components/site/site-icons"

/** A lettered marker pinned onto a figure, matching the step's action letters. */
function Marker({ letter, className }: { letter: string; className: string }) {
  return (
    <span aria-hidden="true" className={`pixel-clip-4 absolute grid size-7 place-items-center bg-(--dev-pencil) font-(family-name:--gallery-mono) text-[13px] font-medium text-(--dev-paper) ${className}`}>
      {letter}
    </span>
  )
}

/** Install step 4: the + composer with a link, the two capture modes and the page limit, as Snip draws it. */
export function CaptureFormFigure() {
  return (
    <figure className="pixel-box relative flex justify-center px-3 pt-8 pb-10 [--pb-face:var(--dev-sky)] sm:px-10 sm:pt-10 sm:pb-12">
      <div className="flex w-full max-w-[392px] flex-col gap-2.5 rounded-[18px] bg-(--card) p-3 shadow-[0_0_0_1px_var(--ink-5),0_14px_30px_var(--dev-shadow)]">
        <div className="flex h-11 items-center gap-2 rounded-xl bg-(--ink-2) pr-1.5 pl-3.5 shadow-[0_0_0_1px_var(--ink-5)]">
          <span className="flex-1 text-sm text-(--ink-12)">linear.app</span>
          <span className="flex h-8 items-center gap-1.5 rounded-md bg-(--primary) px-3 text-xs font-medium text-(--primary-foreground)">
            Snip
            <ArrowRight className="size-3.5" />
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <div className="flex items-start gap-2.5 rounded-xl p-2.5 shadow-[0_0_0_1px_var(--ink-5)]">
            <FileIcon className="mt-0.5 size-4 shrink-0 text-(--ink-11)" />
            <span className="flex flex-col gap-0.5 text-xs leading-[1.35]">
              <span className="font-medium text-(--ink-12)">Landing page</span>
              <span className="text-[11px] text-(--ink-11)">Just the page you paste</span>
            </span>
          </div>
          <div className="flex items-start gap-2.5 rounded-xl bg-(--ink-2) p-2.5 shadow-[0_0_0_1.5px_var(--ink-12)]">
            <GlobeIcon className="mt-0.5 size-4 shrink-0 text-(--ink-11)" />
            <span className="flex flex-col gap-0.5 text-xs leading-[1.35]">
              <span className="font-medium text-(--ink-12)">Whole site</span>
              <span className="text-[11px] text-(--ink-11)">Follow its links and save every page</span>
            </span>
          </div>
        </div>
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] text-(--ink-11)">Up to</span>
          <span className="flex h-8 items-center rounded-full bg-(--ink-3) p-0.5 text-[11px] font-medium">
            {["10", "25", "50", "100"].map((n) => (
              <span key={n} className={`grid h-7 min-w-9 place-items-center rounded-full px-2 ${n === "25" ? "bg-(--card) text-(--ink-12) shadow-[0_1px_2px_var(--dev-shadow)]" : "text-(--ink-11)"}`}>
                {n}
              </span>
            ))}
          </span>
        </div>
      </div>
      {/* Markers match the letters of the step's actions; they sit outside the form on wide screens only. */}
      <Marker letter="B" className="top-[54px] left-20 max-sm:hidden" />
      <Marker letter="E" className="top-[54px] right-20 max-sm:hidden" />
      <Marker letter="C" className="top-[118px] left-20 max-sm:hidden" />
      <Marker letter="D" className="top-[184px] right-20 max-sm:hidden" />
      <figcaption className="sr-only">The capture form: a link field with the Snip button, Landing page and Whole site options, and the page limit.</figcaption>
    </figure>
  )
}
