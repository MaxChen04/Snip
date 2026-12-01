// Static build of the public site (usesnip.dev): the landing page, the docs and
// the setup guide, with no Worker script. `npm run build:site` writes dist-site/,
// which Cloudflare serves directly.
import fs from "node:fs"
import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

const ORIGIN = "https://usesnip.dev"
const TITLE = "Snip: a shelf for the websites you admire"
const DESCRIPTION =
  "Paste a URL. Snip captures every page, its styles and its motion, then keeps it all in a free, self-hosted library your coding agent can search over MCP."

const pages = [
  { path: "/", title: TITLE, description: DESCRIPTION },
  // One HTML file per docs page; the titles and ledes match web/src/components/docs/content.
  { path: "/docs/install", title: "Install Snip · Snip docs", description: "Install Snip on your Mac with one command. Then capture your first site and connect your agent." },
  { path: "/docs/use", title: "Use Snip · Snip docs", description: "Capture sites, find what you saved, and hand exact references to your agent." },
  { path: "/docs/connect", title: "Connect your agent · Snip docs", description: "Give Claude Code, Codex or another agent access to your library over MCP." },
  { path: "/docs/cloud", title: "Cloud mode · Snip docs", description: "Copy your library to your own Cloudflare account. Then open it on other devices and connect cloud agents." },
  { path: "/docs/privacy", title: "Privacy and security · Snip docs", description: "Your library stays on your Mac, or in your own Cloudflare account. No Snip server sees it." },
  { path: "/docs/develop", title: "Develop Snip · Snip docs", description: "Run Snip from source, change it, and send a pull request." },
  {
    path: "/guide",
    title: "Setup and privacy · Snip",
    description: "Where Snip keeps your data, who can reach it, and how to deploy your own copy on Cloudflare’s free plan.",
  },
]

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")

function head(p: (typeof pages)[number]) {
  const url = ORIGIN + p.path
  return [
    `<!-- seo -->`,
    `<title>${esc(p.title)}</title>`,
    `<meta name="description" content="${esc(p.description)}" />`,
    `<link rel="canonical" href="${url}" />`,
    // The site is paper in both schemes, so Safari tints its status bar and toolbar to match.
    `<meta name="theme-color" content="#fffdf7" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Snip" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${esc(p.title)}" />`,
    `<meta property="og:description" content="${esc(p.description)}" />`,
    `<meta property="og:image" content="${ORIGIN}/og.jpg" />`,
    `<meta property="og:image:width" content="2400" />`,
    `<meta property="og:image:height" content="1260" />`,
    `<meta property="og:image:alt" content="Meet Snip: the Snip library window with saved sites from Linear, Mistral and Vercel" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(p.title)}" />`,
    `<meta name="twitter:description" content="${esc(p.description)}" />`,
    `<meta name="twitter:image" content="${ORIGIN}/og.jpg" />`,
    `<!-- /seo -->`,
  ].join("\n    ")
}

const withHead = (html: string, p: (typeof pages)[number]) =>
  html.replace(/<!-- seo -->[\s\S]*<!-- \/seo -->|<title>.*<\/title>/, () => head(p))

function publicSite(): Plugin {
  let outDir = ""
  return {
    name: "snip-public-site",
    configResolved(c) {
      outDir = c.build.outDir
    },
    transformIndexHtml: {
      order: "pre",
      handler: (html) =>
        withHead(html, pages[0])
          .replace("/src/main.tsx", "/src/site-main.tsx")
          // The site uses the mascot tile as its icon; the app keeps its own favicon files.
          .replace('href="/favicon.png"', 'href="/site/icons/favicon-64.png"')
          .replace('href="/favicon-32.png"', 'href="/site/icons/favicon-32.png"')
          .replace('href="/apple-touch-icon.png"', 'href="/site/icons/apple-touch-icon.png"')
          // Draw edge to edge on iPhone; the page pads itself with env(safe-area-inset-*) so nothing sits under the notch, Dynamic Island or home indicator.
          .replace('content="width=device-width, initial-scale=1.0"', 'content="width=device-width, initial-scale=1.0, viewport-fit=cover"'),
    },
    closeBundle() {
      const index = fs.readFileSync(path.join(outDir, "index.html"), "utf8")
      // One HTML file per route so each has its own title, description and canonical URL.
      for (const p of pages.slice(1)) {
        const dir = path.join(outDir, p.path)
        fs.mkdirSync(dir, { recursive: true })
        // Only the landing page pads for the safe area, so the other pages keep the default viewport.
        fs.writeFileSync(path.join(dir, "index.html"), withHead(index, p).replace(", viewport-fit=cover", ""))
      }
      fs.writeFileSync(
        path.join(outDir, "404.html"),
        withHead(index, { path: "/", title: "Not found · Snip", description: DESCRIPTION }).replace(", viewport-fit=cover", "").replace(
          /<link rel="canonical"[^>]*>\n\s*/,
          `<meta name="robots" content="noindex" />\n    `,
        ),
      )
      // Social preview at 1200×630, rendered at 2x: "Meet Snip" beside the playable hero window.
      fs.copyFileSync(path.join(__dirname, "site/og.jpg"), path.join(outDir, "og.jpg"))
      fs.copyFileSync(path.join(__dirname, "site/_headers"), path.join(outDir, "_headers"))
      fs.writeFileSync(path.join(outDir, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`)
      const today = new Date().toISOString().slice(0, 10)
      fs.writeFileSync(
        path.join(outDir, "sitemap.xml"),
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
          pages.map((p) => `  <url><loc>${ORIGIN}${p.path}</loc><lastmod>${today}</lastmod></url>\n`).join("") +
          `</urlset>\n`,
      )
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), publicSite()],
  define: { "import.meta.env.VITE_PUBLIC_SITE": JSON.stringify("1") },
  publicDir: "public",
  build: { outDir: "dist-site", emptyOutDir: true },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
})
