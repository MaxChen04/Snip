// Apple Silicon launcher. The existing Worker remains the data/API authority.
const { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, shell, ipcMain, powerMonitor, protocol, session, nativeTheme, safeStorage } = require("electron")
const fs = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const { createRequire } = require("node:module")
const { resolveNode } = require("./node-runtime.cjs")
const { createLog } = require("./rotating-log.cjs")
const { runQuit, bounded } = require("./quit.cjs")
const { Service, stopServices } = require("./service.cjs")
const { Updates } = require("./updates.cjs")
const { channelConfig } = require("./channels.cjs")
const { SourceUpdates } = require("./source-updates.cjs")
const { prepareRuntimeLayout, selectExistingLibrary } = require("./runtime-layout.cjs")
const windowOrigin = require("./window-origin.cjs")
const { cloudPaths, readCloud, modeServices, runsModels, modePlan, selectCaptureEnvFile, serviceEnv, keepLocalCaptureEnv } = require("./cloud-state.cjs")
const { endpointFor, modelsBridge } = require("./models.cjs")
const { readConfig, carryModelChoices, modelChoices, configProblem } = require("./config.cjs")
const { engineAvailable, runEngine, setupFlags, retryArgs, CANCELLATION_GRACE_MS } = require("./cloud-engine.cjs")
const { sessionCookie, externalUrl } = require("./cloud-session.cjs")
const { snapshotFlags } = require("./cloud-confirm.cjs")
const { ownerLinkFrom, LINK_NOTE, LINK_TTL_MS } = require("./cloud-link.cjs")
const { resolveCloudLibraryAsset, contentType, cloudLibraryCsp, cloudLibraryUrl, CLOUD_LIBRARY_ORIGIN } = require("./cloud-library-assets.cjs")
const { mainWindowChrome, installWindowChrome, windowTitle } = require("./window-chrome.cjs")
const { accountsDir, accountsBridge, sweepProfiles } = require("./accounts.cjs")
const { createDialogs } = require("./dialogs.cjs")
const { promptWindows } = require("./prompt-window.cjs")

// The Cloud library window is a static bundle served from the app, so it works while the local Worker is stopped or in cloud
// mode. Standard+secure makes ES modules, CSS and navigator.clipboard behave as they do over HTTP.
protocol.registerSchemesAsPrivileged([{ scheme: "snip", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])

// Resolve the channel before Electron chooses cookies, locks, logs or settings.
const releaseFile = path.join(__dirname, "release.json")
const releaseBuild = app.isPackaged && fs.existsSync(releaseFile)
const releaseConfig = releaseBuild ? JSON.parse(fs.readFileSync(releaseFile, "utf8")) : null
let sourceConfig = {}
try { sourceConfig = JSON.parse(fs.readFileSync(path.join(__dirname, "repo.json"), "utf8")) } catch {}
const development = !releaseBuild && process.argv.includes("--dev")
const channel = releaseConfig?.channel ?? (development ? "nightly" : sourceConfig.channel ?? "stable")
const identity = channelConfig(channel)
const nightly = channel === "nightly"
const ROOT = releaseBuild ? path.join(process.resourcesPath, "runtime") : sourceConfig.root ?? path.resolve(__dirname, "..")
const fromRepo = createRequire(path.join(ROOT, "package.json"))
if (nightly) {
  app.setName(identity.name)
  app.setPath("userData", path.join(app.getPath("appData"), identity.name))
}
// Explicit alternate profiles support isolated acceptance tests.
if (process.env.SNIP_DESKTOP_PROFILE) {
  if (!path.isAbsolute(process.env.SNIP_DESKTOP_PROFILE)) throw new Error("SNIP_DESKTOP_PROFILE must be an absolute path.")
  app.setPath("userData", process.env.SNIP_DESKTOP_PROFILE)
}
if (nightly || process.env.SNIP_DESKTOP_PROFILE) {
  app.setPath("sessionData", app.getPath("userData"))
  app.setPath("logs", path.join(app.getPath("userData"), "logs"))
}
/**
 * An error nothing catches in the main process is written to errors.log and the app keeps running. Without a listener,
 * Electron reports it in a native message box run app-modal inside the JS stack, which freezes the main process
 * (children unreaped, quit refused) until someone answers it, and in an unattended app nobody does.
 */
function reportMainError(kind, error) {
  try {
    const line = `${new Date().toISOString()} ${kind}: ${error?.stack ?? require("node:util").inspect(error)}\n`
    console.error(line)
    const file = path.join(app.getPath("logs"), "errors.log")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // An error repeating on a timer stops being recorded at 1 MB rather than filling the disk.
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) < 1024 * 1024) fs.appendFileSync(file, line)
  } catch {}
}
process.on("uncaughtException", error => reportMainError("uncaught exception", error))
process.on("unhandledRejection", reason => reportMainError("unhandled rejection", reason))
if (!app.requestSingleInstanceLock()) app.exit(0)
app.commandLine.appendSwitch("disk-cache-size", String(64 * 1024 * 1024))
const PORT = Number(process.env.SNIP_DESKTOP_PORT || identity.port)
const idleSeconds = Number(process.env.SNIP_WINDOW_IDLE_SECONDS ?? 120)
const idleMs = Number.isFinite(idleSeconds) && idleSeconds >= 0 ? idleSeconds * 1000 : 120000
// start() still applies the quit, mode and cloud-update guards to a restart.
const services = { web: new Service("web"), capture: new Service("capture", { restart: () => { if (autoCapture) start("capture") } }), models: new Service("models", { restart: () => start("models") }) }
const labels = { web: "Web app", capture: "Capture agent", models: "Search models" }
// The model service's port and bearer for this launch; the local Worker gets both, the renderer neither.
let models = null, config = readConfig(app.getPath("userData")), loggedConfigError
let tray, win, node, idleTimer, readyTimer, layout, updates, sourceUpdates
/** quitWaiting: the capture a quit waits for ({ site }), so the quit's own question can name it; null when the quit waits for none. */
let quitting = false, finishedQuit = false, shutdown = null, autoCapture = true, quitWaiting = null
let startupError = "", lastUrl = null, position = null
let resolvingNode = false
let cloudLibraryWin = null, cloudState = null, cloudMode = "local"
let cloudRun = null, cloudResult = null
let cloudUpdatePending = false
// The last library run that did not succeed: what Retry runs again.
let failedRun = null
// The owner link is minted for a person to open in another browser, so it is the one
// URL that belongs in the renderer. It lives in memory only, and never in a log.
let ownerLink = null
const pins = new WeakMap()
const cloudInput = new Map()
// The kind of library the services and the window were last set up for; the launch window is local.
let applied = "local"
let localLibrary = { at: 0, value: null }
const uiState = Object.create(null)
const logs = new Set()
const windowStateFile = path.join(app.getPath("userData"), "window-state.json")
try {
  if (fs.statSync(windowStateFile).size <= 64000) {
    const saved = JSON.parse(fs.readFileSync(windowStateFile, "utf8"))
    for (const [key, value] of Object.entries(saved.values ?? {}).slice(0, 40)) {
      if (key.startsWith("snip:") && key.length <= 150 && Buffer.byteLength(JSON.stringify(value)) <= 16000) uiState[key] = value
    }
    if (typeof saved.lastUrl === "string") lastUrl = saved.lastUrl
    if (saved.position && typeof saved.position.url === "string" && Number.isFinite(saved.position.x) && Number.isFinite(saved.position.y)) position = saved.position
  }
} catch {} // A corrupt view-state cache must not prevent opening the library.

