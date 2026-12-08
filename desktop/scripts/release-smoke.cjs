// Exercise the unmodified standalone bundle with a disposable profile/library.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { _electron } = require('playwright')
const { prepareRuntimeLayout } = require('../runtime-layout.cjs')
const { within, closeApp, watchdog, noMainErrors } = require('./bounded.cjs')
const { execFile } = require('node:child_process')
const run = require('node:util').promisify(execFile)

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return server.address().port
}
async function main() {
  const bundle = path.resolve(process.argv[2] || path.join(__dirname, '../dist/Snip-darwin-arm64/Snip.app'))
  await run('codesign', ['--verify', '--deep', '--strict', bundle])
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'snip-release-smoke-'))
  const profile = path.join(temp, 'profile')
  const reservation = http.createServer()
  const port = await listen(reservation)
  await new Promise(resolve => reservation.close(resolve))
  const resourcesPath = path.join(bundle, 'Contents/Resources')
  const config = JSON.parse(await fs.readFile(path.join(resourcesPath, 'app/release.json'), 'utf8'))
  const manifest = JSON.parse(await fs.readFile(path.join(resourcesPath, 'app/package.json'), 'utf8'))
  if (process.env.SNIP_EXPECTED_VERSION) assert.equal(manifest.version, process.env.SNIP_EXPECTED_VERSION)
  if (process.env.SNIP_EXPECT_MANUAL_ONLY === '1') assert.equal(config.manualOnly, true)
  for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) {
    assert.equal((await run('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path.join(bundle, 'Contents/Info.plist')])).stdout.trim(), manifest.version)
  }
  if (config.manualOnly === true) assert.equal(config.channel, 'nightly')
  const nightly = config.channel === 'nightly'
  const name = nightly ? 'Snip Dev' : 'Snip'
  const layout = prepareRuntimeLayout({ release: true, isolated: nightly, resourcesPath, userData: profile, port })
  // Simulate a library whose deployment uses storage identities that differ
  // from the release bundle. Later launches must use its retained identities.
  const libraryConfig = path.join(layout.dataRoot, 'web/wrangler.jsonc')
  await fs.writeFile(libraryConfig, JSON.stringify({
    name: 'snip-smoke-library', compatibility_date: '2026-10-01',
    d1_databases: [{ binding: 'DB', database_name: 'snip-smoke-db', database_id: '7c44c913-8643-41ac-82d9-f88906cff813' }],
    r2_buckets: [{ binding: 'FILES', bucket_name: 'snip-smoke-files' }],
    kv_namespaces: [{ binding: 'OAUTH_KV', id: '2138f85291c54dc2a8b1382ee45a7ac8' }],
  }))
  await fs.appendFile(layout.captureEnvPath, 'POLL_SECONDS=1\nBROWSER_IDLE_SECONDS=2\nSCROLL_MAX_FRAMES=20\nALLOW_PRIVATE_URLS=true\n')
  const originalSettings = await fs.readFile(layout.webEnvPath, 'utf8')
  const fixture = http.createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end('<html><head><title>Release capture fixture</title></head><body style="height:1800px;background:linear-gradient(#fce8bb,#617cde)"><h1>Portable Snip runtime</h1></body></html>') })
  const fixturePort = await listen(fixture)
  let application, moved = false
  // A healthy run takes about three minutes; the job allows 35 for every channel's build and smoke.
  const cancelWatchdog = watchdog('release-smoke', 10 * 60000, () => application)
  const movedBundle = path.join(temp, 'Updated Snip.app')
  const origin = `http://localhost:${port}`
  const launch = location => _electron.launch({ executablePath: path.join(location, `Contents/MacOS/${name}`), env: { ...process.env, SNIP_DESKTOP_PROFILE: profile, SNIP_DESKTOP_PORT: String(port), WRANGLER_SEND_METRICS: 'false', WRANGLER_WRITE_LOGS: 'false' }, timeout: 30000 })
  // Native macOS runners may leave a launched app behind another window, where Chromium throttles it, as smoke.cjs notes.
  const foreground = () => within(application.evaluate(({ app }) => { app.emit('activate'); app.focus({ steal: true }) }), 30000, 'the app did not come to the front')
  try {
    application = await launch(bundle)
    assert.equal(await application.evaluate(({ app }) => app.getName()), name)
    assert.equal(await application.evaluate(({ app }) => app.getVersion()), manifest.version)
    await foreground()
    let page = await application.firstWindow()
    await page.waitForURL(`${origin}/`, { timeout: 120000 })
    assert.equal((await page.evaluate(() => fetch('/api/me').then(r => r.json()))).login, 'local')
    const identityPath = path.join(layout.dataRoot, '.snip/storage-identities.json')
    const identities = await fs.readFile(identityPath, 'utf8')
    assert.equal(JSON.parse(identities).d1_databases[0].database_id, '7c44c913-8643-41ac-82d9-f88906cff813')
    assert.equal(await application.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('snip-update')?.label ?? null), nightly && config.manualOnly !== true ? 'Check for updates…' : null, 'only a nightly checks for updates')
    const ref = await page.evaluate(async url => fetch('/api/references', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, mode: 'single' }) }).then(r => r.json()), `http://127.0.0.1:${fixturePort}`)
    let detail
    const deadline = Date.now() + 90000
    while (Date.now() < deadline) {
      detail = await within(page.evaluate(id => fetch(`/api/references/${id}`).then(r => r.json()), ref.id), 30000, 'the window did not answer a status check')
      if (detail.reference.status === 'ready') break
      assert.notEqual(detail.reference.status, 'failed', detail.reference.error)
      await new Promise(resolve => setTimeout(resolve, 300))
    }
    assert.equal(detail.reference.status, 'ready')
    const key = detail.pages[0].desktopKey
    assert.equal(await page.evaluate(key => fetch(`/files/${key}`).then(r => r.status), key), 200)
    await foreground()
    await page.goto(`${origin}/?site=${ref.id}`)
    const closed = application.waitForEvent('close')
    await within(application.evaluate(({ app }) => app.quit()), 30000, 'the app did not take the quit request')
    await closed
    application = null
    await noMainErrors(profile)
    await fs.rm(libraryConfig) // A release must no longer need the old source config.
    // A replacement bundle location must use the same external library/settings.
    await fs.rename(bundle, movedBundle); moved = true
    application = await launch(movedBundle)
    await foreground()
    page = await application.firstWindow()
    await page.waitForURL(`${origin}/?site=${ref.id}`, { timeout: 120000 })
    assert.equal((await page.evaluate(id => fetch(`/api/references/${id}`).then(r => r.json()), ref.id)).pages[0].desktopKey, key)
    assert.equal(await page.evaluate(key => fetch(`/files/${key}`).then(r => r.status), key), 200)
    assert.equal(await fs.readFile(layout.webEnvPath, 'utf8'), originalSettings)
    assert.equal(await fs.readFile(identityPath, 'utf8'), identities)
    assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'library-location.json'), 'utf8')).path, layout.dataRoot)
    await closeApp(application); application = null
    await noMainErrors(profile)
    console.log('PASS bundled Node/Chromium captures into custom external storage; moving/restarting the bundle preserves library, identities, credentials and the website route')
    console.log(`Evidence profile: ${profile}`)
  } catch (error) {
    // The reason first: the diagnosis and the cleanup below can stall on the same fault.
    console.error(error)
    if (application) {
      for (const page of application.windows()) {
        const state = await within(page.evaluate(() => ({ readyState: document.readyState, visibility: document.visibilityState })), 5000, 'window').catch(() => 'not answering')
        console.error('WINDOW', page.url(), JSON.stringify(state), await page.locator('body').innerText({ timeout: 5000 }).catch(() => 'unavailable'))
      }
    }
    for (const name of ['errors', 'quit', 'web', 'capture']) console.error(await fs.readFile(path.join(profile, 'logs', `${name}.log`), 'utf8').catch(() => ''))
    throw error
  } finally {
    if (application) await closeApp(application).catch(error => { process.exitCode = 1; console.error(error.message) })
    if (moved) await fs.rename(movedBundle, bundle)
    fixture.closeAllConnections()
    await new Promise(resolve => fixture.close(resolve))
    await run('codesign', ['--verify', '--deep', '--strict', bundle])
    cancelWatchdog()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
