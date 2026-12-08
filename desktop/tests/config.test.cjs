// config.json in the app's data folder: read once at launch, unknown keys ignored, and the old Settings choice carried in.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { readConfig, carryModelChoices, extraModels } = require("../config.cjs")

function dirs(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snip-config-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const userData = path.join(root, "Snip"), modelsDir = path.join(root, "library", "models")
  fs.mkdirSync(userData, { recursive: true })
  fs.mkdirSync(modelsDir, { recursive: true })
  return { userData, modelsDir }
}
const write = (file, value) => fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value))
const read = file => JSON.parse(fs.readFileSync(file, "utf8"))

test("without a config file, More accurate theme search is off and nothing extra runs", t => {
  const { userData } = dirs(t)
  assert.deepEqual(readConfig(userData), { accurateThemeSearch: false })
  assert.deepEqual(extraModels(readConfig(userData)), [])
})

test("accurateThemeSearch: true turns EmbeddingGemma on; unknown keys, wrong types and broken JSON are ignored", t => {
  const { userData } = dirs(t)
  const file = path.join(userData, "config.json")
  write(file, { accurateThemeSearch: true, somethingElse: 1 })
  assert.deepEqual(readConfig(userData), { accurateThemeSearch: true })
  assert.deepEqual(extraModels(readConfig(userData)), ["gemma2-text"])
  write(file, { accurateThemeSearch: "yes" })
  assert.deepEqual(readConfig(userData), { accurateThemeSearch: false })
  write(file, "{ not json")
  assert.deepEqual(readConfig(userData), { accurateThemeSearch: false })
  write(file, "[true]")
  assert.deepEqual(readConfig(userData), { accurateThemeSearch: false })
})

test("someone who turned on More accurate theme search in Settings keeps it, once", t => {
  const { userData, modelsDir } = dirs(t)
  write(path.join(modelsDir, "state.json"), { models: { "gemma2-text": { enabled: true, ready: "embeddinggemma-2-int8-1" }, "clip-b32": { enabled: false } } })
  assert.equal(carryModelChoices({ userData, modelsDir }), "written")
  assert.deepEqual(read(path.join(userData, "config.json")), { accurateThemeSearch: true })
  assert.deepEqual(readConfig(userData), { accurateThemeSearch: true })
  // The model service then rewrites state.json without choices, so a later launch has nothing to carry.
  write(path.join(modelsDir, "state.json"), { models: { "gemma2-text": { ready: "embeddinggemma-2-int8-1" } } })
  assert.equal(carryModelChoices({ userData, modelsDir }), "none")
})

test("the carry never overrides what config.json already says, and keeps its other keys", t => {
  const { userData, modelsDir } = dirs(t)
  write(path.join(modelsDir, "state.json"), { models: { "gemma2-text": { enabled: true } } })
  write(path.join(userData, "config.json"), { accurateThemeSearch: false })
  assert.equal(carryModelChoices({ userData, modelsDir }), "none")
  assert.deepEqual(read(path.join(userData, "config.json")), { accurateThemeSearch: false })
  write(path.join(userData, "config.json"), { note: "mine" })
  assert.equal(carryModelChoices({ userData, modelsDir }), "written")
  assert.deepEqual(read(path.join(userData, "config.json")), { note: "mine", accurateThemeSearch: true })
})

test("a config.json the carry can't use is left alone, and says so, so Gemma stays on for the launch and the carry tries again", t => {
  const { userData, modelsDir } = dirs(t)
  write(path.join(modelsDir, "state.json"), { models: { "gemma2-text": { enabled: true } } })
  write(path.join(userData, "config.json"), "{ broken")
  assert.equal(carryModelChoices({ userData, modelsDir }), "failed")
  assert.equal(fs.readFileSync(path.join(userData, "config.json"), "utf8"), "{ broken")
  fs.rmSync(path.join(userData, "config.json"))
  fs.mkdirSync(path.join(userData, "config.json.tmp"))
  assert.equal(carryModelChoices({ userData, modelsDir }), "failed", "a failed write")
  fs.rmSync(path.join(userData, "config.json.tmp"), { recursive: true })
  assert.equal(carryModelChoices({ userData, modelsDir }), "written", "the next launch")
})

test("nothing is written when Gemma was off, never chosen, or there is no saved state", t => {
  const { userData, modelsDir } = dirs(t)
  assert.equal(carryModelChoices({ userData, modelsDir }), "none")
  write(path.join(modelsDir, "state.json"), { models: { "gemma2-text": { enabled: false }, "bge-small": { enabled: false } } })
  assert.equal(carryModelChoices({ userData, modelsDir }), "none")
  write(path.join(modelsDir, "state.json"), { models: { "bge-small": { ready: "x" } } })
  assert.equal(carryModelChoices({ userData, modelsDir }), "none")
  assert.equal(fs.existsSync(path.join(userData, "config.json")), false)
})

test("main.cjs carries the old choice before the model service can rewrite state.json, and hands the service config's models", () => {
  const source = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
  const carry = source.indexOf("carryModelChoices({")
  const applied = source.indexOf("await applyMode()", carry)
  assert.ok(carry > 0 && applied > carry, "the carry runs before applyMode starts the model service")
  assert.match(source, /modelsExtra: extraModels\(config\)/)
  assert.match(source, /config = carried === "failed" \? \{ \.\.\.readConfig\(app\.getPath\("userData"\)\), accurateThemeSearch: true \}/, "a failed carry keeps Gemma on for the launch")
})
