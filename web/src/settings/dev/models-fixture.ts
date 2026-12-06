// Dev-only stand-in for the search-model half of preload-settings.cjs:
//   ?models=off | downloading | verifying | ready | error | starting | none
// "none" leaves window.snipModels unset, as in a plain browser. Enable runs a fake download to the end.
import type { ModelState, ModelStatus, ModelsBridge, ModelsState } from "../types"

const TOTAL = 154_943_787
const listeners = new Set<(state: ModelsState) => void>()
let timer = 0

export function createModelsFixture(): ModelsBridge | undefined {
  const scenario = new URLSearchParams(location.search).get("models") ?? "off"
  if (scenario === "none") return undefined
  const look: ModelStatus = { state: "off", received: 0, total: TOTAL, version: "clip-b32-int8-1", dims: 512 }
  const rerank: ModelStatus = { state: "ready", received: 23_723_800, total: 23_723_800, version: "minilm-l6-int8-1" }
  let running = scenario !== "starting"
  const set = (state: ModelState, received = look.received, error?: string) => Object.assign(look, { state, received, error })
  const snapshot = (): ModelsState => ({ available: true, running, starting: !running, models: { "clip-b32": { ...look }, "minilm-rerank": { ...rerank } } })
  const emit = () => listeners.forEach(listener => listener(snapshot()))
  const download = () => {
    clearInterval(timer)
    set("downloading")
    timer = window.setInterval(() => {
      if (look.received >= TOTAL) {
        clearInterval(timer)
        set("verifying", TOTAL)
        emit()
        window.setTimeout(() => {
          if (look.state === "verifying") set("ready", TOTAL)
          emit()
        }, 700)
        return
      }
      set("downloading", Math.min(TOTAL, look.received + 6_100_000))
      emit()
    }, 160)
  }
  if (scenario === "downloading") { set("downloading", 61_800_000); download() }
  if (scenario === "verifying") set("verifying", TOTAL)
  if (scenario === "ready") set("ready", TOTAL)
  if (scenario === "error") set("error", 48_200_000, "Couldn’t reach the download server (fetch failed).")
  if (scenario === "starting") window.setTimeout(() => { running = true; emit() }, 1500)
  const reply = () => ({ ...look })
  return {
    state: async () => snapshot(),
    enable: async () => {
      running = true
      if (look.state !== "ready" && look.state !== "downloading") download()
      emit()
      return reply()
    },
    cancel: async () => {
      clearInterval(timer)
      if (look.state !== "ready") set("off", 0)
      emit()
      return reply()
    },
    disable: async () => {
      clearInterval(timer)
      set("off", 0)
      emit()
      return reply()
    },
    onProgress: callback => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  }
}
