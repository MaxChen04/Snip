import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fork, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const WEB = path.join(ROOT, "web")
const npm = process.platform === "win32" ? "npm.cmd" : "npm"

/**
 * A checkout of its own with a database nothing has migrated yet: the web app's sources are linked in, while its
 * .wrangler state, config and scripts are its own, so this never touches the real library.
 */
function checkout(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snip-dev-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, "web"))
  for (const entry of fs.readdirSync(WEB)) {
    if ([".wrangler", ".dev.vars", "dist", "node_modules", "wrangler.local.jsonc"].includes(entry)) continue
    // The config is copied, not linked: it finds wrangler.jsonc and .dev.vars beside itself, and a link can resolve to the real web/.
    if (["vite.config.ts", "wrangler.jsonc", "local-config.mjs"].includes(entry)) fs.copyFileSync(path.join(WEB, entry), path.join(root, "web", entry))
    else fs.symlinkSync(path.join(WEB, entry), path.join(root, "web", entry))
  }
  fs.writeFileSync(path.join(root, "web/.dev.vars"), "DEV_LOGIN=disposable-test\nSESSION_SECRET=test\nCAPTURE_TOKEN=test\n")
  fs.cpSync(path.join(ROOT, "scripts"), path.join(root, "scripts"), { recursive: true })
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(root, "package.json"))
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"))
  fs.symlinkSync(path.join(ROOT, "desktop"), path.join(root, "desktop"))
  return root
}

const freePort = (host = "127.0.0.1") => new Promise((resolve) => {
  const server = net.createServer().listen(0, host, () => { const { port } = server.address(); server.close(() => resolve(port)) })
})

function cleanEnv(overrides = {}) {
  const env = { ...process.env, BROWSER: "none", CI: "true" }
  delete env.X_LOCAL_OBSERVABILITY
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return env
}

function start(cwd, args, env = {}) {
  const child = spawn(npm, ["run", "dev", ...args], { cwd, env: cleanEnv(env), detached: true })
  let output = ""
  child.stdout.on("data", (d) => { output += d })
  child.stderr.on("data", (d) => { output += d })
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)))
  const stop = () => { try { process.kill(-child.pid, "SIGTERM") } catch { /* gone */ } return exited }
  return { child, output: () => output, exited, stop }
}

function startNode(cwd, args, env = {}) {
  const child = spawn(process.execPath, args, { cwd, env: cleanEnv(env), detached: true })
  let output = ""
  child.stdout.on("data", (d) => { output += d })
  child.stderr.on("data", (d) => { output += d })
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)))
  const stop = () => { try { process.kill(-child.pid, "SIGTERM") } catch { /* gone */ } return exited }
  return { child, output: () => output, exited, stop }
}

async function launchDevServer(root, dataRoot, port, envOverrides = {}) {
  const child = fork(path.join(root, "desktop/dev-server.cjs"), [root, String(port), dataRoot], {
    cwd: path.join(root, "web"),
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: cleanEnv(envOverrides),
  })
  let output = ""
  child.stdout.on("data", (d) => { output += d })
  child.stderr.on("data", (d) => { output += d })
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`dev-server timed out: ${output}`)), 90_000)
    child.on("message", (message) => {
      if (message?.type === "snip:web-ready") { clearTimeout(timer); resolve(message.url) }
    })
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`dev-server exited ${code}: ${output}`)) })
  }).catch((error) => { child.kill("SIGKILL"); throw error })
  const stop = async () => {
    if (child.exitCode !== null) return
    const exited = once(child, "exit")
    child.send({ type: "snip:stop" })
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000)
    const [code] = await exited
    clearTimeout(timer)
    assert.equal(code, 0)
  }
  return { child, url, output: () => output, stop }
}

async function until(what, check, ms = 90_000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 250))
  }
}

const get = (url) => fetch(url).then(async (r) => ({ status: r.status, body: await r.text() }), () => null)

test("dev refuses a pending schema, then serves the migrated library on the requested host", { timeout: 240_000 }, async (t) => {
  const root = checkout(t)
  const port = await freePort()
  const args = ["--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"]
  const pending = start(root, args)
  t.after(() => pending.stop())
  await until("dev refusing the pending schema", () => pending.child.exitCode !== null, 30_000)
  assert.equal(await pending.exited, 1)
  assert.match(pending.output(), /npm run db:migrate:local -w web/)
  assert.equal(await get(`http://127.0.0.1:${port}/api/counts`), null)
  const migration = spawnSync(process.execPath, ["scripts/migrate-local.mjs"], { cwd: root, env: cleanEnv(), encoding: "utf8" })
  assert.equal(migration.status, 0, migration.stderr)
  assert.equal(fs.existsSync(path.join(root, "web/.wrangler/state/v3/observability")), false, "local D1 migration must not create an observability store")
  const dev = start(root, args)
  t.after(() => dev.stop())
  const counts = await until("the dev server to answer", () => get(`http://127.0.0.1:${port}/api/counts`))
  assert.equal(counts.status, 200, `counts: ${counts.body}`)
  for (let i = 0; i < 12; i++) {
    const res = await get(`http://127.0.0.1:${port}/api/counts?i=${i}`)
    assert.equal(res.status, 200)
  }
  const page = await get(`http://127.0.0.1:${port}/`)
  assert.equal(page.status, 200, "the app itself, not a 404")
  assert.match(page.body, /<div id="root">/)
  assert.equal(JSON.parse((await get(`http://127.0.0.1:${port}/api/me`)).body).login, "disposable-test")
  assert.ok(fs.readdirSync(path.join(root, "web/.wrangler/state/v3/d1")).length > 0, "the server and the migration used this checkout's own database")
  assert.equal(fs.existsSync(path.join(root, "web/.wrangler/state/v3/observability")), false, "default dev must not create an observability store")
})

