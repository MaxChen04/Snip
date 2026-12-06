import { useEffect, useState } from "react"
import { motion, useReducedMotion } from "motion/react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { ImageIcon } from "@/components/icons"
import { Panel, Row } from "./bits"
import { formatBytes } from "./format"
import type { ModelStatus, ModelsState } from "./types"

const LOOK = "clip-b32"

function Switch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }) {
  const reduced = useReducedMotion()
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative flex h-[26px] w-[52px] shrink-0 items-center rounded-full p-[3px] transition-colors duration-150 ease-(--ease-out) motion-reduce:transition-none",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring) disabled:opacity-60",
        "before:absolute before:-inset-[9px] before:content-['']",
        checked ? "justify-end bg-(--green-9)" : "justify-start bg-ink-7 dark:bg-[#343434]",
      )}
    >
      <motion.span layout transition={reduced ? { duration: 0 } : { type: "spring", bounce: 0.2, duration: 0.45 }} className="size-5 rounded-full bg-white shadow-toggle" />
    </button>
  )
}

/** "42 of 155 MB": the unit once, at the end. */
function progressText(status: ModelStatus) {
  const total = formatBytes(status.total) ?? ""
  const [, unit = ""] = total.split(" ")
  const scale = unit === "GB" ? 1e9 : unit === "MB" ? 1e6 : unit === "KB" ? 1e3 : 1
  const received = status.received / scale
  return `${received >= 10 ? Math.floor(received) : Math.floor(received * 10) / 10} of ${total}`
}

function useModels() {
  const bridge = typeof window === "undefined" ? undefined : window.snipModels
  const [state, setState] = useState<ModelsState | null>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => {
    if (!bridge) return
    let live = true
    void bridge.state().then(next => { if (live) setState(next) }).catch(() => {})
    const stop = bridge.onProgress(next => {
      if (!live) return
      setState(next)
      // An action's failure is stale once the service reports the model settled again.
      if (next.models?.[LOOK]?.state === "off") setFailure(null)
    })
    return () => {
      live = false
      stop()
    }
  }, [bridge])
  const act = async (verb: "enable" | "cancel" | "disable") => {
    if (!bridge) return
    setPending(true)
    setFailure(null)
    try {
      const reply = await bridge[verb](LOOK)
      if (reply?.error) setFailure(reply.error)
      setState(await bridge.state())
    } catch {
      setFailure("Snip couldn’t reach the search models.")
    } finally {
      setPending(false)
    }
  }
  return { bridge, state, pending, failure, act }
}

/** "Search by look": the CLIP model, fetched once on request. Hidden where the model service can't run. */
export function SearchModelsPanel() {
  const { bridge, state, pending, failure, act } = useModels()
  if (!bridge || !state?.available) return null
  const look = state.models?.[LOOK]
  const phase = look?.state ?? "off"
  const on = phase !== "off"
  const size = formatBytes(look?.total) ?? "155 MB"
  const error = failure ?? (phase === "error" ? look?.error ?? "The download stopped." : !state.running && !state.starting ? state.error : null)

  let body
  if (phase === "downloading" || phase === "verifying") {
    body = (
      <div className="mt-2 flex flex-col gap-1.5">
        <Progress value={phase === "verifying" ? 1 : look!.total ? look!.received / look!.total : null} label="Downloading the search-by-look model" />
        <span>
          <span aria-live="polite">{phase === "verifying" ? "Checking the download…" : "Downloading"}</span>
          {phase === "downloading" ? <span className="tabular-nums"> {progressText(look!)}</span> : null}
        </span>
      </div>
    )
  } else if (error) {
    body = (
      <span role="alert" className="text-(--red-11)">
        {error}
      </span>
    )
  } else {
    body = <span aria-live="polite">{phase === "ready" ? `On · ${size} on this Mac` : !state.running ? "Starting…" : `Downloads ${size} once.`}</span>
  }

  const action = (
    <>
      {phase === "downloading" || phase === "verifying" ? (
        <Button variant="outline" size="sm" disabled={pending} onClick={() => void act("cancel")}>
          Cancel
        </Button>
      ) : phase === "error" ? (
        <Button variant="outline" size="sm" disabled={pending} onClick={() => void act("enable")}>
          Retry
        </Button>
      ) : null}
      <Switch
        checked={on}
        disabled={pending || (!state.running && !!state.starting)}
        label="Search by look"
        onChange={next => void act(next ? "enable" : phase === "downloading" || phase === "verifying" ? "cancel" : "disable")}
      />
    </>
  )

  return (
    <>
      <div className="pt-3">
        <h2 className="text-xl tracking-[-0.02em]">Search</h2>
        <p className="mt-1.5 text-sm leading-[1.55] text-muted-foreground">Search models run on this Mac. Nothing you search for leaves it.</p>
      </div>
      <Panel title="Search by look">
        <Row icon={<ImageIcon className="size-4" />} title="Find pages by colour, style and layout" body={body} action={action} />
      </Panel>
    </>
  )
}
