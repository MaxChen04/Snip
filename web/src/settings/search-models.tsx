import { useEffect, useRef, useState } from "react"
import { motion, useReducedMotion } from "motion/react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { AlignLeftIcon, ImageIcon, SearchIcon, type Icon } from "@/components/icons"
import { Row } from "./bits"
import { DEFAULT_MODEL_IDS, defaultModels, progressText } from "./default-models"
import { formatBytes } from "./format"
import type { ModelStatus, ModelsState } from "./types"

type Choice = { id: string; icon: Icon; title: string; off: (size: string) => string; on: (size: string) => string; size: string }

/** The opt-in models, in the order Settings lists them. */
const [LOOK, ACCURATE]: Choice[] = [
  {
    id: "clip-b32",
    icon: ImageIcon,
    title: "Search by look",
    off: size => `Find pages by colour, style and layout. Downloads ${size} once.`,
    on: size => `On · ${size} on this Mac`,
    size: "155 MB",
  },
  {
    id: "gemma2-text",
    icon: SearchIcon,
    title: "More accurate theme search",
    off: size => `Matches what a page is about more closely, with slightly slower searches. Downloads ${size} once and uses up to about 1.5 GB of memory.`,
    on: size => `On · ${size} on this Mac · uses up to about 1.5 GB of memory`,
    size: "346 MB",
  },
]

/** bge-small and the re-ranker, on by default and fetched once on first launch: one switch for both. */
const DEFAULTS: Choice = {
  id: "defaults",
  icon: AlignLeftIcon,
  title: "Theme search models",
  off: size => `Off · search uses keywords, page types and page text. Turning on downloads ${size} once.`,
  on: size => `On · ${size} on this Mac`,
  size: "58 MB",
}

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

type Verb = "enable" | "cancel" | "disable"

function useModels() {
  const bridge = typeof window === "undefined" ? undefined : window.snipModels
  const [state, setState] = useState<ModelsState | null>(null)
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const inFlight = useRef(new Set<string>())
  const [failures, setFailures] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!bridge) return
    let live = true
    void bridge.state().then(next => { if (live) setState(next) }).catch(() => {})
    const stop = bridge.onProgress(next => {
      if (!live) return
      // Progress comes from the model service, which can't say whether search reaches it: keep the last answer.
      setState(current => (next.search || !current?.search ? next : { ...next, search: current.search }))
      // An action's failure is stale once the service reports that model off again.
      setFailures(current => Object.fromEntries(Object.entries(current).filter(([id]) => next.models?.[id]?.state !== "off")))
    })
    return () => {
      live = false
      stop()
    }
  }, [bridge])
  // Nothing pushes the moment search reaches the service again, so while it can't, ask again now and then.
  const away = state?.search?.reachable === false
  useEffect(() => {
    if (!bridge || !away) return
    const timer = window.setInterval(() => void bridge.state().then(setState).catch(() => {}), 15_000)
    return () => window.clearInterval(timer)
  }, [bridge, away])
  const act = async (id: string, verb: Verb) => {
    if (!bridge || inFlight.current.has(id)) return
    inFlight.current.add(id)
    setPending(current => new Set(current).add(id))
    setFailures(({ [id]: _, ...rest }) => rest)
    try {
      const reply = await bridge[verb](id)
      if (reply?.error) setFailures(current => ({ ...current, [id]: reply.error! }))
      setState(await bridge.state())
    } catch {
      setFailures(current => ({ ...current, [id]: "Snip couldn’t reach the search models." }))
    } finally {
      inFlight.current.delete(id)
      setPending(current => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }
  return { bridge, state, pending, failures, act }
}

function ModelRow({ choice, state, status, failure, busy, act, divider }: {
  choice: Choice
  state: ModelsState
  status: ModelStatus | undefined
  failure: string | undefined
  busy: boolean
  act: (verb: Verb) => void
  divider: boolean
}) {
  const phase = status?.state ?? "off"
  const fetching = phase === "downloading" || phase === "verifying"
  const size = formatBytes(status?.total) ?? choice.size
  const error = failure ?? (phase === "error" ? status?.error ?? "The download stopped." : null)
  const stopped = !state.running && !state.starting && !!state.error
  const Glyph = choice.icon

  let body
  if (fetching) {
    body = (
      <div className="mt-2 flex flex-col gap-1.5">
        <Progress value={phase === "verifying" ? 1 : status!.total ? status!.received / status!.total : null} label={`Downloading ${choice.title}`} />
        <span>
          <span aria-live="polite">{phase === "verifying" ? "Checking the download…" : "Downloading"}</span>
          {phase === "downloading" ? <span className="tabular-nums"> {progressText(status!)}</span> : null}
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
    body = <span aria-live="polite">{phase === "ready" ? choice.on(size) : !state.running && !stopped ? "Starting…" : choice.off(size)}</span>
  }

  const action = (
    <>
      {fetching ? (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => act("cancel")}>
          Cancel
        </Button>
      ) : phase === "error" ? (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => act("enable")}>
          Retry
        </Button>
      ) : null}
      <Switch
        checked={phase !== "off"}
        disabled={busy || (!state.running && !!state.starting)}
        label={choice.title}
        onChange={next => act(next ? "enable" : fetching ? "cancel" : "disable")}
      />
    </>
  )
  return <Row divider={divider} icon={<Glyph className="size-4" />} title={choice.title} body={body} action={action} />
}

