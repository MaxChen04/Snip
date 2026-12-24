import { useSyncExternalStore } from "react"
import { toast } from "sonner"

/** Confirmation message: a tick, one line and at most one action. */
export function notify(text: string, opts: { action?: { label: string; onClick: () => void }; id?: string } = {}) {
  // The text is the id, so the same news twice (a second copy, the same site added again) replaces the message instead of
  // stacking; an id names news that changes (a toggle's on and off) so the latest replaces the last.
  toast.success(text, { id: opts.id ?? text, action: opts.action })
}

let said = ""
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
const say = (text: string) => {
  said = text
  listeners.forEach((l) => l())
}
/** News the screen already shows where it happened, for a screen reader only: a row that is replaced is not reliably read. */
export function announce(text: string) {
  clearTimeout(timer)
  // Emptied first, so the same news twice is read twice.
  say("")
  timer = setTimeout(() => {
    say(text)
    timer = setTimeout(() => say(""), 4000)
  }, 50)
}

/** Where `announce` is read. Always mounted, so a screen reader is already listening. */
export function Announcer() {
  const text = useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => said)
  return <p role="status" aria-live="polite" data-announcer className="sr-only">{text}</p>
}
