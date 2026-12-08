// There is no Settings window. The one window the app keeps is Cloud library, opened from the Snip and menu-bar menus
// (and the account menu's snip:// link), with no shortcut and no "isn't built" prompt.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const root = path.join(__dirname, "../..")
const main = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")

test("the Snip and menu-bar menus open Cloud library…, and nothing is called Settings", () => {
  assert.match(main, /\{ id: "snip-cloud-library", label: "Cloud library…", enabled: !quitting, click: openCloudLibrary \}/)
  assert.match(main, /\{ id: "snip-cloud-library-tray", label: "Cloud library…", enabled: !quitting, click: openCloudLibrary \}/)
  assert.doesNotMatch(main, /Settings…|Cmd\+,|openSettings|settingsWin|isn’t built/)
  assert.match(main, /windowOrigin\.isCloudLibraryUrl\(url\)\) \{ event\.preventDefault\(\); openCloudLibrary\(\); return \}/, "a snip://cloud-library link in the gallery opens the window")
})

test("the old Settings bundle, preload, build and harness are gone", () => {
  for (const gone of ["web/src/settings", "web/settings.html", "web/vite.settings.config.ts", "web/tests/browser-settings", "desktop/preload-settings.cjs", "desktop/settings-assets.cjs"]) {
    assert.equal(fs.existsSync(path.join(root, gone)), false, gone)
  }
  const web = JSON.parse(fs.readFileSync(path.join(root, "web/package.json"), "utf8"))
  assert.equal(web.scripts.build, "vite build && vite build --config vite.cloud-library.config.ts")
  assert.equal(Object.keys(web.scripts).some(name => /settings/.test(name)), false)
})
