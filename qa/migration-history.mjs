// Rehearse release migration histories: release-tag immutability via git, a fresh library (plus the
// renamed-migration failure check) through the installed Wrangler CLI and local D1, and every distinct
// shipped migration set upgraded to current web/migrations through in-process Miniflare D1.
// No credentials, hosted resources, or real library are used. Run after npm ci, with release tags fetched:
//   node qa/migration-history.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { migrationStatements } from '../web/tests/helpers/d1.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'web/migrations');
const wrangler = path.join(root, 'node_modules/wrangler/bin/wrangler.js');
const files = fs.readdirSync(source).filter(name => name.endsWith('.sql')).sort();
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
const read = name => fs.readFileSync(path.join(source, name), 'utf8');
const shippedAt = tag => git('ls-tree', '--name-only', tag, 'web/migrations/').map(file => path.basename(file)).filter(name => name.endsWith('.sql'));
const histories = new Map();
for (const tag of git('tag', '--list', 'v*', 'beta-v*', 'nightly-v*', '--sort=creatordate')) {
  const shipped = shippedAt(tag);
  for (const name of shipped) {
    assert.ok(files.includes(name), `${tag} shipped ${name}, which is no longer in web/migrations`);
    assert.equal(execFileSync('git', ['show', `${tag}:web/migrations/${name}`], { cwd: root, encoding: 'utf8' }), read(name), `${name} was edited after ${tag} shipped it`);
  }
  if (shipped.length && !histories.has(shipped.join())) histories.set(shipped.join(), { label: tag, shipped });
}
assert.ok(histories.size, 'No release tags: run git fetch --tags first');
// Source checkouts between releases could stop before page_text existed, with sections it must backfill.
const pageText = files.find(name => /CREATE (VIRTUAL )?TABLE page_text\b/.test(read(name)));
assert.ok(pageText, 'No migration creates page_text');
const beforePageText = files.filter(name => name < pageText);
if (!histories.has(beforePageText.join())) histories.set(beforePageText.join(), { label: 'source_before_page_text', shipped: beforePageText });
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'snip-migration-history-'));

async function assertCommon(label, initial, { apply, query }) {
  const seed = async () => {
    const has = async (table, column) => (await query(`PRAGMA table_info(${table})`)).some(row => row.name === column);
    const notes = await has('refs', 'notes');
    const sections = await has('pages', 'sections_json');
    // The app writes page_text at capture time; only a library from before that table gets it from a backfill.
    const backfill = sections && !(await query("SELECT name FROM sqlite_master WHERE type='table' AND name='page_text'")).length;
    await query(`INSERT INTO refs (id,url,domain,mode,status,created_at,updated_at${notes ? ',notes' : ''}) VALUES ('proof-ref','https://example.invalid/','example.invalid','single','ready','2026-11-13','2026-11-13'${notes ? ",'keep this note'" : ''});
      INSERT INTO pages (id,reference_id,url,path,title,created_at${sections ? ',sections_json' : ''}) VALUES ('proof-page','proof-ref','https://example.invalid/','/','Keep this page','2026-11-13'${sections ? `,'[{"kind":"hero","label":"Hero proof"}]'` : ''});`);
    return { notes, backfill };
  };
  let seeded;
  if (initial) {
    await apply(initial);
    seeded = await seed();
  }
  await apply(files);
  if (!initial) {
    seeded = await seed();
    await query("INSERT INTO page_text (page_id,reference_id,sections) VALUES ('proof-page','proof-ref','hero: Hero proof')");
  }
  const before = await query('SELECT id,name,applied_at FROM d1_migrations ORDER BY id');
  assert.deepEqual(before.map(row => row.name).sort(), files, `${label}: full filenames are recorded exactly once`);
  await apply(files);
  assert.deepEqual(await query('SELECT id,name,applied_at FROM d1_migrations ORDER BY id'), before, `${label}: repeat apply must not replay anything`);
  const [row] = await query("SELECT r.notes,p.title,t.sections FROM refs r JOIN pages p ON p.reference_id=r.id LEFT JOIN page_text t ON t.page_id=p.id WHERE r.id='proof-ref'");
  assert.equal(row?.title, 'Keep this page', `${label}: the saved page survives`);
  if (seeded.notes) assert.equal(row.notes, 'keep this note', `${label}: notes survive`);
  if (!initial || seeded.backfill) assert.equal(row.sections, 'hero: Hero proof', `${label}: sections reach page_text`);
  assert.deepEqual(await query('PRAGMA foreign_key_check'), []);
  // D1 rejects SQLite's PRAGMA integrity_check; check the supported foreign-key
  // assertion and preserved rows/schema above rather than claiming that check ran.
  return before;
}

