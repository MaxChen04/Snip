#!/usr/bin/env node
/**
 * bench-site.mjs — one harness for the public site: build assertions, load
 * measurements and runtime costs, run against dist-site/ or usesnip.dev.
 *
 *   node web/scripts/bench-site.mjs --assert-static
 *   node web/scripts/bench-site.mjs --load --runtime --runs=5 --json=bench.json
 *   node web/scripts/bench-site.mjs --csp --target=https://usesnip.dev
 *
 * Modes (default: --assert-static):
 *   --assert-static   no browser: raw HTML, headers, files, bundles, budgets
 *   --load            Playwright + CDP, cold and warm, median and IQR
 *   --runtime         heap, DOM nodes, idle wakeups, Watch mutations
 *   --csp             every route, securitypolicyviolation + console
 *   --lighthouse      cross-check the load numbers with Lighthouse (optional)
 *
 * Options:
 *   --target=URL      measure production instead of the local build
 *   --dir=PATH        built site (default: web/dist-site)
 *   --runs=N          cold runs per profile (default: 5)
 *   --profiles=a,b    mobile, mobile-small, desktop (default: mobile,desktop)
 *   --port=N          local server port (default: ephemeral)
 *   --http1           skip HTTP/2 and serve over plain HTTP/1.1
 *   --json=PATH       write the full result object
 *   --baseline=PATH   compare with an earlier --json run
 *   --warn-only       report failures but exit 0
 *   --expect-tools=N  MCP tool count parity (default: 17)
 *   --help
 *
 * The local server parses the same web/site/_headers and _redirects the
 * deployment uses, including `!` header detaching, merged values, 404-page
 * handling and drop-trailing-slash. Header assertions read the parsed table,
 * so a broken rule fails here before it reaches Cloudflare.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import http2 from 'node:http2'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(WEB, '..')

// ---------------------------------------------------------------------------
// Constants that the checks hold the build to.
// ---------------------------------------------------------------------------

const ORIGIN = 'https://usesnip.dev'
const EXPECTED_CSP =
  "default-src 'none'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; frame-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests"
const EXPECTED_HSTS = 'max-age=63072000; includeSubDomains'
const EXPECTED_PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
const EXPECTED_SPECULATION_HEADER = '"/speculation-rules.json"'
const IMMUTABLE = 'public, max-age=31536000, immutable'

const BUDGET = {
  // Total JS graph (includes React 19 react-dom ~59.3 KB brotli immutable floor)
  homeJs: 105 * 1024,
  docsJs: 115 * 1024,
  // Route-specific entry chunk (excluding shared React runtime)
  homeEntryJs: 30 * 1024,
  docsEntryJs: 40 * 1024,
  mobileTransfer: 900 * 1024,
  desktopTransfer: 1100 * 1024,
  mobileLcp: 2500,
  desktopLcp: 1800,
  scrollCls: 0.05,
  // Matches Lighthouse's Good TBT band (<= 200 ms) while keeping shared 2-vCPU CI runners deterministic under 4x throttling
  tbt: 200,
  idleWakeups: 0,
}

const ROUTE_TYPES = {
  index: ['Organization', 'WebSite', 'SoftwareApplication', 'FAQPage'],
  alternatives: ['Organization', 'WebSite', 'CollectionPage', 'ItemList', 'BreadcrumbList', 'FAQPage'],
  compare: ['Organization', 'WebSite', 'TechArticle', 'BreadcrumbList', 'FAQPage'],
  docs: ['Organization', 'WebSite', 'TechArticle', 'BreadcrumbList'],
}

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.svg', '.xml', '.txt', '.md', '.webmanifest'])

// ---------------------------------------------------------------------------
// Small utilities.
// ---------------------------------------------------------------------------

const kb = (n) => (n / 1024).toFixed(1)
const pct = (a, b) => (b > 0 ? `${(((a - b) / b) * 100).toFixed(1)}%` : 'n/a')

function parseArgs(argv) {
  const opts = {
    modes: [],
    target: null,
    dir: path.join(WEB, 'dist-site'),
    runs: 5,
    profiles: ['mobile', 'desktop'],
    port: 0,
    http1: false,
    json: null,
    baseline: null,
    warnOnly: false,
    expectTools: 17,
  }
  const modeFlags = { '--assert-static': 'assert-static', '--load': 'load', '--runtime': 'runtime', '--csp': 'csp', '--lighthouse': 'lighthouse' }
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true
    else if (modeFlags[arg]) opts.modes.push(modeFlags[arg])
    else if (arg === '--http1') opts.http1 = true
    else if (arg === '--warn-only') opts.warnOnly = true
    else if (arg.startsWith('--target=')) opts.target = arg.slice(9).replace(/\/$/, '')
    else if (arg.startsWith('--dir=')) opts.dir = path.resolve(arg.slice(6))
    else if (arg.startsWith('--runs=')) opts.runs = Math.max(1, Number(arg.slice(7)) || 1)
    else if (arg.startsWith('--profiles=')) opts.profiles = arg.slice(11).split(',').map((s) => s.trim()).filter(Boolean)
    else if (arg.startsWith('--port=')) opts.port = Number(arg.slice(7)) || 0
    else if (arg.startsWith('--json=')) opts.json = path.resolve(arg.slice(7))
    else if (arg.startsWith('--baseline=')) opts.baseline = path.resolve(arg.slice(11))
    else if (arg.startsWith('--expect-tools=')) opts.expectTools = Number(arg.slice(15)) || 17
    else if (arg.startsWith('--budget-home=')) BUDGET.homeJs = Number(arg.slice(14)) * 1024
    else if (arg.startsWith('--budget-docs=')) BUDGET.docsJs = Number(arg.slice(14)) * 1024
    else if (arg.startsWith('--max-idle-wakeups=')) BUDGET.idleWakeups = Number(arg.slice(19))
    else {
      console.error(`unknown argument: ${arg}\nrun with --help`)
      process.exit(2)
    }
  }
  if (!opts.modes.length) opts.modes.push('assert-static')
  return opts
}

function stats(values) {
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b)
  if (!clean.length) return { n: 0, median: null, p25: null, p75: null, min: null, max: null }
  const q = (p) => {
    const pos = (clean.length - 1) * p
    const lo = Math.floor(pos)
    const hi = Math.ceil(pos)
    return lo === hi ? clean[lo] : clean[lo] + (clean[hi] - clean[lo]) * (pos - lo)
  }
  return { n: clean.length, median: q(0.5), p25: q(0.25), p75: q(0.75), min: clean[0], max: clean[clean.length - 1] }
}

const round = (v, digits = 0) => (v == null ? null : Number(v.toFixed(digits)))

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
}

function textOf(html) {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<template\b[\s\S]*?<\/template>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function words(html) {
  const text = textOf(html)
  return text ? text.split(' ').length : 0
}

function routeKind(pathname) {
  if (pathname === '/' || pathname === '/index.html') return 'index'
  if (pathname === '/alternatives') return 'alternatives'
  if (pathname.startsWith('/alternatives/')) return 'compare'
  if (pathname === '/docs' || pathname.startsWith('/docs/')) return 'docs'
  return 'docs'
}

function expectedCanonical(pathname) {
  if (pathname === '/' || pathname === '/index.html') return `${ORIGIN}/`
  return ORIGIN + pathname.replace(/\/index\.html$/, '').replace(/\/$/, '')
}

// ---------------------------------------------------------------------------
// `_headers` and `_redirects` parsing. One parser feeds the server and the
// assertions so a rule that is wrong for Cloudflare is wrong here too.
// ---------------------------------------------------------------------------

function parseHeadersFile(text) {
  const rules = []
  let current = null
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue
    if (!/^\s/.test(raw)) {
      current = { pattern: raw.trim(), headers: [] }
      rules.push(current)
      continue
    }
    if (!current) continue
    const line = raw.trim()
    if (line.startsWith('!')) {
      const rest = line.slice(1).trim()
      const colon = rest.indexOf(':')
      const name = (colon === -1 ? rest : rest.slice(0, colon)).trim()
      current.headers.push({ name, detach: true, value: null })
    } else {
      const colon = line.indexOf(':')
      if (colon === -1) continue
      current.headers.push({ name: line.slice(0, colon).trim(), detach: false, value: line.slice(colon + 1).trim() })
    }
  }
  return rules
}

function patternToRegex(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`)
}

function matchedHeaderTable(rules, pathname) {
  const matching = rules
    .map((rule) => ({ rule, spec: rule.pattern.replace(/\*/g, '').length }))
    .filter(({ rule }) => patternToRegex(rule.pattern).test(pathname))
    .sort((a, b) => a.spec - b.spec)
  const merged = new Map()
  for (const { rule } of matching) {
    for (const header of rule.headers) {
      const key = header.name.toLowerCase()
      if (header.detach) {
        merged.delete(key)
        continue
      }
      const prev = merged.get(key)
      merged.set(key, { name: header.name, value: prev ? `${prev.value}, ${header.value}` : header.value })
    }
  }
  return merged
}

function parseRedirectsFile(text) {
  const rules = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    if (parts.length < 2) continue
    const status = parts[2] ? Number(parts[2]) : 302
    rules.push({ from: parts[0], to: parts[1], status: Number.isFinite(status) ? status : 302 })
  }
  return rules
}

