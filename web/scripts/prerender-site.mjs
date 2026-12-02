// Build the public site: a two-entry client build, one SSR build, then this
// script turns both into prerendered HTML, a sitemap, headers and llms files.
//
//   node web/scripts/prerender-site.mjs
//
// Reads dist-site/site/{home,docs}.html (the Vite templates), renders every
// canonical route, and leaves dist-site/ ready for Workers Static Assets.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

const WEB = path.resolve(import.meta.dirname, "..")
const REPO = path.resolve(WEB, "..")
const OUT = path.join(WEB, "dist-site")
const SSR = path.join(WEB, "dist-site-ssr")
const ORIGIN = "https://usesnip.dev"
const SITE_DIR = path.join(OUT, "site")

const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const { render, siteSeo, ALL_SITE_PATHS, buildStructuredData, serializeJsonLd } = await import(pathToFileURL(path.join(SSR, "entry-server.js")).href)

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Every canonical page: home, docs, /alternatives hub, and individual comparison pages. */
const paths = [...ALL_SITE_PATHS]

const sourceOf = (sitePath) =>
  sitePath === "/"
    ? "web/src/components/landing-page.tsx"
    : sitePath.startsWith("/docs/")
      ? `web/src/components/docs/content/${sitePath.slice("/docs/".length)}.tsx`
      : sitePath === "/alternatives"
        ? "web/src/components/site/compare/alternatives-hub-page.tsx"
        : sitePath.startsWith("/alternatives/")
          ? "web/src/components/site/compare/compare-data.ts"
          : "web/src/site/seo-copy.ts"

/** A real commit date for each page, never the build date. */
const dateCache = new Map()
function lastModified(sitePath) {
  if (dateCache.has(sitePath)) return dateCache.get(sitePath)
  let iso = ""
  try {
    iso = execFileSync("git", ["log", "-1", "--format=%cI", "--", sourceOf(sitePath)], { cwd: REPO, encoding: "utf8" }).trim()
  } catch {
    // Fall through to the build-time fallback below.
  }
  const value = iso || new Date().toISOString()
  dateCache.set(sitePath, value)
  return value
}

// ---------------------------------------------------------------------------
// Head
// ---------------------------------------------------------------------------

function headFor(sitePath, seo) {
  const url = `${ORIGIN}${sitePath}`
  const type = sitePath === "/" || sitePath === "/alternatives" ? "website" : "article"
  return [
    `<title>${esc(seo.title)}</title>`,
    `<meta name="description" content="${esc(seo.description)}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:type" content="${type}" />`,
    `<meta property="og:site_name" content="Snip" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${esc(seo.title)}" />`,
    `<meta property="og:description" content="${esc(seo.description)}" />`,
    `<meta property="og:image" content="${ORIGIN}/og.jpg" />`,
    `<meta property="og:image:width" content="2400" />`,
    `<meta property="og:image:height" content="1260" />`,
    `<meta property="og:image:alt" content="Meet Snip: the Snip library window with saved sites from Linear, Mistral and Vercel" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(seo.title)}" />`,
    `<meta name="twitter:description" content="${esc(seo.description)}" />`,
    `<meta name="twitter:image" content="${ORIGIN}/og.jpg" />`,
  ].join("\n    ")
}

const noindexHead = `<title>Not found · Snip</title>\n    <meta name="description" content="This page is not on the shelf. Head home, or read the docs to install Snip." />\n    <meta name="robots" content="noindex" />`

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const templateFor = (name) => fs.readFileSync(path.join(SITE_DIR, `${name}.html`), "utf8")

function fill(template, { head, jsonLd, body }) {
  let html = template
  html = html.replace(/<!-- seo -->[\s\S]*?<!-- \/seo -->/, () => `<!-- seo -->\n    ${head}\n    <!-- /seo -->`)
  if (/<!-- json-ld -->/.test(html)) {
    html = html.replace(/<!-- json-ld -->/, () => jsonLd)
  } else if (jsonLd) {
    html = html.replace("</head>", `${jsonLd}\n  </head>`)
  }
  const analytics = process.env.VITE_CF_BEACON_TOKEN
    ? `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"${process.env.VITE_CF_BEACON_TOKEN}"}'></script>`
    : ""
  html = html.replace(/<!-- cf-analytics -->/, () => analytics)
  // The template's root is empty (one comment at most), so this regex cannot
  // stop at a nested div: it runs before any app HTML is inserted.
  html = html.replace(/<div id="root">[\s\S]*?<\/div>/, () => `<div id="root">${body}</div>`)
  return html
}

function writePage(route, html) {
  const file = route === "/" ? path.join(OUT, "index.html") : path.join(OUT, `${route.slice(1)}.html`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, html)
  return file
}

// ---------------------------------------------------------------------------
// Build the pages
// ---------------------------------------------------------------------------

