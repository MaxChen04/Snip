#!/usr/bin/env node
// Runs web browser tests against prebuilt static bundles on one shared stateless HTTP server pair
// and one shared Playwright Chromium server, keeping Node's process-per-file isolation.
//
//   node web/scripts/run-browser-tests.mjs
//   node web/scripts/run-browser-tests.mjs --shard=1/4 --concurrency=4
//   node web/scripts/run-browser-tests.mjs --no-build web/tests/browser/far-view.browser.test.ts
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const here = path.dirname(fileURLToPath(import.meta.url))
const webDir = path.resolve(here, '..')
const repoDir = path.resolve(webDir, '..')
const viteBin = path.resolve(repoDir, 'node_modules/.bin/vite')
const galleryDir = path.join(webDir, 'dist-browser')
const cloudDir = path.join(webDir, 'dist-cloud-library')
const siteDir = path.join(webDir, 'dist-site')

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
}

// Measured weights (seconds) from CI run 50540578298 for LPT shard balancing.
// Unknown/new files receive a default weight and are always included automatically.
const FILE_WEIGHTS = {
  'web/tests/browser/far-view.browser.test.ts': 120,
  'web/tests/browser/search-create.browser.test.ts': 90,
  'web/tests/browser/capture-card.browser.test.ts': 62,
  'web/tests/browser/site-scope.browser.test.ts': 72,
  'web/tests/browser/home-canvas-unique.browser.test.ts': 57,
  'web/tests/browser/bottom-bar.browser.test.ts': 57,
  'web/tests/browser/page-viewer-live.browser.test.ts': 45,
  'web/tests/browser/capture-failure-readable.browser.test.ts': 43,
  'web/tests/browser/new-save-lands.browser.test.ts': 30,
  'web/tests/browser/assets-tab.browser.test.ts': 27,
  'web/tests/browser/passkeys-page.browser.test.ts': 25,
  'web/tests/browser/site-hero-inspector.browser.test.ts': 24,
  'web/tests/browser/canvas-spring.browser.test.ts': 22,
  'web/tests/browser/gallery-site-labels.browser.test.ts': 21,
  'web/tests/browser/gallery-positions.browser.test.ts': 19,
  'web/tests/browser/board-remove-vs-delete.browser.test.ts': 19,
  'web/tests/browser/view-switch.browser.test.ts': 19,
  'web/tests/browser/site-details.browser.test.ts': 18,
  'web/tests/browser/page-warnings.browser.test.ts': 16,
  'web/tests/browser/site-watch-add-flow.browser.test.ts': 15,
}
const DEFAULT_WEIGHT = 9
// Only this test uses WebKit, so pin it to shard 1 and install WebKit only there in CI.
const WEBKIT_FILES = new Set(['web/tests/browser/site-hero-inspector.browser.test.ts'])
// Heavy 2x canvas + rAF spring suite: isolate on its own shard when sharding so sibling Chromium processes cannot starve it.
const SOLO_FILES = new Set(['web/tests/browser/far-view.browser.test.ts'])

function parseArgs(argv) {
  const opts = {
    shard: null,
    concurrency: Math.max(1, Math.min(4, os.availableParallelism())),
    noBuild: false,
    files: [],
    listShards: false,
  }
  for (const arg of argv) {
    if (arg === '--no-build') opts.noBuild = true
    else if (arg === '--list-shards') opts.listShards = true
    else if (arg.startsWith('--shard=')) {
      const m = arg.slice(8).match(/^(\d+)\/(\d+)$/)
      if (!m) throw new Error(`invalid --shard value: ${arg} (expected i/k)`)
      const index = Number(m[1])
      const total = Number(m[2])
      if (total < 1 || index < 1 || index > total) throw new Error(`invalid --shard range: ${arg}`)
      opts.shard = { index, total }
    } else if (arg.startsWith('--concurrency=')) {
      opts.concurrency = Math.max(1, Number(arg.slice(14)) || 1)
    } else {
      opts.files.push(arg)
    }
  }
  return opts
}

