import { toast } from "sonner"

/** Confirmation message: a tick, one line and at most one action. */
export function notify(text: string, opts: { action?: { label: string; onClick: () => void }; id?: string } = {}) {
  // The text is the id, so the same news twice (a second copy, the same site added again) replaces the message instead of
  // stacking; an id names news that changes (a toggle's on and off) so the latest replaces the last.
  toast.success(text, { id: opts.id ?? text, action: opts.action })
}
