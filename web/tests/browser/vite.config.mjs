// Vite config for the browser tests only: the real SPA (same aliases and plugins) without the Cloudflare Worker
// plugin, because every /api and /auth call is mocked by Playwright. Not used by the app itself.
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

export default defineConfig({
  root: web,
  configFile: false,
  // Own cache so parallel runs, or other agents' dev servers, never share or rewrite optimizer state.
  cacheDir: path.join(os.tmpdir(), `snip-browser-vite-${process.env.SNIP_BROWSER_PORT ?? "x"}`),
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.join(web, "src") } },
  build: {
    outDir: "dist-browser",
    emptyOutDir: true,
    // Keep site/home.html in the self-hosted variant (no VITE_PUBLIC_SITE=1) for the /site/home.html browser tests.
    rollupOptions: {
      input: {
        index: path.join(web, "index.html"),
        siteHome: path.join(web, "site/home.html"),
      },
    },
  },
  server: { fs: { allow: [path.resolve(web, "..")] } },
  clearScreen: false,
})
