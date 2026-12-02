const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const { SourceUpdates, repositoryFrom, comparison, compare, newestRelease } = require("../source-updates.cjs")

const timers = { setTimeout: () => ({ unref() {} }), clearTimeout() {} }
const response = (status, body, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: new Headers(headers),
  text: async () => JSON.stringify(body),
  body: { cancel: async () => {} },
})
// `tags` answers GitHub's tag list; `reply` answers the compare. A checkout follows main when `channel` is "main".
function setup(t, { branch = "main", remote = "https://github.com/MaxChen04/Snip.git", channel, tags = [{ name: "v0.2.0" }], reply = response(200, { status: "identical", ahead_by: 0, commits: [] }) } = {}) {
  const urls = []
  let root = "/repo"
  if (channel) {
    root = require("node:fs").mkdtempSync(path.join(os.tmpdir(), "snip-source-root-"))
    t.after(() => require("node:fs").rmSync(root, { recursive: true, force: true }))
    require("node:fs").mkdirSync(path.join(root, ".snip"))
    require("node:fs").writeFileSync(path.join(root, ".snip/update.json"), JSON.stringify({ channel }))
  }
  const git = async (...args) => args[0] === "rev-parse" ? (args[1] === "--abbrev-ref" ? branch : "a".repeat(40)) : remote
  const fetcher = async url => {
    urls.push(url)
    if (url.includes("/tags?")) return Array.isArray(tags) ? response(200, tags) : tags
    return typeof reply === "function" ? reply() : reply
  }
  const updates = new SourceUpdates({ root, git, timers, fetcher })
  t.after(() => updates.dispose())
  return { updates, urls, root }
}

test("reads owner/name only from anchored https and ssh GitHub remotes", () => {
  assert.equal(repositoryFrom("https://github.com/MaxChen04/Snip.git"), "MaxChen04/Snip")
  assert.equal(repositoryFrom("https://github.com/MaxChen04/Snip"), "MaxChen04/Snip")
  assert.equal(repositoryFrom("https://github.com/MaxChen04/Snip/"), "MaxChen04/Snip")
  assert.equal(repositoryFrom("git@github.com:someone/snip-fork.git\n"), "someone/snip-fork")
  assert.equal(repositoryFrom("git@github.com:someone/snip-fork"), "someone/snip-fork")
  assert.equal(repositoryFrom("ssh://git@github.com/MaxChen04/Snip.git"), "MaxChen04/Snip")
  assert.equal(repositoryFrom("ssh://git@github.com/MaxChen04/Snip"), "MaxChen04/Snip")
  assert.equal(repositoryFrom("https://gitlab.com/a/b"), null)
  assert.equal(repositoryFrom("https://evil.example/github.com/MaxChen04/Snip"), null)
  assert.equal(repositoryFrom("https://github.com.evil.example/MaxChen04/Snip"), null)
  assert.equal(repositoryFrom("https://notgithub.com/MaxChen04/Snip"), null)
  assert.equal(repositoryFrom("http://github.com/MaxChen04/Snip"), null)
  assert.equal(repositoryFrom("https://github.com/../Snip"), null)
  assert.equal(repositoryFrom("https://github.com/MaxChen04/.."), null)
})

test("follows api.github.com redirects up to two hops and rejects other origins or loops", async () => {
  const seen = []
  const okBody = { status: "ahead", ahead_by: 1, commits: [{ sha: "b".repeat(40), commit: { message: "Moved" } }] }
  const redirected = await compare("MaxChen04/Snip", "a".repeat(40), "v0.2.0", async (url, init) => {
    seen.push({ url, redirect: init.redirect })
    if (seen.length === 1) return response(301, {}, { location: "https://api.github.com/repositories/12345/compare/aaaa...v0.2.0" })
    return response(200, okBody)
  })
  assert.equal(redirected.behind, 1)
  assert.equal(redirected.head, "b".repeat(40))
  assert.deepEqual(seen.map(item => item.redirect), ["manual", "manual"])
  assert.equal(seen[1].url, "https://api.github.com/repositories/12345/compare/aaaa...v0.2.0")

  // Cross-origin and non-HTTPS redirects are rejected without following.
  for (const badLocation of [
    "https://evil.example/repos/MaxChen04/Snip/compare/a...main",
    "http://api.github.com/repositories/12345/compare/a...main",
    "//evil.example/repositories/12345/compare/a...main",
    "https://user:pass@api.github.com/repositories/12345/compare/a...main",
  ]) {
    let calls = 0
    await assert.rejects(
      compare("MaxChen04/Snip", "a".repeat(40), "main", async () => {
        calls++
        return response(301, {}, { location: badLocation })
      }),
      /unexpected redirect/,
    )
    assert.equal(calls, 1)
  }

  // Redirect loops exceeding two hops are rejected.
  let loopCalls = 0
  await assert.rejects(
    compare("MaxChen04/Snip", "a".repeat(40), "main", async () => {
      loopCalls++
      return response(302, {}, { location: `https://api.github.com/repositories/12345/hop/${loopCalls}` })
    }),
    /unexpected redirect/,
  )
  assert.equal(loopCalls, 3)
})

