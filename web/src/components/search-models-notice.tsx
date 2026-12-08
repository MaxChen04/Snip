import { useEffect } from "react"
import { toast } from "sonner"
import { XIcon } from "@/components/icons"
import { Progress } from "@/components/ui/progress"
import { downloadNotice, progressText, type ModelsProgress, type ModelsState } from "@/lib/search-models"

const ID = "search-models-download"

function Pill({ notice, onHide }: { notice: ModelsProgress; onHide: () => void }) {
  return (
    <div className="surface-raised flex h-10 items-center gap-2.5 rounded-full bg-popover py-1 pr-1 pl-4 text-xs text-foreground shadow-menu">
      <span className="font-medium whitespace-nowrap">Downloading search models</span>
      <Progress value={notice.phase === "verifying" ? 1 : notice.total ? notice.received / notice.total : null} label="Downloading search models" className="w-14 shrink-0" />
      <span className="whitespace-nowrap text-muted-foreground tabular-nums">{progressText(notice)}</span>
      <button type="button" aria-label="Hide" onClick={onHide} className="tactile press grid size-8 shrink-0 place-items-center rounded-full">
        <XIcon className="size-3.5" />
      </button>
    </div>
  )
}

/**
 * The one notice for the search models Snip fetches by itself: their combined progress while any of them downloads.
 * Once it closes (the download finished or failed, or Hide) it stays closed until the next launch, so automatic retries
 * never flash it. Desktop main window only: elsewhere there is no model bridge.
 */
export function SearchModelsNotice() {
  useEffect(() => {
    const bridge = window.snipModels
    if (!bridge) return
    let hidden = false
    let showing = false
    let live = true
    const fetching = new Set<string>()
    const close = () => {
      showing = false
      toast.dismiss(ID)
    }
    const hide = () => {
      hidden = true
      close()
    }
    const update = (state: ModelsState) => {
      if (!live || hidden) return
      const notice = downloadNotice(state, fetching)
      if (!notice) {
        if (showing) hide()
        return
      }
      showing = true
      toast.custom(() => <Pill notice={notice} onHide={hide} />, {
        id: ID,
        duration: Infinity,
        unstyled: true,
        className: "flex! justify-center! w-full!",
        // A swipe away hides it too; dismissals from this effect have already cleared `showing`.
        onDismiss: () => { if (showing) hide() },
      })
    }
    void bridge.state().then(update).catch(() => {})
    const stop = bridge.onProgress(update)
    return () => {
      live = false
      stop()
      close()
    }
  }, [])
  return null
}