const mode = () => cloudMode
function loadCloud() {
  ({ mode: cloudMode, state: cloudState } = layout ? readCloud(layout.dataRoot) : { mode: "local", state: null })
}
function cloudOrigin() {
  try { return cloudState?.cloud?.url ? new URL(cloudState.cloud.url).origin : null } catch { return null }
}
function isGallery(url) {
  return windowOrigin.isGallery(url, services.web.url)
}
function isCloudRoute(url) {
  return windowOrigin.isAppRoute(url, cloudOrigin())
}
function pinWindow(window, pin) {
  pins.set(window, { role: pin.role, origin: pin.origin })
}
function trustedSenderFor(event, window) {
  return windowOrigin.trustedSender({
    pin: window && !window.isDestroyed() ? pins.get(window) : null,
    localOrigin: services.web.url,
    senderMatches: !!window && !window.isDestroyed() && event.sender === window.webContents,
    frameIsMain: !!window && !window.isDestroyed() && !!event.senderFrame && event.senderFrame === window.webContents.mainFrame,
    frameUrl: event.senderFrame?.url,
  })
}
function trustedSender(event) {
  return trustedSenderFor(event, win)
}
function trustedCloudLibrarySender(event) {
  return trustedSenderFor(event, cloudLibraryWin)
}
ipcMain.on("snip:ui-state", (event, { key, value } = {}) => {
  if (!trustedSender(event) || typeof key !== "string" || key.length > 150 || !key.startsWith("snip:")) return
  try {
    if (Buffer.byteLength(JSON.stringify(value)) > 16000) return
    if (!(key in uiState) && Object.keys(uiState).length >= 40) delete uiState[Object.keys(uiState)[0]]
    if (Buffer.byteLength(JSON.stringify({ ...uiState, [key]: value })) <= 48000) uiState[key] = value
  } catch {}
})
ipcMain.on("snip:position", (event, value) => {
  if (!trustedSender(event) || !value || value.url !== event.senderFrame.url || !Number.isFinite(value.y) || !Number.isFinite(value.x)) return
  position = { url: value.url, x: Math.max(0, value.x), y: Math.max(0, value.y) }
  lastUrl = value.url
})
ipcMain.on("snip:retry-capture", event => {
  if (trustedSender(event)) services.capture.send({ type: "snip:retry" })
})

function makeLog(key) {
  const log = createLog(path.join(app.getPath("logs"), `${key}.log`), { onError: error => console.error(`Could not write ${key} log: ${error.code || "I/O error"}`) })
  logs.add(log)
  log.write(`\n--- ${new Date().toISOString()} starting ${key} ---\n`)
  return { write: chunk => log.write(chunk), end: async chunk => { await log.end(chunk); logs.delete(log) } }
}
/** Cloud mode points the capture agent at the cloud queue; local mode at this Mac. */
function captureEnvFile() {
  if (!layout) return null
  return selectCaptureEnvFile({ dataRoot: layout.dataRoot, mode: mode() })
}
function start(key) {
  if (!node || quitting || shutdown || services[key].proc) return
  if (key === "models" ? !runsModels(mode()) || !models : !modeServices(mode()).includes(key)) return
  if (key === "capture" && mode() === "cloud" && cloudUpdatePending) return
  if (key === "capture" && mode() !== "cloud" && services.web.status !== "running") return
  try {
    let args, cwd
    if (key === "web") {
      cwd = path.join(ROOT, "web")
      if (development) args = [path.join(__dirname, "dev-server.cjs"), ROOT, String(PORT), layout.dataRoot]
      else {
        if (!fs.existsSync(path.join(cwd, "dist/snip/wrangler.json"))) throw new Error("Build the web app first: npm run build -w web")
        args = [path.join(__dirname, "local-server.cjs"), ROOT, String(PORT), layout.dataRoot, ...(releaseBuild || nightly ? ["release"] : [])]
      }
    } else if (key === "models") {
      cwd = path.join(ROOT, "capture")
      args = ["--import", fromRepo.resolve("tsx"), path.join(cwd, "src/models/index.ts")]
    } else {
      cwd = path.join(ROOT, "capture")
      // A small young generation keeps the agent's memory near its live data; screenshots churn hundreds of MB.
      args = ["--max-semi-space-size=4", "--import", fromRepo.resolve("tsx"), path.join(cwd, "src/index.ts")]
    }
    const choices = modelChoices(config, models?.dir)
    const env = serviceEnv({ key, base: node.env, port: PORT, mode: mode(), captureEnvFile: captureEnvFile()?.path, models, modelsExtra: choices.extra, modelsRemove: choices.remove, accountsDir: ACCOUNTS_DIR })
    services[key].start({ executable: node.executable, args, cwd, env, log: makeLog(key) })
    if (key === "web" && services.web.proc) {
      clearTimeout(readyTimer)
      readyTimer = setTimeout(() => {
        if (services.web.proc && services.web.status === "starting") {
          startupError = "The local server did not become ready. Check its log, then retry from the menu bar."
          services.web.forceStop()
          showLoading()
        }
      }, releaseBuild || nightly ? 300000 : 60000)
    }
  } catch (error) {
    services[key].status = "crashed"
    services[key].detail = error.message
    if (key === "web") startupError = error.message
    showLoading()
    refresh()
  }
}

for (const [key, service] of Object.entries(services)) {
  let previous = service.status
  service.on("change", () => {
    if (key === "web") {
      if (service.status !== "starting") clearTimeout(readyTimer)
      if (service.status === "running" && previous !== "running") {
        startupError = ""
        if (win && mode() !== "cloud") {
          // The first window is created before the local origin is known, so its pin
          // starts empty. Adopt the origin we are about to load, once.
          const pin = pins.get(win)
          if (pin?.role === "local" && !pin.origin) pinWindow(win, { role: "local", origin: service.url })
          void win.loadURL(isGallery(lastUrl) ? lastUrl : service.url).catch(() => {})
        }
        if (autoCapture) start("capture")
      } else if (["stopped", "crashed"].includes(service.status) && !quitting) showLoading()
    }
    // A pending restart is not worth a notification; giving up is.
    if (service.status === "crashed" && previous !== "crashed" && !quitting && !service.restartTimer) {
      const note = new Notification({ title: `${labels[key]} stopped`, body: service.detail || "Open the log from the menu bar, then retry." })
      note.on("click", () => shell.openPath(path.join(app.getPath("logs"), `${key}.log`)))
      note.show()
    }
    previous = service.status
    refresh()
  })
}

