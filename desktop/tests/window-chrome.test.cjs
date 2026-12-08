const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { mainWindowChrome, installWindowChrome, windowTitle } = require("../window-chrome.cjs")

test("the window is titled with the app's name and the open page, never a library it isn't", () => {
  assert.equal(windowTitle("Snip", "Snip Dev"), "Snip Dev")
  assert.equal(windowTitle("", "Snip Dev"), "Snip Dev")
  assert.equal(windowTitle("Spotify · Snip", "Snip Dev"), "Spotify · Snip Dev")
  assert.equal(windowTitle("Mobbin, Cosmos & Design Gallery Alternatives | Snip", "Snip Dev"), "Mobbin, Cosmos & Design Gallery Alternatives | Snip Dev")
  assert.equal(windowTitle("Spotify · Snip", "Snip"), "Spotify · Snip")
  assert.equal(windowTitle("Snipping tools", "Snip Dev"), "Snipping tools")
  assert.equal(windowTitle("Mini-Snip", "Snip Dev"), "Mini-Snip")
  const main = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8")
  assert.match(main, /titled\.setTitle\(windowTitle\(/, "every channel's window is titled through windowTitle")
  assert.doesNotMatch(main, /Test library/, "no fixed title")
})

test("macOS retains native controls and reserves only the leading toolbar lane", () => {
  assert.equal(mainWindowChrome("darwin").titleBarStyle, "hiddenInset")
  assert.deepEqual(mainWindowChrome("linux"), {})
  let ready, css
  installWindowChrome({ webContents: {
    on: (event, cb) => { assert.equal(event, "dom-ready"); ready = cb },
    insertCSS: (value) => { css = value; return Promise.resolve() },
  } }, "darwin")
  ready()
  assert.match(css, /header:not\(\.snip-top-bar\)/)
  assert.match(css, /\.snip-toolbar-leading[\s\S]*env\(titlebar-area-x, 0px\)/)
  assert.match(css, /\.snip-top-bar > \.snip-toolbar-leading\s*\{\s*-webkit-app-region: drag/)
  assert.match(css, /\.snip-toolbar-leading > \*\s*\{\s*-webkit-app-region: no-drag/)
  assert.match(css, /\.snip-home-link \{ display: none/)
})

test("other platforms receive no macOS-specific CSS", () => {
  installWindowChrome({ webContents: { on: () => assert.fail("unexpected injection") } }, "win32")
})
