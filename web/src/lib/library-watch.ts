import { useEffect } from "react"
import { adoptRunning } from "@/components/canvas/capture-card"
import { reloadCanvas } from "@/components/canvas/types"

/**
 * Other writers (an agent through MCP, another window or device) change the library while the app is open. Coming back
 * to the app (focus, or the tab shown again) asks the Worker for the library's revision; when it moved, everything that
 * shows the library reloads in place (reloadCanvas) and captures started elsewhere join the capture card.
 */
export function LibraryWatch() {
  useEffect(() => {
    let seen: string | null = null
    let asking = false
    let alive = true
    const check = async () => {
      if (document.hidden || asking) return
      asking = true
      const res = await fetch("/api/library/revision").catch(() => null)
      const revision = res?.ok ? ((await res.json().catch(() => null)) as { revision?: string } | null)?.revision : undefined
      asking = false
      if (!alive || !revision) return
      const changed = seen !== null && revision !== seen
      seen = revision
      if (!changed) return
      reloadCanvas()
      void adoptRunning(true)
    }
    void check()
    const onVisibility = () => !document.hidden && void check()
    window.addEventListener("focus", check)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      alive = false
      window.removeEventListener("focus", check)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [])
  return null
}
