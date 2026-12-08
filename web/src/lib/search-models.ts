// The local search models as the Mac app's main window reads them (desktop/preload.cjs: state and progress, nothing
// that acts). Snip keeps them on and fetches them by itself; the window shows one notice while they download and one
// line in the account menu while search can't use them. Search works without them: keywords, page types and page text
// never need a model.

export type ModelState = "off" | "downloading" | "verifying" | "ready" | "error"

export interface ModelStatus {
  state: ModelState
  received: number
  total: number
  error?: string
  version: string
  dims?: number
}

/** The local model service. `available` is false in cloud mode and in a browser, where it never runs. */
export interface ModelsState {
  available: boolean
  running?: boolean
  starting?: boolean
  error?: string | null
  models?: Record<string, ModelStatus>
  /** Whether the library's search reaches the service; absent when the local Worker couldn't say. */
  search?: { reachable: boolean }
  /** The line to show while Snip can't use config.json; absent otherwise. */
  config?: string
}

export interface ModelsBridge {
  state(): Promise<ModelsState>
  onProgress(callback: (state: ModelsState) => void): () => void
}

declare global {
  interface Window {
    snipModels?: ModelsBridge
  }
}

export interface ModelsProgress {
  /** Downloading or verifying while any model is; "error" when one failed; else "ready". */
  phase: Exclude<ModelState, "off">
  received: number
  total: number
  error?: string
}

/** Every model that is on, read as one, or null when the service hasn't reported any. */
export function modelsProgress(state: ModelsState | null | undefined): ModelsProgress | null {
  const on = Object.values(state?.models ?? {}).filter(model => model.state !== "off")
  if (!on.length) return null
  const has = (phase: ModelState) => on.some(model => model.state === phase)
  const phase = has("downloading") ? "downloading" : has("verifying") ? "verifying" : has("error") ? "error" : "ready"
  const error = on.find(model => model.state === "error")?.error
  return {
    phase,
    received: on.reduce((sum, model) => sum + (model.state === "ready" ? model.total : model.received), 0),
    total: on.reduce((sum, model) => sum + model.total, 0),
    ...(phase === "error" && error ? { error } : {}),
  }
}

const UNITS = [["GB", 1e9], ["MB", 1e6], ["KB", 1e3]] as const

/** "42 of 213 MB": the unit once, at the end. */
export function progressText({ received, total }: { received: number; total: number }) {
  const [unit, scale] = UNITS.find(([, scale]) => total >= scale) ?? ["B", 1]
  const whole = (n: number) => (n >= 10 ? Math.floor(n) : Math.floor(n * 10) / 10)
  return `${whole(received / scale)} of ${total / scale >= 10 ? Math.round(total / scale) : (total / scale).toFixed(1)} ${unit}`
}

/**
 * The main window's notice: the models while they download. `fetching` collects every model seen downloading or
 * verifying (pass the same set for the notice's lifetime), so the total counts what this download fetches, never models
 * already on disk, and one that finishes early still counts as done.
 */
export function downloadNotice(state: ModelsState | null | undefined, fetching = new Set<string>()): ModelsProgress | null {
  if (!state?.running) return null
  const models = Object.entries(state.models ?? {})
  for (const [id, model] of models) if (model.state === "downloading" || model.state === "verifying") fetching.add(id)
  const progress = modelsProgress({ ...state, models: Object.fromEntries(models.filter(([id]) => fetching.has(id))) })
  return progress && (progress.phase === "downloading" || progress.phase === "verifying") ? progress : null
}

/** The one line the account menu shows while search can't use its models, or null while it can. */
export function searchProblem(state: ModelsState | null | undefined): string | null {
  if (!state?.available) return null
  if (!state.running) return !state.starting && state.error ? "Search models aren’t running, so search is matching page text only." : null
  if (state.config) return state.config
  const progress = modelsProgress(state)
  if (state.search?.reachable === false && Object.values(state.models ?? {}).some(model => model.state === "ready")) return "Search can’t reach its models right now, so it’s matching page text only."
  if (progress?.phase === "error") return "A search model isn’t working right now. Restarting Snip tries again."
  return null
}