function showLoading() {
  if (!win || win.isDestroyed() || quitting || mode() === "cloud") return
  const s = services.web
  // Nothing is started on a record Snip cannot read: the local library may be stale.
  const msg = mode() === "unreadable" ? `Snip can’t read this library’s cloud record, so it hasn’t opened or captured anything. Repair or remove ${cloudPaths(layout.dataRoot).state}, or update Snip, then reopen it.` : startupError || (s.status === "crashed" ? s.detail || "The web app stopped. Check its log and retry from the menu bar." : s.status === "stopped" && node ? "The web app is stopped. Start it from the menu bar." : "Starting Snip…")
  const logo = require("node:url").pathToFileURL(path.join(ROOT, "web/public/logo.png")).href
  void win.loadFile(path.join(__dirname, "loading.html"), { query: { msg, logo } }).catch(() => {})
}
/** Cloud mode never falls back to the empty local library; it says what happened. */
function showCloudUnreachable(description = "") {
  if (!win || win.isDestroyed() || quitting) return
  const logo = require("node:url").pathToFileURL(path.join(ROOT, "web/public/logo.png")).href
  void win.loadFile(path.join(__dirname, "cloud-unreachable.html"), { query: { url: cloudState?.cloud?.url ?? "", detail: String(description).slice(0, 200), logo } }).catch(() => {})
}
function openExternal(url) {
  const safe = externalUrl(url)
  if (safe) void shell.openExternal(safe)
}
// The pin is read from the map on every event: the first window's origin is adopted after it is created.
function configureLinks(window) {
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const pin = pins.get(window)
      if (windowOrigin.isCloudLibraryUrl(url)) { openCloudLibrary(); return { action: "deny" } }
      if (windowOrigin.allowsNavigation(pin, url)) {
        if (pin.role === "local" && isGallery(url)) { showApp(); void win.loadURL(url).catch(() => {}); return { action: "deny" } }
        const child = new BrowserWindow({ width: 1280, height: 860, autoHideMenuBar: true, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
        pinWindow(child, pin)
        configureLinks(child)
        // Snapshot windows close normally. Minimized viewers release their
        // document after the same idle grace period and reload on restoration.
        let timer, suspendedUrl
        child.on("minimize", () => {
          clearTimeout(timer)
          if (idleMs) timer = setTimeout(() => {
            if (child.isDestroyed() || !child.isMinimized()) return
            suspendedUrl = child.webContents.getURL()
            void child.loadURL("about:blank").catch(() => {})
          }, idleMs)
        })
        child.on("restore", () => {
          clearTimeout(timer)
          if (suspendedUrl) { const restoreUrl = suspendedUrl; suspendedUrl = null; void child.loadURL(restoreUrl).catch(() => {}) }
        })
        child.on("closed", () => clearTimeout(timer))
        void child.loadURL(url).catch(() => {})
      } else openExternal(url)
    } catch {}
    return { action: "deny" }
  })
  window.webContents.on("will-navigate", (event, url) => {
    if (windowOrigin.isCloudLibraryUrl(url)) { event.preventDefault(); openCloudLibrary(); return }
    if (!windowOrigin.allowsNavigation(pins.get(window), url)) { event.preventDefault(); openExternal(url) }
  })
}
function createWindow() {
  const cloud = mode() === "cloud"
  const target = cloud ? cloudState?.cloud?.url ?? null : services.web.url
  const pin = { role: cloud ? "cloud" : "local", origin: windowOrigin.originOf(target) }
  const restore = Buffer.from(JSON.stringify({ values: uiState, position })).toString("base64")
  const webPreferences = { contextIsolation: true, sandbox: true, nodeIntegration: false }
  // The cloud window gets no preload on purpose: the bridge only exists on pages we ship.
  if (!cloud) Object.assign(webPreferences, { preload: path.join(__dirname, "preload.cjs"), additionalArguments: [`--snip-ui-state=${restore}`] })
  win = new BrowserWindow({ width: 1280, height: 860, minWidth: 720, minHeight: 480, title: identity.name, backgroundColor: "#f6f5f2", ...mainWindowChrome(), webPreferences })
  installWindowChrome(win)
  const titled = win
  titled.on("page-title-updated", (event, pageTitle, explicitSet) => { event.preventDefault(); titled.setTitle(windowTitle(explicitSet ? pageTitle : "", identity.name)) })
  pinWindow(win, pin)
  configureLinks(win)
  const current = win
  const isBackground = () => !current.isVisible() || current.isMinimized() || app.isHidden()
  const releaseWhenIdle = () => {
    clearTimeout(idleTimer)
    if (idleMs) idleTimer = setTimeout(async () => {
      if (win !== current || current.isDestroyed() || !isBackground()) return
      // Keep a dialog's unfinished input intact. Check only on idle transition,
      // not with a background polling timer.
      const editing = await current.webContents.executeJavaScript("!!document.querySelector('[role=dialog] input, [role=dialog] textarea')").catch(() => true)
      if (!editing && win === current && !current.isDestroyed() && isBackground()) current.destroy()
    }, idleMs)
  }
  const rememberUrl = (_event, url) => { if (pin.role === "cloud" ? isCloudRoute(url) : isGallery(url)) lastUrl = url }
  win.webContents.on("did-navigate", rememberUrl)
  win.webContents.on("did-navigate-in-page", rememberUrl)
  win.webContents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    // -3 is an aborted load (a redirect or a deliberate navigation), not a failure.
    if (!isMainFrame || code === -3 || pin.role !== "cloud") return
    showCloudUnreachable(description)
  })
  win.on("close", event => {
    if (quitting) return
    event.preventDefault()
    current.hide()
    app.dock?.hide()
    releaseWhenIdle()
  })
  win.on("minimize", releaseWhenIdle)
  win.on("hide", releaseWhenIdle)
  win.on("blur", releaseWhenIdle)
  win.on("focus", () => clearTimeout(idleTimer))
  win.on("show", () => clearTimeout(idleTimer))
  win.on("restore", () => clearTimeout(idleTimer))
  win.on("closed", () => { if (win === current) win = null })
  if (pin.role === "cloud") {
    if (target) void win.loadURL(isCloudRoute(lastUrl) ? lastUrl : target).catch(() => showCloudUnreachable())
    else showCloudUnreachable("No cloud library address is recorded.")
  } else if (services.web.url) void win.loadURL(isGallery(lastUrl) ? lastUrl : services.web.url).catch(() => {})
  else showLoading()
}
function recreateWindow() {
  if (win && !win.isDestroyed()) {
    const old = win
    win = null
    old.destroy()
  }
  createWindow()
}
function showApp() {
  // A quit waiting for a capture opens no main window; the Dock brings its question back to the front instead.
  if (quitting) {
    if (quitWaiting && !finishedQuit) void forceQuit()
    return
  }
  clearTimeout(idleTimer)
  if (!win || win.isDestroyed()) createWindow()
  if (win.isMinimized()) win.restore()
  app.dock?.show()
  win.show()
  win.focus()
}
const dialogs = createDialogs({ dialog, openPrompt: promptWindows({ BrowserWindow, ipcMain, app, title: () => identity.name, background: () => (nativeTheme.shouldUseDarkColors ? "#191918" : "#ffffff") }) })
/** The folder the user picked, or null: a panel cancelled, or ended because Snip is quitting, never names a library. */
async function chooseFolder(title) {
  const choice = await dialogs.openDialog({ title, properties: ["openDirectory"] })
  return quitting || choice.canceled ? null : choice.filePaths[0]
}

// ---------- Cloud library window ----------

const CLOUD_LIBRARY_DIR = [path.join(__dirname, "cloud-library"), path.join(ROOT, "web/dist-cloud-library")].find(dir => fs.existsSync(path.join(dir, "index.html"))) ?? path.join(__dirname, "cloud-library")
const CLOUD_LIBRARY_CSP = cloudLibraryCsp()
function serveCloudLibrary() {
  protocol.handle("snip", async request => {
    const file = resolveCloudLibraryAsset(CLOUD_LIBRARY_DIR, request.url)
    if (!file) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } })
    try {
      const body = await fs.promises.readFile(file)
      return new Response(body, { headers: { "content-type": contentType(file), "cache-control": "no-store", "content-security-policy": CLOUD_LIBRARY_CSP } })
    } catch {
      return new Response("Not found", { status: 404 })
    }
  })
}
function createCloudLibraryWindow() {
  cloudLibraryWin = new BrowserWindow({
    width: 760, height: 760, minWidth: 560, minHeight: 480, title: `${identity.name} Cloud library`, show: false,
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#111110" : "#f6f5f2",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, "preload-cloud-library.cjs") },
  })
  pinWindow(cloudLibraryWin, { role: "cloud-library", origin: CLOUD_LIBRARY_ORIGIN })
  const current = cloudLibraryWin
  // The window has no links of its own; anything else belongs in the browser.
  current.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: "deny" } })
  current.webContents.on("will-navigate", (event, url) => {
    if (!windowOrigin.isCloudLibraryUrl(url)) { event.preventDefault(); openExternal(url) }
  })
  current.once("ready-to-show", () => { if (!current.isDestroyed()) { current.show(); current.focus() } })
  current.on("closed", () => { if (cloudLibraryWin === current) cloudLibraryWin = null })
  void current.loadURL(cloudLibraryUrl()).catch(() => {})
  return current
}
function openCloudLibrary() {
  if (quitting) return
  if (cloudLibraryWin && !cloudLibraryWin.isDestroyed()) {
    if (cloudLibraryWin.isMinimized()) cloudLibraryWin.restore()
    cloudLibraryWin.show()
    cloudLibraryWin.focus()
    return
  }
  createCloudLibraryWindow()
}

// ---------- Cloud mode ----------

