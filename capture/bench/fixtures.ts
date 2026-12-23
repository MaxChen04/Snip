import http from "node:http"

export type FixtureKind = "motion" | "static" | "delayed-fonts"

// ---------------------------------------------------------------- motion fixture (legacy-identical)
// A static marketing-style site: sticky nav, gradient hero, marquee animation, scroll-reveal
// sections with lazy images, hover transitions and a cookie banner. Deterministic and offline.
export const FIXTURE: Record<string, number> = { "/": 14, "/pricing": 8, "/about": 8, "/blog": 10 } // sections per page
const WORDS = "design system motion layout grid token colour type spacing radius shadow surface interface component pattern product brand story launch build ship team customer".split(" ")
const words = (seed: number, n: number) => Array.from({ length: n }, (_, i) => WORDS[(seed * 7 + i * 13) % WORDS.length]).join(" ")
const CSS = `*{box-sizing:border-box}body{margin:0;font:16px/1.6 -apple-system,system-ui,sans-serif;color:#18181b;background:#fafaf9}
nav{position:sticky;top:0;display:flex;gap:28px;align-items:center;padding:16px 48px;background:#fffc;backdrop-filter:blur(8px);border-bottom:1px solid #eee;z-index:10}
nav a{color:#3f3f46;text-decoration:none;transition:color .2s}nav a:hover{color:#6d28d9}
.btn{display:inline-block;padding:12px 22px;border-radius:10px;background:#6d28d9;color:#fff;text-decoration:none;transition:background-color .25s,transform .25s,box-shadow .25s}
.btn:hover{background:#5b21b6;transform:translateY(-2px);box-shadow:0 8px 24px #6d28d955}
.btn.ghost{background:transparent;color:#6d28d9;border:1px solid #6d28d9}.btn.ghost:hover{background:#f5f3ff}
.hero{padding:120px 48px;background:linear-gradient(135deg,#ede9fe,#fce7f3 50%,#e0f2fe);text-align:center}
.hero h1{font-size:72px;line-height:1.05;margin:0 0 24px;background:linear-gradient(90deg,#6d28d9,#db2777);-webkit-background-clip:text;color:transparent}
.marquee{overflow:hidden;white-space:nowrap;border-block:1px solid #eee;padding:18px 0;font-size:20px;color:#71717a}
.marquee div{display:inline-block;animation:slide 30s linear infinite}@keyframes slide{to{transform:translateX(-50%)}}
section{padding:72px 48px;max-width:1200px;margin:0 auto}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}
.card{padding:24px;border-radius:16px;background:#fff;box-shadow:0 1px 3px #0001;transition:transform .3s,box-shadow .3s}
.card:hover{transform:translateY(-4px);box-shadow:0 12px 32px #0002}.card img{width:100%;height:auto;border-radius:10px;display:block}
.reveal{opacity:0;transform:translateY(32px);transition:opacity .6s,transform .6s}.reveal.in{opacity:1;transform:none}
.cookie{position:fixed;left:24px;right:24px;bottom:24px;padding:20px;background:#18181b;color:#fff;border-radius:12px;display:flex;justify-content:space-between;align-items:center;z-index:20}
footer{padding:48px;background:#18181b;color:#a1a1aa}footer a{color:#e4e4e7;margin-right:16px}`

const svg = (seed: number) => {
  const hue = (seed * 47) % 360
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 80% 70%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 80% 55%)"/></linearGradient></defs><rect width="600" height="400" fill="url(#g)"/>${Array.from({ length: 6 }, (_, i) => `<circle cx="${(seed * 31 + i * 97) % 600}" cy="${(seed * 17 + i * 71) % 400}" r="${30 + ((seed + i) % 5) * 18}" fill="#fff" fill-opacity="0.${2 + (i % 5)}"/>`).join("")}</svg>`
}

