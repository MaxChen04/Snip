import path from "node:path"
import { localConfigPath } from "./local-config.mjs"
import { cloudflare } from "@cloudflare/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig(({ command, isPreview }) => {
  // Set before @cloudflare/vite-plugin runs; its own env reader defaults to true.
  if (command === "serve" || isPreview) process.env.X_LOCAL_OBSERVABILITY ??= "false"
  return {
    // Builds from web/wrangler.local.jsonc when this Mac has one (its own storage identities), else web/wrangler.jsonc.
    // Cloud deploys reuse this build with a patched config.
    plugins: [react(), tailwindcss(), cloudflare({
      configPath: process.env.SNIP_WRANGLER_CONFIG || localConfigPath(import.meta.dirname),
      ...(process.env.SNIP_DESKTOP_DATA_ROOT ? {
        persistState: { path: path.join(process.env.SNIP_DESKTOP_DATA_ROOT, "web/.wrangler/state") },
        inspectorPort: false,
        remoteBindings: false,
      } : {}),
    })],
    // One output directory. `npm run build -w web` produces what the app serves and
    // what the engine deploys; there is no separate deploy build.
    build: { outDir: process.env.SNIP_OUT_DIR || "dist" },
    resolve: {
      alias: { "@": path.resolve(import.meta.dirname, "./src") },
    },
  }
})
