#!/usr/bin/env node
/**
 * Generate the machine-readable copies of the docs from the same React content that renders the site.
 *
 *   node web/scripts/generate-llms.mjs --outDir dist-site
 *   node web/scripts/generate-llms.mjs --outDir dist-site --check
 *
 * The script imports the docs content through tsx (so JSX and the `@/` alias work), renders the one-off figures
 * with react-dom/server, and writes:
 *
 *   llms.txt
 *   llms-full.txt
 *   docs/install.md, docs/use.md, docs/connect.md, docs/cloud.md, docs/privacy.md, docs/develop.md
 *   alternatives.md, alternatives/mobbin.md, alternatives/cosmos.md, alternatives/refero.md
 *
 * The canonical facts, FAQ and tool list live in `web/src/site/seo-copy.ts`, not in this script. Tool descriptions
 * come from the Connect docs table, and comparison copy comes from compare-data.ts.
 * `--check` compares the output without writing, which lets the site build fail when a docs edit was not mirrored.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { renderToStaticMarkup } from "react-dom/server"
import { tsImport } from "tsx/esm/api"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
// web/tsconfig.app.json holds the `@/*` alias and the JSX settings; the root tsconfig is only a solution file.
process.env.TSX_TSCONFIG_PATH ||= path.join(ROOT, "tsconfig.app.json")

const contentFile = (name) => path.join(ROOT, "src/components/docs/content", `${name}.tsx`)

async function loadModules() {
  const [{ install }, { use }, { connect }, { cloud }, { privacy }, { develop }, copy, compare] = await Promise.all([
    tsImport(contentFile("install"), import.meta.url),
    tsImport(contentFile("use"), import.meta.url),
    tsImport(contentFile("connect"), import.meta.url),
    tsImport(contentFile("cloud"), import.meta.url),
    tsImport(contentFile("privacy"), import.meta.url),
    tsImport(contentFile("develop"), import.meta.url),
    tsImport(path.join(ROOT, "src/site/seo-copy.ts"), import.meta.url),
    tsImport(path.join(ROOT, "src/components/site/compare/compare-data.ts"), import.meta.url),
  ])
  return { pages: [install, use, connect, cloud, privacy, develop], compare, copy }
}

/** Turn a docs Rich value into Markdown without touching the JSX renderer. */
export function richToMarkdown(text) {
  if (text == null) return ""
  if (typeof text === "string") return text
  return text
    .map((run) => {
      if (typeof run === "string") return run
      if ("b" in run) return `**${run.b}**`
      if ("code" in run) return `\`${run.code}\``
      if ("a" in run) return `[${run.a}](${run.href})`
      if (run.key === "plus") return "`+`"
      return ""
    })
    .join("")
}

function escapeCell(text) {
  return text.replace(/\|/g, "\\|").replace(/\n+/g, " ")
}

function htmlToMarkdown(html) {
  let out = html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = tag.match(/\bsrc="([^"]*)"/i)?.[1] ?? ""
    const alt = tag.match(/\balt="([^"]*)"/i)?.[1] ?? ""
    if (!src) return ""
    const url = src.startsWith("http") ? src : `https://usesnip.dev${src.startsWith("/") ? "" : "/"}${src}`
    return `\n![${decodeEntities(alt)}](${url})\n`
  })
  out = out.replace(/<svg\b[\s\S]*?<\/svg>/gi, "")
  // The one-off figures use spans as layout blocks, not only for inline emphasis. A line break after each
  // closing span keeps labels and commands from running together; extra blank lines collapse below.
  out = out.replace(/<\/(p|div|figure|figcaption|li|h[1-6]|tr|section|span)>/gi, "\n")
  out = out.replace(/<br\s*\/?>/gi, "\n")
  out = out.replace(/<[^>]+>/g, "")
  out = decodeEntities(out)
  return out
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line, i, lines) => line || (i > 0 && lines[i - 1]))
    .join("\n")
    .replace(/^\$\n+(?=\S)/gm, "$ ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function decodeEntities(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&hellip;/g, "…")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
}

