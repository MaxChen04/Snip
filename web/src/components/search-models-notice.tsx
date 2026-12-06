import { useEffect } from "react"
import { toast } from "sonner"
import { XIcon } from "@/components/icons"
import { Progress } from "@/components/ui/progress"
import { readPref, writePref } from "@/lib/prefs"
import { downloadNotice, progressText, settlesNotice, type DefaultModels } from "@/settings/default-models"
import type { ModelsBridge, ModelsState } from "@/settings/types"

/** Set once the default models' first download is over: finished, turned off in Settings, or the notice dismissed. */
export const NOTICE_DONE_KEY = "snip.search-models-notice"
const ID = "search-models-download"

function Pill({ notice, onHide }: { notice: DefaultModels; onHide: () => void }) {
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
 * The one notice for the search models Snip fetches by itself (about 58 MB, on first launch). It shows their combined
 * progress while they download, closes when they finish, and never shows again once they finished, were turned off
 * or the notice was dismissed. Desktop main window only: elsewhere there is no model bridge.
 */
export function SearchModelsNotice() {
  useEffect(() => {
    // The main window's bridge reads only: preload.cjs exposes state and onProgress, nothing that acts.
    const bridge: Pick<ModelsBridge, "state" | "onProgress"> | undefined = window.snipModels
    if (!bridge || readPref<string>(NOTICE_DONE_KEY, "") === "done") return
    let settled = false
    // Closed this launch (a failed download, the service stopping): it stays closed until the next launch.
    let closed = false
    let showing = false
    let live = true
    const close = () => {
      showing = false
      toast.dismiss(ID)
    }
    const settle = () => {
      settled = true
      writePref(NOTICE_DONE_KEY, "done")
      close()
    }
    const update = (state: ModelsState) => {
      if (!live || settled) return
      if (settlesNotice(state)) return settle()
      const notice = closed ? null : downloadNotice(state)
      if (!notice) {
        if (showing) {
          closed = true
          close()
        }
        return
      }
      showing = true
      toast.custom(() => <Pill notice={notice} onHide={settle} />, {
        id: ID,
        duration: Infinity,
        unstyled: true,
        className: "flex! justify-center! w-full!",
        // A swipe away is a dismissal too; dismissals from this effect have already cleared `showing`.
        onDismiss: () => { if (showing) settle() },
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
