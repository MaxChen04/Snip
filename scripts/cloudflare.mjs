#!/usr/bin/env node
// Thin wrapper: every argument is forwarded to the provisioning engine, and
// nothing is implemented here.
//
//   npm run setup:cloudflare                    → setup
//   npm run setup:cloudflare -- status          → status
//   npm run setup:cloudflare -- setup --json    → setup, NDJSON
//
// The engine defaults to `setup` when no command is given, which is why this
// file must never add one: npm appends `--` arguments after the whole script
// string, so a hardcoded `setup` would silently swallow the real command.

import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createRequire } from "node:module"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const cli = require(path.join(ROOT, "desktop/provision/cli.cjs"))

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  // Every argument goes straight to the engine, including an unknown command, so `--json` still gets one
  // `result` event. This file must not keep its own list of command names.
  const { code } = await cli.main(process.argv.slice(2))
  process.exitCode = code
}
