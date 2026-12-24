import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import { PLUGIN_MCP_URL } from "../src/lib/mcp"

const pluginRoot = new URL("../../plugins/snip/", import.meta.url)
const repoRoot = new URL("../../", import.meta.url)

async function readJson(relativePath: string, base: URL = pluginRoot) {
  return JSON.parse(await readFile(new URL(relativePath, base), "utf8"))
}

// The Connect MCP dialog offers the plugin only where PLUGIN_MCP_URL is the library being viewed, so every client's
// MCP config must target that exact address.
test("every plugin MCP config points at PLUGIN_MCP_URL with the right transport field", async () => {
  const claudeMcp = await readJson(".mcp.json")
  assert.equal(claudeMcp.mcpServers.snip.type, "http")
  assert.equal(claudeMcp.mcpServers.snip.url, PLUGIN_MCP_URL)

  const portableMcp = await readJson("mcp.json")
  assert.equal(portableMcp.$schema, "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json")
  assert.equal(portableMcp.mcpServers.snip.type, "streamable-http")
  assert.equal(portableMcp.mcpServers.snip.url, PLUGIN_MCP_URL)

  const antigravityMcp = await readJson("mcp_config.json")
  assert.equal(antigravityMcp.mcpServers.snip.url, PLUGIN_MCP_URL)
})

test("all plugin manifests share name, version, license and valid OpenAI/Antigravity metadata", async () => {
  const portable = await readJson("plugin.json")
  const claude = await readJson(".claude-plugin/plugin.json")
  const codex = await readJson(".codex-plugin/plugin.json")
  const antigravity = await readJson(".antigravity-plugin/plugin.json")
  const desktop = await readJson("desktop/package.json", repoRoot)
  const agentsMarketplace = await readJson(".agents/plugins/marketplace.json", repoRoot)

  assert.equal(portable.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json")
  assert.equal(antigravity.$schema, "https://antigravity.google/schemas/v1/plugin.json")
  assert.equal(codex.mcpServers, "./.mcp.json")
  assert.equal(codex.skills, "./skills/")

  for (const [label, manifest] of [
    ["plugin.json", portable],
    [".claude-plugin/plugin.json", claude],
    [".codex-plugin/plugin.json", codex],
    [".antigravity-plugin/plugin.json", antigravity],
  ] as const) {
    assert.equal(manifest.name, "snip", `${label} name`)
    assert.equal(manifest.version, desktop.version, `${label} version matches desktop/package.json`)
    assert.equal(manifest.license, "SEE LICENSE IN LICENSE", `${label} license`)
  }

  const openaiInterface = portable.extensions?.["com.openai"]?.interface
  assert.ok(openaiInterface, "plugin.json defines extensions.com.openai.interface")
  assert.deepEqual(codex.interface, openaiInterface, ".codex-plugin/plugin.json interface matches plugin.json")

  assert.ok(openaiInterface.displayName.length > 0 && openaiInterface.displayName.length <= 30)
  assert.ok(openaiInterface.shortDescription.length > 0 && openaiInterface.shortDescription.length <= 30)
  assert.ok(openaiInterface.longDescription.length > 0 && openaiInterface.longDescription.length <= 4000)
  assert.ok(openaiInterface.developerName.length > 0 && openaiInterface.developerName.length <= 80)
  assert.ok(Array.isArray(openaiInterface.capabilities) && openaiInterface.capabilities.length <= 20)
  for (const cap of openaiInterface.capabilities) assert.ok(typeof cap === "string" && cap.length <= 120)

  assert.ok(Array.isArray(openaiInterface.defaultPrompt) && openaiInterface.defaultPrompt.length <= 3)
  assert.equal(new Set(openaiInterface.defaultPrompt).size, openaiInterface.defaultPrompt.length)
  for (const prompt of openaiInterface.defaultPrompt) {
    assert.ok(prompt.length > 0 && prompt.length <= 128)
    assert.equal(prompt.includes("@"), false)
  }

  assert.ok(Array.isArray(antigravity.suggestedPrompts) && antigravity.suggestedPrompts.length <= 3)
  assert.equal(antigravity.displayName, "Snip")
  assert.equal(antigravity.logo, "assets/icon.png")

  assert.equal(agentsMarketplace.interface?.displayName, "Snip")
  assert.equal(typeof agentsMarketplace.plugins?.[0]?.category, "string")
  assert.ok(agentsMarketplace.plugins[0].category.length > 0)
})

test("plugin ships matching LICENSE, bounded icon asset, >=40-word README and valid SKILL.md", async () => {
  const [rootLicense, pluginLicense, readme, skill, iconStats] = await Promise.all([
    readFile(new URL("LICENSE", repoRoot)),
    readFile(new URL("LICENSE", pluginRoot)),
    readFile(new URL("README.md", pluginRoot), "utf8"),
    readFile(new URL("skills/snip/SKILL.md", pluginRoot), "utf8"),
    stat(new URL("assets/icon.png", pluginRoot)),
  ])

  assert.ok(rootLicense.equals(pluginLicense), "plugins/snip/LICENSE matches root LICENSE byte-for-byte")
  assert.ok(iconStats.size > 0 && iconStats.size <= 5 * 1024 * 1024, "icon.png is non-empty and <= 5 MiB")

  const proseWithoutCode = readme.replace(/```[\s\S]*?```/g, " ")
  const words = proseWithoutCode.match(/[A-Za-z0-9]+/g) ?? []
  assert.ok(words.length >= 40, `README.md must have >= 40 non-code words (got ${words.length})`)

  const frontmatter = skill.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1]
  assert.ok(frontmatter, "SKILL.md has YAML frontmatter")
  assert.match(frontmatter, /^name:\s*snip\s*$/m)
  assert.match(frontmatter, /^description:\s*\S+/m)
})