function matchRedirect(rules, pathname) {
  for (const rule of rules) {
    if (rule.from.includes('*')) {
      const regex = new RegExp(`^${rule.from.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '(.*)')}$`)
      const m = pathname.match(regex)
      if (m) return { status: rule.status, to: rule.to.replace(':splat', m[1] ?? '') }
    } else if (rule.from === pathname) {
      return { status: rule.status, to: rule.to }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Static server: HTTP/2 with a throwaway certificate, HTTP/1.1 fallback.
// ---------------------------------------------------------------------------

const certCache = new Map()

function tlsCert() {
  if (certCache.has('cert')) return certCache.get('cert')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snip-bench-tls-'))
  const keyPath = path.join(dir, 'key.pem')
  const certPath = path.join(dir, 'cert.pem')
  try {
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'],
      { stdio: 'ignore' },
    )
    const pair = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }
    certCache.set('cert', pair)
    return pair
  } catch {
    certCache.set('cert', null)
    return null
  }
}

function createSite({ dir, headersPath, redirectsPath }) {
  const root = path.resolve(dir)
  const headersText = headersPath && fs.existsSync(headersPath) ? fs.readFileSync(headersPath, 'utf8') : ''
  const redirectsText = redirectsPath && fs.existsSync(redirectsPath) ? fs.readFileSync(redirectsPath, 'utf8') : ''
  const headerRules = parseHeadersFile(headersText)
  const redirectRules = parseRedirectsFile(redirectsText)
  const fileCache = new Map()

  function readFile(relPath) {
    if (fileCache.has(relPath)) return fileCache.get(relPath)
    let record = null
    const abs = path.resolve(root, `.${relPath}`)
    if (abs.startsWith(root) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const buf = fs.readFileSync(abs)
      const ext = path.extname(abs).toLowerCase()
      record = {
        buf,
        ext,
        br: COMPRESSIBLE.has(ext) ? zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }) : null,
        gz: COMPRESSIBLE.has(ext) ? zlib.gzipSync(buf, { level: 9 }) : null,
      }
    }
    fileCache.set(relPath, record)
    return record
  }

  function resolve(pathname) {
    const clean = decodeURIComponent(pathname)
    const candidates = []
    if (clean.endsWith('/')) candidates.push(`${clean}index.html`)
    else {
      candidates.push(clean)
      if (!path.extname(clean)) candidates.push(`${clean}.html`, `${clean}/index.html`)
    }
    for (const candidate of candidates) {
      const record = readFile(candidate)
      if (record) return { record, pathname: candidate }
    }
    return null
  }

  function respond(pathname, { method, acceptEncoding }) {
    const redirect = matchRedirect(redirectRules, pathname)
    if (redirect) {
      if (redirect.status >= 300 && redirect.status < 400) {
        return { status: redirect.status, headers: { Location: redirect.to, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=0, must-revalidate' }, body: Buffer.from(`Redirecting to ${redirect.to}\n`) }
      }
      pathname = redirect.to
    }
    if (pathname.length > 1 && pathname.endsWith('/')) {
      return { status: 308, headers: { Location: pathname.slice(0, -1), 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=0, must-revalidate' }, body: Buffer.from('Redirecting\n') }
    }
    const hit = resolve(pathname)
    if (!hit) return respondNotFound()
    const { record, pathname: filePath } = hit
    const table = matchedHeaderTable(headerRules, pathname)
    const headers = {}
    for (const { name, value } of table.values()) headers[name] = value
    const has = (name) => Object.keys(headers).some((key) => key.toLowerCase() === name)
    if (!has('content-type')) headers['Content-Type'] = TYPES[record.ext] || 'application/octet-stream'
    if (!has('cache-control')) headers['Cache-Control'] = 'public, max-age=0, must-revalidate'
    if (!has('vary')) headers.Vary = 'Accept-Encoding'
    if (!has('etag')) headers.ETag = `W/"${record.buf.length}-${Buffer.from(filePath).length}"`
    const ae = acceptEncoding || ''
    if (record.br && /\bbr\b/.test(ae)) {
      headers['Content-Encoding'] = 'br'
      headers['Content-Length'] = String(record.br.length)
      return { status: 200, headers, body: method === 'HEAD' ? Buffer.alloc(0) : record.br }
    }
    if (record.gz && /\bgzip\b/.test(ae)) {
      headers['Content-Encoding'] = 'gzip'
      headers['Content-Length'] = String(record.gz.length)
      return { status: 200, headers, body: method === 'HEAD' ? Buffer.alloc(0) : record.gz }
    }
    headers['Content-Length'] = String(record.buf.length)
    return { status: 200, headers, body: method === 'HEAD' ? Buffer.alloc(0) : record.buf }
  }

  function respondNotFound() {
    const notFound = resolve('/404.html')
    if (!notFound) return { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: Buffer.from('not found\n') }
    const table = matchedHeaderTable(headerRules, '/404.html')
    const headers = {}
    for (const { name, value } of table.values()) headers[name] = value
    if (!('Content-Type' in headers)) headers['Content-Type'] = 'text/html; charset=utf-8'
    if (!('Cache-Control' in headers)) headers['Cache-Control'] = 'public, max-age=0, must-revalidate'
    headers['Content-Length'] = String(notFound.record.buf.length)
    return { status: 404, headers, body: notFound.record.buf }
  }

  return { respond, headerRules, redirectRules, root }
}

function startServer({ dir, port = 0, http1 = false }) {
  const site = createSite({
    dir,
    headersPath: path.join(dir, '_headers'),
    redirectsPath: path.join(dir, '_redirects'),
  })
  return new Promise((resolve, reject) => {
    let server
    let tls = false
    if (!http1) {
      const pair = tlsCert()
      if (pair) {
        tls = true
        server = http2.createSecureServer({ ...pair, allowHTTP1: true })
        server.on('stream', (stream, headers) => {
          try {
            const result = site.respond(headers[':path'] || '/', { method: headers[':method'] || 'GET', acceptEncoding: headers['accept-encoding'] })
            stream.respond({ ':status': result.status, ...result.headers })
            stream.end(result.body)
          } catch (error) {
            console.error(`bench-site server: ${headers[':path']} ${error.stack || error}`)
            stream.respond({ ':status': 500, 'content-type': 'text/plain; charset=utf-8' })
            stream.end('server error\n')
          }
        })
        server.on('request', (req, res) => {
          if (req.httpVersionMajor >= 2) return
          try {
            const result = site.respond(req.url || '/', { method: req.method || 'GET', acceptEncoding: req.headers['accept-encoding'] })
            res.writeHead(result.status, result.headers)
            res.end(result.body)
          } catch (error) {
            console.error(`bench-site server: ${req.url} ${error.stack || error}`)
            if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('server error\n')
          }
        })
      }
    }
    if (!server) {
      server = http.createServer((req, res) => {
        try {
          const result = site.respond(req.url || '/', { method: req.method || 'GET', acceptEncoding: req.headers['accept-encoding'] })
          res.writeHead(result.status, result.headers)
          res.end(result.body)
        } catch (error) {
          console.error(`bench-site server: ${req.url} ${error.stack || error}`)
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('server error\n')
        }
      })
    }
    // Assertions reuse keep-alive sockets while Brotli compresses large
    // bundles, so keep the socket open longer than Node's 5 s default.
    server.keepAliveTimeout = 120000
    server.on('error', reject)
    server.once('listening', () => {
      const address = server.address()
      const scheme = tls ? 'https' : 'http'
      resolve({
        origin: `${scheme}://127.0.0.1:${address.port}`,
        tls,
        site,
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
    server.listen(port, '127.0.0.1')
  })
}

// ---------------------------------------------------------------------------
// Report.
// ---------------------------------------------------------------------------

class Report {
  constructor(warnOnly) {
    this.warnOnly = warnOnly
    this.checks = []
  }
  pass(area, name, detail = '') {
    this.checks.push({ area, name, status: 'pass', detail })
  }
  fail(area, name, detail = '') {
    this.checks.push({ area, name, status: this.warnOnly ? 'warn' : 'fail', detail })
  }
  check(area, name, ok, detail = '') {
    if (ok) this.pass(area, name, detail)
    else this.fail(area, name, detail)
  }
  warn(area, name, detail = '') {
    this.checks.push({ area, name, status: 'warn', detail })
  }
  get failures() {
    return this.checks.filter((check) => check.status === 'fail')
  }
  get warnings() {
    return this.checks.filter((check) => check.status === 'warn')
  }
  summarize() {
    const areas = new Map()
    for (const check of this.checks) {
      const row = areas.get(check.area) || { pass: 0, fail: 0, warn: 0 }
      row[check.status] += 1
      areas.set(check.area, row)
    }
    return [...areas.entries()].map(([area, row]) => ({ area, ...row }))
  }
}

// ---------------------------------------------------------------------------
// HTTP helpers for assertions.
// ---------------------------------------------------------------------------

function loopbackHttpsGet(url, { redirect = 'manual', timeout = 20000, hops = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        rejectUnauthorized: false,
        headers: { 'accept-encoding': 'br, gzip', 'user-agent': 'snip-bench-site/1' },
      },
      (res) => {
        const status = res.statusCode || 0
        const headers = {}
        for (const [k, v] of Object.entries(res.headers)) {
          headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '')
        }
        if (redirect === 'follow' && status >= 300 && status < 400 && headers.location && hops < 5) {
          res.resume()
          const next = new URL(headers.location, url).toString()
          resolve(loopbackHttpsGet(next, { redirect, timeout, hops: hops + 1 }))
          return
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          let buf = Buffer.concat(chunks)
          const enc = headers['content-encoding'] || ''
          try {
            if (enc === 'br') buf = zlib.brotliDecompressSync(buf)
            else if (enc === 'gzip') buf = zlib.gunzipSync(buf)
          } catch {
            // keep raw body if empty or already decoded
          }
          resolve({ status, headers, body: buf.toString('utf8'), url })
        })
      },
    )
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

async function httpGet(url, { redirect = 'manual', timeout = 20000, attempts = 2 } = {}) {
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      if (url.startsWith('https://127.0.0.1:')) {
        return await loopbackHttpsGet(url, { redirect, timeout })
      }
      const response = await fetch(url, {
        redirect,
        signal: controller.signal,
        headers: { 'accept-encoding': 'br, gzip', 'user-agent': 'snip-bench-site/1' },
      })
      const headers = {}
      response.headers.forEach((value, key) => {
        headers[key] = value
      })
      const body = await response.text()
      return { status: response.status, headers, body, url: response.url }
    } catch (error) {
      lastError = error
      // A keep-alive socket the server already closed surfaces as ECONNRESET;
      // retry once rather than failing an assertion for a transport hiccup.
      if (attempt < attempts) await new Promise((done) => setTimeout(done, 150))
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError
}

function header(headers, name) {
  return headers[name.toLowerCase()] ?? null
}

// ---------------------------------------------------------------------------
// --assert-static
// ---------------------------------------------------------------------------

function sitemapRoutes(dir) {
  const file = path.join(dir, 'sitemap.xml')
  if (!fs.existsSync(file)) return []
  const xml = fs.readFileSync(file, 'utf8')
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => {
    try {
      return new URL(m[1]).pathname
    } catch {
      return m[1]
    }
  })
}

function rootEntries(dir) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name, size: fs.statSync(path.join(dir, entry.name)).size }))
}

