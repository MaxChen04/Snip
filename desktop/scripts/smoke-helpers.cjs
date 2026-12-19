'use strict';
// Shared smoke-test fixture primitives: polling, loopback port reservation/server,
// source-tree staging, and Electron launch helper. Each smoke script keeps its own
// harness (fake CLI, real engine, packaged source app, or release bundle) and env overrides.

const fs = require("node:fs/promises")
const fsSync = require("node:fs")
const http = require("node:http")
const os = require("node:os")
const path = require("node:path")
const { _electron } = require("playwright")

const ROOT = path.resolve(__dirname, "../..")
const DESKTOP_DIR = path.join(ROOT, "desktop")
const STAGE_DIRS = ["capture/src", "web/shared", "web/dist", "web/dist-cloud-library", "web/migrations", "web/public"]
const STAGE_FILES = ["package.json", "web/wrangler.jsonc"]

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function until(check, message, timeout = 45000, interval = 100) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return
    await sleep(interval)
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

async function copyInto(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.cp(from, to, { recursive: true })
}

async function stageSourceTree({
  prefix,
  desktopFiles = () => false,
  includeProvision = false,
  copyAssets = false,
  login = "reviewer",
  sessionSecret = "synthetic-local-session",
  captureToken = "synthetic-capture-token",
  captureEnvExtra = "",
} = {}) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  const root = path.join(temp, "repo")
  const appDir = path.join(root, "desktop")
  await fs.mkdir(appDir, { recursive: true })
  for (const name of STAGE_DIRS) {
    const from = path.join(ROOT, name)
    if (fsSync.existsSync(from)) await copyInto(from, path.join(root, name))
  }
  for (const name of STAGE_FILES) {
    await copyInto(path.join(ROOT, name), path.join(root, name))
  }
  await fs.symlink(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "dir")
  if (includeProvision) {
    await fs.cp(path.join(DESKTOP_DIR, "provision"), path.join(appDir, "provision"), { recursive: true })
  }
  if (copyAssets) {
    await fs.cp(path.join(DESKTOP_DIR, "assets"), path.join(appDir, "assets"), { recursive: true })
  }
  const matchExtra = typeof desktopFiles === "function" ? desktopFiles : name => desktopFiles.includes(name)
  for (const name of await fs.readdir(DESKTOP_DIR)) {
    if (name.endsWith(".cjs") || matchExtra(name)) {
      await fs.copyFile(path.join(DESKTOP_DIR, name), path.join(appDir, name))
    }
  }
  await fs.symlink(path.join(DESKTOP_DIR, "node_modules"), path.join(appDir, "node_modules"), "dir")
  await fs.writeFile(path.join(appDir, "repo.json"), JSON.stringify({ root }))

  const port = await freePort()
  const origin = `http://localhost:${port}`
  await fs.writeFile(
    path.join(root, "web/.dev.vars"),
    `DEV_LOGIN=${login}\nSESSION_SECRET=${sessionSecret}\nCAPTURE_TOKEN=${captureToken}\nPUBLIC_URL=${origin}\n`,
  )
  await fs.writeFile(
    path.join(root, "capture/.env"),
    `SNIP_URL=${origin}\nCAPTURE_TOKEN=${captureToken}\n${captureEnvExtra}`,
  )
  return { temp, root, appDir, port, origin }
}

function launchElectron({ executablePath = require("electron"), args = [], env = {}, stripEnv = [], timeout = 30000 }) {
  const merged = { ...process.env, ...env }
  for (const key of stripEnv) delete merged[key]
  return _electron.launch({ executablePath, args, env: merged, timeout })
}

module.exports = {
  ROOT,
  DESKTOP_DIR,
  sleep,
  until,
  listen,
  freePort,
  stageSourceTree,
  launchElectron,
}
