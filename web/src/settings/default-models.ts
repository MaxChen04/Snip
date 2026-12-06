// The two search models Snip fetches by itself: bge-small (theme search) and the MiniLM re-ranker. Settings shows them
// as one switch, and the main window shows one quiet notice while they first download. Search works in full without
// them: keywords, page types and page text never need a model.
import { formatBytes } from "./format"
import type { ModelState, ModelsState } from "./types"

export const DEFAULT_MODEL_IDS = ["bge-small", "minilm-rerank"] as const

export interface DefaultModels {
  /** "off" when both are off; downloading or verifying while either is; "error" when one failed; else "ready". */
  phase: ModelState
  received: number
  /** Their size on this Mac: the ones that are on, or both while both are off. */
  total: number
  error?: string
}

/** The default models read as one, or null when the service hasn't reported them. */
export function defaultModels(state: ModelsState | null | undefined): DefaultModels | null {
  const list = DEFAULT_MODEL_IDS.flatMap(id => state?.models?.[id] ?? [])
  if (!list.length) return null
  const on = list.filter(model => model.state !== "off")
  const has = (phase: ModelState) => on.some(model => model.state === phase)
  const phase: ModelState = !on.length ? "off" : has("downloading") ? "downloading" : has("verifying") ? "verifying" : has("error") ? "error" : "ready"
  const error = on.find(model => model.state === "error")?.error
  return {
    phase,
    received: on.reduce((sum, model) => sum + (model.state === "ready" ? model.total : model.received), 0),
    total: (on.length ? on : list).reduce((sum, model) => sum + model.total, 0),
    ...(phase === "error" && error ? { error } : {}),
  }
}

/** "42 of 155 MB": the unit once, at the end. */
export function progressText({ received, total }: { received: number; total: number }) {
  const size = formatBytes(total) ?? ""
  const [, unit = ""] = size.split(" ")
  const scale = unit === "GB" ? 1e9 : unit === "MB" ? 1e6 : unit === "KB" ? 1e3 : 1
  const shown = received / scale
  return `${shown >= 10 ? Math.floor(shown) : Math.floor(shown * 10) / 10} of ${size}`
}

/** The main window's notice: the default models while they download. */
export function downloadNotice(state: ModelsState | null | undefined): DefaultModels | null {
  if (!state?.running) return null
  const models = defaultModels(state)
  return models && (models.phase === "downloading" || models.phase === "verifying") ? models : null
}

/** Whether this state ends the first download for good: both models are on this Mac, or the user turned them off. */
export function settlesNotice(state: ModelsState | null | undefined) {
  const phase = state?.running ? defaultModels(state)?.phase : undefined
  return phase === "ready" || phase === "off"
}
