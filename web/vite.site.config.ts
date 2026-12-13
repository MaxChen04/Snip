// Static build of the public site (usesnip.dev): a two-entry client build
// (home + docs) and a matching SSR build, turned into prerendered HTML by
// scripts/prerender-site.mjs. `npm run build:site` runs all three steps.
import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const here = import.meta.dirname

export default defineConfig(({ isSsrBuild }) => ({
  root: here,
  // The SSR bundle only renders; it must not emit a second copy of the assets.
  plugins: isSsrBuild ? [react()] : [react(), tailwindcss()],
  define: { "import.meta.env.VITE_PUBLIC_SITE": JSON.stringify("1") },
  // App files in web/public never reach the site build. Site assets are copied
  // by the prerender step from web/public/site, and site/public holds the
  // crawler files (robots.txt, security.txt, og image) owned by another change.
  publicDir: isSsrBuild ? false : "site/public",
  build: isSsrBuild
    ? { outDir: "dist-site-ssr", emptyOutDir: true }
    : {
        outDir: "dist-site",
        emptyOutDir: true,
        rollupOptions: {
          input: {
            home: path.resolve(here, "site/home.html"),
            docs: path.resolve(here, "site/docs.html"),
            // The hero's inspector frame: the app's own inspector over the sample library, loaded on demand.
            inspector: path.resolve(here, "site/inspector.html"),
          },
        },
      },
  resolve: {
    // The site has no api: the hero's inspector reads the sample library through a read-only stand-in.
    alias: [
      { find: /^@\/lib\/api$/, replacement: path.resolve(here, "src/site/sample-api.ts") },
      { find: "@", replacement: path.resolve(here, "./src") },
    ],
  },
}))