function sendToCloudLibrary(channel, payload) {
  if (cloudLibraryWin && !cloudLibraryWin.isDestroyed()) cloudLibraryWin.webContents.send(channel, payload)
}
/** The local library's size, for the confirmation sheet. Never in cloud mode. */
async function localLibraryStatus() {
  const cached = localLibrary.value
  if (cached && Date.now() - localLibrary.at < 5000) return cached
  const origin = services.web.stopping ? null : services.web.url
  if (mode() === "cloud" || !origin) return { reachable: false, empty: null, refs: null }
  let value = { reachable: false, empty: null, refs: null }
  try {
    const response = await fetch(`${origin}/api/cloud-status`, { signal: AbortSignal.timeout(1500), headers: { accept: "application/json" } })
    if (response.ok) {
      const body = await response.json()
      const refs = Number(body?.counts?.refs)
      value = { reachable: true, empty: Number.isFinite(refs) ? refs === 0 : null, refs: Number.isFinite(refs) ? refs : null, pages: body?.counts?.pages ?? null, signedInPages: Number.isFinite(body?.signedInPages) ? body.signedInPages : null, hasOwner: body?.hasOwner === true }
    }
  } catch {}
  if (!value.reachable) {
    try {
      const response = await fetch(`${origin}/api/references?limit=1`, { signal: AbortSignal.timeout(2000), headers: { accept: "application/json" } })
      if (response.ok) {
        const list = await response.json()
        if (Array.isArray(list)) value = { reachable: true, empty: list.length === 0, refs: null }
      }
    } catch {}
  }
  localLibrary = { at: Date.now(), value }
  return value
}
/** The owner and sign-in methods the Worker reports. The Cloud library window uses only the owner; GitHub is deliberately not offered. */
async function cloudSignInMethods() {
  const origin = cloudOrigin()
  if (mode() !== "cloud" || !origin) return null
  try {
    const response = await session.defaultSession.fetch(`${origin}/api/cloud-status`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(3000) })
    if (!response.ok) return null
    const body = await response.json()
    const methods = Array.isArray(body?.methods) ? body.methods.filter(value => value === "passkey" || value === "github") : []
    return { methods, ownerId: typeof body?.ownerId === "string" ? body.ownerId : null }
  } catch {
    return null
  }
}
// What Retry would run, or null when there is nothing to repeat (an error recorded
// before a restart has no failed command left in memory).
const retryRun = () => retryArgs({ mode: mode(), failed: failedRun, answers: Object.fromEntries(cloudInput) })
async function cloudSnapshotState() {
  // While the engine is writing, its own events are the freshest source; between runs
  // re-read so a change made by the CLI shows the next time the Cloud library window opens.
  if (!cloudRun) loadCloud()
  // An expired link is dead: drop it rather than offer a button that cannot work.
  if (ownerLink && Date.now() - ownerLink.at >= LINK_TTL_MS) ownerLink = null
  return {
    cloudStatus: await cloudSignInMethods(),
    mode: mode(),
    state: cloudState,
    // A result means the engine is done even before the child is reaped. Minting a link never drives the
    // progress view.
    busy: !!cloudRun && !cloudRun.resultSeen && cloudRun.purpose !== "owner-link",
    running: cloudRun ? { command: cloudRun.command, step: cloudRun.step } : null,
    // The window offers Retry only when this is true: the error text can outlive the command.
    canRetry: retryRun() !== null,
    // The owner link is for the person at the keyboard; it is never written to disk.
    link: ownerLink ? { url: ownerLink.url, note: LINK_NOTE, expiresAt: new Date(ownerLink.at + LINK_TTL_MS).toISOString() } : null,
    engine: { available: engineAvailable(__dirname) },
    // Enable waits for the runtime (Node, library layout) to be ready; the sheet is
    // still readable, but starting before that only produces a confusing error.
    ready: !!node && !!layout,
    local: await localLibraryStatus(),
    app: { version: app.getVersion(), dataRoot: layout?.dataRoot ?? null, captureEnv: captureEnvFile()?.name ?? null },
  }
}
/** `event: "session"` is consumed here: the token goes to the cookie jar, never the renderer. */
async function acceptCloudSession(event) {
  const cookie = sessionCookie(event, cloudState?.cloud?.url)
  if (!cookie) return
  try {
    await session.defaultSession.cookies.set(cookie)
  } catch {
    sendToCloudLibrary("snip:cloud-log", { level: "warn", message: "Snip couldn’t sign this Mac in automatically. Sign in from the cloud window when it opens." })
  }
}
function applyCloudStep(event) {
  if (event.status !== "started") return
  // The engine cannot stop Electron's children; it names the step and Snip reacts.
  if (event.step === "quiesce") { autoCapture = false; void services.capture.stop() }
  if (event.step === "release" || event.step === "pull-swap") void stopWeb()
}
function onCloudEvent(run, event) {
  if (event.event === "step" && typeof event.step === "string") run.step = event.step.slice(0, 64)
  if (event.event === "result") {
    cloudResult = event
    run.resultSeen = true
  }
  if (run.purpose === "owner-link") {
    // `owner link` gives the window only the URL; its steps, logs and any session handoff stay here, so this
    // Mac is never signed in by a link meant for another browser.
    const url = ownerLinkFrom(event, cloudState?.cloud?.url)
    if (url && !run.link) {
      run.link = url
      ownerLink = { url, at: Date.now() }
      sendToCloudLibrary("snip:cloud-link", { url, note: LINK_NOTE, expiresAt: new Date(ownerLink.at + LINK_TTL_MS).toISOString() })
      // Without `--managed` the engine's last step only waits to watch a sign-in this
      // Mac does not need, so the run has done its job once the link exists.
      if (run.cancel) run.cancel()
      else run.cancelPending = true
    }
    return
  }
  if (event.event === "session") { void acceptCloudSession(event); return }
  if (event.event === "step") applyCloudStep(event)
  if (event.event === "log") sendToCloudLibrary("snip:cloud-log", { level: ["info", "warn", "error"].includes(event.level) ? event.level : "info", message: String(event.message ?? "").slice(0, 2000) })
  sendToCloudLibrary("snip:cloud-progress", event)
}
/**
 * Put the services and the window in the state mode() calls for. Every finished run
 * ends here, whatever its result: a failed one has still stopped things.
 */