test("npm run dev with Vite options but no -- refuses with the fix, instead of serving 404s", { timeout: 60_000 }, async (t) => {
  const root = checkout(t)
  const dev = start(root, ["--host", "127.0.0.1"])
  t.after(() => dev.stop())
  await until("dev refusing a bare argument", () => dev.child.exitCode !== null, 30_000)
  const code = await dev.exited
  assert.equal(code, 1, dev.output())
  assert.match(dev.output(), /npm run dev -- --host 127\.0\.0\.1/)
  assert.ok(!fs.existsSync(path.join(root, "web/.wrangler/state")), "nothing was migrated or started")
})

test("dev preserves seeded observability traces without writes or deletion", { timeout: 240_000 }, async (t) => {
  const root = checkout(t)
  const migration = spawnSync(process.execPath, ["scripts/migrate-local.mjs"], { cwd: root, env: cleanEnv(), encoding: "utf8" })
  assert.equal(migration.status, 0, migration.stderr)

  const obsDir = path.join(root, "web/.wrangler/state/v3/observability")
  fs.mkdirSync(obsDir, { recursive: true })
  const canary = path.join(obsDir, "trace-canary.sqlite")
  fs.writeFileSync(canary, "keep-seeded-traces")
  const seededPort = await freePort()
  const seeded = start(root, ["--", "--host", "127.0.0.1", "--port", String(seededPort), "--strictPort"])
  t.after(() => seeded.stop())
  const seededCounts = await until("seeded dev server", () => get(`http://127.0.0.1:${seededPort}/api/counts`))
  assert.equal(seededCounts.status, 200)
  for (let i = 0; i < 10; i++) assert.equal((await get(`http://127.0.0.1:${seededPort}/api/counts?i=${i}`)).status, 200)
  await seeded.stop()
  assert.deepEqual(fs.readdirSync(obsDir), ["trace-canary.sqlite"])
  assert.equal(fs.readFileSync(canary, "utf8"), "keep-seeded-traces")
})

test("dev leaves invalid X_LOCAL_OBSERVABILITY values for the pinned parser to reject", { timeout: 240_000 }, async (t) => {
  const root = checkout(t)
  const migration = spawnSync(process.execPath, ["scripts/migrate-local.mjs"], { cwd: root, env: cleanEnv(), encoding: "utf8" })
  assert.equal(migration.status, 0, migration.stderr)

  for (const invalid of ["0", "yes", ""]) {
    const badPort = await freePort()
    const bad = start(root, ["--", "--host", "127.0.0.1", "--port", String(badPort), "--strictPort"], { X_LOCAL_OBSERVABILITY: invalid })
    t.after(() => bad.stop())
    await until(`dev rejecting ${JSON.stringify(invalid)}`, () => bad.child.exitCode !== null, 30_000)
    assert.equal(await bad.exited, 1)
    assert.match(bad.output(), /Expected X_LOCAL_OBSERVABILITY to be "true" or "false"/)
  }
})

test("dev creates observability traces when X_LOCAL_OBSERVABILITY=true", { timeout: 240_000 }, async (t) => {
  const optInRoot = checkout(t)
  const optInMigration = spawnSync(process.execPath, ["scripts/migrate-local.mjs"], { cwd: optInRoot, env: cleanEnv(), encoding: "utf8" })
  assert.equal(optInMigration.status, 0, optInMigration.stderr)
  const optInPort = await freePort()
  const optIn = start(optInRoot, ["--", "--host", "127.0.0.1", "--port", String(optInPort), "--strictPort"], { X_LOCAL_OBSERVABILITY: "true" })
  t.after(() => optIn.stop())
  assert.equal((await until("opt-in dev server", () => get(`http://127.0.0.1:${optInPort}/api/counts`))).status, 200)
  for (let i = 0; i < 10; i++) assert.equal((await get(`http://127.0.0.1:${optInPort}/api/counts?i=${i}`)).status, 200)
  await optIn.stop()
  assert.ok(fs.readdirSync(path.join(optInRoot, "web/.wrangler/state/v3/observability")).length > 0, "opt-in dev creates observability trace files")
})