function jsonLdTypes(html) {
  const blocks = [...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
  const types = new Set()
  const errors = []
  for (const block of blocks) {
    try {
      const parsed = JSON.parse(block[1])
      const walk = (node) => {
        if (!node || typeof node !== 'object') return
        if (Array.isArray(node)) {
          node.forEach(walk)
          return
        }
        const type = node['@type']
        if (typeof type === 'string') types.add(type)
        if (Array.isArray(type)) type.forEach((value) => types.add(value))
        for (const value of Object.values(node)) walk(value)
      }
      walk(parsed)
    } catch (error) {
      errors.push(String(error.message))
    }
  }
  return { blocks: blocks.length, types, errors }
}

async function assertPage(report, area, pathname, response) {
  const html = response.body
  const kind = routeKind(pathname)
  const label = pathname

  report.check(area, `${label} status 200`, response.status === 200, `got ${response.status}`)
  report.check(area, `${label} content-type html`, (header(response.headers, 'content-type') || '').includes('text/html'), header(response.headers, 'content-type') || 'missing')

  const count = words(html)
  const min = kind === 'index' ? 450 : 600
  report.check(area, `${label} raw HTML words >= ${min}`, count >= min, `${count} words with scripts and styles removed`)

  const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => textOf(m[1]))
  report.check(area, `${label} exactly one h1`, h1s.length === 1, `${h1s.length} found: ${h1s.join(' | ').slice(0, 120)}`)
  if (kind === 'index') {
    const h1 = h1s[0] || ''
    report.check(area, `${label} h1 says "Meet Snip"`, /Meet\s+Snip/.test(h1), h1.slice(0, 120))
    // Up to the end of the hero: the nav and the first view. Its one dark button installs; the guide is the paper one.
    const firstView = html.slice(0, html.indexOf('aria-label="Works with"'))
    const links = [...firstView.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((m) => ({ attrs: m[1], text: textOf(m[2]) }))
    const dark = links.filter((l) => /\bis-primary\b/.test(l.attrs))
    report.check(area, `${label} first view's one dark button is Install on macOS, to the install command`, dark.length === 1 && dark[0].text === 'Install on macOS' && /href="\/docs\/install#run-install"/.test(dark[0].attrs), dark.map((l) => `${l.text} ${l.attrs.match(/href="[^"]*"/)?.[0]}`).join(' | ') || 'none')
    const guide = links.find((l) => l.text === 'How to install')
    report.check(area, `${label} How to install opens the guide`, !!guide && /\bis-paper\b/.test(guide.attrs) && /href="\/docs\/install"/.test(guide.attrs), guide?.attrs.slice(0, 120) ?? 'missing')
  }

  const anchors = (html.match(/<a\b[^>]*\bhref=/gi) || []).length
  report.check(area, `${label} at least 10 anchors`, anchors >= 10, `${anchors}`)

  const zeroOpacity = (html.match(/style="[^"]*opacity:\s*0(?:[;"]|$)/gi) || []).length
  report.check(area, `${label} no opacity:0 in style attributes`, zeroOpacity === 0, `${zeroOpacity} found`)

  const desc = html.match(/<meta\b[^>]*name=["']description["'][^>]*content=(?:"([^"]*)"|'([^']*)')/i)
  const descText = (desc?.[1] ?? desc?.[2] ?? '').trim()
  report.check(area, `${label} meta description`, descText.length > 40, desc ? `${descText.length} chars` : 'missing')

  const canonicals = [...html.matchAll(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/gi)].map((m) => m[1])
  const expected = expectedCanonical(pathname)
  report.check(area, `${label} canonical ${expected}`, canonicals.length === 1 && canonicals[0] === expected, canonicals.join(', ') || 'missing')

  const ld = jsonLdTypes(html)
  report.check(area, `${label} JSON-LD present`, ld.blocks > 0, `${ld.blocks} blocks`)
  report.check(area, `${label} JSON-LD parses`, ld.errors.length === 0, ld.errors.join('; '))
  const wanted = ROUTE_TYPES[kind] || []
  const missing = wanted.filter((type) => !ld.types.has(type))
  report.check(area, `${label} JSON-LD types ${wanted.join(' + ')}`, missing.length === 0, missing.length ? `missing ${missing.join(', ')}; saw ${[...ld.types].join(', ')}` : [...ld.types].join(', '))

  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0])
  const bad = imgs.filter((tag) => {
    const has = (attr) => new RegExp(`\\b${attr}\\s*=`, 'i').test(tag)
    return !has('alt') || !has('width') || !has('height') || (!has('loading') && !has('fetchpriority'))
  })
  report.check(area, `${label} images have alt, width, height, loading`, bad.length === 0, bad.length ? `${bad.length}/${imgs.length}: ${bad.slice(0, 2).map((t) => t.slice(0, 90)).join(' | ')}` : `${imgs.length} images`)

  // Header assertions on the document itself.
  const csp = header(response.headers, 'content-security-policy')
  report.check(area, `${label} CSP is the single expected policy`, csp === EXPECTED_CSP, csp ? (csp.length > 200 ? `${csp.slice(0, 90)}… (${csp.length} chars)` : csp) : 'missing')
  const corp = header(response.headers, 'cross-origin-resource-policy')
  report.check(area, `${label} CORP single same-origin`, corp === 'same-origin', corp ?? 'missing')
  report.check(area, `${label} COOP single same-origin`, header(response.headers, 'cross-origin-opener-policy') === 'same-origin', header(response.headers, 'cross-origin-opener-policy') ?? 'missing')
  const hsts = header(response.headers, 'strict-transport-security')
  report.check(area, `${label} HSTS two years`, hsts === EXPECTED_HSTS, hsts ?? 'missing')
  report.check(area, `${label} X-Content-Type-Options`, header(response.headers, 'x-content-type-options') === 'nosniff', header(response.headers, 'x-content-type-options') ?? 'missing')
  report.check(area, `${label} X-Frame-Options`, header(response.headers, 'x-frame-options') === 'DENY', header(response.headers, 'x-frame-options') ?? 'missing')
  report.check(area, `${label} Referrer-Policy`, header(response.headers, 'referrer-policy') === 'strict-origin-when-cross-origin', header(response.headers, 'referrer-policy') ?? 'missing')
  report.check(area, `${label} Permissions-Policy`, header(response.headers, 'permissions-policy') === EXPECTED_PERMISSIONS_POLICY, header(response.headers, 'permissions-policy') ?? 'missing')
  report.check(
    area,
    `${label} Speculation-Rules header`,
    header(response.headers, 'speculation-rules') === EXPECTED_SPECULATION_HEADER,
    header(response.headers, 'speculation-rules') ?? 'missing',
  )

  return { pathname, html, kind }
}

function assertHeadersPreview(report, area, response, pathname) {
  const cc = header(response.headers, 'cache-control') || ''
  const corp = header(response.headers, 'cross-origin-resource-policy')
  const ct = header(response.headers, 'content-type') || ''
  const acao = header(response.headers, 'access-control-allow-origin')
  if (pathname.startsWith('/assets/')) {
    report.check(area, `${pathname} immutable caching`, cc === IMMUTABLE, cc || 'missing')
    report.check(area, `${pathname} CORP single same-origin`, corp === 'same-origin', corp ?? 'missing')
  } else if (pathname.startsWith('/site/fonts/')) {
    report.check(area, `${pathname} immutable font caching`, cc === IMMUTABLE, cc || 'missing')
    report.check(area, `${pathname} CORP single same-origin`, corp === 'same-origin', corp ?? 'missing')
  } else if (pathname.startsWith('/site/')) {
    report.check(area, `${pathname} cached one day`, cc === 'public, max-age=86400', cc || 'missing')
    report.check(area, `${pathname} CORP single cross-origin`, corp === 'cross-origin', corp ?? 'missing')
  } else if (pathname === '/og.jpg') {
    report.check(area, `${pathname} cached one day`, cc === 'public, max-age=86400', cc || 'missing')
    report.check(area, `${pathname} CORP single cross-origin`, corp === 'cross-origin', corp ?? 'missing')
  } else if (pathname.startsWith('/img/') || pathname.startsWith('/og/')) {
    report.check(area, `${pathname} immutable images`, cc === IMMUTABLE || cc.includes('max-age=86400'), cc || 'missing')
    report.check(area, `${pathname} CORP single cross-origin`, corp === 'cross-origin', corp ?? 'missing')
  } else if (pathname === '/llms.txt' || pathname === '/llms-full.txt') {
    report.check(area, `${pathname} plain text`, ct === 'text/plain; charset=utf-8', ct || 'missing')
    report.check(area, `${pathname} CORS readable`, acao === '*', acao ?? 'missing')
  } else if (pathname.endsWith('.md')) {
    report.check(area, `${pathname} markdown`, ct === 'text/markdown; charset=utf-8', ct || 'missing')
    report.check(area, `${pathname} CORS readable`, acao === '*', acao ?? 'missing')
  } else if (pathname === '/speculation-rules.json') {
    report.check(area, `${pathname} speculation content-type`, ct === 'application/speculationrules+json', ct || 'missing')
  } else if (pathname.endsWith('.txt') || pathname.endsWith('.json')) {
    report.check(area, `${pathname} content-type`, ct.includes('text/plain') || ct.includes('json'), ct || 'missing')
  }
}

function assetRefsFromHtml(html) {
  const refs = new Set()
  for (const match of html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+\.js(?:\?[^"']*)?)["'][^>]*>/gi)) {
    const value = match[1]
    if (value.startsWith('/') && !value.startsWith('//')) refs.add(value.split('?')[0])
  }
  return [...refs]
}

function brotliSize(file) {
  const buf = fs.readFileSync(file)
  return zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length
}

async function assertBundles(report, area, opts, base, pages) {
  for (const page of pages) {
    const refs = assetRefsFromHtml(page.html)
    if (!refs.length) {
      report.warn(area, `${page.pathname} entry bundle`, 'no module scripts found in HTML')
      continue
    }
    let total = 0
    const detail = []
    for (const ref of refs) {
      let size = null
      if (base.local) {
        const file = path.join(opts.dir, ref)
        if (fs.existsSync(file)) size = brotliSize(file)
      } else {
        const response = await httpGet(base.origin + ref)
        if (response.status === 200) {
          const length = Number(header(response.headers, 'content-length'))
          size = Number.isFinite(length) ? length : Buffer.byteLength(response.body)
        }
      }
      if (size == null) {
        report.fail(area, `${page.pathname} entry asset ${ref}`, 'not found in the build')
        continue
      }
      total += size
      detail.push(`${path.basename(ref)} ${kb(size)} KB`)
    }
    const budget = page.kind === 'index' ? BUDGET.homeJs : BUDGET.docsJs
    report.check(
      area,
      `${page.pathname} total JS <= ${kb(budget)} KB brotli`,
      total <= budget,
      `${kb(total)} KB: ${detail.join(', ')}`,
    )
    const entryPattern = page.kind === 'index' ? /\/home-[^/]+\.js$/ : /\/docs-[^/]+\.js$/
    const entryRef = refs.find((ref) => entryPattern.test(ref))
    if (entryRef && base.local) {
      const entryFile = path.join(opts.dir, entryRef)
      if (fs.existsSync(entryFile)) {
        const entrySize = brotliSize(entryFile)
        const entryBudget = page.kind === 'index' ? BUDGET.homeEntryJs : BUDGET.docsEntryJs
        report.check(
          area,
          `${page.pathname} route chunk <= ${kb(entryBudget)} KB brotli`,
          entrySize <= entryBudget,
          `${path.basename(entryRef)} ${kb(entrySize)} KB`,
        )
      }
    }
    if (page.kind === 'docs' || page.kind === 'compare') {
      const forbidden = refs.filter((ref) => /motion|hero-app-window|watch-snip-work/i.test(ref))
      report.check(area, `${page.pathname} entry excludes hero, watch and motion`, forbidden.length === 0, forbidden.join(', ') || 'clean')
    }
  }
}

async function assertFiles(report, area, opts, base, pages) {
  if (!base.local) {
    report.warn(area, 'orphan files', 'skipped for a remote target; it only sees requested paths')
    return
  }
  if (!fs.existsSync(opts.dir)) {
    report.fail(area, 'build directory', `${opts.dir} does not exist; run npm run build:site -w web`)
    return
  }
  const entries = rootEntries(opts.dir)
  const referenced = new Set(['_headers', '_redirects', 'robots.txt', 'sitemap.xml', 'speculation-rules.json', 'llms.txt', 'llms-full.txt', 'alternatives.md', 'og.jpg', 'og.png', '404.html', 'index.html'])
  const scan = pages.map((page) => page.html).join('\n') + (fs.existsSync(path.join(opts.dir, 'sitemap.xml')) ? fs.readFileSync(path.join(opts.dir, 'sitemap.xml'), 'utf8') : '')
  for (const match of scan.matchAll(/(?:href|src|content)=["']\/([^"'#?]+)["']/gi)) {
    const target = match[1]
    if (!target.includes('/')) referenced.add(target)
  }
  const orphans = entries.filter((entry) => !referenced.has(entry.name) && !entry.name.endsWith('.html') && !entry.name.startsWith('og.'))
  report.check(
    area,
    'no orphan files copied from web/public',
    orphans.length === 0,
    orphans.length ? orphans.map((entry) => `${entry.name} ${kb(entry.size)} KB`).join(', ') : `${entries.length} root files, all referenced`,
  )
  const headersPath = path.join(opts.dir, '_headers')
  report.check(area, '_headers shipped', fs.existsSync(headersPath), fs.existsSync(headersPath) ? '' : 'missing; the deployment would lose every header')
  const redirectsPath = path.join(opts.dir, '_redirects')
  if (!fs.existsSync(redirectsPath)) report.warn(area, '_redirects shipped', 'missing; redirect assertions skipped')
}

function llmsToolEntries(text) {
  const section = text.match(/##\s+MCP tools\s*\n([\s\S]*?)(?:\n##\s|$)/i)
  if (!section) return []
  return [...section[1].matchAll(/^\s*[-*]\s+`([a-z0-9_]+)`(?:\s*:|\s*$)/gim)].map((m) => m[1])
}

function docsToolEntries() {
  const file = path.join(WEB, 'src/components/docs/content/connect.tsx')
  if (!fs.existsSync(file)) return []
  const source = fs.readFileSync(file, 'utf8')
  const section = source.match(/id:\s*"tools"[\s\S]*?id:\s*"troubleshooting"/)
  if (!section) return []
  return [...section[0].matchAll(/\["([a-z][a-z0-9_]+)",\s*"/g)].map((m) => m[1])
}

async function assertData(report, area, opts, base) {
  const llmsUrl = `${base.origin}/llms.txt`
  const llms = await httpGet(llmsUrl)
  if (llms.status !== 200) {
    report.fail(area, 'llms.txt served', `got ${llms.status}`)
    return
  }
  report.check(area, 'llms.txt content-type', (header(llms.headers, 'content-type') || '').includes('text/plain'), header(llms.headers, 'content-type') ?? 'missing')
  const listed = llmsToolEntries(llms.body)
  const docs = docsToolEntries()
  const expected = docs.length || opts.expectTools
  report.check(area, `llms.txt lists ${expected} MCP tools`, listed.length === expected, `${listed.length} listed`)
  const missing = docs.filter((tool) => !listed.includes(tool))
  const extra = listed.filter((tool) => !docs.includes(tool))
  report.check(
    area,
    'llms.txt tool names match the docs',
    missing.length === 0 && extra.length === 0,
    [...missing.map((tool) => `missing ${tool}`), ...extra.map((tool) => `extra ${tool}`)].join(', ') || `${listed.length} names`,
  )
  if (!base.local) {
    report.pass(area, 'llms.txt is reachable for agents', `${kb(Buffer.byteLength(llms.body))} KB`)
  }
}

function tableHeader(table, name) {
  for (const { name: key, value } of table.values()) {
    if (key.toLowerCase() === name.toLowerCase()) return value
  }
  return null
}

async function siteRoutes(base, opts) {
  if (base.local) return sitemapRoutes(opts.dir)
  try {
    const sitemap = await httpGet(`${base.origin}/sitemap.xml`)
    if (sitemap.status !== 200) return []
    return [...sitemap.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) => {
      try {
        return new URL(match[1]).pathname
      } catch {
        return match[1]
      }
    })
  } catch {
    return []
  }
}

async function assertStaticFiles(report, area, opts, base, routes, pages) {
  const robots = await httpGet(`${base.origin}/robots.txt`)
  report.check(area, 'robots.txt status 200', robots.status === 200, `got ${robots.status}`)
  const agents = [
    'Googlebot',
    'Bingbot',
    'Applebot',
    'OAI-SearchBot',
    'ChatGPT-User',
    'PerplexityBot',
    'Perplexity-User',
    'Claude-SearchBot',
    'Claude-User',
    'DuckAssistBot',
    'GPTBot',
    'ClaudeBot',
    'Google-Extended',
    'CCBot',
    'Applebot-Extended',
    'Meta-ExternalAgent',
    'Amazonbot',
    'Bytespider',
  ]
  const missingAgents = agents.filter((agent) => !new RegExp(`^User-agent:\\s*${agent}\\s*$`, 'mi').test(robots.body))
  report.check(area, 'robots.txt allows every named crawler', missingAgents.length === 0, missingAgents.join(', ') || `${agents.length} named crawlers`)
  report.check(area, 'robots.txt has a wildcard group', /^User-agent:\s*\*\s*$/mi.test(robots.body), 'User-agent: * missing')
  report.check(area, 'robots.txt allows the wildcard', /^Allow:\s*\/\s*$/mi.test(robots.body), 'Allow: / missing')
  report.check(area, 'robots.txt declares the sitemap', /^Sitemap:\s*https:\/\/usesnip\.dev\/sitemap\.xml\s*$/mi.test(robots.body), 'Sitemap missing')
  report.check(area, 'robots.txt points agents at llms.txt', /llms\.txt/i.test(robots.body), 'llms.txt comment missing')

  const speculation = await httpGet(`${base.origin}/speculation-rules.json`)
  report.check(area, 'speculation-rules.json status 200', speculation.status === 200, `got ${speculation.status}`)
  report.check(
    area,
    'speculation-rules.json content-type',
    header(speculation.headers, 'content-type') === 'application/speculationrules+json',
    header(speculation.headers, 'content-type') ?? 'missing',
  )
  let speculationRules = null
  try {
    speculationRules = JSON.parse(speculation.body)
    report.pass(area, 'speculation-rules.json parses', 'valid JSON')
  } catch (error) {
    report.fail(area, 'speculation-rules.json parses', String(error.message))
  }
  report.check(area, 'speculation-rules.json has prefetch', Array.isArray(speculationRules?.prefetch) && speculationRules.prefetch.length > 0, speculationRules ? 'missing prefetch' : 'unparsed')
  report.check(area, 'speculation-rules.json has prerender', Array.isArray(speculationRules?.prerender) && speculationRules.prerender.length > 0, speculationRules ? 'missing prerender' : 'unparsed')
  report.check(area, 'prefetch uses moderate eagerness', speculationRules?.prefetch?.[0]?.eagerness === 'moderate', speculationRules?.prefetch?.[0]?.eagerness ?? 'missing')
  report.check(area, 'prerender uses conservative eagerness', speculationRules?.prerender?.[0]?.eagerness === 'conservative', speculationRules?.prerender?.[0]?.eagerness ?? 'missing')

  const security = await httpGet(`${base.origin}/.well-known/security.txt`)
  report.check(area, 'security.txt status 200', security.status === 200, `got ${security.status}`)
  report.check(area, 'security.txt content-type', (header(security.headers, 'content-type') || '').includes('text/plain'), header(security.headers, 'content-type') ?? 'missing')
  report.check(area, 'security.txt has Contact', /^Contact:\s*\S+/mi.test(security.body), 'Contact missing')
  const expires = (security.body.match(/^Expires:\s*(.+)$/mi) || [])[1]
  report.check(area, 'security.txt Expires is in the future', Boolean(expires && Date.parse(expires) > Date.now()), expires ?? 'Expires missing')

  const agentPaths = new Set(['/llms-full.txt'])
  for (const route of routes) {
    if (route === '/alternatives' || route.startsWith('/docs/') || route.startsWith('/alternatives/')) agentPaths.add(`${route.replace(/\/$/, '')}.md`)
  }
  for (const pathname of agentPaths) {
    const response = await httpGet(base.origin + pathname)
    report.check(area, `${pathname} status 200`, response.status === 200, `got ${response.status}`)
    if (response.status === 200) {
      report.check(area, `${pathname} CORS readable`, header(response.headers, 'access-control-allow-origin') === '*', header(response.headers, 'access-control-allow-origin') ?? 'missing')
    }
  }

  if (base.local) {
    const fontHosts = ['fonts.googleapis.com', 'fonts.gstatic.com', 'api.fontshare.com', 'cdn.fontshare.com']
    const htmlHits = pages.flatMap((page) => fontHosts.filter((host) => page.html.includes(host)).map((host) => `${page.pathname} ${host}`))
    const cssDir = path.join(opts.dir, 'assets')
    const cssHits = fs.existsSync(cssDir)
      ? fs
          .readdirSync(cssDir)
          .filter((name) => name.endsWith('.css'))
          .flatMap((name) => {
            const css = fs.readFileSync(path.join(cssDir, name), 'utf8')
            return fontHosts.filter((host) => css.includes(host)).map((host) => `${name} ${host}`)
          })
      : []
    report.check(area, 'no external font origins', htmlHits.length + cssHits.length === 0, [...htmlHits, ...cssHits].slice(0, 6).join(', ') || 'all fonts self-hosted')

    const headersFile = path.join(opts.dir, '_headers')
    if (fs.existsSync(headersFile)) {
      const headerText = fs.readFileSync(headersFile, 'utf8')
      report.check(area, '_headers has the prerender marker', headerText.includes('# prerender-links'), 'missing # prerender-links')
      const headerRules = parseHeadersFile(headerText)
      const headerProbes = [
        ['/site/fonts/inter.woff2', IMMUTABLE, 'same-origin'],
        ['/site/atlas.webp', 'public, max-age=86400', 'cross-origin'],
        ['/og.jpg', 'public, max-age=86400', 'cross-origin'],
      ]
      for (const [pathname, cache, corp] of headerProbes) {
        const table = matchedHeaderTable(headerRules, pathname)
        report.check(area, `${pathname} table cache`, tableHeader(table, 'cache-control') === cache, tableHeader(table, 'cache-control') ?? 'missing')
        report.check(area, `${pathname} table CORP`, tableHeader(table, 'cross-origin-resource-policy') === corp, tableHeader(table, 'cross-origin-resource-policy') ?? 'missing')
      }
      // The hero's inspector frame: only this origin may frame it, and it is revalidated like a page.
      const frame = matchedHeaderTable(headerRules, '/site/inspector')
      const frameCsp = tableHeader(frame, 'content-security-policy') ?? ''
      report.check(area, '/site/inspector table frames same-origin only', tableHeader(frame, 'x-frame-options') === 'SAMEORIGIN' && frameCsp.includes("frame-ancestors 'self'") && !frameCsp.includes("frame-ancestors 'none'"), `${tableHeader(frame, 'x-frame-options') ?? 'missing'}; ${frameCsp.match(/frame-ancestors [^;]+/)?.[0] ?? 'no frame-ancestors'}`)
      report.check(area, '/site/inspector table cache', tableHeader(frame, 'cache-control') === 'no-cache, no-transform', tableHeader(frame, 'cache-control') ?? 'missing')
    } else {
      report.fail(area, '_headers present for table checks', 'missing; cache and CORP detach rules unchecked')
    }
  }
}

async function runAssertStatic(report, opts, base) {
  const area = 'assert-static'
  const routes = await siteRoutes(base, opts)
  const allRoutes = routes.length ? routes : ['/']
  if (!routes.length) report.warn(area, 'sitemap routes', 'no sitemap.xml; checking / only')

  const pages = []
  for (const route of allRoutes) {
    const response = await httpGet(base.origin + route)
    if (response.status !== 200) {
      report.fail(area, `${route} status 200`, `got ${response.status}`)
      continue
    }
    pages.push(await assertPage(report, area, route, response))
  }

  // Redirects declared in _redirects, plus the real-host fallback when the
  // build has no local _redirects file to parse.
  const redirectsPath = path.join(opts.dir, '_redirects')
  const hasRedirects = base.local ? fs.existsSync(redirectsPath) : true
  if (hasRedirects) {
    const rules = base.local
      ? parseRedirectsFile(fs.readFileSync(redirectsPath, 'utf8'))
      : [
          { from: '/docs', to: '/docs/install', status: 301 },
          { from: '/guide', to: '/docs/install', status: 301 },
          { from: '/og.png', to: '/og.jpg', status: 301 },
        ]
    for (const rule of rules) {
      if (rule.from.includes('*')) continue
      const response = await httpGet(base.origin + rule.from)
      report.check(area, `${rule.from} redirects to ${rule.to}`, response.status === rule.status && header(response.headers, 'location') === rule.to, `${response.status} -> ${header(response.headers, 'location') ?? '-'}`)
    }
  } else {
    report.warn(area, 'redirect routes', 'no _redirects yet; /docs, /guide and /og.png are unchecked')
  }

  const slash = await httpGet(base.origin + '/docs/install/')
  report.check(area, 'trailing slash redirects to /docs/install', [301, 302, 307, 308].includes(slash.status) && header(slash.headers, 'location') === '/docs/install', `${slash.status} -> ${header(slash.headers, 'location') ?? '-'}`)

  if (base.local) {
    const notFound = await httpGet(base.origin + '/definitely-not-a-page')
    report.check(area, 'unknown path serves 404.html', notFound.status === 404 && (header(notFound.headers, 'content-type') || '').includes('text/html'), `${notFound.status}`)
    const robots = (notFound.body.match(/<meta\b[^>]*name=["']robots["'][^>]*content=["']([^"']+)["']/i) || [])[1] || ''
    report.check(area, '404 is noindex', /noindex/i.test(robots) || /noindex/i.test(header(notFound.headers, 'x-robots-tag') || ''), robots || header(notFound.headers, 'x-robots-tag') || 'missing')
    report.check(area, '404 header noindex', header(notFound.headers, 'x-robots-tag') === 'noindex', header(notFound.headers, 'x-robots-tag') ?? 'missing')
    report.check(area, '404 canonical removed', !/<link\b[^>]*rel=["']canonical["']/i.test(notFound.body), 'canonical present in 404')
  }

  const assets = base.local
    ? fs.existsSync(path.join(opts.dir, 'assets'))
      ? fs.readdirSync(path.join(opts.dir, 'assets')).filter((name) => name.endsWith('.js')).slice(0, 2)
      : []
    : assetRefsFromHtml(pages[0]?.html || '').map((ref) => path.basename(ref)).slice(0, 2)
  for (const asset of assets) {
    const pathname = `/assets/${asset}`
    const response = await httpGet(base.origin + pathname)
    assertHeadersPreview(report, area, response, pathname)
  }
  for (const image of imageProbes(opts, base)) {
    let response
    try {
      response = await httpGet(base.origin + image, { redirect: 'follow' })
    } catch (error) {
      report.fail(area, `${image} fetch`, String(error.cause?.code || error.message))
      continue
    }
    if (response.status !== 200) {
      report.warn(area, `${image} present`, `got ${response.status}`)
      continue
    }
    assertHeadersPreview(report, area, response, new URL(response.url).pathname)
  }

  await assertStaticFiles(report, area, opts, base, allRoutes, pages)
  await assertFiles(report, area, opts, base, pages)
  await assertBundles(report, area, opts, base, pages)
  await assertData(report, area, opts, base)

  if (!base.local) {
    const httpOrigin = base.origin.replace(/^https:/, 'http:')
    const plain = await httpGet(httpOrigin + '/')
    report.check(area, 'http redirects to https', [301, 308].includes(plain.status) && (header(plain.headers, 'location') || '').startsWith('https://'), `${plain.status} -> ${header(plain.headers, 'location') ?? '-'}`)
    const host = new URL(base.origin).host
    if (!host.startsWith('www.')) {
      const www = await httpGet(`https://www.${host}/`)
      report.check(area, 'www redirects to the apex host', [301, 308].includes(www.status) && (header(www.headers, 'location') || '').startsWith(base.origin), `${www.status} -> ${header(www.headers, 'location') ?? '-'}`)
    }
  }
}

function imageProbes(opts, base) {
  const probes = new Set(['/og.jpg'])
  const dirs = ['site', 'img']
  if (base.local) {
    for (const dir of dirs) {
      const abs = path.join(opts.dir, dir)
      if (!fs.existsSync(abs)) continue
      const first = fs.readdirSync(abs).find((name) => /\.(webp|avif|png|jpg)$/i.test(name) && !name.startsWith('.'))
      if (first) probes.add(`/${dir}/${first}`)
    }
    const fonts = path.join(opts.dir, 'site', 'fonts')
    if (fs.existsSync(fonts)) {
      const first = fs.readdirSync(fonts).find((name) => /\.(woff2?|ttf|otf)$/i.test(name) && !name.startsWith('.'))
      if (first) probes.add(`/site/fonts/${first}`)
    }
  } else {
    probes.add('/site/atlas.webp')
  }
  return [...probes]
}

// ---------------------------------------------------------------------------
// Playwright: shared browser plumbing.
// ---------------------------------------------------------------------------

async function loadPlaywright() {
  for (const root of [WEB, REPO]) {
    try {
      const require = createRequire(path.join(root, 'package.json'))
      const mod = require('playwright')
      if (mod && mod.chromium) return mod
    } catch {
      // try the next root
    }
  }
  throw new Error('playwright is not installed; run npm install at the repo root')
}

function vitalsInit() {
  window.__bench = { lcp: [], shifts: [], longtasks: [], paints: {}, events: [], errors: [] }
  const observe = (type, handler, extra = {}) => {
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) handler(entry)
      }).observe({ type, buffered: true, ...extra })
    } catch (error) {
      window.__bench.errors.push(`${type}: ${error}`)
    }
  }
  observe('largest-contentful-paint', (entry) => {
    const element = entry.element
    window.__bench.lcp.push({
      t: entry.startTime,
      size: entry.size,
      url: entry.url || null,
      element: element
        ? {
            tag: element.tagName,
            id: element.id || '',
            cls: typeof element.className === 'string' ? element.className.slice(0, 120) : '',
            src: element.currentSrc || element.getAttribute?.('src') || null,
            bg: (getComputedStyle(element).backgroundImage || '').slice(0, 160),
            rect: (() => {
              const r = element.getBoundingClientRect()
              return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
            })(),
          }
        : null,
    })
  })
  observe('layout-shift', (entry) => {
    if (!entry.hadRecentInput) window.__bench.shifts.push({ t: entry.startTime, value: entry.value })
  })
  observe('longtask', (entry) => {
    window.__bench.longtasks.push({ t: entry.startTime, d: entry.duration })
  })
  observe('paint', (entry) => {
    window.__bench.paints[entry.name] = entry.startTime
  })
  // 16 ms is the lowest threshold Event Timing allows; the default 104 ms drops every ordinary click.
  observe('event', (entry) => {
    window.__bench.events.push({ name: entry.name, t: entry.startTime, d: entry.duration, id: entry.interactionId, delay: entry.processingStart - entry.startTime })
  }, { durationThreshold: 16 })
}

function sessionCls(shifts) {
  const sorted = [...shifts].sort((a, b) => a.t - b.t)
  let best = 0
  let current = 0
  let first = 0
  let last = 0
  for (const shift of sorted) {
    if (current > 0 && (shift.t - last > 1000 || shift.t - first > 5000)) {
      best = Math.max(best, current)
      current = 0
    }
    if (current === 0) first = shift.t
    current += shift.value
    last = shift.t
    best = Math.max(best, current)
  }
  return best
}

function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!sorted.length) return null
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

function categorize(url, mime) {
  const lower = url.toLowerCase()
  const host = (() => {
    try {
      return new URL(lower).host
    } catch {
      return ''
    }
  })()
  if (/\.(woff2?|ttf|otf)($|\?)/.test(lower) || mime.includes('font')) return 'fonts'
  if (host === 'fonts.googleapis.com' || host === 'api.fontshare.com') return 'font-css'
  if (mime.includes('html')) return 'html'
  if (mime.includes('javascript') || mime.includes('ecmascript')) return 'js'
  if (mime.includes('css')) return 'css'
  if (mime.startsWith('image/')) return 'images'
  if (mime.includes('json') || mime.includes('xml') || mime.includes('text')) return 'other'
  return 'other'
}

function attachNetwork(cdp) {
  const requests = new Map()
  cdp.on('Network.responseReceived', (event) => {
    const row = requests.get(event.requestId) || {}
    row.url = event.response.url
    row.mime = event.response.mimeType || ''
    row.status = event.response.status
    row.fromCache = Boolean(event.response.fromDiskCache || event.response.fromServiceWorker)
    row.type = event.type
    requests.set(event.requestId, row)
  })
  cdp.on('Network.loadingFinished', (event) => {
    const row = requests.get(event.requestId) || {}
    row.encoded = event.encodedDataLength
    requests.set(event.requestId, row)
  })
  cdp.on('Network.loadingFailed', (event) => {
    const row = requests.get(event.requestId) || {}
    row.failed = event.errorText
    requests.set(event.requestId, row)
  })
  return {
    take() {
      return [...requests.values()].filter((row) => row.url)
    },
    reset() {
      requests.clear()
    },
  }
}

function summarizeRequests(rows) {
  const byType = {}
  let bytes = 0
  for (const row of rows) {
    const category = categorize(row.url, row.mime || '')
    byType[category] ??= { count: 0, bytes: 0 }
    byType[category].count += 1
    byType[category].bytes += row.encoded || 0
    bytes += row.encoded || 0
  }
  return {
    count: rows.length,
    bytes,
    byType,
    failed: rows.filter((row) => row.status >= 400 || row.failed).map((row) => `${row.status} ${row.url.replace(/^https?:\/\/[^/]+/, '')}`),
    top: [...rows].sort((a, b) => (b.encoded || 0) - (a.encoded || 0)).slice(0, 8).map((row) => ({
      url: row.url.replace(/^https?:\/\/[^/]+/, ''),
      type: row.type,
      bytes: row.encoded || 0,
    })),
  }
}

async function pageVitals(page) {
  return page.evaluate(() => {
    const bench = window.__bench
    const nav = performance.getEntriesByType('navigation')[0]
    return {
      lcp: bench.lcp,
      shifts: bench.shifts,
      longtasks: bench.longtasks,
      paints: bench.paints,
      events: bench.events,
      errors: bench.errors,
      nav: nav
        ? {
            ttfb: nav.responseStart,
            fcp: bench.paints['first-contentful-paint'] ?? null,
            domContentLoaded: nav.domContentLoadedEventEnd,
            load: nav.loadEventEnd,
            transferSize: nav.transferSize,
            encodedBodySize: nav.encodedBodySize,
          }
        : null,
      mutCount: bench.mutCount ?? null,
      scrollStart: bench.scrollStart ?? null,
      scrollEnd: bench.scrollEnd ?? null,
      docHeight: document.documentElement.scrollHeight,
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      elements: document.getElementsByTagName('*').length,
    }
  })
}

function metricsMap(metrics) {
  return Object.fromEntries(metrics.metrics.map((row) => [row.name, row.value]))
}

function pickMetrics(map) {
  return {
    taskMs: round(map.TaskDuration * 1000, 1),
    scriptMs: round(map.ScriptDuration * 1000, 1),
    layoutMs: round(map.LayoutDuration * 1000, 1),
    styleMs: round(map.RecalcStyleDuration * 1000, 1),
    layouts: map.LayoutCount,
    styleRecalcs: map.RecalcStyleCount,
    heapMB: round(map.JSHeapUsedSize / 1048576, 2),
    nodes: map.Nodes,
    listeners: map.JSEventListeners,
  }
}

async function makeContext(browser, profile) {
  const context = await browser.newContext({
    viewport: profile.viewport,
    deviceScaleFactor: profile.dpr,
    isMobile: profile.mobile,
    hasTouch: profile.mobile,
    ignoreHTTPSErrors: true,
    userAgent: profile.mobile ? MOBILE_UA : undefined,
  })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await page.addInitScript(vitalsInit)
  await cdp.send('Network.enable')
  await cdp.send('Performance.enable')
  if (profile.throttle) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: profile.latency ?? 150,
      downloadThroughput: ((profile.downMbps ?? 1.6) * 1024 * 1024) / 8,
      uploadThroughput: ((profile.upMbps ?? 0.75) * 1024 * 1024) / 8,
      connectionType: 'cellular4g',
    })
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu ?? 4 })
  }
  return { context, page, cdp }
}

const PROFILES = {
  mobile: { label: 'mobile', viewport: { width: 412, height: 915 }, dpr: 1.75, mobile: true, throttle: true, downMbps: 1.6, latency: 150, cpu: 4 },
  'mobile-small': { label: 'mobile-small', viewport: { width: 390, height: 844 }, dpr: 3, mobile: true, throttle: true, downMbps: 1.6, latency: 150, cpu: 4 },
  desktop: { label: 'desktop', viewport: { width: 1440, height: 900 }, dpr: 1, mobile: false, throttle: false },
}

// ---------------------------------------------------------------------------
// --load
// ---------------------------------------------------------------------------

async function scrollThrough(page) {
  const height = await page.evaluate(() => document.documentElement.scrollHeight)
  const steps = 12
  for (let step = 1; step <= steps; step += 1) {
    await page.evaluate((y) => window.scrollTo(0, y), Math.round((height * step) / steps))
    await page.waitForTimeout(250)
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.waitForTimeout(1500)
}

// Each action is timed by the window it ran in, so its interaction can be read back from the event entries.
// An action that could not run is kept with the reason, so a selector that stops matching fails the bench.
async function interactions(page) {
  const actions = []
  const now = () => page.evaluate(() => performance.now())
  const act = async (name, run) => {
    const start = await now()
    try {
      const missed = await run()
      actions.push(missed ? { name, missed } : { name, start, end: await now() })
    } catch (error) {
      actions.push({ name, missed: String(error.message || error).split('\n')[0].slice(0, 120) })
    }
  }
  await page.mouse.move(700, 300)
  await page.waitForTimeout(150)
  await act('filter click', async () => {
    const filter = page.locator('button[aria-pressed][aria-label="Pages"]').first()
    if (!(await filter.count())) return 'no Pages filter'
    await filter.click({ timeout: 2000 })
    await page.waitForTimeout(150)
  })
  let opened = null
  await act('tile click', async () => {
    const tile = page.locator('button[aria-label^="Open "][aria-label*=", "]').filter({ visible: true }).first()
    if (!(await tile.count())) return 'no page tile'
    // Point at it first, as a person would: the lens grows the tile under the pointer, and the click lands on that.
    await tile.hover({ timeout: 2000 })
    await page.waitForTimeout(400)
    const box = await tile.boundingBox()
    if (!box) return 'page tile has no box'
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    // Read in the page, so the time is when the frame showed, not when a poll noticed.
    opened = await page
      .waitForFunction(() => document.querySelector("iframe[title='Snip inspector'][data-open='true']") && performance.now(), null, { timeout: 15000 })
      .then((handle) => handle.jsonValue())
      .catch(() => null)
  })
  // From the tile click's input to the inspector frame showing, network included; not an INP number.
  const tile = actions.at(-1)
  if (tile.missed) actions.push({ name: 'inspector open', missed: 'tile click did not run' })
  else if (opened == null) actions.push({ name: 'inspector open', missed: 'the frame did not open within 15 s' })
  else {
    // Event Timing drops interactions faster than its 16 ms floor; the open iframe still proves the click landed.
    tile.verified = true
    actions.push({ name: 'inspector open', after: 'tile click', end: opened })
    await page.keyboard.press('Escape')
    await page.locator("iframe[title='Snip inspector'][data-open='false']").waitFor({ state: 'attached', timeout: 5000 }).catch(() => {})
  }
  await act('tab', async () => {
    await page.keyboard.press('Tab')
    await page.waitForTimeout(150)
  })
  await act('faq open', async () => {
    const summary = page.locator('details:not([open]) > summary').first()
    if (!(await summary.count())) return 'no closed FAQ'
    await summary.click({ timeout: 2000 })
    await page.waitForTimeout(150)
  })
  try {
    await page.mouse.wheel(0, 600)
    await page.waitForTimeout(300)
  } catch {
    // ignore
  }
  return actions
}

/** Slowest event of each interaction (entries sharing an interactionId), as Event Timing defines INP. */
function interactionDurations(events) {
  const byId = new Map()
  for (const event of events) if (event.id) byId.set(event.id, Math.max(byId.get(event.id) ?? 0, event.d))
  return [...byId.values()]
}

async function measureOnce({ page, cdp, net, url, settle = 600, interact = false, warm = false }) {
  const consoleErrors = []
  const pageErrors = []
  const onConsole = (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 240))
  }
  const onPageError = (error) => pageErrors.push(String(error.message || error).slice(0, 240))
  page.on('console', onConsole)
  page.on('pageerror', onPageError)
  net.reset()
  const started = Date.now()
  await page.goto(url, { waitUntil: 'load', timeout: 60000 })
  const loadWall = Date.now() - started
  // Byte accounting needs the initial network to finish, not just the load
  // event: under Slow 4G a fixed sleep would count only whichever images
  // happened to arrive first.
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(settle)
  const before = pickMetrics(metricsMap(await cdp.send('Performance.getMetrics')))
  const vitals = await pageVitals(page)
  const requests = net.take()

  const fcp = vitals.nav?.fcp ?? null
  const loadEnd = vitals.nav?.load ?? null
  const lcp = vitals.lcp.at(-1) ?? null
  const loadCls = sessionCls(vitals.shifts)
  const tbt = vitals.longtasks
    .filter((task) => (fcp == null || task.t >= fcp) && (loadEnd == null || task.t <= loadEnd + 2000))
    .reduce((sum, task) => sum + Math.max(0, task.d - 50), 0)

  let scrollCls = null
  let inp = null
  let interactionCount = null
  let actionMs = {}
  let missedActions = []
  let loadInputDelay = null
  let afterScroll = null
  let actions = []
  if (interact) {
    const scrollStart = await page.evaluate(() => {
      window.__bench.scrollStart = performance.now()
      return window.__bench.scrollStart
    })
    await scrollThrough(page)
    actions = await interactions(page)
    await page.waitForTimeout(1200)
    const after = await pageVitals(page)
    scrollCls = sessionCls(after.shifts)
    // INP counts only what the bench did after the scroll. The browser's first hover arrives while the page loads
    // and is not dispatched until the first frame, so its delay tracks first paint and is reported apart.
    const durations = interactionDurations(after.events.filter((event) => event.t >= scrollStart))
    interactionCount = durations.length
    inp = percentile(durations, 98)
    const inputs = {}
    const verified = new Set()
    for (const action of actions) {
      if (action.missed) continue
      if (action.after) {
        const input = inputs[action.after]
        if (input != null) actionMs[action.name] = action.end - input
        else if (!verified.has(action.after)) action.missed = `no input recorded for ${action.after}`
        continue
      }
      const own = after.events.filter((event) => event.id && event.t >= action.start && event.t <= action.end)
      if (!own.length) {
        if (action.verified) verified.add(action.name)
        else action.missed = 'no interaction recorded'
      } else {
        actionMs[action.name] = Math.max(...own.map((event) => event.d))
        inputs[action.name] = Math.min(...own.map((event) => event.t))
      }
    }
    missedActions = actions.filter((action) => action.missed).map((action) => `${action.name}: ${action.missed}`)
    const loadEvents = after.events.filter((event) => event.t < scrollStart)
    loadInputDelay = loadEvents.length ? Math.max(...loadEvents.map((event) => event.delay)) : null
    afterScroll = {
      bytes: summarizeRequests(net.take()).bytes,
      requests: summarizeRequests(net.take()).count,
      longTasks: after.longtasks.filter((task) => task.t >= scrollStart).length,
      docHeight: after.docHeight,
    }
  }
  page.off('console', onConsole)
  page.off('pageerror', onPageError)

  return {
    warm,
    loadWall,
    lcp: lcp ? { ms: lcp.t, size: lcp.size, element: lcp.element } : null,
    fcp,
    ttfb: vitals.nav?.ttfb ?? null,
    dcl: vitals.nav?.domContentLoaded ?? null,
    load: vitals.nav?.load ?? null,
    clsLoad: loadCls,
    scrollCls,
    tbt,
    inp,
    interactionCount,
    actionMs,
    missedActions,
    loadInputDelay,
    longTasks: vitals.longtasks.length,
    requests: summarizeRequests(requests),
    afterScroll,
    interactions: actions.filter((action) => !action.missed).map((action) => action.name),
    metrics: before,
    docHeight: vitals.docHeight,
    elements: vitals.elements,
    consoleErrors,
    pageErrors,
    lcpErrors: vitals.errors,
  }
}

function aggregateRuns(runs) {
  const pick = (fn) => stats(runs.map(fn))
  return {
    n: runs.length,
    lcp: pick((run) => run.lcp?.ms),
    fcp: pick((run) => run.fcp),
    ttfb: pick((run) => run.ttfb),
    dcl: pick((run) => run.dcl),
    load: pick((run) => run.load),
    loadWall: pick((run) => run.loadWall),
    clsLoad: pick((run) => run.clsLoad),
    scrollCls: pick((run) => (run.scrollCls == null ? undefined : run.scrollCls)),
    tbt: pick((run) => run.tbt),
    inp: pick((run) => (run.inp == null ? undefined : run.inp)),
    interactionCount: pick((run) => (run.interactionCount == null ? undefined : run.interactionCount)),
    actionMs: Object.fromEntries([...new Set(runs.flatMap((run) => Object.keys(run.actionMs ?? {})))].map((name) => [name, pick((run) => run.actionMs?.[name])])),
    loadInputDelay: pick((run) => (run.loadInputDelay == null ? undefined : run.loadInputDelay)),
    bytes: pick((run) => run.requests.bytes),
    requests: pick((run) => run.requests.count),
    longTasks: pick((run) => run.longTasks),
    heapMB: pick((run) => run.metrics.heapMB),
    taskMs: pick((run) => run.metrics.taskMs),
    elements: pick((run) => run.elements),
    byType: (() => {
      const acc = {}
      for (const run of runs) {
        for (const [type, row] of Object.entries(run.requests.byType)) {
          acc[type] ??= { count: 0, bytes: 0 }
          acc[type].count += row.count
          acc[type].bytes += row.bytes
        }
      }
      for (const row of Object.values(acc)) {
        row.count = round(row.count / runs.length, 1)
        row.bytes = round(row.bytes / runs.length, 0)
      }
      return acc
    })(),
    top: runs[0]?.requests.top ?? [],
    failed: [...new Set(runs.flatMap((run) => run.requests.failed))],
    consoleErrors: [...new Set(runs.flatMap((run) => run.consoleErrors))],
    pageErrors: [...new Set(runs.flatMap((run) => run.pageErrors))],
    lcpElement: runs.map((run) => run.lcp?.element).find(Boolean) ?? null,
    byRun: runs.map((run) => ({
      lcp: run.lcp?.ms ?? null,
      clsLoad: run.clsLoad,
      scrollCls: run.scrollCls,
      tbt: run.tbt,
      fcp: run.fcp,
      loadInputDelay: run.loadInputDelay,
      bytes: run.requests.bytes,
    })),
  }
}

async function runLoad(report, opts, base, sharedBrowser = null) {
  const area = 'load'
  const ownsBrowser = !sharedBrowser
  const browser = sharedBrowser ?? await (await loadPlaywright()).chromium.launch({ headless: true })
  const result = { profiles: {} }
  try {
    for (const name of opts.profiles) {
      const profile = PROFILES[name]
      if (!profile) {
        report.warn(area, `profile ${name}`, 'unknown profile; skipping')
        continue
      }
      const coldRuns = []
      const warmRuns = []
      for (let run = 1; run <= opts.runs; run += 1) {
        const { context, page, cdp } = await makeContext(browser, profile)
        try {
          const net = attachNetwork(cdp)
          await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
          coldRuns.push(await measureOnce({ page, cdp, net, url: `${base.origin}/`, interact: true }))
          await cdp.send('Network.setCacheDisabled', { cacheDisabled: false })
          // A warm visit reuses the same context and HTTP cache.
          warmRuns.push(await measureOnce({ page, cdp, net, url: `${base.origin}/`, settle: 400, warm: true }))
        } finally {
          await context.close()
        }
        process.stderr.write(`  ${name} run ${run}/${opts.runs}\n`)
      }
      const cold = aggregateRuns(coldRuns)
      const warm = aggregateRuns(warmRuns)
      result.profiles[name] = { profile, cold, warm }
      const lcpBudget = profile.mobile ? BUDGET.mobileLcp : BUDGET.desktopLcp

      report.check(area, `${name} cold LCP <= ${lcpBudget} ms`, cold.lcp.median != null && cold.lcp.median <= lcpBudget, `${round(cold.lcp.median)} ms median (p25 ${round(cold.lcp.p25)}, p75 ${round(cold.lcp.p75)})`)
      report.check(area, `${name} scroll CLS <= ${BUDGET.scrollCls}`, cold.scrollCls.median != null && cold.scrollCls.median <= BUDGET.scrollCls, `${cold.scrollCls.median?.toFixed(4)} median`)
      report.check(area, `${name} TBT <= ${BUDGET.tbt} ms`, cold.tbt.median != null && cold.tbt.median <= BUDGET.tbt, `${round(cold.tbt.median)} ms median`)
      const transferBudget = profile.mobile ? BUDGET.mobileTransfer : BUDGET.desktopTransfer
      report.check(area, `${name} cold transfer <= ${kb(transferBudget)} KB`, cold.bytes.median != null && cold.bytes.median <= transferBudget, `${kb(cold.bytes.median)} KB median over ${cold.requests.median} requests`)
      report.check(area, `${name} no console errors`, cold.consoleErrors.length === 0 && cold.pageErrors.length === 0, [...cold.consoleErrors, ...cold.pageErrors].slice(0, 3).join(' | ') || 'clean')
      if (cold.failed.length) report.fail(area, `${name} failed requests`, cold.failed.join(', '))
      const quiet = coldRuns.filter((run) => !run.interactionCount).length
      const missed = [...new Set(coldRuns.flatMap((run) => run.missedActions ?? []))]
      report.check(area, `${name} every action ran and recorded its interaction`, missed.length === 0, missed.slice(0, 3).join(' | ') || Object.keys(cold.actionMs).join(', '))
      report.check(area, `${name} every run records an interaction after the scroll`, quiet === 0, quiet ? `${quiet} of ${coldRuns.length} runs recorded none; INP would be empty` : `${cold.interactionCount.min}–${cold.interactionCount.max} interactions per run`)
    }
  } finally {
    if (ownsBrowser) await browser.close()
  }
  return result
}

// ---------------------------------------------------------------------------
// --runtime
// ---------------------------------------------------------------------------

function countersInit() {
  window.__counts = { raf: 0, timeout: 0, interval: 0, longtasks: [], mut: 0 }
  const raf = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (callback) => raf((time) => {
    window.__counts.raf += 1
    callback(time)
  })
  const timeout = window.setTimeout.bind(window)
  window.setTimeout = (callback, ms, ...args) => timeout((...rest) => {
    window.__counts.timeout += 1
    callback(...rest)
  }, ms, ...args)
  const interval = window.setInterval.bind(window)
  window.setInterval = (callback, ms, ...args) => interval((...rest) => {
    window.__counts.interval += 1
    callback(...rest)
  }, ms, ...args)
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__counts.longtasks.push({ t: entry.startTime, d: entry.duration })
    }).observe({ type: 'longtask', buffered: true })
  } catch {
    // long tasks are optional
  }
}

async function countDomNodes(cdp) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: false })
  let total = 0
  const walk = (node) => {
    total += 1
    for (const child of node.children || []) walk(child)
    for (const shadow of node.shadowRoots || []) walk(shadow)
    if (node.contentDocument) walk(node.contentDocument)
  }
  walk(root)
  return total
}

