import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { migrate } from "./update.mjs"

const first = process.argv[2]
if (first && !first.startsWith("-")) {
  console.error("Unexpected folder argument. Put Vite options after --, for example `npm run dev -- --host 127.0.0.1`.")
  process.exit(1)
}
// Disable Miniflare's local trace collector by default; explicit "true" still opts in.
process.env.X_LOCAL_OBSERVABILITY ??= "false"
process.chdir(path.resolve(import.meta.dirname, "../web"))
migrate({ checkOnly: true })
const vite = path.join(path.dirname(createRequire(import.meta.url).resolve("vite/package.json")), "bin/vite.js")
await import(pathToFileURL(vite).href)
