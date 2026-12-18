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
  const migration = spawnSync(process.execPath, ["scripts/migrate-local.mjs"], { cwd: root, encoding: "utf8" })
  assert.equal(migration.status, 0, migration.stderr)
  const dev = start(root, args)
  t.after(() => dev.stop())
  const counts = await until("the dev server to answer", () => get(`http://127.0.0.1:${port}/api/counts`))
  assert.equal(counts.status, 200, `counts: ${counts.body}`)
  const page = await get(`http://127.0.0.1:${port}/`)
  assert.equal(page.status, 200, "the app itself, not a 404")
  assert.match(page.body, /<div id="root">/)
  assert.equal(JSON.parse((await get(`http://127.0.0.1:${port}/api/me`)).body).login, "disposable-test")
  assert.ok(fs.readdirSync(path.join(root, "web/.wrangler/state/v3/d1")).length > 0, "the server and the migration used this checkout's own database")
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