async function runtimeWindow(page, cdp, seconds) {
  const c0 = await page.evaluate(() => ({ ...window.__counts, longtasks: window.__counts.longtasks.length }))
  const m0 = pickMetrics(metricsMap(await cdp.send('Performance.getMetrics')))
  await page.waitForTimeout(seconds * 1000)
  const c1 = await page.evaluate(() => ({ ...window.__counts, longtasks: window.__counts.longtasks.length }))
  const m1 = pickMetrics(metricsMap(await cdp.send('Performance.getMetrics')))
  return {
    seconds,
    rafPerSec: round((c1.raf - c0.raf) / seconds, 2),
    timeoutPerSec: round((c1.timeout - c0.timeout) / seconds, 2),
    intervalPerSec: round((c1.interval - c0.interval) / seconds, 2),
    wakeupsPerSec: round((c1.raf - c0.raf + c1.timeout - c0.timeout + c1.interval - c0.interval) / seconds, 2),
    longTasks: c1.longtasks - c0.longtasks,
    taskMs: round(m1.taskMs - m0.taskMs, 1),
    scriptMs: round(m1.scriptMs - m0.scriptMs, 1),
    layoutMs: round(m1.layoutMs - m0.layoutMs, 1),
    styleMs: round(m1.styleMs - m0.styleMs, 1),
    heapMB: m1.heapMB,
  }
}