async function applyMode({ resumeCapture = true } = {}) {
  if (!layout || quitting) return
  resumeCapture = resumeCapture && !(mode() === "cloud" && cloudUpdatePending)
  // A run's last step may still be stopping the local Worker; start() would return early.
  if (shutdown) await shutdown.catch(() => {})
  const plan = modePlan({ mode: mode(), applied, webRunning: !!services.web.proc })
  applied = plan.kind
  // stop() lets an in-flight capture finish.
  if (plan.stopCapture) await services.capture.stop()
  if (plan.stopWeb) await stopWeb()
  if (quitting) return
  autoCapture = resumeCapture
  localLibrary = { at: 0, value: null }
  if (plan.recreateWindow) recreateWindow()
  for (const key of plan.start) if (key !== "capture" || resumeCapture) start(key)
  if (runsModels(mode())) start("models")
  else await stopModels()
}
/** The model service holds no user data in flight: give it a moment, then end it. */
async function stopModels() {
  const timer = setTimeout(() => services.models.forceStop(), 5000)
  timer.unref?.()
  try { await services.models.stop() } finally { clearTimeout(timer) }
}
// runEngine always delivers a result before the exit, so `result` is the whole verdict.
async function finishCloudRun(run, { code }) {
  const result = cloudResult
  cloudResult = null
  if (cloudRun === run) cloudRun = null
  loadCloud()
  if (quitting) return
  if (run.purpose === "owner-link") {
    // Nothing about the library changed, so there is no mode to enter and no log line to add.
    if (!run.link) {
      const message = result.code === "SECRET_MISSING"
        ? "This Mac holds no owner secret for its cloud library. Turn cloud off and on again to replace it."
        : result.code === "CANCELLED"
          ? "The sign-in link wasn’t created."
          : "Snip couldn’t create a sign-in link. Try again."
      // The codes are the only thing worth recording: the URL itself is never logged.
      const detail = typeof result.data?.code === "string" ? ` (${result.data.code})` : ""
      makeLog("cloud").end(`${new Date().toISOString()} owner link exited ${code ?? "?"} ${result.code}${detail}\n`)
      sendToCloudLibrary("snip:cloud-log", { level: "error", message })
    }
    refresh()
    return
  }
  // Answers belong to the run they were given for; this is the one place they are dropped.
  cloudInput.clear()
  failedRun = result.ok ? null : run.args
  if (result.ok) {
    if (run.command === "deploy" || mode() === "local") cloudUpdatePending = false
    await applyMode()
    if (run.command === "deploy" && mode() === "cloud" && win && !win.isDestroyed()) {
      void win.loadURL(isCloudRoute(lastUrl) ? lastUrl : cloudOrigin()).catch(() => {})
    }
    sendToCloudLibrary("snip:cloud-log", { level: "info", message: run.command === "deploy" ? "Your cloud library is updated. Captures can run again." : mode() === "cloud" ? "Snip is now using your cloud library." : "Snip is back on this Mac." })
  } else if (result.code === "CANCELLED") {
    sendToCloudLibrary("snip:cloud-log", { level: "info", message: "Stopped." })
  } else {
    // A run that died without its own result still needs a sentence a person can act on.
    const fallback = code === 2 ? "Snip needs one more choice before it can continue." : code === 3 ? "Another Snip setup is already running." : code === 4 ? "This build can’t run that part of cloud Snip." : "Setup stopped before it finished. Retry the step that failed."
    const byCode = { NEEDS_INPUT: fallback, UNSUPPORTED: "This build can’t run that part of cloud Snip.", LOCKED: "Another Snip setup is already running." }
    const message = cloudState?.error?.message ?? byCode[result.code] ?? fallback
    sendToCloudLibrary("snip:cloud-log", { level: "error", message })
    // Main's log is the one place a failed run is recorded; the renderer only shows copy.
    makeLog("cloud").end(`${new Date().toISOString()} ${run.command} exited ${code ?? "?"} ${result.code}\n`)
  }
  // A run that stopped short has still stopped captures or the local Worker.
  if (!result.ok) {
    // A partial deployment may not match this app. Keep capture paused until an update succeeds.
    await applyMode({ resumeCapture: run.command !== "deploy" })
    if (run.command === "deploy") sendToCloudLibrary("snip:cloud-log", { level: "warn", message: "Captures remain paused. Retry Update cloud library before starting them again." })
  }
  refresh()
}
async function startCloudRun(command, flags = {}, subcommand, purpose) {
  if (cloudRun) return { error: "busy" }
  if (!layout || !node) return { error: "Snip is still starting." }
  if (!engineAvailable(__dirname)) return { error: "Cloud setup isn’t included in this build.", code: "UNSUPPORTED" }
  if (command === "setup") {
    try { keepLocalCaptureEnv({ dataRoot: layout.dataRoot }) } catch {}
  }
  const run = { command: subcommand ? `${command} ${subcommand}` : command, args: [command, flags, subcommand], step: null, cancel: null, resultSeen: false, purpose, link: null }
  cloudRun = run
  cloudResult = null
  // "Create a new link" must never hand back the one it replaces.
  if (purpose === "owner-link") ownerLink = null
  const opening = {
    deploy: "Finishing the current capture before updating your cloud library.",
    pull: "Reading your cloud library.",
    detach: "Turning off cloud on this Mac.",
    "delete-resources": "Deleting the cloud copy.",
    "snapshot restore": "Restoring the snapshot on this Mac.",
    "snapshot delete": "Deleting the snapshot.",
    "owner link": "Creating a sign-in link.",
  }[run.command] ?? "Setting up your cloud library."
  // The owner-link run reports through its own channel, so it does not touch the log.
  if (purpose !== "owner-link") sendToCloudLibrary("snip:cloud-log", { level: "info", message: opening })
  let prepared
  try {
    if (command === "deploy") {
      // Reserve the run before waiting, so another action cannot race the deployment.
      // Cancellation while draining is honoured before any cloud changes are made.
      cloudUpdatePending = true
      autoCapture = false
      run.exited = new Promise(resolve => { prepared = resolve })
      run.cancel = () => { run.cancelPending = true; return true }
      onCloudEvent(run, { v: 1, event: "step", step: "deploy-quiesce", status: "started", message: "Finish the current capture" })
      refresh()
      await services.capture.stop()
      if (run.cancelPending || quitting) {
        onCloudEvent(run, { v: 1, event: "result", ok: false, code: "CANCELLED", mode: mode() })
        await finishCloudRun(run, { code: 1 })
        prepared()
        return { started: true }
      }
      onCloudEvent(run, { v: 1, event: "step", step: "deploy-quiesce", status: "ok" })
    }
    const handle = runEngine({
      executable: node.executable, appDir: __dirname, root: ROOT, dataRoot: layout.dataRoot, command, subcommand, flags, baseEnv: node.env,
      onEvent: event => { if (cloudRun === run) onCloudEvent(run, event) },
      onExit: info => { if (cloudRun === run) void finishCloudRun(run, info) },
    })
    run.cancel = () => handle.cancel()
    run.child = handle.child
    run.exited = handle.exited
    prepared?.()
    // An event can land before the handle exists; honour a cancel that came first.
    if (run.cancelPending) run.cancel()
  } catch (error) {
    try {
      if (command === "deploy") {
        // A failure before the child starts still needs a visible Retry in the Cloud library window.
        onCloudEvent(run, { v: 1, event: "result", ok: false, code: "FAILED", mode: mode(), message: error.message, retryable: true })
        await finishCloudRun(run, { code: 1 })
      } else {
        cloudRun = null
      }
    } finally {
      prepared?.()
    }
    return { error: error.message }
  }
  refresh()
  return { started: true }
}
function registerCloudIpc() {
  const guard = handler => async (event, payload = {}) => {
    if (!trustedCloudLibrarySender(event)) return { error: "untrusted" }
    try {
      return await handler(payload && typeof payload === "object" ? payload : {})
    } catch (error) {
      return { error: error?.message ?? "Snip couldn’t complete that." }
    }
  }
  ipcMain.handle("snip:cloud-state", guard(() => cloudSnapshotState()))
  ipcMain.handle("snip:cloud-enable", guard(payload => {
    if (mode() === "cloud") return { error: "This Mac is already using a cloud library." }
    return startCloudRun("setup", setupFlags({ ...Object.fromEntries(cloudInput), ...payload }))
  }))
  ipcMain.handle("snip:cloud-update", guard(() => {
    if (mode() !== "cloud") return { error: "No cloud library is connected." }
    return startCloudRun("deploy")
  }))
  ipcMain.handle("snip:cloud-disable", guard(payload => {
    if (payload.action === "pull") return startCloudRun("pull")
    if (payload.action === "detach") return startCloudRun("detach")
    return { error: "Unknown action." }
  }))
  ipcMain.handle("snip:cloud-retry-step", guard(() => {
    // The window only offers Retry when canRetry is true; this refusal is the backstop.
    const args = retryRun()
    return args ? startCloudRun(...args) : { error: "Nothing to retry." }
  }))
  ipcMain.handle("snip:cloud-cancel", guard(() => ({ cancelled: !!cloudRun?.cancel?.() })))
  // Undo is not Cancel: it abandons an interrupted `enabling` and is only offered there.
  ipcMain.handle("snip:cloud-abort", guard(() => {
    if (mode() !== "enabling") return { error: "There is no unfinished setup to undo." }
    return startCloudRun("abort")
  }))
  ipcMain.handle("snip:cloud-answer", guard(payload => {
    if (typeof payload.key !== "string" || !payload.key) return { accepted: false }
    cloudInput.set(payload.key.slice(0, 64), typeof payload.value === "string" ? payload.value.slice(0, 500) : "")
    return { accepted: true }
  }))
  ipcMain.handle("snip:cloud-open-url", guard(payload => {
    const url = externalUrl(payload.url)
    if (!url) return { opened: false }
    void shell.openExternal(url)
    return { opened: true }
  }))
  ipcMain.handle("snip:cloud-sign-out-all", guard(async () => {
    const origin = cloudOrigin()
    if (!origin) return { error: "No cloud library is connected." }
    try {
      // Chromium's cookie jar holds rs_session; Node's own fetch would arrive signed out.
      const response = await session.defaultSession.fetch(`${origin}/api/sign-out-all`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) return { error: response.status === 401 ? "This Mac is already signed out. Sign in again from the cloud window." : "Cloudflare couldn’t complete that request." }
      return { ok: true, epoch: body?.epoch ?? null }
    } catch {
      return { error: "This Mac can’t reach the cloud library right now." }
    }
  }))
  ipcMain.handle("snip:cloud-delete-resources", guard(payload => {
    // The engine refuses this too; saying so here keeps a refusal out of the library's record.
    if (mode() === "cloud") return { error: "This Mac is using its cloud library. Turn off cloud first, then delete the cloud copy." }
    const confirm = typeof payload.confirm === "string" ? payload.confirm.trim().toLowerCase().slice(0, 253) : ""
    let host = null
    try { host = new URL(cloudState?.cloud?.url).host.toLowerCase() } catch {}
    if (!confirm) return { error: "Type your cloud library’s address to confirm." }
    if (!host) return { error: "No cloud library is recorded." }
    if (confirm !== host) return { error: `That doesn’t match ${host}.` }
    return startCloudRun("delete-resources", { confirm })
  }))
  ipcMain.handle("snip:cloud-snapshot", guard(payload => {
    // `delete-export` is a separate action because setup's dump is not a backup: it can
    // never be swapped in, so it is delete-only (contracts §1.11).
    const reply = snapshotFlags(payload.action, payload.confirm)
    if (!reply.ok) return { error: reply.error, code: reply.code }
    return startCloudRun("snapshot", reply.flags, payload.action)
  }))
  // A second way in for a browser with no passkey yet (contracts §4.2, §4.2.1). Always `--no-handoff`: the
  // link is for another device, so a loopback redirect would point at that device's own localhost.
  ipcMain.handle("snip:cloud-owner-link", guard(() => {
    if (mode() !== "cloud") return { error: "Turn on cloud before creating a sign-in link." }
    return startCloudRun("owner", { "no-handoff": true }, "link", "owner-link")
  }))
}
registerCloudIpc()

// ---------- Search models ----------

