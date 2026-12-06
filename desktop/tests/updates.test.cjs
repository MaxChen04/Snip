const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const { Updates, releaseFrom, newer, latestRelease, CHECK_INTERVAL } = require("../updates.cjs")

const stableRelease = (version = "1.2.0") => ({ tag_name: `v${version}`, draft: false, prerelease: false, assets: [{
  name: `Snip-${version}-darwin-arm64.zip`, state: "uploaded", size: 123,
  browser_download_url: `https://github.com/MaxChen04/Snip/releases/download/v${version}/Snip-${version}-darwin-arm64.zip`, digest: `sha256:${"a".repeat(64)}`,
}] })
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const nightlyRelease = (build = 42) => {
  const version = `0.0.${build}`, name = `Snip-Dev-${version}-darwin-arm64.zip`
  return { tag_name: `nightly-v${version}`, draft: false, prerelease: true, assets: [{ name, state: 'uploaded', size: 123,
    browser_download_url: `https://github.com/MaxChen04/Snip/releases/download/nightly-v${version}/${name}`, digest: `sha256:${'a'.repeat(64)}` }] }
}
async function setup(t, overrides = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snip-updates-"))
  const scheduled = new Set()
  const timers = { setTimeout: (fn, ms) => { const timer = { fn, ms, unref() {} }; scheduled.add(timer); return timer }, clearTimeout: timer => scheduled.delete(timer) }
  const updates = new Updates({ directory, version: "0.0.1", fetchRelease: async () => nightlyRelease(), timers, ...overrides })
  t.after(async () => { updates.dispose(); await fs.rm(directory, { recursive: true, force: true }) })
  return { updates, directory, scheduled }
}

test("versions compare as plain X.Y.Z only", () => {
  assert.equal(newer("1.10.0", "1.9.0"), true)
  for (const v of ["1.0.0", "0.9.9", "1.1.0-beta", "01.2.0", "9007199254740993.0.0"]) assert.equal(newer(v, "1.0.0"), false)
})

test("concurrent checks share one request and find the newer nightly", async t => {
  const gate = deferred(); let requested = 0
  const { updates } = await setup(t, { fetchRelease: () => { requested++; return gate.promise } })
  const check = updates.check()
  await updates.check()
  assert.equal(requested, 1)
  assert.equal(updates.phase, "checking")
  gate.resolve(nightlyRelease()); await check
  assert.equal(updates.phase, "available")
  assert.equal(updates.release.version, "0.0.42")
  assert.equal(updates.release.url, "https://github.com/MaxChen04/Snip/releases/download/nightly-v0.0.42/Snip-Dev-0.0.42-darwin-arm64.zip")
})

test("checks are sparse and persisted across restarts", async t => {
  const clock = 10 * CHECK_INTERVAL
  const { updates, directory, scheduled } = await setup(t, { now: () => clock })
  await updates.start()
  assert.equal([...scheduled][0].ms, 60000)
  await updates.check()
  assert.equal([...scheduled].length, 1)
  assert.equal([...scheduled][0].ms, CHECK_INTERVAL)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, "state.json"), "utf8")), { lastCheck: clock })
})

test("a failed check reports the error and keeps checking later", async t => {
  const { updates, scheduled } = await setup(t, { fetchRelease: async () => { throw new Error("offline") } })
  await updates.check()
  assert.equal(updates.phase, "error")
  assert.equal(updates.error, "offline")
  assert.equal([...scheduled][0].ms, CHECK_INTERVAL)
})

test("disposal prevents a late discovery result from notifying or scheduling", async t => {
  const gate = deferred()
  const { updates, scheduled } = await setup(t, { fetchRelease: () => gate.promise })
  const checking = updates.check(); updates.dispose(); gate.resolve(nightlyRelease()); await checking
  assert.equal(scheduled.size, 0)
  assert.equal(updates.release, null)
})

test("metadata errors are bounded and absent releases do not look up to date", async () => {
  await assert.rejects(latestRelease(async () => new Response("not found", { status: 404 })), /No public Snip release/)
  await assert.rejects(latestRelease(async () => new Response("x".repeat(1024 * 1024 + 1))), /unexpected response/)
})

test('only newer nightlies with a complete download are offered, never stable releases', () => {
  assert.equal(releaseFrom(stableRelease(), '0.0.1'), null)
  assert.equal(releaseFrom(nightlyRelease(41), '0.0.42'), null)
  assert.equal(releaseFrom(nightlyRelease(42), '0.0.42'), null)
  assert.equal(releaseFrom(nightlyRelease(43), '0.0.42').version, '0.0.43')
  assert.equal(releaseFrom({ ...nightlyRelease(), draft: true }, '0.0.1'), null)
  assert.equal(releaseFrom({ ...nightlyRelease(), prerelease: false }, '0.0.1'), null)
  for (const change of [{ name: 'Snip-0.0.42-darwin-arm64.zip' }, { browser_download_url: 'https://example.com/nightly.zip' }, { digest: null }, { size: -1 }]) {
    const value = nightlyRelease(); Object.assign(value.assets[0], change)
    assert.throws(() => releaseFrom(value, '0.0.1'), /complete, verified/)
  }
})

test('nightly discovery skips stable releases, drafts and unrelated previews', async () => {
  const value = await latestRelease(async (url, options) => {
    assert.match(url, /releases\?per_page=20&page=1$/)
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.authorization, undefined)
    return Response.json([stableRelease(), { ...nightlyRelease(100), draft: true }, { ...nightlyRelease(90), tag_name: 'beta-v0.0.90' }, nightlyRelease(9), nightlyRelease(12)])
  })
  assert.equal(value.tag_name, 'nightly-v0.0.12')
  await assert.rejects(latestRelease(async () => Response.json([])), /No public Snip Dev nightly/)
  const urls = []
  const paged = await latestRelease(async url => {
    urls.push(url)
    return Response.json(urls.length === 1 ? Array(20).fill(stableRelease()) : [nightlyRelease()])
  })
  assert.equal(paged.tag_name, 'nightly-v0.0.42')
  assert.match(urls[1], /page=2$/)
})
