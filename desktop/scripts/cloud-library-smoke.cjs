// End-to-end check of the Cloud library window and the mode branch, with no Cloudflare:
// a real Electron app, the real static Cloud library bundle, and the fixture engine CLI.
// It proves: the Cloud library window opens over snip://, enabling runs the engine and shows one
// browser action at a time, the app switches to the cloud origin without a preload,
// and a relaunch opens that origin instead of the local library.
const assert = require("node:assert/strict")
const fs = require("node:fs/promises")
const fsSync = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const http = require("node:http")
const { _electron } = require("playwright")

const ROOT = path.resolve(__dirname, "../..")
const desktop = path.join(ROOT, "desktop")
const fixture = path.join(desktop, "tests/fixtures/fake-cloud-cli.cjs")
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, message, timeout = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(message)
}
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  return server.address().port
}
async function freePort() {
  const server = http.createServer()
  const port = await listen(server)
  await new Promise(resolve => server.close(resolve))
  return port
}
async function copy(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.cp(from, to, { recursive: true })
}

async function prepare() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "snip-cloud-library-smoke-"))
  const root = path.join(temp, "repo")
  const appDir = path.join(root, "desktop")
  await fs.mkdir(root, { recursive: true })
  await fs.mkdir(appDir)
  for (const name of ["capture/src", "web/dist", "web/dist-cloud-library", "web/migrations", "web/public"]) await copy(path.join(ROOT, name), path.join(root, name))
  for (const name of ["package.json", "web/wrangler.jsonc"]) await copy(path.join(ROOT, name), path.join(root, name))
  await fs.symlink(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "dir")
  for (const name of await fs.readdir(desktop)) {
    if (name.endsWith(".cjs") || ["loading.html", "cloud-unreachable.html", "package.json"].includes(name)) await fs.copyFile(path.join(desktop, name), path.join(appDir, name))
  }
  await fs.symlink(path.join(desktop, "node_modules"), path.join(appDir, "node_modules"), "dir")
  await fs.writeFile(path.join(appDir, "repo.json"), JSON.stringify({ root }))

  const port = await freePort()
  const origin = `http://localhost:${port}`
  await fs.writeFile(path.join(root, "web/.dev.vars"), `DEV_LOGIN=reviewer\nSESSION_SECRET=synthetic-local-session\nCAPTURE_TOKEN=synthetic-capture-token\nPUBLIC_URL=${origin}\n`)
  await fs.writeFile(path.join(root, "capture/.env"), `SNIP_URL=${origin}\nCAPTURE_TOKEN=synthetic-capture-token\nPOLL_SECONDS=1\nBROWSER_IDLE_SECONDS=2\n`)
  return { temp, root, appDir, port, origin }
}

async function launch({ appDir, ...overrides }) {
  const env = {
    ...process.env,
    SNIP_CLOUD_ENGINE: fixture,
    // Slow enough that a person (and this test) can see each human step.
    SNIP_FAKE_DELAY: "250",
    ...overrides,
  }
  for (const key of ["ELECTRON_RUN_AS_NODE", "SNIP_URL", "CAPTURE_TOKEN", "DEV_LOGIN"]) delete env[key]
  return _electron.launch({ executablePath: require("electron"), args: [appDir], env, timeout: 30000 })
}

