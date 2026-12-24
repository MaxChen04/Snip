import { useEffect } from "react"
import { toast } from "sonner"
import { DismissButton, DrawerRow, Working } from "@/components/drawer-row"
import { downloadNotice, progressText, type ModelsProgress, type ModelsState } from "@/lib/search-models"

const ID = "search-models-download"

function Row({ notice, onHide }: { notice: ModelsProgress; onHide: () => void }) {
  return (
    <DrawerRow
      glyph={<Working label="Downloading search models" value={notice.phase === "verifying" ? 1 : notice.total ? notice.received / notice.total : null} />}
      actions={<DismissButton label="Hide" onClick={onHide} />}
    >
      Downloading search models <span className="whitespace-nowrap text-ink-11 tabular-nums">{progressText(notice)}</span>
    </DrawerRow>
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
