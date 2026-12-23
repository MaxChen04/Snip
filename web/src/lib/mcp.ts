/**
 * The MCP endpoint for the Snip instance this page is served from. The Worker serves /mcp on
 * every origin it runs on, so this is http://localhost:5173/mcp inside the local Snip.app and
 * https://snip.<subdomain>.workers.dev/mcp on a deployed site.
 */
export function mcpUrl(origin: string = location.origin): string {
  return `${origin.replace(/\/$/, "")}/mcp`
}

/** True when the page is the local Snip.app or dev server, which only agents on this machine can reach. */
export function isLocalOrigin(origin: string = location.origin): boolean {
  try {
    const { hostname } = new URL(origin)
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname.endsWith(".localhost")
  } catch {
    return false
  }
}

export const claudeCodeCommand = (url: string) => `claude mcp add --scope user --transport http snip ${url}`
export const mcpJsonConfig = (url: string) => JSON.stringify({ mcpServers: { snip: { url } } }, null, 2)

/** Codex CLI, IDE extension and Codex desktop app share ~/.codex/config.toml. */
export const codexCommand = (url: string) => `codex mcp add snip --url ${url}`
export const codexToml = (url: string) => `[mcp_servers.snip]\nurl = ${JSON.stringify(url)}`

/**
 * The Snip plugin bundles this MCP server, at Snip's local address, with a skill that teaches the agent the tools.
 * Its marketplace is this repository (.claude-plugin/ for Claude Code, .agents/plugins/ for Codex, and plugins/snip/ for Antigravity and Agent Plugins 1.0.0 clients).
 */
export const PLUGIN_MARKETPLACE = "MaxChen04/Snip"
/** The library the plugin connects to: stable Snip on this Mac. Matches plugins/snip/.mcp.json, mcp.json and mcp_config.json. Snip Dev and cloud libraries live elsewhere. */
export const PLUGIN_MCP_URL = "http://localhost:5173/mcp"
/** Two steps, which every Claude Code with plugins accepts; the one-step --marketplace flag needs 2.1.292 or later in a terminal. */
export const claudePluginCommands = `claude plugin marketplace add ${PLUGIN_MARKETPLACE}\nclaude plugin install snip@snip`
export const codexPluginCommands = `codex plugin marketplace add ${PLUGIN_MARKETPLACE}\ncodex plugin add snip@snip`
export const antigravityCommand = (url: string) => `agy mcp add --type http snip ${url}`
export const antigravityPluginCommand = `agy plugin install https://github.com/${PLUGIN_MARKETPLACE}`

/** OpenCode wants an "mcp" block (not "mcpServers") and type "remote". */
export const opencodeJson = (url: string) =>
  JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp: { snip: { type: "remote", url, enabled: true } } }, null, 2)