test("vite preview defaults X_LOCAL_OBSERVABILITY to false via web/vite.config.ts and allows opt-in", { timeout: 240_000 }, async (t) => {
  const root = checkout(t)
  // Rolldown rejects a symlinked HTML entry whose real path sits outside the temp web root.
  fs.unlinkSync(path.join(root, "web/index.html"))
  fs.copyFileSync(path.join(WEB, "index.html"), path.join(root, "web/index.html"))
  const viteBin = path.join(ROOT, "node_modules/vite/bin/vite.js")
  const build = spawnSync(process.execPath, [viteBin, "build"], { cwd: path.join(root, "web"), env: cleanEnv(), encoding: "utf8" })
  assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`)
  const migration = spawnSync(process.execPath, ["scripts/migrate-local.mjs"], { cwd: root, env: cleanEnv(), encoding: "utf8" })
  assert.equal(migration.status, 0, migration.stderr)

  const defaultPort = await freePort()
  const preview = startNode(path.join(root, "web"), [viteBin, "preview", "--host", "127.0.0.1", "--port", String(defaultPort), "--strictPort"])
  t.after(() => preview.stop())
  assert.equal((await until("default preview server", () => get(`http://127.0.0.1:${defaultPort}/api/counts`))).status, 200)
  for (let i = 0; i < 10; i++) assert.equal((await get(`http://127.0.0.1:${defaultPort}/api/counts?i=${i}`)).status, 200)
  await preview.stop()
  assert.equal(fs.existsSync(path.join(root, "web/.wrangler/state/v3/observability")), false, "default preview must not create an observability store")

  const optInPort = await freePort()
  const optIn = startNode(path.join(root, "web"), [viteBin, "preview", "--host", "127.0.0.1", "--port", String(optInPort), "--strictPort"], { X_LOCAL_OBSERVABILITY: "true" })
  t.after(() => optIn.stop())
  assert.equal((await until("opt-in preview server", () => get(`http://127.0.0.1:${optInPort}/api/counts`))).status, 200)
  await optIn.stop()
  assert.ok(fs.readdirSync(path.join(root, "web/.wrangler/state/v3/observability")).length > 0, "opt-in preview creates observability trace files")
})

test("desktop/dev-server.cjs disables local observability by default, preserves seeded traces, and allows opt-in", { timeout: 240_000 }, async (t) => {
  const root = checkout(t)
  const makeDataRoot = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snip-dev-server-data-"))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    fs.mkdirSync(path.join(dir, "web"))
    fs.copyFileSync(path.join(WEB, "wrangler.jsonc"), path.join(dir, "web/wrangler.jsonc"))
    fs.writeFileSync(path.join(dir, "web/.dev.vars"), "DEV_LOGIN=hot-reload-test\nSESSION_SECRET=test\nCAPTURE_TOKEN=test\n")
    return dir
  }

  const freshData = makeDataRoot()
  const freshPort = await freePort("localhost")
  const fresh = await launchDevServer(root, freshData, freshPort)
  t.after(() => fresh.stop())
  assert.equal((await until("default dev-server", () => get(`${fresh.url}/api/counts`))).status, 200)
  for (let i = 0; i < 10; i++) assert.equal((await get(`${fresh.url}/api/counts?i=${i}`)).status, 200)
  await fresh.stop()
  assert.equal(fs.existsSync(path.join(freshData, "web/.wrangler/state/v3/observability")), false)

  const seededData = makeDataRoot()
  const seededObs = path.join(seededData, "web/.wrangler/state/v3/observability")
  fs.mkdirSync(seededObs, { recursive: true })
  fs.writeFileSync(path.join(seededObs, "trace-canary.sqlite"), "keep-dev-server-traces")
  const seededPort = await freePort("localhost")
  const seeded = await launchDevServer(root, seededData, seededPort)
  t.after(() => seeded.stop())
  assert.equal((await until("seeded dev-server", () => get(`${seeded.url}/api/counts`))).status, 200)
  await seeded.stop()
  assert.deepEqual(fs.readdirSync(seededObs), ["trace-canary.sqlite"])
  assert.equal(fs.readFileSync(path.join(seededObs, "trace-canary.sqlite"), "utf8"), "keep-dev-server-traces")

  const optInData = makeDataRoot()
  const optInPort = await freePort("localhost")
  const optIn = await launchDevServer(root, optInData, optInPort, { X_LOCAL_OBSERVABILITY: "true" })
  t.after(() => optIn.stop())
  assert.equal((await until("opt-in dev-server", () => get(`${optIn.url}/api/counts`))).status, 200)
  await optIn.stop()
  assert.ok(fs.readdirSync(path.join(optInData, "web/.wrangler/state/v3/observability")).length > 0)
})
