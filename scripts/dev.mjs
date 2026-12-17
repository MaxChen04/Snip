#!/usr/bin/env node
// `npm run dev`: applies the local database's pending migrations (backed up first, as an update does), then starts the web
// app's Vite dev server with any options given after `--`. A migration already running elsewhere is waited for, so the
// server never answers from a database that is missing tables or columns.
//
//   npm run dev                          http://localhost:5173
//   npm run dev -- --host 127.0.0.1      Vite options go after --

import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { migrate } from "./update.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

/**
 * Why these arguments cannot start the dev server, or null. Without `--`, npm keeps `--host` and the like for itself and
 * hands Vite only their values: `npm run dev --host 127.0.0.1` arrives as `127.0.0.1`, which Vite takes as the folder to
 * serve, and every page answers 404.
 */
export function refusal(argv) {
  if (!argv.length || argv[0].startsWith("-")) return null
  return `npm kept the option before "${argv[0]}" for itself, so Vite would serve a folder named "${argv[0]}" and answer every page with 404. Put Vite's options after --, for example \`npm run dev -- --host 127.0.0.1\`.`
}

export function dev(argv, root = ROOT) {
  const problem = refusal(argv)
  if (problem) {
    console.error(`\n\x1b[31m✗\x1b[0m ${problem}`)
    process.exit(1)
  }
  migrate(root)
  const vite = spawn(process.execPath, [path.join(ROOT, "node_modules/vite/bin/vite.js"), ...argv], { cwd: path.join(root, "web"), stdio: "inherit" })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => vite.kill(signal))
  vite.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) dev(process.argv.slice(2))
