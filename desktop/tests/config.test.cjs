// config.json in the app's data folder: read once at launch, unknown keys ignored, and the old Settings choice carried in.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { readConfig, carryModelChoices, modelChoices, configProblem } = require("../config.cjs")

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

const gemmaOnDisk = modelsDir => fs.mkdirSync(path.join(modelsDir, "gemma2-text", "onnx"), { recursive: true })

test("without a config file, More accurate theme search is off and nothing extra runs or is deleted", t => {
  const { userData, modelsDir } = dirs(t)
  assert.deepEqual(readConfig(userData), { accurateThemeSearch: null })
  assert.deepEqual(modelChoices(readConfig(userData), modelsDir), { extra: [], remove: [] })
  assert.equal(configProblem(readConfig(userData)), null)
})

test("true turns EmbeddingGemma on and only an explicit false deletes it; unknown keys are ignored", t => {
  const { userData, modelsDir } = dirs(t)
  const file = path.join(userData, "config.json")
  write(file, { accurateThemeSearch: true, somethingElse: 1 })
  assert.deepEqual(readConfig(userData), { accurateThemeSearch: true })
  assert.deepEqual(modelChoices(readConfig(userData), modelsDir), { extra: ["gemma2-text"], remove: [] })
  write(file, { accurateThemeSearch: false })
  assert.deepEqual(modelChoices(readConfig(userData), modelsDir), { extra: [], remove: ["gemma2-text"] })
  // The key removed, or config.json deleted, after Gemma was downloaded: off, its files kept.
  gemmaOnDisk(modelsDir)
  write(file, { somethingElse: 1 })
  assert.deepEqual(modelChoices(readConfig(userData), modelsDir), { extra: [], remove: [] })
  fs.rmSync(file)
  assert.deepEqual(modelChoices(readConfig(userData), modelsDir), { extra: [], remove: [] })
})

test("a config.json Snip can't use changes nothing: Gemma stays on only if it was on, and the account menu says why", t => {
  const { userData, modelsDir } = dirs(t)
  const file = path.join(userData, "config.json")
  for (const broken of ['{"accurateThemeSearch": true,,, not json', "[true]", "null", JSON.stringify({ accurateThemeSearch: "yes" })]) {
    write(file, broken)
    const config = readConfig(userData)
    assert.equal(config.accurateThemeSearch, null, broken)
    assert.equal(typeof config.error, "string", broken)
    assert.match(configProblem(config), /couldn’t use config\.json, so More accurate theme search stays as it was/)
    assert.deepEqual(modelChoices(config, modelsDir), { extra: [], remove: [] }, "never on: nothing starts")
  }
  // Turned off by removing the key: its files stay, but a broken file later must not turn it back on.
  gemmaOnDisk(modelsDir)
  write(path.join(modelsDir, "state.json"), { models: { "gemma2-text": { ready: "embeddinggemma-2-int8-1" } } })
  write(file, "{ broken")
  assert.deepEqual(modelChoices(readConfig(userData), modelsDir), { extra: [], remove: [] }, "off at the last launch: it stays off")
  // On at the last launch (the model service marked it on): it stays on, and nothing is deleted.
  write(path.join(modelsDir, "state.json"), { models: { "gemma2-text": { ready: "embeddinggemma-2-int8-1", on: true } } })
  assert.deepEqual(modelChoices(readConfig(userData), modelsDir), { extra: ["gemma2-text"], remove: [] }, "on at the last launch: it stays on")
  fs.rmSync(file)
  fs.mkdirSync(file)
  assert.match(readConfig(userData).error, /couldn't be read/, "a config.json that can't be read")
  assert.deepEqual(modelChoices(readConfig(userData), modelsDir), { extra: ["gemma2-text"], remove: [] })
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
  assert.match(source, /const choices = modelChoices\(config, models\?\.dir\)/)
  assert.match(source, /modelsExtra: choices\.extra, modelsRemove: choices\.remove/)
  assert.match(source, /if \(config\.error && config\.error !== loggedConfigError\) reportMainError\("config\.json"/, "a config.json Snip can't use is logged, once per error")
  assert.match(source, /config: \(\) => configProblem\(config\)/, "and reaches the account menu")
  assert.match(source, /config = carried === "failed" \? \{ \.\.\.readConfig\(app\.getPath\("userData"\)\), accurateThemeSearch: true \}/, "a failed carry keeps Gemma on for the launch")
})