async function watchMutations(page, seconds) {
  return page.evaluate(async (duration) => {
    const watch = document.querySelector('#watch')
    if (!watch) return null
    window.__benchMut = { count: 0 }
    const observer = new MutationObserver((list) => {
      window.__benchMut.count += list.length
    })
    observer.observe(watch, { subtree: true, childList: true, attributes: true, characterData: true })
    await new Promise((resolve) => setTimeout(resolve, duration * 1000))
    observer.disconnect()
    const count = window.__benchMut.count
    return { count, perSec: count / duration }
  }, seconds)
}

async function runRuntime(report, opts, base, sharedBrowser = null) {
  const area = 'runtime'
  const ownsBrowser = !sharedBrowser
  const browser = sharedBrowser ?? await (await loadPlaywright()).chromium.launch({ headless: true })
  const result = {}
  try {
    const profile = PROFILES.desktop
    const { context, page, cdp } = await makeContext(browser, profile)
    try {
      await page.addInitScript(countersInit)
      await cdp.send('DOM.enable')
      await page.goto(`${base.origin}/`, { waitUntil: 'load', timeout: 60000 })
      await page.waitForTimeout(2500)
      const nav = await page.evaluate(() => {
        const entry = performance.getEntriesByType('navigation')[0]
        return entry ? { ttfb: entry.responseStart, domContentLoaded: entry.domContentLoadedEventEnd, load: entry.loadEventEnd } : null
      })
      if (nav) {
        nav.ttfb = round(nav.ttfb)
        nav.domContentLoaded = round(nav.domContentLoaded)
        nav.load = round(nav.load)
      }
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.waitForTimeout(500)

      const hasWatch = await page.evaluate(() => Boolean(document.querySelector('#watch')))
      if (!hasWatch) report.warn(area, 'Watch section', '#watch not found; idle wakeups still measured')

      const elementsAtTop = await page.evaluate(() => document.getElementsByTagName('*').length)
      const cdpNodesAtTop = await countDomNodes(cdp)
      const idle = await runtimeWindow(page, cdp, 10)
      idle.elements = elementsAtTop
      idle.cdpNodes = cdpNodesAtTop

      if (hasWatch) {
        const offscreenMutations = await watchMutations(page, 3)
        idle.mutationsPerSec = offscreenMutations ? round(offscreenMutations.perSec, 1) : null
        await page.evaluate(() => document.querySelector('#watch').scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(800)
        const visible = await runtimeWindow(page, cdp, 4)
        visible.elements = await page.evaluate(() => document.getElementsByTagName('*').length)
        visible.cdpNodes = await countDomNodes(cdp)
        const visibleMutations = await watchMutations(page, 3)
        visible.mutations = visibleMutations?.count ?? null
        visible.mutationsPerSec = visibleMutations ? round(visibleMutations.perSec, 1) : null

        let active = null
        try {
          const box = await page.locator('#watch').boundingBox()
          if (box) {
            // Hovering the stage drives the cursor and row highlights; a tab
            // click drives the chapter switch. Either one is "active".
            await page.mouse.move(box.x + box.width / 2, box.y + Math.min(200, box.height / 2))
            await page.waitForTimeout(120)
            await page.mouse.move(box.x + box.width / 2 + 40, box.y + Math.min(220, box.height / 2) + 24)
            const control = page.locator('#watch button, #watch [role="button"]').first()
            if (await control.count()) await control.click({ timeout: 1500, force: true }).catch(() => {})
          }
          await page.waitForTimeout(400)
          active = await runtimeWindow(page, cdp, 4)
          const activeMutations = await watchMutations(page, 3)
          active.mutations = activeMutations?.count ?? null
          active.mutationsPerSec = activeMutations ? round(activeMutations.perSec, 1) : null
        } catch (error) {
          report.warn(area, 'Watch interaction', String(error.message || error).slice(0, 160))
        }
        result.watch = { visible, active }
        result.watch.hasWatch = hasWatch
      }

      result.nav = nav
      result.idle = idle
      result.heapAtTopMB = idle.heapMB
      result.elementsAtTop = elementsAtTop
      result.cdpNodesAtTop = cdpNodesAtTop

      report.check(area, `idle wakeups <= ${BUDGET.idleWakeups}/s with Watch offscreen`, Math.round(idle.wakeupsPerSec) <= BUDGET.idleWakeups, `${idle.wakeupsPerSec}/s (rAF ${idle.rafPerSec}, timers ${idle.timeoutPerSec}, intervals ${idle.intervalPerSec})`)
      if (idle.mutationsPerSec != null) {
        report.check(area, 'Watch offscreen does not mutate the DOM', idle.mutationsPerSec < 5, `${idle.mutationsPerSec} mutations/s`)
      }
      if (result.watch?.visible) {
        const visible = result.watch.visible
        report.check(area, 'Watch visible animates at a stable frame rate', visible.rafPerSec > 10, `${visible.rafPerSec} rAF/s, ${visible.mutationsPerSec} mutations/s, ${visible.taskMs} ms task in 4 s`)
        report.check(area, 'Watch visible heap stays under 30 MB', visible.heapMB != null && visible.heapMB < 30, `${visible.heapMB} MB`)
        report.check(area, 'home DOM stays under 1300 elements', visible.elements < 1300, `${visible.elements} elements, ${visible.cdpNodes} CDP nodes`)
        const perFrame = visible.mutationsPerSec != null && visible.rafPerSec ? visible.mutationsPerSec / visible.rafPerSec : null
        report.check(
          area,
          'Watch visible mutation churn under 4 per frame',
          perFrame == null || perFrame < 4,
          perFrame == null ? 'no mutations measured' : `${visible.mutationsPerSec}/s over ${visible.rafPerSec} rAF/s = ${perFrame.toFixed(2)} per frame`,
        )
      }
      if (idle.longTasks === 0) report.pass(area, 'no long tasks while idle', '0 long tasks in 10 s')
      else report.warn(area, 'long tasks while idle', `${idle.longTasks} in 10 s`)
    } finally {
      await context.close()
    }
  } finally {
    if (ownsBrowser) await browser.close()
  }
  return result
}

// ---------------------------------------------------------------------------
// --csp
// ---------------------------------------------------------------------------

async function runCsp(report, opts, base, sharedBrowser = null) {
  const area = 'csp'
  const ownsBrowser = !sharedBrowser
  const browser = sharedBrowser ?? await (await loadPlaywright()).chromium.launch({ headless: true })
  const result = { routes: {} }
  const routes = await siteRoutes(base, opts)
  const list = routes.length
    ? routes
    : ['/', '/docs/install', '/docs/use', '/docs/connect', '/docs/cloud', '/docs/privacy', '/docs/develop', '/alternatives', '/alternatives/mobbin', '/alternatives/cosmos', '/alternatives/refero']
  const outcomes = new Array(list.length)
  let next = 0
  const workers = Math.min(6, list.length)
  try {
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const index = next
          next += 1
          if (index >= list.length) return
          const route = list[index]
          const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true })
          try {
            const page = await context.newPage()
            const violations = []
            const consoleErrors = []
            await page.addInitScript(() => {
              window.__csp = []
              document.addEventListener('securitypolicyviolation', (event) => {
                window.__csp.push({
                  directive: event.violatedDirective,
                  blocked: event.blockedURI,
                  sample: (event.sample || '').slice(0, 120),
                  source: (event.sourceFile || '').slice(0, 120),
                })
              })
            })
            page.on('console', (message) => {
              if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 240))
            })
            const response = await page.goto(base.origin + route, { waitUntil: 'load', timeout: 60000 })
            const cspHeader = response ? response.headers()['content-security-policy'] : undefined
            await page.waitForTimeout(1500)
            await scrollThrough(page)
            const hasWatch = await page.evaluate(() => {
              const el = document.querySelector('#watch')
              if (!el) return false
              el.scrollIntoView({ block: 'center' })
              return true
            })
            if (hasWatch) await page.waitForTimeout(1500)
            violations.push(...(await page.evaluate(() => window.__csp)))
            outcomes[index] = {
              route,
              status: response?.status() ?? null,
              cspHeader,
              violations,
              consoleErrors,
            }
          } finally {
            await context.close()
          }
        }
      }),
    )
    for (const outcome of outcomes) {
      const { route, status, cspHeader, violations, consoleErrors } = outcome
      result.routes[route] = { status, csp: cspHeader ? cspHeader.slice(0, 400) : null, violations, consoleErrors }
      if (!cspHeader) {
        report.warn(area, `${route} CSP header`, 'no Content-Security-Policy header; violations cannot be detected')
      } else {
        report.check(area, `${route} CSP violations`, violations.length === 0, violations.slice(0, 3).map((v) => `${v.directive} ${v.blocked}`).join(' | ') || 'none')
      }
      report.check(area, `${route} no console errors`, consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | ') || 'clean')
    }
  } finally {
    if (ownsBrowser) await browser.close()
  }
  return result
}

