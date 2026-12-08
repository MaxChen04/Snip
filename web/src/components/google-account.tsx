import { useEffect, useState } from "react"
import { toast } from "sonner"
import { ChevronRightIcon, GlobeIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { addGoogleAccount, cancelSignIn, removeGoogleAccount, useAccounts } from "@/lib/accounts"

const renewed = (iso: string) => {
  const day = new Date(iso)
  return Number.isNaN(day.getTime()) ? "earlier" : day.toLocaleDateString("en-US", { day: "numeric", month: "short" })
}

/** The account menu's Google row: "Add Google account" until one is saved, then "Google account". Only where the Mac app keeps one. */
export function GoogleAccountItem({ onOpen }: { onOpen: () => void }) {
  const { available, google } = useAccounts()
  if (!available) return null
  const signedOut = !!google && (google.expired || !!google.signedOut)
  return (
    <DropdownMenuItem onClick={onOpen}>
      <GlobeIcon /> {google ? "Google account" : "Add Google account"}
      {signedOut ? <span className="ml-auto text-2xs text-(--red-11)">Signed out</span> : <ChevronRightIcon className="ml-auto size-3.5 text-ink-10" />}
    </DropdownMenuItem>
  )
}

/** The one saved Google sign-in: add it, see when it was last renewed, sign in again, or remove it. */
export function GoogleAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { google, signingIn, problem } = useAccounts()
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    if (!open) setConfirming(false)
  }, [open])
  const signedOut = !!google && (google.expired || !!google.signedOut)
  const status = removing
    ? "Removing…"
    : confirming
      ? "Remove the Google account? Snip deletes its Chrome profile and saved sign-in, with any password Chrome saved there."
      : signingIn
    ? "Sign in in the Chrome window that opened. Snip continues by itself. Saving your password in Chrome is up to you."
    : !google
      ? "Sign in once in Chrome, and Snip captures Google pages as you see them. Snip never sees your password."
      : signedOut
        ? "Google signed you out. Sign in again to keep capturing Google pages signed in."
        : `Google pages you capture use it. Last renewed ${renewed(google.savedAt)}.`
  const remove = async () => {
    setRemoving(true)
    const removed = await removeGoogleAccount()
    setRemoving(false)
    setConfirming(false)
    if (removed) toast.success("Google account removed", { description: "Snip deleted its Chrome profile and saved sign-in, with any password Chrome saved there." })
    else toast.error("Snip couldn’t remove the Google account. Try again.")
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Google account</DialogTitle>
          <DialogDescription>Snip keeps Google’s sign-in and its own Chrome profile on this Mac. Neither is ever uploaded, exported or shown to agents.</DialogDescription>
        </DialogHeader>
        <div className="flex items-start gap-3 rounded-xl bg-fill-2 px-3.5 py-3 text-xs leading-[1.5]">
          {signingIn || removing ? <Spinner aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-9" /> : <GlobeIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-10" />}
          <div className="min-w-0">
            <p aria-live="polite" className="text-ink-12">{status}</p>
            {problem && !signingIn && !confirming && !removing ? (
              <p role="alert" className="mt-1 text-(--red-11)">
                {problem}
              </p>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          {signingIn ? (
            <Button variant="outline" onClick={cancelSignIn}>
              Cancel
            </Button>
          ) : !google ? (
            <Button onClick={() => void addGoogleAccount()}>Add Google account</Button>
          ) : confirming || removing ? (
            <>
              <Button variant="outline" disabled={removing} onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button variant="destructive-confirm" disabled={removing} onClick={() => void remove()}>
                Remove
              </Button>
            </>
          ) : (
            <>
              <Button variant="destructive" onClick={() => setConfirming(true)}>
                Remove
              </Button>
              {/* Google can sign the account out on its side before any date passes: signing in again is always one click. */}
              <Button variant={signedOut ? "default" : "outline"} onClick={() => void addGoogleAccount()}>
                Sign in again
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
