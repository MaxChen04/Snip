import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { SEARCH_INDEX_BUILD, SEARCH_INDEX_DROP } from "../worker/search-index"

const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, "../..")
const deploy = require(path.join(root, "desktop/provision/deploy.cjs"))
const { createWrangler } = require(path.join(root, "desktop/provision/deps.cjs"))

test("the desktop app drops the same search index the Worker builds", () => {
  assert.deepEqual(deploy.SEARCH_INDEX_DROP, SEARCH_INDEX_DROP)
})

// The real export path: wrangler's local D1 with every migration and a built search index, exported by exportLocal.
test("a library with a search index still exports for a move", { timeout: 180_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "snip-search-export-"))
  try {
    const web = path.join(dataRoot, "web")
    const config = path.join(web, "wrangler.jsonc")
    await require("node:fs/promises").mkdir(web, { recursive: true })
    await writeFile(config, JSON.stringify({
      name: "snip-export-test",
      compatibility_date: "2026-01-01",
      d1_databases: [{ binding: "DB", database_name: "snip", database_id: "00000000-0000-4000-8000-000000000001", migrations_dir: path.join(root, "web/migrations") }],
    }))
    const wrangler = createWrangler({ root })
    const run = async (args: string[]) => {
      const r = await wrangler.run([...args, "--config", config], { cwd: web })
      assert.ok(r.ok, r.output.slice(-800))
      return r
    }
    await run(["d1", "migrations", "apply", "DB", "--local"])
    await run(["d1", "execute", "DB", "--local", "--command",
      "INSERT INTO refs (id, url, domain, mode, status, created_at, updated_at) VALUES ('r1', 'https://acme.test/', 'acme.test', 'single', 'ready', '2026-01-01', '2026-01-01');" +
      "INSERT INTO pages (id, reference_id, url, path, title, ord, created_at) VALUES ('p1', 'r1', 'https://acme.test/pricing', '/pricing', 'Pricing', 0, '2026-01-01');" +
      "INSERT INTO search_vectors (page_id, kind, model, dims, scale, vec) VALUES ('p1', 'summary', 'm@1', 4, 0.01, X'01020304');"])
    await run(["d1", "execute", "DB", "--local", "--command", SEARCH_INDEX_BUILD.map((s) => `${s};`).join("\n")])

    const plain = await wrangler.run(["d1", "export", "DB", "--local", "--no-schema", "--output", path.join(dataRoot, "plain.sql"), "--config", config], { cwd: web })
    assert.equal(plain.ok, false, "wrangler refuses the index, which is why the export drops it")

    const output = path.join(dataRoot, "dump.sql")
    await deploy.exportLocal(wrangler, { dataRoot, output, config })
    const dump = await readFile(output, "utf8")
    assert.match(dump, /INSERT INTO "?pages"?.*'p1'/)
    assert.doesNotMatch(dump, /INSERT INTO "search_(docs|fts|vocab)/)
    assert.match(dump, /INSERT INTO "?search_vectors"?.*'p1'.*X'01020304'/i, "vectors are a plain table and travel with the library")
  } finally {
    await rm(dataRoot, { recursive: true, force: true })
  }
})