// ---------------------------------------------------------------------------
// --lighthouse (optional cross-check)
// ---------------------------------------------------------------------------

function lighthouseBin() {
  for (const root of [WEB, REPO]) {
    try {
      const require = createRequire(path.join(root, 'package.json'))
      const manifestPath = require.resolve('lighthouse/package.json')
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      const bin = manifest.bin?.lighthouse ?? manifest.bin
      if (typeof bin === 'string') {
        const candidate = path.join(path.dirname(manifestPath), bin)
        if (fs.existsSync(candidate)) return candidate
      }
    } catch {
      // try the next root
    }
  }
  return null
}

function runLighthouse(report, opts, base, result) {
  const area = 'lighthouse'
  const bin = lighthouseBin()
  if (!bin) {
    report.warn(area, 'Lighthouse', 'not installed; run npm i -D lighthouse if you want the cross-check')
    return null
  }
  const out = {}
  for (const [label, preset] of [['mobile', 'mobile'], ['desktop', 'desktop']]) {
    const output = path.join(os.tmpdir(), `snip-lh-${label}-${process.pid}.json`)
    const args = [bin, `${base.origin}/`, '--quiet', '--output=json', `--output-path=${output}`, `--preset=${preset}`, '--chrome-flags=--headless=new --no-sandbox --ignore-certificate-errors']
    const run = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 240000 })
    if (run.status !== 0 || !fs.existsSync(output)) {
      report.warn(area, `${label} Lighthouse run`, (run.stderr || run.error || 'failed').slice(0, 200))
      continue
    }
    const reportJson = JSON.parse(fs.readFileSync(output, 'utf8'))
    const score = (key) => Math.round((reportJson.categories?.[key]?.score ?? 0) * 100)
    out[label] = {
      performance: score('performance'),
      accessibility: score('accessibility'),
      bestPractices: score('best-practices'),
      seo: score('seo'),
      lcp: reportJson.audits?.['largest-contentful-paint']?.numericValue ?? null,
      cls: reportJson.audits?.['cumulative-layout-shift']?.numericValue ?? null,
      tbt: reportJson.audits?.['total-blocking-time']?.numericValue ?? null,
    }
    fs.rmSync(output, { force: true })
  }
  if (out.mobile) {
    report.check(area, 'Lighthouse mobile performance >= 90', out.mobile.performance >= 90, `${out.mobile.performance}`)
    report.check(area, 'Lighthouse mobile accessibility >= 95', out.mobile.accessibility >= 95, `${out.mobile.accessibility}`)
    report.check(area, 'Lighthouse mobile SEO >= 95', out.mobile.seo >= 95, `${out.mobile.seo}`)
  }
  result.lighthouse = out
  return out
}

