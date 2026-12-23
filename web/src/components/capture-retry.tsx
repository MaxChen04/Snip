import { useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { textAction } from "@/components/drawer-row"
import { RefreshCwIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { announce, notify } from "@/components/notify"
import { reloadCanvas } from "@/components/canvas/types"
import { LIVE_POLL, usePoll } from "@/hooks/use-poll"
import { api, NotFoundError } from "@/lib/api"
import { trackCapture } from "@/lib/capture-session"
import { cn } from "@/lib/utils"
import { diagnoseCaptureError, NO_GOOGLE_ACCOUNT, SIGN_IN_AGAIN, STOPPED_EMPTY } from "../../shared/capture-errors"
import { addGoogleAccount, useAccounts } from "@/lib/accounts"

export { diagnoseCaptureError }

type TrackedRecapture = { count: number; paused: boolean; updatedAt?: string }
let recaptures = new Map<string, TrackedRecapture>()
const recaptureListeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  recaptureListeners.add(listener)
  return () => void recaptureListeners.delete(listener)
}
const changeRecapture = (id: string, entry?: TrackedRecapture) => {
  recaptures = new Map(recaptures)
  if (entry) recaptures.set(id, entry)
  else recaptures.delete(id)
  recaptureListeners.forEach((listener) => listener())
}
export const trackRecapture = (id: string) => changeRecapture(id, { count: 0, paused: false })

export function useRecaptureProgress(signedIn: boolean) {
  const pending = useSyncExternalStore(subscribe, () => recaptures)
  const poll = (paused: boolean) => Promise.all([...pending].filter(([, entry]) => entry.paused === paused).map(async ([id, entry]) => {
    try {
      const { reference } = await api.reference(id)
      if (recaptures.get(id) !== entry) return
      const done = reference.status === "ready" || reference.status === "failed"
      // A page saved again replaces the earlier one without changing the count; the website's update time says it landed.
      const current = { count: reference.pageCount, paused: reference.status === "paused", updatedAt: reference.updatedAt }
      const landed = current.count !== entry.count || (entry.updatedAt !== undefined && current.updatedAt !== entry.updatedAt)
      if (done || landed || current.paused !== entry.paused || entry.updatedAt === undefined) changeRecapture(id, done ? undefined : current)
      if (done || landed) reloadCanvas()
    } catch (e) {
      if (e instanceof NotFoundError && recaptures.get(id) === entry) {
        changeRecapture(id)
        reloadCanvas()
      }
    }
  }))
  usePoll(() => poll(false), signedIn && [...pending.values()].some(entry => !entry.paused), LIVE_POLL)
  usePoll(() => poll(true), signedIn && [...pending.values()].some(entry => entry.paused))
}

/**
 * Requeue a failed capture. The capture agent repairs known problems (such as a
 * missing browser) when it picks the job back up, so Retry is all the user needs.
 * For a capture the user stopped it reads Re-capture: there was nothing to retry. `plain` is the message drawer's: words only.
 */
export function RetryCaptureButton({ id, error, onRetried, className, plain }: { id: string; error: string | null; onRetried: () => void; className?: string; plain?: boolean }) {
  const [busy, setBusy] = useState(false)
  const accounts = useAccounts()
  const diagnosis = diagnoseCaptureError(error)
  const stopped = error === STOPPED_EMPTY
  // Retrying can't help where the page itself is the problem: a PDF, a site that refuses Snip, an expired certificate. The
  // diagnosis says what to do instead. A non-Google page marked signed in (saved before Google accounts) is added again.
  if (diagnosis && !diagnosis.retry) return null
  const look = plain ? textAction : cn("tactile press inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-2xs font-medium text-foreground disabled:opacity-60", className)
  // Signed out of Google, or no account yet: in the Mac app the button signs in first, then retries by itself. An account
  // added since the failure needs no second sign-in: plain Retry.
  const signIn = accounts.available && (error === SIGN_IN_AGAIN || (error === NO_GOOGLE_ACCOUNT && !accounts.google))
  if (signIn)
    return (
      <button
        type="button"
        disabled={busy || accounts.signingIn}
        title={accounts.signingIn ? "Sign in in the Chrome window that opened. Snip continues by itself." : diagnosis?.summary}
        onClick={async (e) => {
          e.preventDefault()
          e.stopPropagation()
          setBusy(true)
          try {
            const { saved, problem } = await addGoogleAccount()
            if (problem) toast.error(problem)
            if (!saved) return
            await api.recapture(id)
            trackCapture(id)
            notify("Signed in. Capturing again")
            onRetried()
          } catch (err) {
            toast.error(`Couldn't retry: ${(err as Error).message}`)
          } finally {
            setBusy(false)
          }
        }}
        className={look}
      >
        {busy || accounts.signingIn ? <Spinner aria-hidden className="size-3" /> : null}
        {busy || accounts.signingIn ? "Signing in…" : error === SIGN_IN_AGAIN ? "Sign in again" : "Add Google account"}
      </button>
    )
  return (
    <button
      type="button"
      disabled={busy}
      title={stopped ? undefined : (diagnosis?.fix ?? "Queue this capture again")}
      onClick={async (e) => {
        e.preventDefault()
        e.stopPropagation()
        setBusy(true)
        try {
          await api.recapture(id)
          trackCapture(id)
          announce(stopped ? "Re-capture queued" : "Retry queued")
          onRetried()
        } catch (err) {
          toast.error(`Couldn't retry: ${(err as Error).message}`)
        } finally {
          setBusy(false)
        }
      }}
      className={look}
    >
      {busy ? <Spinner aria-hidden className="size-3" /> : !plain && <RefreshCwIcon className="size-3" />}
      {stopped ? "Re-capture" : "Retry"}
    </button>
  )
}

/** Asks before capturing a website again, and says that what it has stays until each page is saved again. */
export function RecaptureDialog({ domain, pageCount, open, onOpenChange, onConfirm }: {
  domain: string
  pageCount: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">Re-capture {domain}?</DialogTitle>
          <DialogDescription>
            Snip captures the whole website again. {pageCount === 1 ? "Its page stays" : `Each of its ${pageCount} pages stays`} as it is, on its boards, until its new capture is saved, so stopping or a failure keeps {pageCount === 1 ? "it" : "them"}.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button
            onClick={() => {
              onOpenChange(false)
              onConfirm()
            }}
          >
            Re-capture
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