const modelsCalls = modelsBridge({ service: services.models, endpoint: () => models, available: () => runsModels(mode()) && !!models, web: () => (services.web.stopping ? null : services.web.url), config: () => configProblem(config) })
// The main window reads the models' state for its download notice and the search line in its account menu; nothing acts on them.
function registerModelsIpc() {
  ipcMain.handle("snip:models-state", event => (trustedSender(event) ? modelsCalls.state() : { error: "untrusted" }))
}
registerModelsIpc()
function sendModelsProgress(state) {
  // The same window trustedSender accepts: the local main window, on the gallery.
  const pin = win && !win.isDestroyed() ? pins.get(win) : null
  if (pin?.role === "local" && pin.origin === services.web.url && isGallery(win.webContents.getURL())) win.webContents.send("snip:models-progress", state)
}
services.models.on("message", message => {
  if (message?.type === "snip:models-status" && message.models && typeof message.models === "object") sendModelsProgress({ available: true, running: true, models: message.models, ...(configProblem(config) ? { config: configProblem(config) } : {}) })
})
services.models.on("change", () => void modelsCalls.state().then(sendModelsProgress))

// ---------- Accounts (saved Google sign-in) ----------

// Per app, beside its other settings, never in the library: a library can sit in a synced folder, and the cloud move copies it.
const ACCOUNTS_DIR = accountsDir(app.getPath("userData"))
function spawnSignIn(provider, mode) {
  if (!node) throw new Error("Snip is still starting. Try again in a moment.")
  const cwd = path.join(ROOT, "capture")
  const child = require("node:child_process").spawn(node.executable, ["--import", fromRepo.resolve("tsx"), path.join(cwd, "src/sign-in-main.ts"), provider, ACCOUNTS_DIR, ...(mode ? [mode] : [])], { cwd, env: node.env, stdio: ["ignore", "ignore", "pipe", "ipc"] })
  // Snip's own messages only (Chrome didn't start...): the child never prints a cookie or a page.
  const log = makeLog("sign-in")
  child.stderr.on("data", chunk => log.write(chunk))
  child.on("close", () => void log.end())
  return child
}
function sendAccountsProgress(progress) {
  const pin = win && !win.isDestroyed() ? pins.get(win) : null
  if (pin?.role === "local" && pin.origin === services.web.url && isGallery(win.webContents.getURL())) win.webContents.send("snip:accounts-progress", progress)
  // The sign-in window has closed: Snip comes back to the front where the user started.
  if (["saved", "no-chrome"].includes(progress.status) && win && !win.isDestroyed()) { win.show(); win.focus() }
}
const accounts = accountsBridge({ dir: ACCOUNTS_DIR, spawn: spawnSignIn, notify: sendAccountsProgress })
function registerAccountsIpc() {
  const guard = handler => async (event, payload = {}) => {
    if (!trustedSender(event)) return { error: "untrusted" }
    try {
      return await handler(payload && typeof payload === "object" ? payload : {})
    } catch (error) {
      return { error: error?.message ?? "Snip couldn’t complete that." }
    }
  }
  // The local gallery lists, adds and removes it: its account menu's Google account pop-up, its Add page and "Sign in again".
  // Local mode only: the capture agent gets the accounts folder only then (serviceEnv), so the windows offer nothing in cloud mode.
  const local = handler => payload => (mode() === "cloud" ? { error: "local-only" } : handler(payload))
  ipcMain.handle("snip:accounts-list", guard(local(() => accounts.list())))
  ipcMain.handle("snip:accounts-add", guard(local(({ provider }) => accounts.add(provider))))
  ipcMain.handle("snip:accounts-cancel", guard(() => accounts.cancel()))
  ipcMain.handle("snip:accounts-remove", guard(({ provider }) => accounts.remove(provider)))
}
registerAccountsIpc()
// The quiet refresh: while the app runs, in local mode only (the only mode whose captures use the account), a saved copy
// 6 hours old is replayed on a signed-in Google page by the capture browser and saved back if it is still signed in.
const ACCOUNT_REFRESH_MS = 6 * 60 * 60 * 1000
function refreshAccounts() {
  if (!node || mode() === "cloud") return
  void accounts.refreshIfDue("google", ACCOUNT_REFRESH_MS)
}

async function stopWeb() {
  if (shutdown || quitting) return
  autoCapture = false
  shutdown = stopServices(services.capture, services.web)
  refresh()
  try { await shutdown } finally { shutdown = null; refresh() }
}
/**
 * The Force quit question. While a quit waits for a capture it is that wait's own window, and says what the quit does: the
 * agent stops the page in flight and hands the capture back, then the app exits; the next launch resumes it from its
 * checkpoint. Quitting now kills the agent instead, and the Worker requeues the capture once its claim goes stale (90 s), so it
 * resumes all the same. Both count toward the Worker's limit of reclaims without a saved page, past which it fails for Retry;
 * a capture the person paused or stopped stays as they left it.
 */
async function forceQuit() {
  const asked = quitWaiting
    ? {
        message: quitWaiting.site ? `Stopping the capture of ${quitWaiting.site}` : "Stopping a capture",
        detail: [
          `${identity.name} quits by itself once the page in progress is stopped. The capture carries on the next time ${identity.name} opens, unless you had paused or stopped it.`,
          `Quit now stops it at once; the capture carries on within a couple of minutes of quitting, once ${identity.name} is open.`,
          "A capture interrupted four times in a row without saving a page stops there and needs Retry.",
        ].join("\n\n"),
        buttons: ["Wait", "Quit now"],
      }
    : { message: "Interrupt the current capture?", detail: `An unfinished capture may need to be retried when ${identity.name} starts again.`, buttons: ["Keep finishing", "Force quit"] }
  const { response } = await dialogs.messageBox({ type: "warning", defaultId: 0, cancelId: 0, ...asked })
  if (response !== 1) return
  quitting = true
  try { cloudRun?.child?.kill("SIGKILL") } catch {}
  services.capture.forceStop()
  services.web.forceStop()
  services.models.forceStop()
  finishedQuit = true
  app.exit(0)
}

async function sourceUpdateDialog(check = false) {
  if (!sourceUpdates || quitting) return
  if (check) await sourceUpdates.check()
  if (quitting) return
  const { phase, behind, commits } = sourceUpdates
  if (phase === "available") {
    const list = commits.map(line => `• ${line}`).join("\n")
    const more = behind > commits.length ? `\n…and ${behind - commits.length} more` : ""
    const { response } = await dialogs.messageBox({ type: "info", buttons: ["Update now", "Later"], defaultId: 0, cancelId: 1,
      message: sourceUpdates.target === "main" ? `${behind} new Snip ${behind === 1 ? "change" : "changes"} on GitHub` : `Snip ${sourceUpdates.target} is available`,
      detail: `${list}${more}\n\nTerminal will open and run the update. Snip finishes any active capture, quits, updates, and reopens. Your library and settings stay in place.` })
    if (response === 0) await sourceUpdates.launch({ directory: path.join(app.getPath("userData"), "updates"), node: node?.executable, open: file => shell.openPath(file) })
  } else if (phase !== "checking") {
    await dialogs.messageBox({ type: phase === "current" ? "info" : "warning",
      message: phase === "current" ? "Snip is up to date" : "Couldn’t check for updates",
      detail: phase === "current" ? sourceUpdates.summary : sourceUpdates.error || "Try again later, or run npm run update in Terminal." })
  }
}
async function updateDialog(check = false) {
  if (sourceUpdates) return sourceUpdateDialog(check)
  if (!updates || quitting) return
  if (check) await updates.check()
  if (quitting) return
  const phase = updates.phase
  if (phase === "available") {
    const { response } = await dialogs.messageBox({ type: "info", buttons: ["Download Snip Dev", "Later"], defaultId: 0, cancelId: 1,
      message: `Snip Dev ${updates.release.version} is available`,
      detail: "This nightly uses manual installation. Download and unzip it, quit Snip Dev, then replace Snip Dev.app in Applications. Your library stays in place. macOS may require you to allow the app in Privacy & Security because it is not signed with an Apple Developer ID." })
    if (response === 0) await shell.openExternal(updates.release.url)
  } else if (phase !== "checking") {
    await dialogs.messageBox({ type: phase === "error" ? "warning" : "info", message: phase === "error" ? "Couldn’t check for updates" : `${identity.name} is up to date`,
      detail: updates.error || `You’re running ${identity.name} ${app.getVersion()}.` })
  }
}
function updateItems() {
  if (sourceUpdates) {
    const { phase, behind, target } = sourceUpdates
    const label = phase === "available" ? (target === "main" ? `Update Snip (${behind} new)…` : `Update Snip to ${target}…`) : phase === "checking" ? "Checking for updates…" : "Check for updates…"
    return [{ id: "snip-update", label, enabled: !quitting && phase !== "checking", click: () => void sourceUpdateDialog(phase !== "available") }]
  }
  if (!updates) return []
  const phase = updates.phase
  const label = phase === "available" ? `Download ${identity.name} ${updates.release.version}…` : phase === "checking" ? "Checking for updates…" : "Check for updates…"
  return [{ id: "snip-update", label, enabled: !quitting && phase !== "checking", click: () => void updateDialog(phase !== "available") }]
}
/**
 * How long quit lets the capture agent wind down: past its own hang watchdog (STALL_MS in capture/src/runtime.ts, 180 s of
 * silence) and the job failure it then reports, so a stop only forces an agent that has stopped answering altogether.
 */