const homeTemplate = templateFor("home")
const docsTemplate = templateFor("docs")
const written = []

for (const sitePath of paths) {
  const seo = siteSeo[sitePath]
  const { html, status, template } = render(sitePath)
  if (status !== 200) throw new Error(`prerender: ${sitePath} rendered status ${status}`)
  const jsonLd = `<script type="application/ld+json">${serializeJsonLd(buildStructuredData(sitePath, { dateModified: lastModified(sitePath) }))}</script>`
  const page = fill(template === "home" ? homeTemplate : docsTemplate, { head: headFor(sitePath, seo), jsonLd, body: html })
  written.push(writePage(sitePath, page))
}

// The 404 is a real page with the docs chrome, no canonical and no JSON-LD.
const notFound = render("/404")
const notFoundPage = fill(docsTemplate, { head: noindexHead, jsonLd: "", body: notFound.html })
fs.writeFileSync(path.join(OUT, "404.html"), notFoundPage)

// The templates themselves must not ship; the public assets in site/ stay.
for (const name of ["home.html", "docs.html"]) fs.rmSync(path.join(SITE_DIR, name), { force: true })

// ---------------------------------------------------------------------------
// Public assets, headers, redirects, sitemap, llms
// ---------------------------------------------------------------------------

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name)
    const target = path.join(to, entry.name)
    if (entry.isDirectory()) copyDir(source, target)
    else fs.copyFileSync(source, target)
  }
}

copyDir(path.join(WEB, "public/site"), SITE_DIR)

const headersSource = path.join(WEB, "site/_headers")
if (fs.existsSync(headersSource)) {
  let headers = fs.readFileSync(headersSource, "utf8").trimEnd()
  // Fonts every route needs, plus the hero image only on the home page.
  const sans = "</site/fonts/GeneralSans-Variable.woff2>; rel=preload; as=font; type=\"font/woff2\"; crossorigin"
  const display = "</site/fonts/BricolageGrotesque-Variable.woff2>; rel=preload; as=font; type=\"font/woff2\"; crossorigin"
  const hero = `</site/hero-scene-960.avif>; rel=preload; as=image; type=\"image/avif\"; imagesrcset=\"/site/hero-scene-640.avif 640w, /site/hero-scene-960.avif 960w, /site/hero-scene-1280.avif 1280w, /site/hero-scene-1920.avif 1920w\"; imagesizes=\"(min-width: 1440px) 1312px, 100vw\"; fetchpriority=high`
  if (!/^\/$/m.test(headers.split("\n").filter((line) => !line.startsWith(" ") && !line.startsWith("#")).join("\n"))) {
    headers += `\n\n# Prerender: the above-the-fold hero image and font, so both start with the HTML.\n/\n  Link: ${hero}, ${sans}\n`
  }
  if (!headers.includes("/site/fonts/BricolageGrotesque-Variable.woff2>")) {
    headers += `\n/docs/*\n  Link: ${sans}, ${display}\n\n/alternatives\n  Link: ${sans}, ${display}\n\n/alternatives/*\n  Link: ${sans}, ${display}\n`
  }
  fs.writeFileSync(path.join(OUT, "_headers"), `${headers}\n`)
}

const redirectsSource = path.join(WEB, "site/_redirects")
if (fs.existsSync(redirectsSource)) fs.copyFileSync(redirectsSource, path.join(OUT, "_redirects"))

const sitemap = [
  `<?xml version="1.0" encoding="UTF-8"?>`,
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
  ...paths.map((sitePath) => `  <url><loc>${ORIGIN}${sitePath}</loc><lastmod>${lastModified(sitePath).slice(0, 10)}</lastmod></url>`),
  `</urlset>`,
  ``,
].join("\n")
fs.writeFileSync(path.join(OUT, "sitemap.xml"), sitemap)

const llms = path.join(WEB, "scripts/generate-llms.mjs")
if (fs.existsSync(llms)) execFileSync(process.execPath, [llms, "--outDir", OUT], { cwd: WEB, stdio: "inherit" })

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

let failed = false
for (const file of [...written, path.join(OUT, "404.html")]) {
  const html = fs.readFileSync(file, "utf8")
  if (/style="[^"]*opacity:\s*0(?:[;"]|$)/.test(html)) {
    console.error(`prerender: inline opacity:0 in ${path.relative(OUT, file)}`)
    failed = true
  }
  const withoutJsonLd = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "")
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(withoutJsonLd)) {
    console.error(`prerender: inline script in ${path.relative(OUT, file)}`)
    failed = true
  }
}
if (failed) process.exit(1)

fs.rmSync(SSR, { recursive: true, force: true })
console.log(`prerender: ${written.length} pages + 404, sitemap with ${paths.length} routes, ${fs.readdirSync(SITE_DIR).length} site assets`)
