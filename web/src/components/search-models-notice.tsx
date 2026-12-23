import { useEffect } from "react"
import { toast } from "sonner"
import { XIcon } from "@/components/icons"
import { Progress } from "@/components/ui/progress"
import { downloadNotice, progressText, type ModelsProgress, type ModelsState } from "@/lib/search-models"

const ID = "search-models-download"

function Row({ notice, onHide }: { notice: ModelsProgress; onHide: () => void }) {
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-x-2.5 px-1.5 text-xs">
      <span className="whitespace-nowrap">Downloading search models</span>
      <Progress value={notice.phase === "verifying" ? 1 : notice.total ? notice.received / notice.total : null} label="Downloading search models" className="w-14 shrink-0" />
      <span className="whitespace-nowrap text-ink-11 tabular-nums">{progressText(notice)}</span>
      <button type="button" aria-label="Hide" onClick={onHide} className="press ml-auto grid size-7 shrink-0 place-items-center rounded-full text-ink-10 hover:bg-ink-3 hover:text-foreground active:scale-[0.92] pointer-coarse:size-11">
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
      toast.custom(() => <Row notice={notice} onHide={hide} />, {
        id: ID,
        duration: Infinity,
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