const CAPTURE_DRAIN_MS = 210_000
/** Everything quit does, in order; each stage is bounded and logged to quit.log, and a failed one does not stop the rest. */
async function drainForQuit() {
  const quitLog = createLog(path.join(app.getPath("logs"), "quit.log"), { onError: () => {} })
  const log = line => {
    console.log(line)
    quitLog.write(`${new Date().toISOString()} ${line}\n`)
  }
  await runQuit([
    { name: "stop timers", ms: 1000, run: () => { clearTimeout(idleTimer); clearTimeout(readyTimer); refresh() } },
    // The engine is this app's child too: cancel it, and wait out its bounded kill.
    { name: "cloud engine", ms: CANCELLATION_GRACE_MS + 5000, run: async () => { if (cloudRun?.cancel?.()) await cloudRun.exited }, force: () => cloudRun?.child?.kill("SIGKILL") },
    { name: "capture and web", ms: CAPTURE_DRAIN_MS, run: () => shutdown || stopServices(services.capture, services.web), force: () => Promise.all([services.capture.forceStop(), services.web.forceStop()]) },
    { name: "search models", ms: 10_000, run: stopModels, force: () => services.models.forceStop() },
    { name: "service logs", ms: 5000, run: () => Promise.all([...logs].map(entry => entry.end())) },
    { name: "window state", ms: 5000, run: async () => {
      const saved = JSON.stringify({ values: uiState, position, lastUrl })
      if (Buffer.byteLength(saved) > 64000) return
      await fs.promises.mkdir(path.dirname(windowStateFile), { recursive: true, mode: 0o700 })
      await fs.promises.writeFile(`${windowStateFile}.tmp`, saved, { mode: 0o600 })
      await fs.promises.rename(`${windowStateFile}.tmp`, windowStateFile)
    } },
  ], log)
  await bounded(() => quitLog.end(), 5000).catch(() => {})
}
// Local builds run the git checkout in place, so they update from main instead of releases.
function configureSourceUpdates() {
  sourceUpdates = new SourceUpdates({ root: ROOT })
  let notified
  sourceUpdates.on("change", () => {
    refresh()
    if (!quitting && sourceUpdates.phase === "available" && sourceUpdates.head && notified !== sourceUpdates.head) {
      notified = sourceUpdates.head
      const note = new Notification({ title: "A Snip update is available", body: sourceUpdates.target === "main" ? `${sourceUpdates.behind} new ${sourceUpdates.behind === 1 ? "change" : "changes"} on GitHub. Click to update.` : `Snip ${sourceUpdates.target} is ready to install. Click to update.` })
      note.on("click", () => void sourceUpdateDialog())
      note.show()
    }
  })
  powerMonitor.on("resume", () => sourceUpdates.resume())
  sourceUpdates.start()
}
function configureUpdates() {
  if (releaseConfig?.manualOnly === true) return // Versioned betas do not participate in the 0.0.N nightly sequence.
  if (!releaseBuild && !nightly && !development && fs.existsSync(path.join(ROOT, ".git"))) return configureSourceUpdates()
  // Stable Snip updates from source (npm run update); only Snip Dev nightlies look for newer downloads.
  if (!nightly) return
  updates = new Updates({ version: releaseBuild ? app.getVersion() : "0.0.0", directory: path.join(app.getPath("userData"), "updates") })
  let notifiedVersion
  updates.on("change", () => {
    refresh()
    if (!quitting && updates.phase === "available" && notifiedVersion !== updates.release.version) {
      notifiedVersion = updates.release.version
      const note = new Notification({ title: "A Snip update is available", body: `${identity.name} ${updates.release.version} is ready to download from the menu bar.` })
      note.on("click", () => void updateDialog())
      note.show()
    }
  })
  powerMonitor.on("resume", () => updates.resume())
  void updates.start()
}
const STATUS = { stopped: "Stopped", starting: "Starting…", running: "Running", connecting: "Connecting…", idle: "Ready", busy: "Capturing", disconnected: "Disconnected — retrying", stopping: "Finishing…", crashed: "Stopped (error)" }
function serviceItems(key) {
  const s = services[key]
  const items = [{ label: `${labels[key]}: ${STATUS[s.status]}`, enabled: false }]
  if (s.detail && s.status === "disconnected") items.push({ label: s.detail.slice(0, 100), enabled: false })
  // A cloud run stops the local Worker and the capture agent itself and counts on them staying stopped.
  const free = !shutdown && !quitting && !cloudRun && !(key === "capture" && mode() === "cloud" && cloudUpdatePending)
  if (s.proc && !s.stopping) items.push({ label: `Stop ${labels[key].toLowerCase()}`, enabled: free, click: () => key === "web" ? void stopWeb() : (autoCapture = false, void s.stop()) })
  else if (!s.proc) items.push({ label: `Start ${labels[key].toLowerCase()}`, enabled: !!node && free && (key === "web" || services.web.status === "running" || mode() === "cloud"), click: () => { autoCapture = true; start(key) } })
  if (key === "capture" && s.proc && !s.stopping) items.push({ label: "Check queue now", enabled: !quitting, click: () => s.send({ type: "snip:retry" }) })
  return items
}
/** History in the focused gallery window. The Cloud library window has no history to walk. */
function goHistory(direction) {
  const focused = BrowserWindow.getFocusedWindow()
  if (!focused || focused === cloudLibraryWin || focused.isDestroyed()) return
  const history = focused.webContents.navigationHistory
  const step = direction === "back" ? -1 : 1
  const target = history.getEntryAtIndex(history.getActiveIndex() + step)
  // Stay inside the library: the loading and connection pages before it are not places to go back to.
  const origin = (url) => { try { return new URL(url).origin } catch { return null } }
  if (!target || origin(target.url) !== origin(focused.webContents.getURL())) return
  step < 0 ? history.goBack() : history.goForward()
}

