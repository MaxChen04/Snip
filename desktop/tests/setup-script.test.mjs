import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { writeEnvFiles } from "../../scripts/setup.mjs"
import { parseEnv, supportedNode } from "../../scripts/doctor.mjs"

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

function checkout(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snip-setup-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const file of ["web/.dev.vars.example", "capture/.env.example"]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.copyFileSync(path.join(REPO, file), path.join(root, file))
  }
  return root
}
const env = (root, file) => parseEnv(fs.readFileSync(path.join(root, file), "utf8"))

test("setup writes both config files with fresh secrets and one shared capture token", t => {
  const root = checkout(t)
  assert.deepEqual(writeEnvFiles(root), ["web/.dev.vars", "capture/.env"])
  const web = env(root, "web/.dev.vars")
  const capture = env(root, "capture/.env")
  for (const key of ["SESSION_SECRET", "CAPTURE_TOKEN", "OWNER_LINK_SECRET"]) assert.match(web[key], /^[0-9a-f]{64}$/, key)
  assert.notEqual(web.SESSION_SECRET, web.CAPTURE_TOKEN)
  assert.equal(web.DEV_LOGIN, "local")
  assert.equal(web.PUBLIC_URL, "http://localhost:5173")
  assert.equal(capture.CAPTURE_TOKEN, web.CAPTURE_TOKEN)
  assert.equal(capture.SNIP_URL, "http://localhost:5173")
  assert.equal(fs.statSync(path.join(root, "web/.dev.vars")).mode & 0o777, 0o600)
})

test("setup never overwrites a config file and keeps the pair matching", t => {
  const root = checkout(t)
  fs.writeFileSync(path.join(root, "web/.dev.vars"), "SESSION_SECRET=mine\nCAPTURE_TOKEN=kept-token\n")
  assert.deepEqual(writeEnvFiles(root), ["capture/.env"])
  assert.equal(fs.readFileSync(path.join(root, "web/.dev.vars"), "utf8"), "SESSION_SECRET=mine\nCAPTURE_TOKEN=kept-token\n")
  assert.equal(env(root, "capture/.env").CAPTURE_TOKEN, "kept-token")
  assert.deepEqual(writeEnvFiles(root), [], "a second run changes nothing")
})

test("the Node check matches Snip.app's rule", () => {
  for (const version of ["22.18.0", "24.11.1", "25.0.0"]) assert.equal(supportedNode(version), true, version)
  for (const version of ["22.17.9", "23.9.0", "24.10.0", "20.19.0"]) assert.equal(supportedNode(version), false, version)
})