function fixturePage(path: string, sections: number) {
  const name = path === "/" ? "Home" : path.slice(1)
  const nav = Object.keys(FIXTURE).map((p) => `<a href="${p}">${p === "/" ? "Home" : p.slice(1)}</a>`).join("")
  const body = Array.from({ length: sections }, (_, s) => {
    const cards = Array.from({ length: 3 }, (_, c) => {
      const seed = s * 3 + c + name.length * 11
      return `<div class="card"><img src="/img/${seed}.svg" width="600" height="400" loading="lazy" alt=""><h3>${words(seed, 3)}</h3><p>${words(seed + 1, 22)}</p>${s === 0 && c === 0 ? `<a class="btn ghost" href="#">Explore ${name} ${words(seed, 1)}</a>` : ""}</div>`
    }).join("")
    return `<section class="reveal"><h2>${words(s + name.length, 4)}</h2><p>${words(s, 40)}</p><div class="grid">${cards}</div></section>`
  }).join("")
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture ${name}</title><meta name="description" content="Benchmark fixture ${name}"><link rel="stylesheet" href="/site.css"></head><body>
<nav><strong>Fixture</strong>${nav}<a class="btn" href="#">Start ${name} trial</a></nav>
<header class="hero"><h1>${words(name.length, 5)}</h1><p>${words(name.length + 3, 18)}</p><a class="btn" href="#">Get ${name} now</a> <a class="btn ghost" href="#">Talk to ${name} sales</a></header>
<div class="marquee"><div>${words(1, 40)} · ${words(1, 40)} · </div></div>${body}
<footer>${nav}<p>© Fixture</p></footer>
<div class="cookie" id="cookie-consent">We use cookies to improve your experience. <button onclick="this.parentNode.remove()">Accept all</button></div>
<script>const io=new IntersectionObserver(es=>es.forEach(e=>e.isIntersecting&&e.target.classList.add('in')),{threshold:.1});document.querySelectorAll('.reveal').forEach(el=>io.observe(el))</script>
</body></html>`
}

// ---------------------------------------------------------------- static pixel oracle fixture
const STATIC_CSS = `*{box-sizing:border-box}body{margin:0;font:16px/1.5 -apple-system,system-ui,sans-serif;color:#111827;background:#ffffff}
header{padding:48px;background:#1e293b;color:#f8fafc}
header h1{margin:0 0 12px;font-size:42px;line-height:1.15}
section{padding:48px;border-bottom:1px solid #e2e8f0}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-top:20px}
.box{padding:20px;border:1px solid #cbd5e1;background:#f8fafc}
footer{padding:36px 48px;background:#0f172a;color:#cbd5e1}`

function staticOraclePage(path: string, sections: number) {
  const name = path === "/" ? "Oracle" : path.slice(1)
  const nav = Object.keys(FIXTURE).map((p) => `<a href="${p}">${p === "/" ? "Oracle" : p.slice(1)}</a>`).join(" | ")
  const blocks = Array.from({ length: sections }, (_, s) =>
    `<section style="background:${s % 2 === 0 ? "#ffffff" : "#f1f5f9"}"><h2>Section ${s + 1}: ${words(s + 2, 3)}</h2><p>${words(s + 5, 28)}</p><div class="grid">${[0, 1, 2].map((c) => `<div class="box"><img src="/img/${s * 3 + c + 1}.svg" width="600" height="400" alt=""><h3>Card ${s + 1}.${c + 1}</h3><p>${words(s + c, 12)}</p></div>`).join("")}</div></section>`,
  ).join("")
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Static ${name}</title><link rel="stylesheet" href="/static.css"></head><body>
<header><h1>Static Pixel Oracle: ${name}</h1><p>${nav}</p></header>${blocks}<footer>Static Footer · ${name}</footer></body></html>`
}

// ---------------------------------------------------------------- delayed cross-origin CSS/font fixture
// Minimal synthetic TrueType/WOFF2-ish response bytes (valid sfnt header? Chromium rejects invalid font bytes gracefully,
// and we also verify cross-origin CORS headers, delay timings, CSS/font request counts, and snapshot inlining).
const SYNTHETIC_WOFF2 = Buffer.from(
  "d09GMgABAAAAAAEoAA0AAAAABQAAAAC9AAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP0ZGVE0cGh4GYACCcggEEQgK",
  "base64",
)

const closeServer = (server: http.Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

export interface FixtureHandle {
  kind: FixtureKind
  base: string
  assetOrigin?: string
  paths: string[]
  close(): Promise<void>
}

export async function startFixture(
  kind: FixtureKind = "motion",
  opts: { cssDelayMs?: number; fontDelayMs?: number } = {},
): Promise<FixtureHandle> {
  if (kind === "static") {
    const pages: Record<string, number> = { "/": 4, "/pricing": 3, "/about": 3, "/blog": 3 }
    let base = ""
    const server = http.createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname
      const send = (type: string, body: string) => {
        res.writeHead(200, { "content-type": type, "cache-control": "max-age=3600" })
        res.end(body)
      }
      if (path in pages) return send("text/html; charset=utf-8", staticOraclePage(path, pages[path]!))
      if (path === "/static.css") return send("text/css", STATIC_CSS)
      if (path === "/sitemap.xml") return send("application/xml", `<urlset>${Object.keys(pages).map((p) => `<url><loc>${base}${p}</loc></url>`).join("")}</urlset>`)
      const img = path.match(/^\/img\/(\d+)\.svg$/)
      if (img) return send("image/svg+xml", svg(Number(img[1])))
      res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    return { kind, base, paths: Object.keys(pages), close: () => closeServer(server) }
  }

  if (kind === "delayed-fonts") {
    const cssDelayMs = opts.cssDelayMs ?? 150
    const fontDelayMs = opts.fontDelayMs ?? 200
    let assetOrigin = ""
    let base = ""
    const assetServer = http.createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname
      res.setHeader("access-control-allow-origin", "*")
      if (path === "/remote.css") {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" })
          res.end(
            `@font-face{font-family:"SnipDelayed";font-style:normal;font-weight:400;src:url("${assetOrigin}/font-regular.woff2") format("woff2")}\n` +
              `@font-face{font-family:"SnipDelayed";font-style:normal;font-weight:700;src:url("${assetOrigin}/font-bold.woff2") format("woff2")}\n` +
              `${STATIC_CSS}\nbody{font-family:"SnipDelayed",-apple-system,sans-serif}`,
          )
        }, cssDelayMs)
        return
      }
      if (path === "/font-regular.woff2" || path === "/font-bold.woff2") {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "font/woff2", "cache-control": "no-store" })
          res.end(SYNTHETIC_WOFF2)
        }, fontDelayMs)
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => assetServer.listen(0, "127.0.0.1", resolve))
    assetOrigin = `http://127.0.0.1:${(assetServer.address() as { port: number }).port}`

    const pages = ["/"]
    const primaryServer = http.createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname
      if (path === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
        res.end(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Delayed Cross-Origin Fonts</title>` +
            `<link rel="stylesheet" href="${assetOrigin}/remote.css" crossorigin="anonymous"></head><body>` +
            `<header><h1>Delayed Cross-Origin CSS & Font Fixture</h1></header>` +
            `<section><h2>Typography check</h2><p>${words(3, 32)}</p></section>` +
            `<footer>Delayed fixture</footer></body></html>`,
        )
        return
      }
      if (path === "/sitemap.xml") {
        res.writeHead(200, { "content-type": "application/xml" })
        res.end(`<urlset><url><loc>${base}/</loc></url></urlset>`)
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => primaryServer.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(primaryServer.address() as { port: number }).port}`
    return {
      kind,
      base,
      assetOrigin,
      paths: pages,
      close: async () => {
        await Promise.all([closeServer(primaryServer), closeServer(assetServer)])
      },
    }
  }

  let base = ""
  const server = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname
    const send = (type: string, body: string) => {
      res.writeHead(200, { "content-type": type, "cache-control": "max-age=3600" })
      res.end(body)
    }
    if (path in FIXTURE) return send("text/html; charset=utf-8", fixturePage(path, FIXTURE[path]!))
    if (path === "/site.css") return send("text/css", CSS)
    if (path === "/sitemap.xml") return send("application/xml", `<urlset>${Object.keys(FIXTURE).map((p) => `<url><loc>${base}${p}</loc></url>`).join("")}</urlset>`)
    const img = path.match(/^\/img\/(\d+)\.svg$/)
    if (img) return send("image/svg+xml", svg(Number(img[1])))
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { kind: "motion", base, paths: Object.keys(FIXTURE), close: () => closeServer(server) }
}
