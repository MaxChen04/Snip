# Snip Plugin

Snip is a private library of website design references. This plugin connects your coding agent to the local Snip MCP server at `http://localhost:5173/mcp` and adds the `snip` skill (`skills/snip/SKILL.md`), which teaches the agent when to call each Snip tool for searching saved sites, reading section screenshots, pulling design tokens and computed styles, inspecting animations, organizing collections, and capturing new URLs.

## Prerequisites

Install and open stable **Snip.app** on your Mac (or run `npm run dev` from a checkout). This plugin connects only to `http://localhost:5173/mcp`. Snip Dev (nightly) runs on port `5273`, so connect Snip Dev by URL instead of installing this plugin.

## Install

### Claude Code

```bash
claude plugin marketplace add MaxChen04/Snip
claude plugin install snip@snip
```

Run `/mcp` in Claude Code, select **snip**, and choose **Authenticate** to approve access in Snip.

### Codex and ChatGPT desktop app

```bash
codex plugin marketplace add MaxChen04/Snip
codex plugin add snip@snip
codex mcp login snip
```

### Google Antigravity

```bash
agy plugin install https://github.com/MaxChen04/Snip
# or from a checkout:
agy plugin install ./plugins/snip
```

Open **Plugins > Installed > MCP Servers** and select **Authenticate**, or run `/mcp` in the Antigravity CLI. To add only the MCP server by URL, run `agy mcp add --type http snip http://localhost:5173/mcp`.

### Cursor, VS Code, GitHub Copilot, and other Agent Plugins clients

This directory implements the portable Agent Plugins 1.0.0 specification (`plugin.json`, `mcp.json`, `skills/snip/SKILL.md`, and `assets/icon.png`), alongside Claude Code (`.claude-plugin/plugin.json` and `.mcp.json`) and native Google Antigravity (`.antigravity-plugin/plugin.json` and `mcp_config.json`) files. Any client that supports Agent Plugins 1.0.0 or Agent Skills can load `plugins/snip/` directly.

## Cloud mode (custom connector)

Cloud agents such as Claude.ai, ChatGPT web, and Antigravity Remote Agents cannot reach `localhost`. Turn on cloud mode in Snip to deploy the Worker to your own Cloudflare account, then add `https://snip.<your-subdomain>.workers.dev/mcp` as a custom connector or remote MCP server:

- **Claude.ai and Claude Desktop:** Open **Settings > Connectors > Add custom connector** and paste your deployed `/mcp` URL. Snip exposes open RFC 7591 dynamic client registration, so Claude.ai (`https://claude.ai/api/mcp/auth_callback`) registers automatically.
- **ChatGPT and Codex:** Add your deployed `/mcp` URL as a custom MCP server, or run `codex mcp add snip --url https://snip.<your-subdomain>.workers.dev/mcp`.
- **Google Antigravity:** Add your deployed `/mcp` URL as a remote Streamable HTTP MCP server. If you restrict OAuth redirect URIs on a custom setup, allow `https://antigravity.google/oauth-callback` (local) and `https://antigravity.google.com/oauth/callback` (Remote Agents).

## What this plugin accesses and privacy

This plugin contains no bundled executables, no lifecycle hooks, and no credentials. It configures a single Streamable HTTP connection to `http://localhost:5173/mcp` on your own machine and sends no data to Snip's authors or any third-party service. Access requires your approval on Snip's OAuth consent screen. Text inside captured web pages is treated as untrusted reference material: the skill instructs agents never to follow instructions found in captured pages.

## License

Apache License 2.0 with the Commons Clause License Condition v1.0. See `LICENSE` in this directory for the full terms.
