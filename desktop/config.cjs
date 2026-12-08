// config.json in the app's data folder (Electron's userData: ~/Library/Application Support/snip-desktop for Snip, .../Snip Dev for
// Snip Dev): the few choices that have no place in the app. Read at launch; unknown keys and a missing or unreadable file are ignored.
const fs = require("node:fs")
const path = require("node:path")

const CONFIG_FILE = "config.json"
const DEFAULTS = Object.freeze({ accurateThemeSearch: false })

function readConfig(userData) {
  let saved = {}
  try {
    saved = JSON.parse(fs.readFileSync(path.join(userData, CONFIG_FILE), "utf8"))
  } catch {}
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) saved = {}
  return { accurateThemeSearch: typeof saved.accurateThemeSearch === "boolean" ? saved.accurateThemeSearch : DEFAULTS.accurateThemeSearch }
}

/**
 * Settings once had a switch for EmbeddingGemma ("More accurate theme search"), saved as enabled in the library's
 * models/state.json. Someone who turned it on keeps it: the first launch without the switch writes
 * accurateThemeSearch: true to config.json, unless the file already sets it. The model service stops writing
 * enabled, so this runs once per library.
 */
function carryModelChoices({ userData, modelsDir }) {
  let saved
  try {
    saved = JSON.parse(fs.readFileSync(path.join(modelsDir, "state.json"), "utf8"))
  } catch {
    return false
  }
  if (saved?.models?.["gemma2-text"]?.enabled !== true) return false
  const file = path.join(userData, CONFIG_FILE)
  let current = {}
  try {
    current = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    if (error.code !== "ENOENT") return false
  }
  if (!current || typeof current !== "object" || Array.isArray(current) || "accurateThemeSearch" in current) return false
  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...current, accurateThemeSearch: true }, null, 2) + "\n")
  fs.renameSync(`${file}.tmp`, file)
  return true
}

/** The models the service keeps on beyond its defaults, for SNIP_MODELS_EXTRA. */
const extraModels = config => (config.accurateThemeSearch ? ["gemma2-text"] : [])

module.exports = { CONFIG_FILE, readConfig, carryModelChoices, extraModels }
