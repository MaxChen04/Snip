import { useState } from "react"
import { toast } from "sonner"
import { reloadCanvas } from "@/components/canvas/types"
import { notify } from "@/components/notify"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { api } from "@/lib/api"
import { untrackCapture } from "@/lib/capture-session"
import { useCollections } from "@/lib/collections"
import { leaveSite } from "@/lib/scope"

export type SiteDeleteTarget = {
  key: string
  name: string
  domain: string
  referenceIds: string[]
  pageCount: number
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
const siteLabelOf = (site: { domain: string; name?: string }) => site.domain || site.name || "this website"

/** Confirm and delete one or more websites (removing their pages, recordings, design tokens, and board memberships). */
export function DeleteSitesDialog({
  sites,
  open,
  onOpenChange,
  onDeleted,
}: {
  sites: readonly SiteDeleteTarget[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onDeleted?: (deletedKeys: string[]) => void
}) {
  const { refresh } = useCollections()
  const [busy, setBusy] = useState(false)
  const single = sites.length === 1 ? sites[0]! : null
  const totalPages = sites.reduce((sum, s) => sum + s.pageCount, 0)
  const listed = sites.slice(0, 5).map(siteLabelOf)
  const extra = sites.length - listed.length
  const names = extra > 0 ? `${listed.join(", ")} and ${extra} more` : listed.join(", ")

  const title = single ? `Delete ${siteLabelOf(single)}?` : `Delete ${plural(sites.length, "website")}?`
  const description = single
    ? "Its pages, recordings and design tokens are deleted for good, and it leaves every board. This can't be undone."
    : `${totalPages > 0 ? `${plural(totalPages, "page")} total across ` : ""}${names}. Their pages, recordings and design tokens are deleted for good, and they leave every board. This can't be undone.`

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-(--red-11)">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={busy} />}>Cancel</DialogClose>
          <Button
            variant="destructive-confirm"
            disabled={busy || sites.length === 0}
            onClick={async () => {
              setBusy(true)
              try {
                const deletedKeys: string[] = []
                const failed: { label: string; error: string }[] = []
                let deletedAny = false
                const results = await Promise.all(
                  sites.map(async (site) => {
                    const ids = [...new Set(site.referenceIds)]
                    const outcomes = await Promise.allSettled(ids.map((id) => api.deleteReference(id)))
                    outcomes.forEach((outcome, i) => {
                      if (outcome.status === "fulfilled") untrackCapture(ids[i]!)
                    })
                    const rejected = outcomes.find((o): o is PromiseRejectedResult => o.status === "rejected")
                    const anyOk = outcomes.some((o) => o.status === "fulfilled")
                    return { site, anyOk, error: rejected ? (rejected.reason as Error).message : null }
                  }),
                )
                for (const { site, anyOk, error } of results) {
                  if (anyOk) deletedAny = true
                  if (error) failed.push({ label: siteLabelOf(site), error })
                  else deletedKeys.push(site.key)
                }
                if (deletedAny) {
                  void refresh().catch(() => {})
                  reloadCanvas()
                }
                if (failed.length === 0) {
                  onOpenChange(false)
                  notify(single ? `Deleted ${siteLabelOf(single)}` : `Deleted ${plural(deletedKeys.length, "website")}`)
                  onDeleted?.(deletedKeys)
                } else if (deletedKeys.length > 0) {
                  onOpenChange(false)
                  toast.error(`Deleted ${deletedKeys.length} of ${sites.length} websites. Couldn't delete ${failed.map((f) => f.label).join(", ")}: ${failed[0]!.error}`)
                  onDeleted?.(deletedKeys)
                } else {
                  toast.error(failed[0]!.error)
                }
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? "Deleting…" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Confirm and delete one website, leaving its scope if open unless `onDeleted` handles it. */
export function DeleteSiteDialog({
  site,
  open,
  onOpenChange,
  onDeleted,
}: {
  site: { id: string; domain: string; name?: string; referenceIds?: string[]; pageCount?: number }
  open: boolean
  onOpenChange: (open: boolean) => void
  onDeleted?: () => void
}) {
  return (
    <DeleteSitesDialog
      sites={[
        {
          key: site.id,
          name: site.name ?? (site.domain || "Website"),
          domain: site.domain,
          referenceIds: site.referenceIds?.length ? site.referenceIds : [site.id],
          pageCount: site.pageCount ?? 0,
        },
      ]}
      open={open}
      onOpenChange={onOpenChange}
      onDeleted={() => {
        if (onDeleted) onDeleted()
        else if (new URLSearchParams(location.search).get("site") === site.id) leaveSite()
      }}
    />
  )
}
