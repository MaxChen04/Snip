import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { PLUGIN_MCP_URL } from "../src/lib/mcp"

// The Connect MCP dialog offers the plugin only where PLUGIN_MCP_URL is the library being viewed, so it must be the
// address the plugin really connects to, for both Claude Code and Codex.
test("the plugin's MCP server is the address the dialog checks against", async () => {
  const root = new URL("../../plugins/snip/", import.meta.url)
  const mcp = JSON.parse(await readFile(new URL(".mcp.json", root), "utf8"))
  assert.equal(mcp.mcpServers.snip.url, PLUGIN_MCP_URL)
  const codex = JSON.parse(await readFile(new URL(".codex-plugin/plugin.json", root), "utf8"))
  assert.equal(codex.mcpServers, "./.mcp.json")
})