function discoverFiles() {
  const found = []
  for (const relDir of ['web/tests/browser', 'web/tests/browser-cloud-library']) {
    const absDir = path.join(repoDir, relDir)
    if (!fs.existsSync(absDir)) continue
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.browser.test.ts')) {
        found.push(path.posix.join(relDir, entry.name))
      }
    }
  }
  return found.sort()
}

function assignShards(files, total) {
  const bins = Array.from({ length: total }, () => ({ weight: 0, files: [] }))
  const solo = total >= 2 ? files.filter((file) => SOLO_FILES.has(file)) : []
  const pool = total >= 2 ? bins.slice(0, -1) : bins
  const soloBin = total >= 2 ? bins[total - 1] : null
  if (soloBin) {
    for (const file of solo) {
      soloBin.files.push(file)
      soloBin.weight += FILE_WEIGHTS[file] ?? DEFAULT_WEIGHT
    }
  }
  const pinned = files.filter((file) => WEBKIT_FILES.has(file) && !solo.includes(file))
  const rest = files
    .filter((file) => !WEBKIT_FILES.has(file) && !solo.includes(file))
    .sort((a, b) => (FILE_WEIGHTS[b] ?? DEFAULT_WEIGHT) - (FILE_WEIGHTS[a] ?? DEFAULT_WEIGHT) || a.localeCompare(b))
  for (const file of pinned) {
    pool[0].files.push(file)
    pool[0].weight += FILE_WEIGHTS[file] ?? DEFAULT_WEIGHT
  }
  for (const file of rest) {
    pool.sort((a, b) => a.weight - b.weight)
    pool[0].files.push(file)
    pool[0].weight += FILE_WEIGHTS[file] ?? DEFAULT_WEIGHT
  }
  // Keep shard 1 holding WEBKIT_FILES deterministically after sorting.
  const webkitBinIndex = pool.findIndex((bin) => bin.files.some((file) => WEBKIT_FILES.has(file)))
  if (webkitBinIndex > 0) {
    const tmp = pool[0]
    pool[0] = pool[webkitBinIndex]
    pool[webkitBinIndex] = tmp
  }
  for (let i = 0; i < pool.length; i++) bins[i] = pool[i]
  for (const bin of bins) bin.files.sort()
  return bins
}

function runBuild(args, cwd = webDir) {
  const res = spawnSync(process.execPath, [viteBin, ...args], { cwd, stdio: 'inherit' })
  if (res.status !== 0) throw new Error(`vite build failed (${args.join(' ')})`)
}

function ensureBuilds(files) {
  const needGallery = files.some((file) => file.startsWith('web/tests/browser/') && file !== 'web/tests/browser/owner-loopback.browser.test.ts' && file !== 'web/tests/browser/site-hero-inspector.browser.test.ts')
  const needCloud = files.some((file) => file.startsWith('web/tests/browser-cloud-library/'))
  const needSite = files.some((file) => file === 'web/tests/browser/site-hero-inspector.browser.test.ts')
  // Always rebuild gallery and cloud-library bundles unless --no-build is passed so local edits are never tested stale.
  if (needGallery) {
    runBuild(['build', '--config', 'tests/browser/vite.config.mjs'])
  }
  if (needCloud) {
    runBuild(['build', '--config', 'vite.cloud-library.config.ts'])
  }
  if (needSite && (process.env.SNIP_PREBUILT_SITE !== '1' || !fs.existsSync(path.join(siteDir, 'index.html')))) {
    const res = spawnSync('npm', ['run', 'build:site'], { cwd: webDir, stdio: 'inherit' })
    if (res.status !== 0) throw new Error('npm run build:site failed')
  }
}

