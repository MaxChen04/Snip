// config.json in the app's data folder (Electron's userData: ~/Library/Application Support/snip-desktop for Snip, .../Snip Dev for
// Snip Dev): the few choices that have no place in the app. Read at launch; unknown keys are ignored and a missing file
// sets nothing. A file Snip can't use (unreadable, not JSON, a value of the wrong type) sets nothing either and carries
// `error`, so nothing that was on is turned off because of a typo.
const fs = require("node:fs")
const path = require("node:path")

const CONFIG_FILE = "config.json"
const GEMMA = "gemma2-text"

/** accurateThemeSearch is true, false, or null when config.json doesn't set it (or can't be used: then `error` says why). */
function readConfig(userData) {
  const unset = error => ({ accurateThemeSearch: null, ...(error ? { error } : {}) })
  let text
  try {
    text = fs.readFileSync(path.join(userData, CONFIG_FILE), "utf8")
  } catch (error) {
    return error.code === "ENOENT" ? unset() : unset(`it couldn't be read (${error.code ?? error.message})`)
  }
  let saved
  try {
    saved = JSON.parse(text)
  } catch (error) {
    return unset(`it isn't valid JSON (${error.message})`)
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return unset("it isn't a JSON object")
  if (!("accurateThemeSearch" in saved)) return unset()
  if (typeof saved.accurateThemeSearch !== "boolean") return unset("accurateThemeSearch must be true or false")
  return { accurateThemeSearch: saved.accurateThemeSearch }
}

/**
 * Settings once had a switch for EmbeddingGemma ("More accurate theme search"), saved as enabled in the library's
 * models/state.json. Someone who turned it on keeps it: the first launch without the switch writes
 * accurateThemeSearch: true to config.json, unless the file already sets it. The model service stops writing
 * enabled, so this runs once per library. "failed" means the choice was on but config.json couldn't take it (unreadable,
 * or the write failed): the caller keeps Gemma on for this launch, so its files survive and the next launch tries again.
 */
function carryModelChoices({ userData, modelsDir }) {
  let saved
  try {
    saved = JSON.parse(fs.readFileSync(path.join(modelsDir, "state.json"), "utf8"))
  } catch {
    return "none"
  }
  if (saved?.models?.["gemma2-text"]?.enabled !== true) return "none"
  const file = path.join(userData, CONFIG_FILE)
  let current = {}
  try {
    current = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    if (error.code !== "ENOENT") return "failed"
  }
  if (!current || typeof current !== "object" || Array.isArray(current)) return "failed"
  if ("accurateThemeSearch" in current) return "none"
  try {
    fs.mkdirSync(userData, { recursive: true })
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...current, accurateThemeSearch: true }, null, 2) + "\n")
    fs.renameSync(`${file}.tmp`, file)
  } catch {
    return "failed"
  }
  return "written"
}

/**
 * What config.json asks of the model service: `extra` models to keep on beyond its defaults (SNIP_MODELS_EXTRA) and
 * `remove`, models whose files to delete (SNIP_MODELS_REMOVE). Only an explicit false deletes a downloaded model; a key
 * that isn't set leaves its files alone, unused. A file Snip can't use keeps the last known state: the model service
 * marks a model it ran beyond its defaults `on` in the library's models/state.json, so Gemma stays on only if it was on.
 */
function modelChoices(config, modelsDir) {
  if (config.accurateThemeSearch === true) return { extra: [GEMMA], remove: [] }
  if (config.accurateThemeSearch === false) return { extra: [], remove: [GEMMA] }
  return { extra: config.error && modelsDir && lastOn(modelsDir, GEMMA) ? [GEMMA] : [], remove: [] }
}

function lastOn(modelsDir, id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(modelsDir, "state.json"), "utf8"))?.models?.[id]?.on === true
  } catch {
    return false
  }
}

/** The one line the account menu shows while config.json can't be used, or null. */
const configProblem = config => (config.error ? "Snip couldn’t use config.json, so More accurate theme search stays as it was. Fix the file and restart Snip." : null)

module.exports = { CONFIG_FILE, readConfig, carryModelChoices, modelChoices, configProblem }