/** Shown while a quit or stop is finishing a capture; always present by id, so a harness can open its confirmation. */
function forceQuitItem(id) {
  return { id, label: "Force quit Snip…", visible: !!(quitting || shutdown || services.capture.stopping), click: () => void forceQuit() }
}
function refresh() {
  if (!tray) return
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: identity.name, submenu: [{ role: "about" }, { id: "snip-cloud-library", label: "Cloud library…", enabled: !quitting, click: openCloudLibrary }, ...updateItems(), { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, forceQuitItem("snip-force-quit"), { label: `Quit ${identity.name}`, enabled: !quitting || !!quitWaiting, accelerator: "Cmd+Q", click: () => app.quit() }] },
    { role: "editMenu" },
    // Back and Forward through the gallery's places (a site scope, a filter, an open item). Trackpad swipes stay off: the canvas pans with them.
    { label: "Go", submenu: [
      { label: "Back", accelerator: "Cmd+[", click: () => goHistory("back") },
      { label: "Forward", accelerator: "Cmd+]", click: () => goHistory("forward") },
    ] },
    { role: "windowMenu" },
  ]))
  tray.setToolTip(quitting ? `${identity.name}: finishing capture before quitting` : `${identity.name}: ${STATUS[services.capture.status]}`)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${identity.name}`, enabled: !quitting, click: showApp },
    ...(mode() === "cloud" && cloudOrigin() ? [{ label: windowOrigin.parse(cloudState.cloud.url)?.host ?? "Cloud library", enabled: false }] : []),
    { id: "snip-cloud-library-tray", label: "Cloud library…", enabled: !quitting, click: openCloudLibrary }, { type: "separator" },
    ...(!node ? [{ label: resolvingNode ? "Finding Node.js…" : "Retry setup", enabled: !resolvingNode && !quitting, click: () => void setup() }] : []),
    ...modeServices(mode()).flatMap(key => [...serviceItems(key), { type: "separator" }]),
    ...updateItems(), { type: "separator" },
    { label: "Show logs", click: () => shell.openPath(app.getPath("logs")) },
    forceQuitItem("snip-force-quit-tray"),
    { label: quitting ? "Finishing capture before quitting…" : `Quit ${identity.name}`, enabled: !quitting, accelerator: "Cmd+Q", click: () => app.quit() },
  ]))
}
app.on("second-instance", showApp)
app.on("activate", () => { if (app.isReady()) showApp() })
app.on("window-all-closed", () => {})
app.on("will-quit", () => { updates?.dispose(); sourceUpdates?.dispose() })
/**
 * A quit that waits for a capture says so at once, in a window of Snip's own (no notification permission needed): the main
 * windows go and the Force quit question names the site and says Snip quits by itself. It closes when the quit ends.
 */
function quitQuestion() {
  const capture = services.capture
  // Capturing, or a stop (from the menu, a mode change or a deploy) still finishing a capture: the quit waits for either.
  if (capture.status !== "busy" && !(capture.status === "stopping" && capture.site)) return
  quitWaiting = { site: capture.site || null }
  try {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.hide()
  } catch (error) { console.error("quit question:", error) }
  void forceQuit()
}
function beforeQuit(event) {
  accounts.stopAll()
  // Quit again while waiting for a capture: its question stays and comes forward. Otherwise an open message box answers as
  // cancelled, so it never holds the quit, and the quit's own question closes as it ends.
  if (quitting && quitWaiting && !finishedQuit) void forceQuit()
  else dialogs.closeAll()
  if (finishedQuit) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  quitQuestion()
  void (async () => {
    // Whatever happened while draining, the quit ends: otherwise `quitting` stays set and every later quit is refused above.
    try { await drainForQuit() } catch (error) { console.error("quit:", error) } finally {
      finishedQuit = true
      app.quit()
    }
  })()
}
app.on("before-quit", beforeQuit)
async function setup() {
  if (resolvingNode || quitting) return
  resolvingNode = true
  startupError = ""
  refresh()
  try {
    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error("SNIP_DESKTOP_PORT must be between 1 and 65535.")
    if (!fs.existsSync(path.join(ROOT, "node_modules"))) throw new Error(`Install Snip's dependencies with npm ci in ${ROOT}`)
    const options = { root: ROOT, resourcesPath: process.resourcesPath, userData: app.getPath("userData"), release: releaseBuild, isolated: nightly, port: PORT }
    if (releaseBuild && !nightly && !fs.existsSync(path.join(options.userData, "library-location.json"))) {
      // Closing the prompt (or Esc) leaves setup cancelled with Retry setup in the menu; only the Quit button quits.
      const { response } = await dialogs.messageBox({ type: "question", buttons: ["Use an existing library", "Start a new library", "Quit"], defaultId: 0, cancelId: -1,
        message: "Set up your Snip library", detail: "If you’ve used a local build before, select its Snip project folder to keep your saved references and settings." })
      if (response === 2) { app.quit(); return }
      if (response !== 0 && response !== 1) { startupError = "Library setup was cancelled. Choose Retry setup from the menu bar."; showLoading(); return }
      if (response === 0) {
        const folder = await chooseFolder("Choose your existing Snip project folder")
        if (!folder) { startupError = "Library setup was cancelled. Choose Retry setup from the menu bar."; showLoading(); return }
        selectExistingLibrary(options, folder)
      }
    }
    try { layout = prepareRuntimeLayout(options) }
    catch (error) {
      if (nightly || !releaseBuild || error.code !== "SNIP_LIBRARY_LOCATION") throw error
      const { response } = await dialogs.messageBox({ type: "warning", buttons: ["Locate existing library", "Cancel"], defaultId: 0, cancelId: 1,
        message: "Snip couldn’t open its saved library", detail: `${error.message}\nChoose its current project folder. The old location will be preserved until a valid replacement is selected.` })
      if (response !== 0) throw error
      const folder = await chooseFolder("Locate your Snip library")
      if (!folder) throw error
      selectExistingLibrary(options, folder, { replace: true })
      layout = prepareRuntimeLayout(options)
    }
    if (releaseBuild || nightly) {
      // Catch a development server still owning this library's port before migration.
      await new Promise((resolve, reject) => {
        const probe = require("node:net").createServer()
        probe.once("error", () => reject(new Error(`Port ${PORT} is in use. Stop the other Snip server and capture agent, then retry setup.`)))
        probe.listen(PORT, "localhost", () => probe.close(resolve))
      })
      const acknowledged = path.join(options.userData, "external-library-confirmed")
      const canonicalLibrary = fs.realpathSync(layout.dataRoot)
      let confirmedLibrary
      try { confirmedLibrary = fs.readFileSync(acknowledged, "utf8").trim() } catch {}
      if (layout.dataRoot !== path.join(options.userData, "library") && confirmedLibrary !== canonicalLibrary) {
        const { response } = await dialogs.messageBox({ type: "warning", buttons: ["Use this library", "Cancel"], defaultId: 1, cancelId: 1,
          message: "Finish other Snip sessions first", detail: "Stop any separate Snip development server or capture agent before continuing. This app will upgrade and use your existing library; don’t run another local Snip server against it at the same time." })
        if (response !== 0) { startupError = "Library setup was cancelled. Stop other Snip sessions and choose Retry setup."; showLoading(); return }
        fs.writeFileSync(acknowledged, `${canonicalLibrary}\n`, { mode: 0o600 })
      }
    }
    const resolved = releaseBuild ? { executable: layout.nativeNode, env: { ...process.env } } : await resolveNode({ cacheFile: path.join(app.getPath("userData"), "node-path.json") })
    if (!releaseBuild && !nightly) prepareRuntimeLayout({ ...options, recordSource: true })
    node = resolved
    node.env = { ...node.env, PATH: [path.dirname(node.executable), node.env.PATH].filter(Boolean).join(path.delimiter), FORCE_COLOR: "0", NO_COLOR: "1", BROWSER: "none", WRANGLER_SEND_METRICS: "false", WRANGLER_WRITE_LOGS: "false" }
    // Release builds ship their browser inside the signed bundle; never download into it.
    if (releaseBuild) Object.assign(node.env, { PLAYWRIGHT_BROWSERS_PATH: layout.browsersPath, SNIP_BROWSER_AUTO_INSTALL: "0" })
    // The mode is read before anything loads a URL: a restart in cloud mode must not
    // open the local library, and a restart in local mode must not wait on cloud.
    loadCloud()
    const endpoint = await endpointFor(models, layout.dataRoot)
    // Before the model service rewrites state.json: an earlier "More accurate theme search" switch becomes config.json.
    const carried = carryModelChoices({ userData: app.getPath("userData"), modelsDir: endpoint.dir })
    config = carried === "failed" ? { ...readConfig(app.getPath("userData")), accurateThemeSearch: true } : readConfig(app.getPath("userData"))
    if (config.error && config.error !== loggedConfigError) reportMainError("config.json", `${path.join(app.getPath("userData"), "config.json")} was not used: ${config.error}. More accurate theme search keeps its last state.`)
    loggedConfigError = config.error
    // A service started for another library holds that library's endpoint; stop it before the new one starts.
    if (endpoint !== models && services.models.proc) await stopModels()
    models = endpoint
    await applyMode()
  } catch (error) { startupError = error.message; showLoading() }
  finally { resolvingNode = false; refresh() }
}
app.whenReady().then(async () => {
  app.setName(identity.name)
  if (process.platform !== "darwin" || process.arch !== "arm64" || Number(os.release().split(".")[0]) < 23) {
    await bounded(() => dialogs.messageBox({ type: "error", message: "Snip can’t run on this Mac", detail: "Snip requires Apple Silicon and macOS 14 or later. Intel and Rosetta are not supported." }), 60_000)
    app.exit(1)
    return
  }
  // Only the instance holding the single-instance lock gets here, before any window can start a sign-in.
  sweepProfiles(ACCOUNTS_DIR)
  // The saved sign-in stays out of Time Machine backups.
  try {
    fs.mkdirSync(ACCOUNTS_DIR, { recursive: true, mode: 0o700 })
    require("node:child_process").execFile("/usr/bin/tmutil", ["addexclusion", ACCOUNTS_DIR], () => {})
  } catch {}
  setTimeout(refreshAccounts, 60_000)
  setInterval(refreshAccounts, 30 * 60_000)
  serveCloudLibrary()
  if (nightly && !releaseBuild) app.dock.setIcon(path.join(ROOT, "desktop/assets/Snip-dev.png"))
  const icon = nativeImage.createFromPath(path.join(ROOT, "web/public/favicon-32.png")).resize({ width: 18, height: 18 })
  tray = new Tray(icon)
  createWindow() // Never wait for shell initialization before displaying the UI.
  configureUpdates()
  refresh()
  await setup()
})