function renderNode(node) {
  if (node == null) return ""
  return htmlToMarkdown(renderToStaticMarkup(node))
}

function blockToMarkdown(block) {
  switch (block.t) {
    case "p":
      return richToMarkdown(block.text)
    case "h3":
      return `### ${block.text}`
    case "actions":
      return block.items.map((item) => `- ${richToMarkdown(item)}`).join("\n")
    case "terminal": {
      const lines = block.lines.map((line) => {
        if ("gap" in line) return ""
        if ("cmd" in line) return `$ ${line.cmd}`
        if ("ok" in line) return `✓ ${line.ok}`
        if ("fail" in line) return `✗ ${line.fail}`
        if ("warn" in line) return `! ${line.warn}`
        if ("success" in line) return line.success
        if ("summary" in line) return line.summary
        if ("out" in line) return line.out
        return ""
      })
      const fenced = ["```sh", ...lines, "```"].join("\n")
      return [block.title ? `**${block.title}**` : "", fenced, block.caption ? richToMarkdown(block.caption) : ""].filter(Boolean).join("\n\n")
    }
    case "command":
      return `\`${block.text}\``
    case "result":
      return `**Result:** ${richToMarkdown(block.text)}`
    case "conditions":
      return ["| If | Then |", "| --- | --- |", ...block.rows.map(([a, b]) => `| ${escapeCell(richToMarkdown(a))} | ${escapeCell(richToMarkdown(b))} |`)].join("\n")
    case "callout": {
      const label = block.label ? `**${block.label}:** ` : block.kind === "note" ? "**Note:** " : block.kind === "caution" ? "**Caution:** " : "**Tip:** "
      return `> ${label}${richToMarkdown(block.text)}`
    }
    case "table": {
      if (!block.rows.length) return ""
      const header = block.head.length ? [`| ${block.head.map(escapeCell).join(" | ")} |`, `| ${block.head.map(() => "---").join(" | ")} |`] : []
      const rows = block.rows.map((row) => `| ${row.map((cell) => escapeCell(richToMarkdown(cell))).join(" | ")} |`)
      return [...header, ...rows].join("\n")
    }
    case "cards":
      return block.items
        .map((card) => {
          const heading = [card.label, card.title].filter(Boolean).join(": ")
          const body = card.text ? richToMarkdown(card.text) : ""
          const command = card.command ? `\`${card.command}\`` : ""
          return [`- ${heading ? `**${heading}**` : ""}`, body, command].filter(Boolean).join(" ")
        })
        .join("\n")
    case "tabs":
      return block.tabs.map((tab) => `#### ${tab.label}\n\n${blocksToMarkdown(tab.blocks)}`).join("\n\n")
    case "list":
      return block.items.map((item) => `- ${richToMarkdown(item)}`).join("\n")
    case "node":
      return renderNode(block.node)
    default:
      return ""
  }
}

function blocksToMarkdown(blocks) {
  return blocks
    .map(blockToMarkdown)
    .filter((part) => part.trim())
    .join("\n\n")
}

function pageToMarkdown(page, copy) {
  const seo = copy.siteSeo[`/docs/${page.slug}`]
  const facts = page.facts?.length ? `\n\n**At a glance:** ${page.facts.map((fact) => fact.label).join(" · ")}` : ""
  const intro = page.intro ? `\n\n${richToMarkdown(page.intro)}` : ""
  const introFigure = page.introNode ? `\n\n${renderNode(page.introNode)}` : ""
  const sections = page.sections
    .map((section) => {
      const title = section.step ? `## ${section.step}. ${section.title}` : `## ${section.title}`
      const lede = section.lede ? `\n\n${richToMarkdown(section.lede)}` : ""
      return `${title}${lede}\n\n${blocksToMarkdown(section.blocks)}`
    })
    .join("\n\n")
  const next = page.next?.length ? `\n\n## Next\n\n${page.next.map((item) => `- [${item.title}](${copy.SITE_URL}/docs/${item.slug}): ${item.text}`).join("\n")}` : ""
  return `# ${page.title}\n\n> ${seo.description}\n\nCanonical: ${copy.SITE_URL}/docs/${page.slug}${facts}${intro}${introFigure}\n\n${sections}${next}\n`
}

