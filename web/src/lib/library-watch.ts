import { useEffect } from "react"
import { adoptRunning } from "@/lib/capture-session"
import { RELOAD_EVENT, reloadCanvas } from "@/components/canvas/types"
import { api } from "@/lib/api"

/**
 * Other writers (an agent through MCP, another window or device) change the library while the app is open. Coming back
 * to the app (focus, or the tab shown again) asks the Worker for the library's revision; when it moved, everything that
 * shows the library reloads in place (reloadCanvas) and captures started elsewhere join the message drawer. A reload this
 * app made (its own edits, a capture landing) already shows the new state, so it only takes note of the revision.
 */
export function LibraryWatch() {
  useEffect(() => {
    let seen: string | null = null
    let asking = false
    let alive = true
    let noting: ReturnType<typeof setTimeout> | undefined
    const ask = () => api.libraryRevision().then((r) => r.revision, () => null)
    const check = async () => {
      if (document.hidden || asking) return
      asking = true
      const revision = await ask()
      asking = false
      if (!alive || !revision) return
      const changed = seen !== null && revision !== seen
      seen = revision
      if (!changed) return
      reloadCanvas()
      void adoptRunning(true)
    }
    const note = () => {
      clearTimeout(noting)
      noting = setTimeout(() => void ask().then((revision) => alive && revision && !asking && (seen = revision)), 1000)
    }
    void check()
    void adoptRunning()
    const onVisibility = () => !document.hidden && void check()
    window.addEventListener("focus", check)
    window.addEventListener(RELOAD_EVENT, note)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      alive = false
      clearTimeout(noting)
      window.removeEventListener("focus", check)
      window.removeEventListener(RELOAD_EVENT, note)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [])
  return null
}
