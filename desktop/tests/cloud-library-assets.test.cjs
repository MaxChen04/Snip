// The snip:// handler serves exactly the files in the built Cloud library bundle, nothing
// above it and nothing outside it.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { resolveCloudLibraryAsset, contentType, cloudLibraryUrl, inside, CLOUD_LIBRARY_CSP, cloudLibraryCsp } = require("../cloud-library-assets.cjs")

function bundle(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snip-cloud-library-assets-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, "assets"))
  fs.writeFileSync(path.join(root, "index.html"), "<!doctype html>")
  fs.writeFileSync(path.join(root, "assets", "settings.js"), "export {}")
  return root
}

test("the Cloud library entry is index.html at the root", t => {
  const root = bundle(t)
  assert.equal(resolveCloudLibraryAsset(root, "snip://cloud-library/"), path.join(root, "index.html"))
  assert.equal(resolveCloudLibraryAsset(root, "snip://settings/index.html"), null)
  assert.equal(resolveCloudLibraryAsset(root, "snip://cloud-library/index.html"), path.join(root, "index.html"))
  assert.equal(cloudLibraryUrl(), "snip://cloud-library/index.html")
  assert.equal(cloudLibraryUrl("?a=1"), "snip://cloud-library/index.html?a=1")
})

test("assets resolve inside the bundle and anything else does not", t => {
  const root = bundle(t)
  assert.equal(resolveCloudLibraryAsset(root, "snip://cloud-library/assets/settings.js"), path.join(root, "assets", "settings.js"))
  assert.equal(resolveCloudLibraryAsset(root, "snip://cloud-library/missing.js"), null)
  assert.equal(resolveCloudLibraryAsset(root, "snip://cloud-library/%2e%2e/secret"), null)
  assert.equal(resolveCloudLibraryAsset(root, "snip://cloud-library/../package.json"), null)
  assert.equal(resolveCloudLibraryAsset(root, "snip://other/index.html"), null)
  assert.equal(resolveCloudLibraryAsset(root, "https://settings/index.html"), null)
  assert.equal(resolveCloudLibraryAsset(root, "snip://cloud-library/assets"), null)
  assert.equal(inside(root, path.join(root, "..")), false)
})

test("the Cloud library policy allows no remote host at all", () => {
  const policy = cloudLibraryCsp()
  // The window must work with the network off: no stylesheet, font or fetch may leave
  // the bundle. A remote host here is the regression this test exists to catch.
  assert.equal(/https?:\/\//.test(policy), false, policy)
  assert.equal(/\*\s*(;|$)/.test(policy), false, "no wildcard sources")
  assert.match(policy, /default-src 'none'/)
  assert.match(policy, /font-src 'self'/)
  assert.match(policy, /script-src 'self'/)
  assert.equal(/connect-src/.test(policy), false, "default-src 'none' already forbids network fetches")
  assert.equal(/\bdata:/.test(policy.split("font-src")[1].split(";")[0]), false, "data: would let a remote font be inlined")
  for (const host of ["googleapis", "gstatic", "cloudflare", "cdn", "unpkg"]) assert.equal(policy.includes(host), false, host)
})

test("the policy covers the directives a Vite bundle needs and nothing more", () => {
  assert.deepEqual(Object.keys(CLOUD_LIBRARY_CSP).sort(), ["baseUri", "defaultSrc", "fontSrc", "formAction", "frameAncestors", "imgSrc", "scriptSrc", "styleSrc"])
  assert.match(cloudLibraryCsp(), /style-src 'self' 'unsafe-inline'/, "base-ui writes inline styles")
  assert.match(cloudLibraryCsp(), /img-src 'self' data:/, "the app icon is inlined by Vite")
})

test("content types cover what a Vite bundle emits", () => {
  assert.match(contentType("index.html"), /^text\/html/)
  assert.match(contentType("settings.js"), /^text\/javascript/)
  assert.match(contentType("settings.css"), /^text\/css/)
  assert.equal(contentType("logo.png"), "image/png")
  assert.equal(contentType("inter.woff2"), "font/woff2")
  assert.equal(contentType("blob.bin"), "application/octet-stream")
})