function DefaultModelsRow({ state, pending, failures, act }: Pick<ReturnType<typeof useModels>, "pending" | "failures" | "act"> & { state: ModelsState }) {
  const models = defaultModels(state)
  const status: ModelStatus | undefined = models ? { state: models.phase, received: models.received, total: models.total, error: models.error, version: "" } : undefined
  const failure = DEFAULT_MODEL_IDS.map(id => failures[id]).find(Boolean)
  // Off, Cancel or a failed switch all turn both off, so neither downloads again on the next launch.
  const both = (verb: Verb) => void Promise.all(DEFAULT_MODEL_IDS.map(id => act(id, verb === "enable" ? "enable" : "disable")))
  return <ModelRow choice={DEFAULTS} state={state} status={status} failure={failure} busy={DEFAULT_MODEL_IDS.some(id => pending.has(id))} act={both} divider />
}

/** The search models: the default pair, which Snip fetches once by itself, and the opt-in ones. Hidden where the model service can't run. */
export function SearchModelsPanel() {
  const { bridge, state, pending, failures, act } = useModels()
  if (!bridge || !state?.available) return null
  // A model that is on but out of search's reach must not read as working.
  const unreachable = state.running && state.search?.reachable === false && Object.values(state.models ?? {}).some(m => m.state === "ready")
  const serviceError = !state.running && !state.starting ? state.error : unreachable ? "Search can’t reach these models right now, so it’s matching page text only." : null
  const row = (choice: Choice, divider: boolean) => (
    <ModelRow
      key={choice.id}
      choice={choice}
      state={state}
      status={state.models?.[choice.id]}
      failure={failures[choice.id]}
      busy={pending.has(choice.id)}
      act={verb => void act(choice.id, verb)}
      divider={divider}
    />
  )
  return (
    <>
      <div className="pt-3">
        <h2 className="text-xl tracking-[-0.02em]">Search</h2>
        <p className="mt-1.5 text-sm leading-[1.55] text-muted-foreground">Search models run on this Mac. Nothing you search for leaves it.</p>
        {serviceError ? (
          <p role="alert" className="mt-2 text-sm leading-[1.55] text-(--red-11)">
            {serviceError}
          </p>
        ) : null}
      </div>
      <section className="overflow-hidden rounded-xl bg-card text-sm shadow-card">
        {row(LOOK, false)}
        <DefaultModelsRow state={state} pending={pending} failures={failures} act={act} />
        {row(ACCURATE, true)}
      </section>
    </>
  )
}