// Exercise the real Wrangler CLI once (fresh install + repeat apply + renamed-migration rejection).
async function wranglerRehearsal(label) {
  const dir = path.join(temporary, label);
  const migrations = path.join(dir, 'migrations');
  fs.mkdirSync(migrations, { recursive: true });
  const config = path.join(dir, 'wrangler.json');
  fs.writeFileSync(config, JSON.stringify({
    name: 'snip-migration-history', compatibility_date: '2025-01-01',
    d1_databases: [{ binding: 'DB', database_name: 'snip-migration-history', database_id: '00000000-0000-0000-0000-000000000001', migrations_dir: './migrations' }],
  }));
  const copy = names => names.forEach(name => fs.copyFileSync(path.join(source, name), path.join(migrations, name)));
  async function run(args, expectFailure = false) {
    const result = await promisify(execFile)(process.execPath, [wrangler, ...args, '--local', '--config', config, '--persist-to', path.join(dir, 'state')], {
      cwd: dir, encoding: 'utf8', timeout: 90_000, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, CI: 'true', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false', XDG_CONFIG_HOME: path.join(dir, 'config'), WRANGLER_LOG_PATH: path.join(dir, 'wrangler.log') },
    }).then(({ stdout, stderr }) => ({ status: 0, stdout, stderr }), error => {
      if (typeof error.code !== 'number') throw error;
      return { status: error.code, stdout: error.stdout, stderr: error.stderr };
    });
    const output = `${result.stdout}\n${result.stderr}`;
    if (expectFailure) assert.notEqual(result.status, 0, `${label}: renamed migration unexpectedly succeeded`);
    else assert.equal(result.status, 0, `${label}: Wrangler failed\n${output}`);
    return expectFailure ? output : result.stdout;
  }
  const apply = async names => {
    copy(names);
    await run(['d1', 'migrations', 'apply', 'DB']);
  };
  const query = async sql => {
    const output = await run(['d1', 'execute', 'DB', '--command', sql, '--json']);
    return JSON.parse(output.trim())[0].results;
  };
  const before = await assertCommon(label, null, { apply, query });
  // Renaming a shipped migration makes Wrangler replay it on every existing library.
  const [first] = files;
  const renamed = first.replace(/\.sql$/, '_renamed.sql');
  fs.renameSync(path.join(migrations, first), path.join(migrations, renamed));
  const failure = await run(['d1', 'migrations', 'apply', 'DB'], true);
  assert.match(failure, /already exists|duplicate column/i);
  fs.renameSync(path.join(migrations, renamed), path.join(migrations, first));
  assert.deepEqual(await query('SELECT id,name,applied_at FROM d1_migrations ORDER BY id'), before);
  console.error(`${label}: passed (wrangler)`);
  return {
    history: label,
    engine: 'wrangler',
    migrations: before.length,
    repeatedApply: 'no-op',
    preservedLibrary: true,
    foreignKeyViolations: 0,
    renamingAppliedMigrations: 'fails as expected; recorded filenames preserved',
  };
}

// Rehearse every historical upgrade path through in-process Miniflare D1 (same workerd SQLite runtime as Wrangler local D1),
// tracking d1_migrations identically to Wrangler so we avoid spawning ~135 cold CLI subprocesses.
async function miniflareRehearsal(label, initial) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    d1Databases: ['DB'],
  }));
  try {
    const db = await mf.getD1Database('DB');
    const query = async sql => {
      const statements = migrationStatements(sql);
      if (statements.length === 1) {
        const res = await db.prepare(statements[0]).all();
        return res.results ?? [];
      }
      const res = await db.batch(statements.map(statement => db.prepare(statement)));
      return res.at(-1)?.results ?? [];
    };
    const apply = async names => {
      await db.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
      const applied = new Set(((await db.prepare('SELECT name FROM d1_migrations').all()).results ?? []).map(row => row.name));
      for (const name of names) {
        if (applied.has(name)) continue;
        const statements = migrationStatements(read(name));
        await db.batch([
          ...statements.map(statement => db.prepare(statement)),
          db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name),
        ]);
      }
    };
    const before = await assertCommon(label, initial, { apply, query });
    console.error(`${label}: passed (miniflare)`);
    return { history: label, engine: 'miniflare', migrations: before.length, repeatedApply: 'no-op', preservedLibrary: true, foreignKeyViolations: 0 };
  } finally {
    await mf.dispose();
  }
}

try {
  const upgradeEntries = [...histories.values()].map(({ label, shipped }) => [`from_${label}`, shipped]);
  const settled = [];
  // Run the single Wrangler CLI rehearsal alongside the Miniflare upgrade pool.
  const wranglerPromise = wranglerRehearsal('fresh').then(value => ({ value }), error => ({ error }));
  const queue = [...upgradeEntries];
  const miniflareWorkers = Array.from({ length: Math.min(os.availableParallelism(), queue.length) }, async () => {
    while (queue.length) {
      const [label, initial] = queue.shift();
      settled.push(await miniflareRehearsal(label, initial).then(value => ({ value }), error => ({ error })));
    }
  });
  const [wranglerOutcome] = await Promise.all([wranglerPromise, ...miniflareWorkers]);
  settled.unshift(wranglerOutcome);
  const failed = settled.filter(outcome => 'error' in outcome).map(outcome => outcome.error);
  if (failed.length) throw failed.length === 1 ? failed[0] : new AggregateError(failed, `${failed.length} migration histories failed`);
  const results = settled.map(outcome => outcome.value);
  console.log(JSON.stringify({
    engine: 'Wrangler local D1 (fresh + rename check) and Miniflare D1 (upgrade histories)',
    wrangler: JSON.parse(fs.readFileSync(path.join(root, 'node_modules/wrangler/package.json'))).version,
    results,
  }, null, 2));
} finally {
  fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
}