function alternativesHubToMarkdown(compare, copy) {
  const hub = compare.ALTERNATIVES_HUB
  const seo = copy.siteSeo[hub.path]
  const cards = compare.COMPARE_SLUGS.map((slug) => {
    const item = compare.COMPARE_DATA[slug]
    return `- [Snip vs ${item.tool}](${copy.SITE_URL}/alternatives/${slug}.md): ${item.summary}`
  }).join("\n")
  const matrix = [
    "| Dimension | Snip | Mobbin | Cosmos | Refero |",
    "| --- | --- | --- | --- | --- |",
    ...hub.matrixRows.map(
      (row) =>
        `| ${escapeCell(row.label)} | ${escapeCell(row.snip)} | ${escapeCell(row.mobbin)} | ${escapeCell(row.cosmos)} | ${escapeCell(row.refero)} |`,
    ),
  ].join("\n")
  const faqs = hub.faqs.map((item) => `### ${item.question}\n\n${item.answer}`).join("\n\n")
  return `# ${hub.title}\n\n> ${seo.description}\n\nCanonical: ${copy.SITE_URL}${hub.path}\n\n${hub.intro.join("\n\n")}\n\n## Side-by-side guides\n\n${cards}\n\n## ${hub.openSourceHeading}\n\n${hub.openSourceBody.join("\n\n")}\n\n## Comparison matrix\n\n${matrix}\n\n## FAQ\n\n${faqs}\n\n## Links\n\n- [Install Snip](${copy.SITE_URL}/docs/install.md)\n- [Use Snip](${copy.SITE_URL}/docs/use.md)\n- [Design gallery MCP (Connect your agent)](${copy.SITE_URL}/docs/connect.md)\n- [Privacy and security](${copy.SITE_URL}/docs/privacy.md)\n- [llms.txt](${copy.SITE_URL}/llms.txt)\n`
}

function comparePageToMarkdown(data, copy) {
  const seo = copy.siteSeo[data.path]
  const rows = [
    `| Question | ${data.tool} | Snip |`,
    "| --- | --- | --- |",
    ...data.rows.map((row) => `| ${escapeCell(row.label)} | ${escapeCell(row.tool)} | ${escapeCell(row.snip)} |`),
  ].join("\n")
  const faqs = data.faqs.map((item) => `### ${item.question}\n\n${item.answer}`).join("\n\n")
  const strengths = data.toolStrengths.map((point) => `### ${point.title}\n\n${point.body}`).join("\n\n")
  const workflow = data.workflow.map((step, i) => `${i + 1}. **${step.title}.** ${step.body}`).join("\n")
  const others = copy.COMPARE_PATHS.filter((path) => path !== data.path)
    .map((path) => {
      const other = path.replace("/alternatives/", "")
      return `- [Snip vs ${other[0].toUpperCase()}${other.slice(1)}](${copy.SITE_URL}${path}.md)`
    })
    .join("\n")
  return `# ${data.title}\n\n> ${seo.description}\n\nCanonical: ${copy.SITE_URL}${data.path}\n\n${data.intro.join("\n\n")}\n\n## The short version\n\n- **${data.tool}:** ${data.shortVersion.tool}\n- **Snip:** ${data.shortVersion.snip}\n\n## Why ${data.tool} works\n\n${strengths}\n\n## Where Snip is different\n\n${data.snipDifferences.map((point) => `- ${point}`).join("\n")}\n\n## ${data.tool} vs Snip\n\n${rows}\n\n## When to pick ${data.tool}\n\n${data.pickTool.map((point) => `- ${point}`).join("\n")}\n\n## When to pick Snip\n\n${data.pickSnip.map((point) => `- ${point}`).join("\n")}\n\n## Using both together\n\n${data.together.join("\n\n")}\n\n## The Snip workflow\n\n${workflow}\n\n## FAQ\n\n${faqs}\n\n## Keep comparing\n\n- [All design gallery alternatives](${copy.SITE_URL}/alternatives.md)\n${others}\n- [Install Snip](${copy.SITE_URL}/docs/install.md)\n- [Use Snip](${copy.SITE_URL}/docs/use.md)\n- [Connect your agent](${copy.SITE_URL}/docs/connect.md)\n- [Privacy and security](${copy.SITE_URL}/docs/privacy.md)\n- [llms.txt](${copy.SITE_URL}/llms.txt)\n`
}

