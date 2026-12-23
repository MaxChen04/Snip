import { useState } from "react"
import { toast } from "sonner"
import { reloadCanvas } from "@/components/canvas/types"
import { notify } from "@/components/notify"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { api, type Reference } from "@/lib/api"
import { untrackCapture } from "@/lib/capture-session"
import { useCollections } from "@/lib/collections"
import { leaveSite } from "@/lib/scope"

/** Confirm, delete, and leave the site's scope if it is open: the site is gone. */
export function DeleteSiteDialog({ r, open, onOpenChange }: { r: Reference; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { refresh } = useCollections()
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Delete {r.domain}?</DialogTitle>
          <DialogDescription>Its pages, recordings and design tokens are deleted for good, and it leaves every board. This can't be undone.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button
            variant="destructive-confirm"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await api.deleteReference(r.id)
                untrackCapture(r.id)
                onOpenChange(false)
                void refresh().catch(() => {})
                notify(`Deleted ${r.domain}`)
                reloadCanvas()
                if (new URLSearchParams(location.search).get("site") === r.id) leaveSite()
              } catch (e) {
                toast.error((e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
