import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { planSteps, classifyChanges, cloudMode, checkoutOf, usesCheckout, resolveTarget, readChannel, writeChannel } from "../../scripts/update.mjs"

// A checkout with commits a…d on main; origin/main is the last one.
function history(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snip-update-git-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim()
  git("init", "--quiet", "--initial-branch=main")
  const sha = {}
  for (const name of ["a", "b", "c", "d"]) { git("commit", "--quiet", "--allow-empty", "-m", name); sha[name] = git("rev-parse", "HEAD") }
  git("update-ref", "refs/remotes/origin/main", sha.d)
  return { git, sha }
}

test("an update moves forwards to the newest release and never back", t => {
  const { git, sha } = history(t)
  assert.deepEqual(resolveTarget(git, "stable"), { label: null, behind: 0, ahead: 0 }, "no release yet")
  git("tag", "v0.1.0", sha.a)
  git("tag", "v0.2.0", sha.c)
  git("tag", "nightly-v0.0.99", sha.d)
  git("tag", "v0.3.0-rc.1", sha.d)
  git("reset", "--quiet", "--hard", sha.b)
  assert.deepEqual(resolveTarget(git, "stable"), { label: "v0.2.0", target: sha.c, behind: 1, ahead: 0 }, "behind the release")
  git("reset", "--quiet", "--hard", sha.c)
  assert.deepEqual(resolveTarget(git, "stable"), { label: "v0.2.0", target: sha.c, behind: 0, ahead: 0 }, "on the release")
  git("reset", "--quiet", "--hard", sha.d)
  assert.deepEqual(resolveTarget(git, "stable"), { label: "v0.2.0", target: sha.c, behind: 0, ahead: 1 }, "a main checkout newer than the release stays")
  assert.deepEqual(resolveTarget(git, "main"), { label: "main", target: sha.d, behind: 0, ahead: 0 })
  git("reset", "--quiet", "--hard", sha.b)
  git("commit", "--quiet", "--allow-empty", "-m", "local")
  const diverged = resolveTarget(git, "stable")
  assert.deepEqual([diverged.behind, diverged.ahead], [1, 1], "local commits are reported, not dropped")
})

test("the channel defaults to releases and --main sticks", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snip-update-channel-"))
  try {
    assert.equal(readChannel(root), "stable", "existing installs have no channel file")
    writeChannel("main", root)
    assert.equal(readChannel(root), "main")
    writeChannel("stable", root)
    assert.equal(readChannel(root), "stable")
    fs.writeFileSync(path.join(root, ".snip/update.json"), "{")
    assert.equal(readChannel(root), "stable", "an unreadable file means releases")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("only a dev server or capture agent in this checkout holds the update up", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snip-update-services-")))
  try {
    const root = path.join(dir, "snip")
    const worktree = path.join(root, ".claude/worktrees/canvas")
    const other = path.join(dir, "elsewhere/snip")
    for (const d of [path.join(root, "web"), path.join(root, "capture"), path.join(worktree, "web"), path.join(other, "web"), path.join(dir, "Snip Dev.app/library/capture")]) fs.mkdirSync(d, { recursive: true })
    fs.mkdirSync(path.join(root, ".git"))
    fs.writeFileSync(path.join(worktree, ".git"), "gitdir: elsewhere\n") // a worktree's .git is a file
    fs.mkdirSync(path.join(other, ".git"))

    assert.equal(checkoutOf(path.join(root, "web")), root)
    assert.equal(usesCheckout(path.join(root, "web"), root), true, "npm run dev")
    assert.equal(usesCheckout(path.join(root, "capture"), root), true, "npm run capture")
    assert.equal(usesCheckout(root, root), true)
    assert.equal(usesCheckout(path.join(worktree, "web"), root), false, "a worktree inside the checkout has its own database")
    assert.equal(usesCheckout(path.join(other, "web"), root), false, "another checkout")
    assert.equal(usesCheckout(path.join(dir, "Snip Dev.app/library/capture"), root), false, "Snip Dev's own engine")
    assert.equal(usesCheckout(undefined, root), true, "a folder that can't be read counts as ours")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("only resets npm lockfile churn; other edits block the update", () => {
  const result = classifyChanges(" M package-lock.json\n M desktop/package-lock.json\n M web/src/App.tsx\nR  a.ts -> capture/b.ts\n")
  assert.deepEqual(result.lockfiles, ["package-lock.json", "desktop/package-lock.json"])
  assert.deepEqual(result.edits, ["web/src/App.tsx", "capture/b.ts"])
})

test("reinstalls for dependency changes and rebuilds Snip.app only for desktop changes", () => {
  assert.equal(planSteps(["web/src/App.tsx"]).install, false)
  assert.equal(planSteps(["capture/package.json"]).install, true)
  assert.equal(planSteps(["package-lock.json"]).install, true)
  assert.equal(planSteps(["desktop/package-lock.json"]).install, false)
  assert.equal(planSteps(["desktop/main.cjs"]).rebuildApp, true)
  assert.equal(planSteps(["desktop/tests/x.test.cjs"]).rebuildApp, false)
  assert.deepEqual(planSteps([]), { install: false, rebuildApp: false })
  assert.deepEqual(planSteps([], { full: true }), { install: true, rebuildApp: true })
})

test("the cloud deploy runs only for a cloud install, and never on an unreadable journal", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "snip-update-cloud-"))
  try {
    assert.equal(cloudMode(root), false, "no journal means local")
    fs.mkdirSync(path.join(root, ".snip"), { recursive: true })
    const file = path.join(root, ".snip/cloud.json")
    fs.writeFileSync(file, JSON.stringify({ version: 1, mode: "local", cloud: { url: "https://snip.x.workers.dev" } }))
    assert.equal(cloudMode(root), false)
    fs.writeFileSync(file, JSON.stringify({ version: 1, mode: "enabling", cloud: { url: "https://snip.x.workers.dev" } }))
    assert.equal(cloudMode(root), false, "an interrupted setup is not a deploy target")
    fs.writeFileSync(file, JSON.stringify({ version: 1, mode: "cloud", cloud: { url: "https://snip.x.workers.dev" } }))
    assert.equal(cloudMode(root), true)
    fs.writeFileSync(file, "{not json")
    assert.equal(cloudMode(root), false, "an unreadable journal is never guessed at")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("the standalone local migration is the update's backed-up one, not a second copy", () => {
  const source = fs.readFileSync(new URL("../../scripts/migrate-local.mjs", import.meta.url), "utf8")
  assert.match(source, /import \{ migrate \} from '\.\/update\.mjs'/)
  assert.doesNotMatch(source, /wrangler|spawn/, "it runs no migration of its own")
})

test("every update installs the browser, applies pending migrations and rebuilds the web app, whatever changed", () => {
  const source = fs.readFileSync(new URL("../../scripts/update.mjs", import.meta.url), "utf8")
  assert.match(source, /\n  run\("Installing the capture browser"[^\n]*\n  migrate\(\)\n  npm\("Building the web app"/)
})