/** Read the 17 tool names and descriptions from the Connect docs table, in display order. */
export function extractToolRows(connectPage) {
  const rows = []
  for (const section of connectPage.sections) {
    for (const block of section.blocks) {
      if (block.t !== "table" || block.rows.length === 0) continue
      for (const row of block.rows) {
        if (row.length < 2) continue
        const name = richToMarkdown(row[0]).trim()
        const description = richToMarkdown(row[1]).trim()
        if (/^[a-z][a-z0-9_]+$/.test(name) && description) rows.push({ name, description })
      }
    }
  }
  return rows
}

function assertToolParity(rows, copy) {
  const names = rows.map((row) => row.name)
  if (names.length !== copy.MCP_TOOL_NAMES.length || names.some((name, i) => name !== copy.MCP_TOOL_NAMES[i])) {
    throw new Error(`Connect docs tools do not match seo-copy.ts.\nDocs: ${names.join(", ")}\nCanonical: ${copy.MCP_TOOL_NAMES.join(", ")}`)
  }
}

/** Refuse to publish a real deployment host or an assignment that looks like a credential. */
function assertSafeArtifacts(artifacts) {
  const patterns = [
    { label: "a real workers.dev host", pattern: /https:\/\/snip\.[a-z0-9-]+\.workers\.dev/i },
    { label: "a bearer token", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i },
    { label: "a secret assignment", pattern: /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{16,}/i },
  ]
  for (const [name, content] of artifacts) {
    for (const { label, pattern } of patterns) {
      if (pattern.test(content)) throw new Error(`${name} contains ${label}; keep credentials out of generated docs`)
    }
  }
}

function llmsText(pages, copy, toolRows, compare) {
  const docs = pages
    .map((page) => {
      const seo = copy.siteSeo[`/docs/${page.slug}`]
      return `- [${page.title}](${copy.SITE_URL}/docs/${page.slug}.md): ${seo.summary}`
    })
    .join("\n")
  const hubSeo = copy.siteSeo[copy.ALTERNATIVES_HUB_PATH]
  const alternatives = [
    `- [Mobbin, Cosmos & Design Gallery Alternatives](${copy.SITE_URL}/alternatives.md): ${hubSeo.summary}`,
    ...compare.COMPARE_SLUGS.map((slug) => {
      const page = compare.COMPARE_DATA[slug]
      const seo = copy.siteSeo[page.path]
      return `- [Snip vs ${page.tool}](${copy.SITE_URL}/alternatives/${slug}.md): ${seo.summary}`
    }),
  ].join("\n")
  const tools = toolRows.map((tool) => `- \`${tool.name}\``).join("\n")
  return `# Snip

> Snip is a free, local-first agentic design gallery and design gallery MCP server for coding agents. Capture any live website, then search its pages, computed styles, design tokens and motion from Claude Code, Cursor, Codex, OpenCode or any MCP client.

Snip is made for people who collect real websites as references and for the agents that build from them. It is source-available under Apache License 2.0 with the Commons Clause (free to self-host, modify and fork, not OSI open source) rather than a hosted subscription gallery: the library lives on your Mac by default, and optional cloud mode writes to your own Cloudflare account. Snip has no server that stores your library and no account for local mode. The app sends zero analytics; only the public usesnip.dev site uses cookieless Cloudflare Web Analytics.

## Docs

${docs}

## Alternatives

${alternatives}

## Facts

- Version: ${copy.SOFTWARE_VERSION}
- License: ${copy.LICENSE_NAME}. Free to use, self-host, modify and fork; you cannot sell Snip or a paid service whose value comes mainly from Snip.
- Platform: Snip.app is macOS 14+ on Apple Silicon. The capture agent runs on macOS and Linux with ${copy.NODE_REQUIREMENT}.
- MCP server: http://localhost:5173/mcp while Snip runs, or https://snip.<your-subdomain>.workers.dev/mcp in cloud mode.
- MCP tools: ${copy.MCP_TOOL_COUNT}.
- Capture limits: up to 100 pages per crawl; desktop and mobile, light and dark.
- Wait behavior: \`wait_for_capture\` waits ${copy.CAPTURE_WAIT_DEFAULT_SECONDS} seconds by default (up to ${copy.CAPTURE_WAIT_MAX_SECONDS}).
- Cloud storage: your own Cloudflare account. 10 GB of R2 holds roughly ${copy.R2_PAGE_RANGE} captured pages.
- Repositories and releases: ${copy.REPO_URL}
- Canonical site: ${copy.SITE_URL}

## How Snip differs from a design gallery

${copy.galleryComparison.intro}

${copy.galleryComparison.rows.map((row) => `- ${row.label}: ${row.snip} Galleries: ${row.galleries}`).join("\n")}

## MCP tools

${tools}

## Optional

- [Full docs and FAQ](${copy.SITE_URL}/llms-full.txt)
- [Every docs page as Markdown](${copy.SITE_URL}/docs/install.md)
- [Source code](${copy.REPO_URL})
`
}