function startStaticServer(rootDir, { spaFallback = false, alias = {} } = {}) {
  const root = path.resolve(rootDir)
  const server = http.createServer((req, res) => {
    const rawPath = (req.url || '/').split('?')[0]
    let pathname = '/'
    try {
      pathname = decodeURIComponent(rawPath)
    } catch {
      res.writeHead(400).end()
      return
    }
    const mapped = alias[pathname] ?? pathname
    let candidate = path.resolve(root, `.${mapped === '/' ? '/index.html' : mapped}`)
    const inside = candidate === root || candidate.startsWith(root + path.sep)
    if (!inside) {
      res.writeHead(403).end()
      return
    }
    let file = null
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      file = candidate
    } else if (spaFallback && !path.extname(mapped)) {
      const indexFile = path.join(root, 'index.html')
      if (fs.existsSync(indexFile)) file = indexFile
    }
    if (!file) {
      res.writeHead(404).end('not found\n')
      return
    }
    const ext = path.extname(file).toLowerCase()
    const isImmutable = mapped.startsWith('/assets/')
    res.writeHead(200, {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    if (req.method === 'HEAD') res.end()
    else fs.createReadStream(file).pipe(res)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => {
          server.closeAllConnections?.()
          server.close(() => done())
        }),
      })
    })
  })
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const allFiles = opts.files.length ? opts.files : discoverFiles()
  if (opts.listShards && opts.shard) {
    const bins = assignShards(allFiles, opts.shard.total)
    for (const [i, bin] of bins.entries()) {
      console.log(`shard ${i + 1}/${opts.shard.total}: ${bin.files.length} files, est ${bin.weight}s`)
      for (const file of bin.files) console.log(`  ${file}`)
    }
    return
  }

  const files = opts.shard ? assignShards(allFiles, opts.shard.total)[opts.shard.index - 1].files : allFiles
  if (!files.length) throw new Error('No browser test files selected')

  if (opts.shard) {
    console.log(`browser-tests shard ${opts.shard.index}/${opts.shard.total}: ${files.length} files (concurrency=${opts.concurrency})`)
  } else {
    console.log(`browser-tests: ${files.length} files (concurrency=${opts.concurrency})`)
  }

  if (!opts.noBuild) ensureBuilds(files)

  const servers = []
  let browserServer = null
  let child = null
  const cleanup = async () => {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
    }
    if (browserServer) {
      await browserServer.close().catch(() => {})
      browserServer = null
    }
    while (servers.length) {
      await servers.pop().close().catch(() => {})
    }
  }
  const onSignal = (sig) => {
    cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143))
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  try {
    const env = { ...process.env }
    if (fs.existsSync(path.join(galleryDir, 'index.html'))) {
      const gallery = await startStaticServer(galleryDir, { spaFallback: true })
      servers.push(gallery)
      env.SNIP_TEST_GALLERY_URL = gallery.url
    }
    if (fs.existsSync(path.join(cloudDir, 'index.html'))) {
      const cloud = await startStaticServer(cloudDir, { alias: { '/cloud-library.html': '/index.html' } })
      servers.push(cloud)
      env.SNIP_TEST_CLOUD_URL = cloud.url
    }
    if (fs.existsSync(path.join(siteDir, 'index.html'))) {
      env.SNIP_PREBUILT_SITE = '1'
    }
    browserServer = await chromium.launchServer({
      headless: true,
      executablePath: process.env.CHROMIUM_PATH || undefined,
    })
    env.SNIP_TEST_BROWSER_WS = browserServer.wsEndpoint()

    const exitCode = await new Promise((resolve, reject) => {
      child = spawn(
        process.execPath,
        ['--import', 'tsx', '--test', `--test-concurrency=${opts.concurrency}`, ...files],
        { cwd: repoDir, env, stdio: 'inherit' },
      )
      child.once('error', reject)
      child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
    })
    process.exitCode = exitCode
  } finally {
    await cleanup()
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
