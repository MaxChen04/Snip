// The two search models Snip fetches by itself, as Settings' one switch and the main window's download notice read them.
import { test } from "node:test"
import assert from "node:assert/strict"
import { defaultModels, downloadNotice, progressText, settlesNotice } from "../src/settings/default-models"
import type { ModelState, ModelsState } from "../src/settings/types"

const BGE = 34_725_822
const RERANK = 23_723_800
const service = (bge: ModelState, rerank: ModelState, received = { bge: 0, rerank: 0 }): ModelsState => ({
  available: true,
  running: true,
  models: {
    "clip-b32": { state: "downloading", received: 50_000_000, total: 154_943_787, version: "clip" },
    "bge-small": { state: bge, received: bge === "ready" ? BGE : received.bge, total: BGE, version: "bge" },
    "minilm-rerank": { state: rerank, received: rerank === "ready" ? RERANK : received.rerank, total: RERANK, version: "rerank" },
  },
})

test("the default models read as one: their combined size and progress, whichever opt-in model is downloading", () => {
  assert.deepEqual(defaultModels(service("ready", "ready")), { phase: "ready", received: BGE + RERANK, total: BGE + RERANK })
  assert.deepEqual(defaultModels(service("off", "off")), { phase: "off", received: 0, total: BGE + RERANK })
  assert.deepEqual(defaultModels(service("downloading", "ready", { bge: 10_000_000, rerank: 0 })), { phase: "downloading", received: 10_000_000 + RERANK, total: BGE + RERANK })
  assert.equal(defaultModels(service("verifying", "ready"))?.phase, "verifying")
  assert.equal(defaultModels(service("downloading", "error"))?.phase, "downloading")
  assert.equal(defaultModels({ available: true, running: true, models: { ...service("error", "ready").models!, "bge-small": { state: "error", received: 0, total: BGE, version: "bge", error: "fetch failed" } } })?.error, "fetch failed")
  // One left on (an older choice): it alone is on this Mac.
  assert.deepEqual(defaultModels(service("off", "ready")), { phase: "ready", received: RERANK, total: RERANK })
  assert.equal(defaultModels({ available: true, running: false }), null)
  assert.equal(progressText({ received: 10_000_000 + RERANK, total: BGE + RERANK }), "33 of 58 MB")
})

test("the notice shows only while the default models download", () => {
  const downloading = service("downloading", "downloading", { bge: 5_000_000, rerank: 3_000_000 })
  assert.deepEqual(downloadNotice(downloading), { phase: "downloading", received: 8_000_000, total: BGE + RERANK })
  assert.equal(downloadNotice(service("verifying", "ready"))?.phase, "verifying")
  for (const [bge, rerank] of [["ready", "ready"], ["off", "off"], ["error", "ready"], ["error", "error"]] as const) assert.equal(downloadNotice(service(bge, rerank)), null, `${bge}/${rerank}`)
  // Search by look downloading is not the default models' download.
  assert.equal(downloadNotice(service("ready", "ready")), null)
  assert.equal(downloadNotice({ available: true, running: false, starting: true }), null)
  assert.equal(downloadNotice({ available: false }), null)
})

test("the first download is over for good once both are on this Mac or turned off, not while one fails or the service starts", () => {
  assert.equal(settlesNotice(service("ready", "ready")), true)
  assert.equal(settlesNotice(service("off", "off")), true)
  for (const [bge, rerank] of [["downloading", "ready"], ["error", "ready"], ["verifying", "verifying"]] as const) assert.equal(settlesNotice(service(bge, rerank)), false, `${bge}/${rerank}`)
  assert.equal(settlesNotice({ available: true, running: false, starting: true }), false)
  assert.equal(settlesNotice({ available: true, running: false, error: "The model service stopped." }), false)
  assert.equal(settlesNotice(null), false)
})
