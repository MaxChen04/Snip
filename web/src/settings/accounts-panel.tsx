import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { GlobeIcon } from "@/components/icons"
import { addGoogleAccount, cancelSignIn, removeGoogleAccount, useAccounts } from "@/lib/accounts"
import { Row } from "./bits"
import { shortDate } from "./format"

/** Settings → Accounts: the one saved Google sign-in, with Add, Sign in again and Remove. Hidden where the app can't keep one. */
export function AccountsPanel() {
  const { available, google, signingIn, problem } = useAccounts()
  if (!available) return null
  const body = signingIn
    ? "Sign in in the Chrome window that opened. Snip continues by itself. Saving your password in Chrome is up to you."
    : !google
      ? "Sign in once in Chrome, and Snip captures Google pages as you see them. Snip never sees your password."
      : google.expired || google.signedOut
        ? "Google signed you out. Sign in again to keep capturing Google pages signed in."
        : `Google pages you capture use it. Last renewed ${shortDate(google.savedAt) ?? "earlier"}.`
  const remove = async () => {
    if (await removeGoogleAccount()) toast.success("Google account removed", { description: "Snip deleted its Chrome profile and saved sign-in, with any password Chrome saved there." })
    else toast.error("Snip couldn’t remove the Google account. Try again.")
  }
  return (
    <>
      <div className="pt-3">
        <h2 className="text-xl tracking-[-0.02em]">Accounts</h2>
        <p className="mt-1.5 text-sm leading-[1.55] text-muted-foreground">Snip keeps Google’s sign-in and its own Chrome profile on this Mac. Neither is ever uploaded, exported or shown to agents.</p>
      </div>
      <section className="overflow-hidden rounded-xl bg-card text-sm shadow-card">
        <Row
          divider={false}
          icon={<GlobeIcon className="size-4" />}
          title="Google"
          body={
            <>
              {body}
              {problem && !signingIn ? (
                <span role="alert" className="mt-1 block text-(--red-11)">
                  {problem}
                </span>
              ) : null}
            </>
          }
          action={
            signingIn ? (
              <>
                <Spinner aria-hidden className="size-3.5 text-ink-9" />
                <Button variant="ghost" size="sm" onClick={cancelSignIn}>
                  Cancel
                </Button>
              </>
            ) : !google ? (
              <Button variant="outline" size="sm" onClick={() => void addGoogleAccount()}>
                Add Google account
              </Button>
            ) : (
              <>
                {/* Google can sign the account out on its side before any date passes: signing in again is always one click. */}
                <Button variant="outline" size="sm" onClick={() => void addGoogleAccount()}>
                  Sign in again
                </Button>
                <Button variant="destructive" size="sm" onClick={() => void remove()}>
                  Remove
                </Button>
              </>
            )
          }
        />
      </section>
    </>
  )
}