// ---------------------------------------------------------------------------
// Baseline comparison.
// ---------------------------------------------------------------------------

const BASELINE_PATHS = [
  { path: 'load.profiles.mobile.cold.lcp.median', label: 'mobile LCP', kind: 'ratio', tolerance: 0.1 },
  { path: 'load.profiles.mobile.cold.scrollCls.median', label: 'mobile scroll CLS', kind: 'abs', tolerance: 0.02 },
  { path: 'load.profiles.mobile.cold.tbt.median', label: 'mobile TBT', kind: 'abs', tolerance: 20 },
  { path: 'load.profiles.mobile.cold.bytes.median', label: 'mobile transfer', kind: 'ratio', tolerance: 0.05 },
  { path: 'load.profiles.desktop.cold.lcp.median', label: 'desktop LCP', kind: 'ratio', tolerance: 0.1 },
  { path: 'load.profiles.desktop.cold.bytes.median', label: 'desktop transfer', kind: 'ratio', tolerance: 0.05 },
  { path: 'runtime.idle.wakeupsPerSec', label: 'idle wakeups/s', kind: 'abs', tolerance: 0.5 },
  { path: 'runtime.watch.visible.mutationsPerSec', label: 'Watch mutations/s', kind: 'ratio', tolerance: 0.1 },
]