function anchorFor(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
}

/**
 * Shift Markdown headings down one level, but never touch comment lines inside fenced code or bare `# path`
 * lines that a rendered figure produced. Only the first H1 is the page title and belongs in the shift.
 */
function shiftHeadings(markdown) {
  let inFence = false
  let sawTitle = false
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence
        return line
      }
      if (inFence) return line
      if (/^# /.test(line)) {
        if (sawTitle) return line
        sawTitle = true
        return `#${line}`
      }
      return /^#{2,5} /.test(line) ? `#${line}` : line
    })
    .join("\n")
}

function llmsFullText(pages, copy, docs) {
  const faq = copy.faqs.map((item) => `### ${item.question}\n\n${item.answer}`).join("\n\n")
  const toolSummary = docs.toolRows.map((tool) => `- \`${tool.name}\`: ${tool.description}`).join("\n")
  // The per-page Markdown starts with an H1 and uses H2 for sections. Inside the compiled file the page title
  // is an H2, so every heading shifts down one level and the duplicate title line is removed.
  const compiledPages = pages.map((page) => {
    const shifted = shiftHeadings(docs.byPage.get(page.slug))
    const body = shifted.replace(/^## .*\n\n/, "")
    return `## ${page.title}\n\n${body}`
  })
  const hubShifted = shiftHeadings(docs.alternativesHub)
  const hubBody = hubShifted.replace(/^## .*\n\n/, "")
  const compiledHub = `## ${docs.compare.ALTERNATIVES_HUB.title}\n\n${hubBody}`
  const compiledCompare = [
    compiledHub,
    ...docs.compare.COMPARE_SLUGS.map((slug) => {
      const data = docs.compare.COMPARE_DATA[slug]
      const shifted = shiftHeadings(docs.comparePages.get(slug))
      const body = shifted.replace(/^## .*\n\n/, "")
      return `## Snip vs ${data.tool}\n\n${body}`
    }),
  ]
  const compareContents = [
    `- [${docs.compare.ALTERNATIVES_HUB.title}](#${anchorFor(docs.compare.ALTERNATIVES_HUB.title)})`,
    ...docs.compare.COMPARE_SLUGS.map((slug) => {
      const data = docs.compare.COMPARE_DATA[slug]
      return `- [Snip vs ${data.tool}](#snip-vs-${data.tool.toLowerCase()})`
    }),
  ].join("\n")
  return `# Snip: full documentation for agents

> ${copy.entityDefinition}

Canonical site: ${copy.SITE_URL}
Source: ${copy.REPO_URL}
Version: ${copy.SOFTWARE_VERSION}
License: ${copy.LICENSE_NAME}
MCP tools: ${copy.MCP_TOOL_COUNT}

## Contents

${docs.pages.map((page) => `- [${page.title}](#${anchorFor(page.title)})`).join("\n")}
${compareContents}
- [MCP tools](#mcp-tools)
- [FAQ](#faq)

${compiledPages.join("\n\n---\n\n")}

${compiledCompare.join("\n\n---\n\n")}

## MCP tools

Snip exposes ${copy.MCP_TOOL_COUNT} tools over one MCP server. \`wait_for_capture\` waits ${copy.CAPTURE_WAIT_DEFAULT_SECONDS} seconds by default (up to ${copy.CAPTURE_WAIT_MAX_SECONDS}). File links returned by a tool are signed and expire after 24 hours.

${toolSummary}

## FAQ

${faq}
`
}

/** Build every artifact in memory. Exported so tests can assert the exact bytes that the build writes. */
export async function generateArtifacts() {
  const { pages, compare, copy } = await loadModules()
  const connectPage = pages.find((page) => page.slug === "connect")
  if (!connectPage) throw new Error("The connect docs page is missing")
  const toolRows = extractToolRows(connectPage)
  assertToolParity(toolRows, copy)
  const byPage = new Map(pages.map((page) => [page.slug, pageToMarkdown(page, copy)]))
  const alternativesHub = alternativesHubToMarkdown(compare, copy)
  const comparePages = new Map(compare.COMPARE_SLUGS.map((slug) => [slug, comparePageToMarkdown(compare.COMPARE_DATA[slug], copy)]))
  const docs = { pages, byPage, toolRows, compare, alternativesHub, comparePages }
  const artifacts = new Map()
  artifacts.set("llms.txt", llmsText(pages, copy, toolRows, compare))
  artifacts.set("llms-full.txt", llmsFullText(pages, copy, docs))
  for (const page of pages) artifacts.set(`docs/${page.slug}.md`, byPage.get(page.slug))
  artifacts.set("alternatives.md", alternativesHub)
  for (const slug of compare.COMPARE_SLUGS) artifacts.set(`alternatives/${slug}.md`, comparePages.get(slug))
  assertSafeArtifacts(artifacts)
  return { artifacts, pages, compare, copy, toolRows }
}

function parseArgs(argv) {
  let outDir = ""
  let check = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--outDir" || arg === "--out-dir") outDir = argv[++i] ?? ""
    else if (arg.startsWith("--outDir=")) outDir = arg.slice("--outDir=".length)
    else if (arg === "--check") check = true
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node web/scripts/generate-llms.mjs --outDir <dir> [--check]")
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!outDir) throw new Error("Pass --outDir <dir>. The script never guesses where to write generated files.")
  return { outDir: path.resolve(process.cwd(), outDir), check }
}

async function main() {
  const { outDir, check } = parseArgs(process.argv.slice(2))
  const { artifacts, toolRows } = await generateArtifacts()
  const mismatches = []
  for (const [relative, content] of artifacts) {
    const file = path.join(outDir, relative)
    if (check) {
      try {
        const existing = await readFile(file, "utf8")
        if (existing !== content) mismatches.push(relative)
      } catch {
        mismatches.push(relative)
      }
    } else {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, content)
    }
  }
  if (check) {
    if (mismatches.length) {
      console.error(`llms output is stale: ${mismatches.join(", ")}`)
      process.exit(1)
    }
    console.log(`llms output is current: ${artifacts.size} files in ${outDir}`)
    return
  }
  const total = [...artifacts.values()].reduce((sum, content) => sum + Buffer.byteLength(content), 0)
  console.log(`Generated ${artifacts.size} files (${total} bytes) in ${outDir}`)
  console.log(`Tool parity: ${toolRows.length} tools in the Connect docs and seo-copy.ts`)
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