async function main() {
  assert.equal(process.platform, "darwin", "the Cloud library smoke requires macOS")
  const site = await prepare()
  const stub = http.createServer((req, res) => {
    res.setHeader("content-type", "text/html")
    res.end("<!doctype html><html><head><title>Snip cloud fixture</title></head><body><h1>Cloud fixture</h1><script>window.__noBridge = typeof window.snipDesktop === 'undefined'</script></body></html>")
  })
  const stubPort = await listen(stub)
  const cloudUrl = `http://127.0.0.1:${stubPort}`
  const base = { appDir: site.appDir, SNIP_DESKTOP_PROFILE: path.join(site.temp, "profile"), SNIP_DESKTOP_PORT: String(site.port), SNIP_FAKE_URL: cloudUrl, WRANGLER_SEND_METRICS: "false" }
  let application
  try {
    application = await launch(base)
    let page = await application.firstWindow()
    page.setDefaultTimeout(20000)
    await until(async () => (await page.evaluate(() => document.readyState).catch(() => "")) === "complete", "gallery never loaded")

    // Open the Cloud library window through the real menu item, the same path a person takes.
    await application.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("snip-cloud-library").click())
    const cloudLibraryEvent = await application.waitForEvent("window")
    const cloudLibrary = await cloudLibraryEvent
    cloudLibrary.setDefaultTimeout(20000)
    await cloudLibrary.waitForURL(/^snip:\/\/cloud-library\/index\.html/)
    await cloudLibrary.getByRole("button", { name: "Enable cloud" }).waitFor({ timeout: 60000 }).catch(async error => {
      console.error("BRIDGE STATE:", JSON.stringify(await cloudLibrary.evaluate(() => window.snipCloud.state()).catch(() => "unavailable")))
      throw error
    })

    // Offline check: the Cloud library window is the recovery window, so it must render with every
    // network request blocked. Any request at all is a regression, not just a failure.
    const attempted = []
    await cloudLibrary.route("**/*", route => {
      const url = route.request().url()
      // The bundle itself is local; only a request that leaves it counts.
      if (url.startsWith("snip://") || url.startsWith("devtools://")) return route.continue()
      attempted.push(url)
      return route.abort()
    })
    await cloudLibrary.reload({ waitUntil: "domcontentloaded" })
    await cloudLibrary.getByRole("button", { name: "Enable cloud" }).waitFor({ timeout: 30000 })
    const face = await cloudLibrary.evaluate(async () => {
      await document.fonts.ready
      const loaded = [...document.fonts].filter(entry => entry.status === "loaded").map(entry => entry.family)
      return { loaded, body: getComputedStyle(document.body).fontFamily }
    })
    assert.deepEqual(attempted, [], `The Cloud library window requested the network: ${attempted.join(", ")}`)
    assert.match(face.body, /Inter/, "the vendored face is what the window asks for")
    assert.ok(face.loaded.some(family => /Inter/.test(family)), `the vendored Inter face never loaded: ${JSON.stringify(face.loaded)}`)
    await cloudLibrary.unroute("**/*")
    console.log("PASS the Cloud library window renders with every network request blocked, using the vendored Inter face")
    assert.equal(await cloudLibrary.evaluate(() => location.protocol), "snip:")
    console.log("PASS the Cloud library window opens from the app menu over snip:// with no local Worker dependency")

    await cloudLibrary.getByRole("button", { name: "Enable cloud" }).click()
    await cloudLibrary.getByRole("heading", { name: "Turn on cloud for this library?" }).waitFor()
    assert.match(await cloudLibrary.locator("[role=dialog]").innerText(), /Nothing on this Mac changes until the copy is verified/)
    await cloudLibrary.getByRole("button", { name: "Continue to Cloudflare" }).click()

    // One browser action at a time: the card names R2 and carries the only Open button.
    await cloudLibrary.getByText("Turn on R2 in Cloudflare").waitFor({ timeout: 30000 }).catch(async error => {
      console.error("CLOUD LIBRARY TEXT:\n" + await cloudLibrary.locator("body").innerText().catch(() => "unavailable"))
      console.error("MAIN LOG:", await application.evaluate(({ app }) => app.getPath("logs")).catch(() => "unavailable"))
      throw error
    })
    assert.equal(await cloudLibrary.getByRole("button", { name: "Open", exact: true }).count(), 1)
    assert.match(await cloudLibrary.locator("main").innerText(), /Setting up your cloud library/)
    console.log("PASS progress shows one human action at a time")

    await cloudLibrary.getByRole("heading", { name: "Cloud library", exact: true }).waitFor({ timeout: 60000 })
    await cloudLibrary.getByText("Connected", { exact: true }).waitFor()
    console.log("PASS a successful run lands on the cloud state")

    const state = JSON.parse(await fs.readFile(path.join(site.root, ".snip/cloud.json"), "utf8"))
    assert.equal(state.mode, "cloud")
    const capture = await fs.readFile(path.join(site.root, "capture/.env.cloud"), "utf8")
    assert.match(capture, /^SNIP_URL=/m)
    assert.equal(fsSync.existsSync(path.join(site.root, "capture/.env.local")), true, "the local capture settings were kept before retargeting")
    console.log("PASS cloud.json, .env.local and .env.cloud agree with the new mode")

    // The Worker's /sign-in page sends a browser with no passkey here by name, so this
    // action has to exist and hand over a URL a person can actually open.
    await cloudLibrary.getByRole("button", { name: "Create link…" }).click()
    const linkDialog = cloudLibrary.locator("[role=dialog]")
    await linkDialog.getByText(/\/auth\/owner\?t=/).waitFor({ timeout: 30000 })
    const linkText = (await linkDialog.locator("p.font-mono").innerText()).trim()
    assert.ok(linkText.startsWith(`${cloudUrl}/auth/owner?t=`), `the link did not point at this library: ${linkText}`)
    assert.match(await linkDialog.innerText(), /Works once and expires in 10 minutes\. The browser that opens it is signed in and can add a passkey\./)
    // The run cannot see the other device, so it reports the link, never a sign-in.
    assert.match(await linkDialog.innerText(), /Link ready/)
    assert.doesNotMatch(await linkDialog.innerText(), /Signed in/)
    // Both actions a person needs: copy it, or open it here.
    assert.equal(await linkDialog.getByRole("button", { name: "Copy", exact: true }).count(), 1)
    assert.equal(await linkDialog.getByRole("button", { name: "Open in browser" }).count(), 1)
    assert.equal(await linkDialog.getByRole("button", { name: "Create a new link" }).count(), 1)
    console.log("PASS the Cloud library window mints an owner link with Copy and Open in browser")

    // The link is for the other browser. Main must never write it to a log, so read
    // every file the app has produced and look for the signature.
    const token = new URL(linkText).searchParams.get("t")
    assert.ok(token && token.length > 10, "the link carried no token")
    const logsDir = await application.evaluate(({ app }) => app.getPath("logs"))
    const stray = []
    const walk = dir => {
      for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (fsSync.statSync(full).size < 8 * 1024 * 1024 && fsSync.readFileSync(full, "utf8").includes(token)) stray.push(full)
      }
    }
    walk(logsDir)
    assert.deepEqual(stray, [], `the owner link was written to ${stray.join(", ")}`)
    // A second click must mint a fresh link rather than replay the first one, and it
    // must pass `--no-handoff` again: the fixture refuses any run without it.
    await linkDialog.getByRole("button", { name: "Create a new link" }).click()
    await linkDialog.getByRole("button", { name: "Create a new link" }).waitFor()
    await linkDialog.getByText(/\/auth\/owner\?t=/).waitFor({ timeout: 30000 })
    await linkDialog.getByRole("button", { name: "Close" }).click()
    console.log("PASS the owner link never reaches a log file")

    // The gallery is recreated on the cloud origin, and that window has no bridge.
    await until(async () => application.windows().some(candidate => candidate.url().startsWith(cloudUrl)), "the gallery never moved to the cloud origin")
    const cloud = application.windows().find(candidate => candidate.url().startsWith(cloudUrl))
    await cloud.waitForLoadState("domcontentloaded")
    assert.equal(await cloud.evaluate(() => typeof window.snipDesktop), "undefined")
    assert.equal(await cloud.evaluate(() => window.__noBridge), true)
    console.log("PASS the cloud window loads without a preload")

    await application.close()
    application = null

    // Restart: the mode branch must open the cloud origin, not the empty local library.
    application = await launch(base)
    await application.firstWindow()
    // The startup window is replaced once the mode is known, so look for the new one.
    await until(async () => application.windows().some(candidate => candidate.url().startsWith(cloudUrl)), "a restart did not open the cloud origin", 45000)
    const reopened = application.windows().find(candidate => candidate.url().startsWith(cloudUrl))
    await reopened.waitForLoadState("domcontentloaded")
    assert.equal(await reopened.evaluate(() => typeof window.snipDesktop), "undefined")
    console.log("PASS a restart in cloud mode opens the cloud library directly")

    // Turn off cloud = detach: cloud.json goes back to local with detachedAt set, and
    // the app leaves the cloud origin for the local library.
    await application.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("snip-cloud-library").click())
    const cloudLibraryAgain = await application.waitForEvent("window")
    cloudLibraryAgain.setDefaultTimeout(30000)
    await cloudLibraryAgain.getByRole("button", { name: "Turn off cloud…" }).click()
    await cloudLibraryAgain.getByRole("button", { name: /Turn off and keep local/ }).click()
    await cloudLibraryAgain.getByRole("button", { name: "Turn off cloud", exact: true }).click()
    await cloudLibraryAgain.getByRole("heading", { name: "This Mac", exact: true }).waitFor({ timeout: 60000 })
    const detachedState = JSON.parse(await fs.readFile(path.join(site.root, ".snip/cloud.json"), "utf8"))
    assert.equal(detachedState.mode, "local")
    assert.ok(detachedState.cloud?.detachedAt, "the cloud copy is remembered as detached")
    await until(async () => application.windows().some(candidate => candidate.url().startsWith(site.origin)), "the gallery never returned to the local origin")
    console.log("PASS turning off cloud detaches and brings the app back to this Mac")

    // Re-enable so the copy-back path can be exercised from cloud mode. The Cloud library
    // window from the detach step is still open, so focus it instead of opening another.
    const cloudLibraryThird = application.windows().find(candidate => candidate.url().startsWith("snip://cloud-library"))
    assert.ok(cloudLibraryThird, "the Cloud library window closed unexpectedly")
    cloudLibraryThird.setDefaultTimeout(30000)
    await cloudLibraryThird.bringToFront()
    await cloudLibraryThird.getByRole("button", { name: "Enable cloud" }).click()
    await cloudLibraryThird.getByRole("button", { name: "Continue to Cloudflare" }).click()
    await cloudLibraryThird.getByRole("heading", { name: "Cloud library", exact: true }).waitFor({ timeout: 60000 })

    // Bring the cloud library back (pull): the app returns to local and the capture
    // agent follows the mode again. The fake CLI switches mode; this proves main reacts.
    await cloudLibraryThird.getByRole("button", { name: "Turn off cloud…" }).click()
    await cloudLibraryThird.getByRole("button", { name: /Bring the cloud library back/ }).click()
    await cloudLibraryThird.getByRole("button", { name: "Copy back now" }).click()
    await cloudLibraryThird.getByRole("heading", { name: "This Mac", exact: true }).waitFor({ timeout: 60000 })
    const pulledState = JSON.parse(await fs.readFile(path.join(site.root, ".snip/cloud.json"), "utf8"))
    assert.equal(pulledState.mode, "local")
    await until(async () => application.windows().some(candidate => candidate.url().startsWith(site.origin)), "the gallery never came back after pull")
    console.log("PASS bringing the cloud library back returns the app to this Mac")
  } finally {
    if (application) await application.close().catch(() => {})
    await new Promise(resolve => stub.close(resolve))
    await fs.rm(site.temp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
