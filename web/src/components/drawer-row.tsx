import type { ReactNode } from "react"
import { XIcon } from "@/components/icons"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

/**
 * One row of the message drawer, the same for the running capture, its result and every message: a glyph for the state, one
 * line that says what it is about, and what can be done about it. `detail` is for what needs more words than the line.
 */
export function DrawerRow({ glyph, detail, actions, children, ...props }: { glyph: ReactNode; detail?: ReactNode; actions?: ReactNode } & React.ComponentProps<"div">) {
  return (
    <div {...props} className="group/row flex flex-wrap items-center gap-x-1.5">
      <span className="grid size-5 shrink-0 place-items-center [&_svg]:size-3.5">{glyph}</span>
      {/* The least that leaves two short actions beside it on a 320 px phone, so they are not right under "+N more". */}
      <div className="min-w-28 flex-1 py-1 text-ink-12 wrap-anywhere">{children}</div>
      {/* Read before the actions, seen under them, so it has the drawer's whole width. On a phone three actions take a line of their own, last. */}
      {detail && <div data-detail className="order-1 max-[480px]:group-has-[>[data-actions]>:nth-child(3)]/row:order-none basis-full pr-1.5 pb-1 pl-6.5 text-ink-11 wrap-anywhere">{detail}</div>}
      {actions && <span data-actions className="ml-auto flex shrink-0 items-center">{actions}</span>}
    </div>
  )
}

/** A glyph-only control in a capture's row or pill. */
export const iconAction =
  "press grid size-7 shrink-0 place-items-center rounded-full text-ink-11 hover:bg-ink-3 hover:text-foreground active:scale-[0.92] pointer-coarse:size-11"

/** What a row offers, in words: no fill until it is pointed at. */
export const textAction =
  "press inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 font-medium text-ink-12 hover:bg-ink-3 disabled:opacity-60 pointer-coarse:h-11"

export function DismissButton({ label = "Dismiss", onClick }: { label?: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className={cn(iconAction, "text-ink-10")}>
      <XIcon className="size-3.5" />
    </button>
  )
}

/** The glyph of something running. The words beside it carry the count, so the share done is only for assistive technology. */
export function Working({ label, value }: { label: string; value: number | null }) {
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      // Rounded down to a tenth, never up: only a finished run reads 100.
      aria-valuenow={value === null ? undefined : Math.floor(Math.min(1, Math.max(0, value)) * 1000) / 10}
      className="grid place-items-center text-ink-10"
    >
      <Spinner aria-hidden />
    </span>
  )
}
