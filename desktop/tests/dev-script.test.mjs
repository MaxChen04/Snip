import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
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
    if (entry === "vite.config.ts") fs.copyFileSync(path.join(WEB, entry), path.join(root, "web", entry))
    else fs.symlinkSync(path.join(WEB, entry), path.join(root, "web", entry))
  }
  fs.writeFileSync(path.join(root, "web/.dev.vars"), "DEV_LOGIN=local\nSESSION_SECRET=test\nCAPTURE_TOKEN=test\n")
  fs.cpSync(path.join(ROOT, "scripts"), path.join(root, "scripts"), { recursive: true })
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(root, "package.json"))
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"))
  fs.symlinkSync(path.join(ROOT, "desktop"), path.join(root, "desktop"))
  return root
}

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)) })
})

function start(cwd, args, env = {}) {
  const child = spawn(npm, ["run", "dev", ...args], { cwd, env: { ...process.env, ...env, BROWSER: "none", CI: "true" }, detached: true })
  let output = ""
  child.stdout.on("data", (d) => { output += d })
  child.stderr.on("data", (d) => { output += d })
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)))
  const stop = () => { try { process.kill(-child.pid, "SIGTERM") } catch { /* gone */ } return exited }
  return { child, output: () => output, exited, stop }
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

test("npm run dev -- --host serves the library on that address from a migrated database, waiting for a migration already running", { timeout: 240_000 }, async (t) => {
  const root = checkout(t)
  const port = await freePort()
  // Another `npm run dev`, setup or db:migrate:local holds the migration: this one waits instead of serving half a schema.
  const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  t.after(() => holder.kill())
  fs.mkdirSync(path.join(root, "web/.wrangler"), { recursive: true })
  fs.writeFileSync(path.join(root, "web/.wrangler/migrating.pid"), String(holder.pid))

  const dev = start(root, ["--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"])
  t.after(() => dev.stop())
  await until("the wait to be announced", () => dev.output().includes(`Waiting for the database migration already running (process ${holder.pid})`), 30_000)
  await new Promise((r) => setTimeout(r, 1500))
  assert.equal(await get(`http://127.0.0.1:${port}/api/counts`), null, "nothing is served while the migration runs")

  holder.kill()
  const counts = await until("the dev server to answer", () => get(`http://127.0.0.1:${port}/api/counts`))
  assert.equal(counts.status, 200, `counts: ${counts.body}`)
  const page = await get(`http://127.0.0.1:${port}/`)
  assert.equal(page.status, 200, "the app itself, not a 404")
  assert.match(page.body, /<div id="root">/)
  assert.ok(!fs.existsSync(path.join(root, "web/.wrangler/migrating.pid")), "the migration lock is released")
  assert.ok(fs.readdirSync(path.join(root, "web/.wrangler/state/v3/d1")).length > 0, "the server and the migration used this checkout's own database")
})

test("npm run dev with Vite options but no -- refuses with the fix, instead of serving 404s", { timeout: 60_000 }, async (t) => {
  const root = checkout(t)
  const dev = start(root, ["--host", "127.0.0.1"])
  t.after(() => dev.stop())
  const code = await Promise.race([dev.exited, new Promise((r) => setTimeout(() => r("still running"), 30_000))])
  assert.equal(code, 1, dev.output())
  assert.match(dev.output(), /npm run dev -- --host 127\.0\.0\.1/)
  assert.ok(!fs.existsSync(path.join(root, "web/.wrangler/state")), "nothing was migrated or started")
})

test("a migration lock left by a process that has exited is taken over", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snip-migrate-lock-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const gone = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim()
  fs.mkdirSync(path.join(root, "web/.wrangler"), { recursive: true })
  fs.writeFileSync(path.join(root, "web/.wrangler/migrating.pid"), gone)
  const held = spawnSync(process.execPath, ["--input-type=module", "-e", `const { holdMigrationLock } = await import(${JSON.stringify(path.join(ROOT, "scripts/update.mjs"))}); holdMigrationLock(process.argv[1]); console.log(require("node:fs").readFileSync(process.argv[1] + "/web/.wrangler/migrating.pid", "utf8"))`.replace('require("node:fs")', "(await import('node:fs')).default"), root], { encoding: "utf8", timeout: 10_000 })
  assert.equal(held.status, 0, held.stderr)
  assert.notEqual(held.stdout.trim(), gone, "the new process holds it")
  assert.ok(!fs.existsSync(path.join(root, "web/.wrangler/migrating.pid")), "and releases it on exit")
})