test("summarizes commits main has beyond the checkout, newest first", () => {
  const commits = Array.from({ length: 7 }, (_, i) => ({ sha: `s${i}`, commit: { message: `Change ${i}\n\nbody` } }))
  const result = comparison({ status: "ahead", ahead_by: 7, commits })
  assert.equal(result.behind, 7)
  assert.equal(result.head, "s6")
  assert.deepEqual(result.commits, ["Change 6", "Change 5", "Change 4", "Change 3", "Change 2"])
  assert.equal(comparison({ status: "identical", ahead_by: 0 }).behind, 0)
  assert.deepEqual(comparison({ status: "behind", ahead_by: 0, behind_by: 3 }), { behind: 0, ahead: 3, commits: [] })
  assert.equal(comparison({ status: "diverged", ahead_by: 2 }).diverged, true)
  assert.throws(() => comparison({}))
})

test("picks the newest vX.Y.Z tag and ignores anything else", () => {
  assert.equal(newestRelease(["v0.9.0", "v0.10.0", "v0.10.0-rc.1", "beta-v0.1.38", "nightly-v0.0.25", "v1.2"]), "v0.10.0")
  assert.equal(newestRelease(["beta-v0.1.38", "nightly-v0.0.25"]), null)
})

test("offers the newest release, compared against the checkout's own remote", async t => {
  const ahead = response(200, { status: "ahead", ahead_by: 2, commits: [{ sha: "x", commit: { message: "One" } }, { sha: "y", commit: { message: "Two" } }] })
  const { updates, urls } = setup(t, { remote: "git@github.com:fork/Snip.git", tags: [{ name: "v0.1.0" }, { name: "v0.2.0" }, { name: "nightly-v0.0.30" }], reply: ahead })
  await updates.check()
  assert.equal(updates.phase, "available")
  assert.equal(updates.target, "v0.2.0")
  assert.equal(updates.behind, 2)
  assert.equal(updates.head, "y")
  assert.equal(urls[0], "https://api.github.com/repos/fork/Snip/tags?per_page=100")
  assert.equal(urls[1], `https://api.github.com/repos/fork/Snip/compare/${"a".repeat(40)}...v0.2.0`)
})

test("a checkout newer than the latest release is never offered an older one", async t => {
  const { updates } = setup(t, { reply: response(200, { status: "behind", ahead_by: 0, behind_by: 4, commits: [] }) })
  await updates.check()
  assert.equal(updates.phase, "current")
  assert.match(updates.summary, /newer than the latest release, v0\.2\.0/)
  assert.match(updates.summary, /--main/)
})

test("with no release yet there is nothing to offer, and a release checkout may be detached", async t => {
  const none = setup(t, { tags: [{ name: "beta-v0.1.38" }] })
  await none.updates.check()
  assert.equal(none.updates.phase, "current")
  assert.match(none.updates.summary, /no release yet/)
  assert.equal(none.urls.length, 1, "nothing to compare against")
  const detached = setup(t, { branch: "HEAD" })
  await detached.updates.check()
  assert.equal(detached.updates.phase, "current")
  assert.match(detached.updates.summary, /on v0\.2\.0, the latest release/)
})

test("a checkout that chose main keeps following main", async t => {
  const { updates, urls } = setup(t, { channel: "main", reply: response(200, { status: "ahead", ahead_by: 1, commits: [{ sha: "z", commit: { message: "Next" } }] }) })
  await updates.check()
  assert.equal(updates.phase, "available")
  assert.equal(updates.target, "main")
  assert.equal(urls.length, 1)
  assert.match(urls[0], /compare\/a{40}\.\.\.main$/)
  const detached = setup(t, { channel: "main", branch: "HEAD" })
  await detached.updates.check()
  assert.equal(detached.updates.phase, "unsupported")
})

test("stays quiet on other branches, unpushed commits and network failures", async t => {
  const other = setup(t, { branch: "feature" })
  await other.updates.check()
  assert.equal(other.updates.phase, "unsupported")
  assert.equal(other.urls.length, 0)
  const unknown = setup(t, { reply: response(404, {}) })
  await unknown.updates.check()
  assert.equal(unknown.updates.phase, "unsupported")
  const offline = setup(t, { reply: () => { throw new Error("offline") } })
  await offline.updates.check()
  assert.equal(offline.updates.phase, "error")
  const current = setup(t)
  await current.updates.check()
  assert.equal(current.updates.phase, "current")
  const tagsOffline = setup(t, { tags: response(503, {}) })
  await tagsOffline.updates.check()
  assert.equal(tagsOffline.updates.phase, "error")
})

test("launches the update script in Terminal with the resolved Node", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snip-source-updates-"))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const { updates } = setup(t)
  const opened = []
  await updates.launch({ directory, node: "/opt/homebrew/bin/node", open: async file => { opened.push(file); return "" } })
  const file = path.join(directory, "Update Snip.command")
  assert.deepEqual(opened, [file])
  const script = await fs.readFile(file, "utf8")
  assert.match(script, /^#!\/bin\/zsh -l\ncd '\/repo' \|\| exit 1\nexport PATH='\/opt\/homebrew\/bin':"\$PATH"\n'\/opt\/homebrew\/bin\/node' scripts\/update\.mjs --relaunch\n/)
  assert.equal((await fs.stat(file)).mode & 0o777, 0o700)
  await updates.launch({ directory, open: async () => "No application" })
  assert.equal(updates.phase, "error")
})
