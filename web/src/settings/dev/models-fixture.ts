// Dev-only stand-in for the search-model half of preload-settings.cjs:
//   ?models=off | downloading | verifying | ready | error | starting | stopped | none   (Search by look)
//   &theme=off | downloading | verifying | ready | error                      (More accurate theme search)
//   &defaults=ready | off | downloading | verifying | error                  (Theme search models, both default models)
//   &search=unreachable                                                       (the library's search can't reach the service)
// "stopped" is a crashed model service. "none" leaves window.snipModels unset, as in a plain browser. Enable runs a fake download to the end.
import type { ModelState, ModelStatus, ModelsBridge, ModelsState } from "../types"

const listeners = new Set<(state: ModelsState) => void>()

export function createModelsFixture(): ModelsBridge | undefined {
  const params = new URLSearchParams(location.search)
  const scenario = params.get("models") ?? "off"
  if (scenario === "none") return undefined
  const models: Record<string, ModelStatus> = {
    "clip-b32": { state: "off", received: 0, total: 154_943_787, version: "clip-b32-int8-1", dims: 512 },
    "gemma2-text": { state: "off", received: 0, total: 346_390_603, version: "embeddinggemma-2-int8-1", dims: 768 },
    "minilm-rerank": { state: "ready", received: 23_723_800, total: 23_723_800, version: "minilm-l6-int8-1" },
    "bge-small": { state: "ready", received: 34_725_822, total: 34_725_822, version: "bge-small-en-v1.5-int8-1", dims: 384 },
  }
  const timers = new Map<string, number>()
  let running = scenario !== "starting" && scenario !== "stopped"
  let crashed = scenario === "stopped"
  const set = (id: string, state: ModelState, received = models[id].received, error?: string) => Object.assign(models[id], { state, received, error })
  const snapshot = (): ModelsState => crashed
    ? { available: true, running: false, starting: false, error: "The model service stopped (exit code 1)." }
    : { available: true, running, starting: !running, models: Object.fromEntries(Object.entries(models).map(([id, m]) => [id, { ...m }])) }
  const emit = () => listeners.forEach(listener => listener(snapshot()))
  const stop = (id: string) => clearInterval(timers.get(id))
  const download = (id: string) => {
    stop(id)
    const model = models[id]
    set(id, "downloading")
    timers.set(id, window.setInterval(() => {
      if (model.received >= model.total) {
        stop(id)
        set(id, "verifying", model.total)
        emit()
        window.setTimeout(() => {
          if (model.state === "verifying") set(id, "ready", model.total)
          emit()
        }, 700)
        return
      }
      set(id, "downloading", Math.min(model.total, model.received + model.total / 25))
      emit()
    }, 160))
  }
  const apply = (id: string, phase: string | null, fraction: number) => {
    const total = models[id].total
    if (phase === "downloading") { set(id, "downloading", Math.round(total * fraction)); download(id) }
    if (phase === "verifying") set(id, "verifying", total)
    if (phase === "ready") set(id, "ready", total)
    if (phase === "error") set(id, "error", Math.round(total * 0.3), "Couldn’t reach the download server (fetch failed).")
  }
  apply("clip-b32", scenario, 0.4)
  apply("gemma2-text", params.get("theme"), 0.3)
  for (const id of ["bge-small", "minilm-rerank"]) {
    if (params.get("defaults") === "off") set(id, "off", 0)
    else apply(id, params.get("defaults"), 0.35)
  }
  if (scenario === "starting") window.setTimeout(() => { running = true; emit() }, 1500)
  return {
    // Like the real bridge: only state() asks the Worker; progress pushes come from the model service and carry no search.
    state: async () => ({ ...snapshot(), ...(params.get("search") === "unreachable" ? { search: { reachable: false } } : {}) }),
    enable: async id => {
      running = true
      crashed = false
      if (models[id].state !== "ready" && models[id].state !== "downloading") download(id)
      emit()
      return { ...models[id] }
    },
    cancel: async id => {
      stop(id)
      if (models[id].state !== "ready") set(id, "off", 0)
      emit()
      return { ...models[id] }
    },
    disable: async id => {
      stop(id)
      set(id, "off", 0)
      emit()
      return { ...models[id] }
    },
    onProgress: callback => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  }
}
