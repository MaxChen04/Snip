// The search models as the main window reads them: one download notice, and one line while search can't use them.
import { test } from "node:test"
import assert from "node:assert/strict"
import { downloadNotice, modelsProgress, progressText, searchProblem, type ModelState, type ModelsState } from "../src/lib/search-models"

const CLIP = 154_943_787
const BGE = 34_725_822
const RERANK = 23_723_800
const GEMMA = 346_390_609
const service = (clip: ModelState, bge: ModelState, rerank: ModelState, received = 0, extra: Partial<ModelsState> = {}): ModelsState => ({
  available: true,
  running: true,
  models: {
    "clip-b32": { state: clip, received: clip === "ready" ? CLIP : received, total: CLIP, version: "clip" },
    "bge-small": { state: bge, received: bge === "ready" ? BGE : 0, total: BGE, version: "bge" },
    "minilm-rerank": { state: rerank, received: rerank === "ready" ? RERANK : 0, total: RERANK, version: "rerank" },
    "gemma2-text": { state: "off", received: 0, total: GEMMA, version: "gemma" },
  },
  ...extra,
})

test("every model that is on reads as one: combined size and progress; a model left off is not counted", () => {
  const all = CLIP + BGE + RERANK
  assert.deepEqual(modelsProgress(service("ready", "ready", "ready")), { phase: "ready", received: all, total: all })
  assert.deepEqual(modelsProgress(service("downloading", "ready", "ready", 50_000_000)), { phase: "downloading", received: 50_000_000 + BGE + RERANK, total: all })
  assert.equal(modelsProgress(service("verifying", "ready", "ready"))?.phase, "verifying")
  assert.equal(modelsProgress(service("downloading", "error", "ready"))?.phase, "downloading")
  const failed = service("ready", "error", "ready")
  failed.models!["bge-small"]!.error = "fetch failed"
  assert.deepEqual(modelsProgress(failed), { phase: "error", received: CLIP + RERANK, total: all, error: "fetch failed" })
  assert.equal(modelsProgress({ available: true, running: false }), null)
  assert.equal(progressText({ received: 50_000_000 + BGE + RERANK, total: all }), "108 of 213 MB")
  assert.equal(progressText({ received: 1_000_000, total: 5_400_000 }), "1 of 5.4 MB")
})

test("the notice shows while any model that is on downloads, Search by look included", () => {
  assert.equal(downloadNotice(service("downloading", "ready", "ready", 9_000_000))?.phase, "downloading")
  assert.equal(downloadNotice(service("ready", "verifying", "ready"))?.phase, "verifying")
  for (const states of [["ready", "ready", "ready"], ["error", "ready", "ready"]] as const) assert.equal(downloadNotice(service(...states)), null, states.join("/"))
  assert.equal(downloadNotice({ available: true, running: false, starting: true }), null)
  assert.equal(downloadNotice({ available: false }), null)
})

test("the notice counts only what this download fetches, never models already on disk", () => {
  const fetching = new Set<string>()
  const gemmaOnly = service("ready", "ready", "ready")
  gemmaOnly.models!["gemma2-text"] = { state: "downloading", received: 100_000_000, total: GEMMA, version: "gemma" }
  assert.deepEqual(downloadNotice(gemmaOnly, fetching), { phase: "downloading", received: 100_000_000, total: GEMMA })
  assert.equal(progressText(downloadNotice(gemmaOnly, new Set())!), "100 of 346 MB")
  // A model that finishes while another still downloads keeps counting, as done, so the total never shrinks.
  const first = new Set<string>()
  downloadNotice(service("downloading", "downloading", "ready", 50_000_000), first)
  assert.deepEqual(downloadNotice(service("downloading", "ready", "ready", 90_000_000), first), { phase: "downloading", received: 90_000_000 + BGE, total: CLIP + BGE })
})

test("the account menu's line appears only while search can't use its models", () => {
  assert.equal(searchProblem(service("ready", "ready", "ready", 0, { search: { reachable: true } })), null)
  assert.equal(searchProblem(service("downloading", "ready", "ready")), null, "a download in progress is the notice's, not a problem")
  assert.equal(searchProblem(service("ready", "ready", "ready", 0, { search: { reachable: false } })), "Search can’t reach its models right now, so it’s matching page text only.")
  assert.equal(searchProblem(service("downloading", "downloading", "downloading", 0, { search: { reachable: false } })), null, "nothing ready yet: nothing to reach")
  assert.equal(searchProblem({ available: true, running: false, starting: false, error: "The model service stopped." }), "Search models aren’t running, so search is matching page text only.")
  assert.equal(searchProblem({ available: true, running: false, starting: true }), null)
  assert.equal(searchProblem(service("ready", "error", "ready")), "A search model isn’t working right now. Restarting Snip tries again.")
  assert.equal(searchProblem({ available: false }), null, "cloud mode and browsers have no local models")
  assert.equal(searchProblem(null), null)
  const config = "Snip couldn’t use config.json, so More accurate theme search stays as it was. Fix the file and restart Snip."
  assert.equal(searchProblem(service("ready", "ready", "ready", 0, { config })), config, "a config.json Snip can't use")
  assert.equal(searchProblem({ available: true, running: false, starting: false, error: "stopped", config }), "Search models aren’t running, so search is matching page text only.", "a stopped service comes first")
  assert.equal(searchProblem(service("ready", "error", "ready", 0, { config })), "A search model isn’t working right now. Restarting Snip tries again.", "so does a broken model")
})