function atPath(object, dotted) {
  return dotted.split('.').reduce((value, key) => (value == null ? undefined : value[key]), object)
}

function compareBaseline(report, baseline, current) {
  const area = 'baseline'
  const rows = []
  for (const metric of BASELINE_PATHS) {
    const before = atPath(baseline, metric.path)
    const after = atPath(current, metric.path)
    if (typeof before !== 'number' || typeof after !== 'number') continue
    const delta = after - before
    const worse = metric.kind === 'ratio' ? delta > Math.max(before * metric.tolerance, 0) : delta > metric.tolerance
    rows.push({ metric: metric.label, before, after, delta: round(delta, 4), change: pct(after, before), worse })
  }
  for (const row of rows) {
    if (row.worse) report.fail(area, `${row.metric} regressed`, `${row.before} -> ${row.after} (${row.change})`)
    else report.pass(area, row.metric, `${row.before} -> ${row.after} (${row.change})`)
  }
  return rows
}

// ---------------------------------------------------------------------------
// Markdown output.
// ---------------------------------------------------------------------------

const fmtStat = (stat, digits = 0) => (stat?.median == null ? '-' : `${round(stat.median, digits)} (${round(stat.p25, digits)}–${round(stat.p75, digits)})`)

function markdown(report, opts, result, baselineRows) {
  const lines = []
  lines.push('# bench-site')
  lines.push('')
  lines.push(`- target: \`${result.target}\``)
  lines.push(`- generated: ${result.generatedAt}`)
  lines.push(`- modes: ${opts.modes.join(', ')}`)
  lines.push('')

  const summary = report.summarize()
  if (summary.length) {
    lines.push('| area | pass | fail | warn |')
    lines.push('| --- | --- | --- | --- |')
    for (const row of summary) lines.push(`| ${row.area} | ${row.pass} | ${row.fail} | ${row.warn} |`)
    lines.push('')
  }

  if (result.load) {
    lines.push('## Load (median, p25–p75)')
    lines.push('')
    lines.push('| profile | LCP ms | FCP ms | TBT ms | CLS load | scroll CLS | INP ms | load input delay ms | bytes KB | requests |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const [name, profile] of Object.entries(result.load.profiles)) {
      const cold = profile.cold
      lines.push(`| ${name} | ${fmtStat(cold.lcp)} | ${fmtStat(cold.fcp)} | ${fmtStat(cold.tbt)} | ${cold.clsLoad.median?.toFixed(4) ?? '-'} | ${cold.scrollCls.median?.toFixed(4) ?? '-'} | ${fmtStat(cold.inp)} | ${fmtStat(cold.loadInputDelay)} | ${kb(cold.bytes.median ?? 0)} | ${cold.requests.median ?? '-'} |`)
    }
    lines.push('')
    const actionNames = [...new Set(Object.values(result.load.profiles).flatMap((profile) => Object.keys(profile.cold.actionMs)))]
    lines.push(`| profile | ${actionNames.map((action) => `${action} ms`).join(' | ')} |`)
    lines.push(`| --- | ${actionNames.map(() => '---').join(' | ')} |`)
    for (const [name, profile] of Object.entries(result.load.profiles)) {
      lines.push(`| ${name} | ${actionNames.map((action) => fmtStat(profile.cold.actionMs[action])).join(' | ')} |`)
    }
    lines.push('')
    for (const [name, profile] of Object.entries(result.load.profiles)) {
      const lcp = profile.cold.lcpElement
      lines.push(`- ${name} LCP element: ${lcp ? `${lcp.tag}${lcp.id ? `#${lcp.id}` : ''} ${lcp.src ?? ''} ${JSON.stringify(lcp.rect)}` : 'n/a'}`)
      lines.push(`- ${name} cold bytes: ${Object.entries(profile.cold.byType).map(([type, row]) => `${type} ${kb(row.bytes)} KB / ${row.count}`).join(', ')}`)
      lines.push(`- ${name} warm: LCP ${fmtStat(profile.warm.lcp)} ms, load ${fmtStat(profile.warm.loadWall)} ms, bytes ${kb(profile.warm.bytes.median ?? 0)} KB`)
    }
    lines.push('')
  }

  if (result.runtime) {
    const runtime = result.runtime
    lines.push('## Runtime')
    lines.push('')
    lines.push('| state | wakeups/s | rAF/s | timers/s | intervals/s | task ms | heap MB | elements | CDP nodes | mutations/s |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    const row = (name, entry) =>
      lines.push(`| ${name} | ${entry.wakeupsPerSec} | ${entry.rafPerSec} | ${entry.timeoutPerSec} | ${entry.intervalPerSec} | ${entry.taskMs} | ${entry.heapMB} | ${entry.elements ?? '-'} | ${entry.cdpNodes ?? '-'} | ${entry.mutationsPerSec ?? '-'} |`)
    row('idle (Watch offscreen)', runtime.idle)
    if (runtime.watch?.visible) row('Watch visible', runtime.watch.visible)
    if (runtime.watch?.active) row('Watch active', runtime.watch.active)
    lines.push('')
  }

  if (result.csp) {
    lines.push('## CSP')
    lines.push('')
    lines.push('| route | status | CSP header | violations | console errors |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const [route, row] of Object.entries(result.csp.routes)) {
      lines.push(`| ${route} | ${row.status ?? '-'} | ${row.csp ? 'yes' : 'no'} | ${row.violations.length} | ${row.consoleErrors.length} |`)
    }
    lines.push('')
  }

  if (result.lighthouse) {
    lines.push('## Lighthouse')
    lines.push('')
    lines.push('| preset | performance | accessibility | best practices | SEO | LCP ms | CLS | TBT ms |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const [name, row] of Object.entries(result.lighthouse)) {
      lines.push(`| ${name} | ${row.performance} | ${row.accessibility} | ${row.bestPractices} | ${row.seo} | ${round(row.lcp)} | ${row.cls?.toFixed(3)} | ${round(row.tbt)} |`)
    }
    lines.push('')
  }

  if (baselineRows?.length) {
    lines.push('## Baseline')
    lines.push('')
    lines.push('| metric | before | after | change |')
    lines.push('| --- | --- | --- | --- |')
    for (const row of baselineRows) lines.push(`| ${row.metric}${row.worse ? ' (worse)' : ''} | ${row.before} | ${row.after} | ${row.change} |`)
    lines.push('')
  }

  lines.push('## Checks')
  lines.push('')
  lines.push('| status | area | check | detail |')
  lines.push('| --- | --- | --- | --- |')
  for (const check of report.checks) {
    if (check.status === 'pass' && !opts.verboseChecks) continue
    lines.push(`| ${check.status.toUpperCase()} | ${check.area} | ${check.name} | ${String(check.detail || '').replace(/\|/g, '\\|')} |`)
  }
  lines.push('')
  const failures = report.failures
  if (failures.length) {
    lines.push(`## Failures (${failures.length})`)
    lines.push('')
    for (const failure of failures) lines.push(`- **${failure.area}**: ${failure.name} — ${failure.detail}`)
    lines.push('')
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    const header = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]
    console.log(header.replace(/^#!.*\n/, '').replace(/^\/\*\*?|\*\/?$/gm, '').trim())
    return
  }

  const report = new Report(opts.warnOnly)
  const result = { schema: 1, generatedAt: new Date().toISOString(), modes: opts.modes, dir: opts.dir, target: null }
  let server = null
  const cleanup = async () => {
    if (server) {
      await server.close()
      server = null
    }
  }
  const onSignal = () => {
    cleanup().finally(() => process.exit(130))
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  try {
    let base
    if (opts.target) {
      base = { origin: opts.target, local: false }
    } else {
      if (!fs.existsSync(opts.dir)) {
        console.error(`build directory ${opts.dir} does not exist; run: npm run build:site -w web`)
        process.exitCode = 1
        return
      }
      server = await startServer({ dir: opts.dir, port: opts.port, http1: opts.http1 || opts.modes.every((mode) => mode === 'assert-static') })
      base = { origin: server.origin, local: true, tls: server.tls }
      if (opts.modes.some((mode) => ['load', 'runtime', 'csp'].includes(mode)) && !server.tls) {
        report.warn('server', 'HTTP/2', 'TLS certificate unavailable; measuring over HTTP/1.1')
      }
    }
    result.target = base.origin
    console.log(`bench-site: ${opts.modes.join(', ')} against ${base.origin}${base.local ? ` (${opts.dir})` : ''}`)

    if (opts.modes.includes('assert-static')) {
      await runAssertStatic(report, opts, base)
    }
    const needsBrowser = opts.modes.some((mode) => ['load', 'runtime', 'csp'].includes(mode))
    const browser = needsBrowser ? await (await loadPlaywright()).chromium.launch({ headless: true }) : null
    try {
      if (opts.modes.includes('load')) {
        result.load = await runLoad(report, opts, base, browser)
      }
      if (opts.modes.includes('runtime')) {
        result.runtime = await runRuntime(report, opts, base, browser)
      }
      if (opts.modes.includes('csp')) {
        result.csp = await runCsp(report, opts, base, browser)
      }
    } finally {
      if (browser) await browser.close()
    }
    if (opts.modes.includes('lighthouse')) {
      runLighthouse(report, opts, base, result)
    }

    if (opts.baseline) {
      if (!fs.existsSync(opts.baseline)) {
        report.warn('baseline', 'previous run', `${opts.baseline} does not exist`)
      } else {
        const previous = JSON.parse(fs.readFileSync(opts.baseline, 'utf8'))
        result.baseline = { file: opts.baseline, rows: compareBaseline(report, previous, result) }
      }
    }
  } finally {
    await cleanup()
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
  }

  result.checks = report.checks
  result.summary = report.summarize()
  const markdownText = markdown(report, opts, result, result.baseline?.rows)
  console.log(`\n${markdownText}`)
  if (opts.json) {
    fs.mkdirSync(path.dirname(opts.json), { recursive: true })
    fs.writeFileSync(opts.json, `${JSON.stringify(result, null, 2)}\n`)
    console.log(`wrote ${opts.json}`)
  }
  const failures = report.failures
  process.exitCode = failures.length ? 1 : 0
  if (failures.length && opts.warnOnly) console.log(`\n${failures.length} failure(s) reported as warnings (--warn-only)`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
