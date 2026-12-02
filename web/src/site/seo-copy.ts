/**
 * Canonical titles, descriptions, facts and FAQ copy for the public site.
 *
 * The docs content files stay the source of truth for instructions. This module is the source of truth for
 * metadata, JSON-LD, llms.txt and the short answers that agents quote back to people. Keep every number here in
 * sync with the implementation and the docs; `web/tests/site-seo.test.ts` enforces the budgets and the tool list.
 */

export const SITE_URL = "https://usesnip.dev"
export const SITE_NAME = "Snip"
/** Keep in sync with web/src/lib/site.ts, which reads import.meta.env and cannot load in the Node tests. */
export const REPO_URL = "https://github.com/MaxChen04/Snip"
export const LICENSE_NAME = "Apache License 2.0 with the Commons Clause"
export const SOFTWARE_VERSION = "0.2.0"

/**
 * The design and library tools that /docs/connect documents. The Worker also registers `get_cloud_setup_status`,
 * a setup-only helper that the Connect docs intentionally leave out, so the public count stays 17.
 */
export const MCP_TOOL_NAMES = [
  "search_references",
  "search_pages",
  "search_animations",
  "get_reference",
  "get_page",
  "get_page_styles",
  "get_motion_profile",
  "get_animation",
  "resolve_selection",
  "add_reference",
  "get_capture_status",
  "wait_for_capture",
  "list_collections",
  "create_collection",
  "set_collection_membership",
  "set_page_collection_membership",
  "set_reference_notes",
] as const

export const MCP_TOOL_COUNT = MCP_TOOL_NAMES.length
export const CAPTURE_WAIT_DEFAULT_SECONDS = 40
export const CAPTURE_WAIT_MAX_SECONDS = 50
export const R2_PAGE_RANGE = "3,000 to 6,000"
export const NODE_REQUIREMENT = "Node.js 22.18+ or 24.11+"

export const DOC_PATHS = ["/docs/install", "/docs/use", "/docs/connect", "/docs/cloud", "/docs/privacy", "/docs/develop"] as const
export const ALTERNATIVES_HUB_PATH = "/alternatives" as const
export const COMPARE_PATHS = ["/alternatives/mobbin", "/alternatives/cosmos", "/alternatives/refero"] as const
export type DocPath = (typeof DOC_PATHS)[number]
export type AlternativesHubPath = typeof ALTERNATIVES_HUB_PATH
export type ComparePath = (typeof COMPARE_PATHS)[number]
export type SitePath = "/" | DocPath | AlternativesHubPath | ComparePath
export const ALL_SITE_PATHS: readonly SitePath[] = ["/", ...DOC_PATHS, ALTERNATIVES_HUB_PATH, ...COMPARE_PATHS]

export type PageSeo = {
  path: SitePath
  /** The canonical <title>. 60 characters or fewer. */
  title: string
  /** The canonical meta description. 140–160 characters. */
  description: string
  /** A one-line summary used by llms.txt and link previews. */
  summary: string
}

export const siteSeo: Record<SitePath, PageSeo> = {
  "/": {
    path: "/",
    title: "Snip: Agentic Design Gallery & Design Gallery MCP",
    description:
      "Snip is a local-first agentic design gallery and design gallery MCP for coding agents. Capture live sites for screenshots, styles, tokens and motion.",
    summary: "A local-first agentic design gallery and design gallery MCP server for coding agents.",
  },
  "/docs/install": {
    path: "/docs/install",
    title: "Install Snip: Local Agentic Design Gallery for macOS",
    description:
      "Install Snip, a local-first agentic design gallery for Apple Silicon Macs. Capture websites locally and connect Claude Code, Cursor, Codex or OpenCode.",
    summary: "Install Snip on macOS and connect your first coding agent over MCP.",
  },
  "/docs/use": {
    path: "/docs/use",
    title: "Use Snip: Capture Websites, Styles, Tokens & Motion",
    description:
      "Capture whole sites or single pages, inspect computed styles, design tokens and motion, and hand exact references to Claude Code, Cursor, Codex or OpenCode.",
    summary: "Capture sites, inspect their styles and motion, and hand exact references to an agent.",
  },
  "/docs/connect": {
    path: "/docs/connect",
    title: "Design Gallery MCP: Connect Snip to Claude, Cursor & Codex",
    description:
      "Connect Snip's local design gallery MCP server (17 tools) to Claude Code, Cursor, Codex, OpenCode or Claude.ai with one command or JSON config.",
    summary: "Connect Snip's 17-tool design gallery MCP server to Claude Code, Cursor, Codex, OpenCode or Claude.ai.",
  },
  "/docs/cloud": {
    path: "/docs/cloud",
    title: "Snip Cloud Mode: Self-Host Your Library on Cloudflare",
    description:
      "Self-host Snip's agentic design gallery in your own Cloudflare account with Worker, D1, R2 and KV. Read from any device and connect Claude.ai.",
    summary: "Self-host the library in your own Cloudflare account and read it from any device.",
  },
  "/docs/privacy": {
    path: "/docs/privacy",
    title: "Snip Privacy: Local-First Agentic Design Gallery",
    description:
      "Snip sends zero analytics from the app or your own cloud mode. The public usesnip.dev site uses cookieless Cloudflare Web Analytics for aggregate page metrics.",
    summary: "No analytics in the app or your own cloud; the public site uses cookieless page metrics.",
  },
  "/docs/develop": {
    path: "/docs/develop",
    title: "Develop Snip: Source-Available Design Gallery on GitHub",
    description:
      "Build and run Snip from source with Node 22.18+ or 24.11+. Source-available under Apache 2.0 with the Commons Clause, free to self-host and modify.",
    summary: "Build and run Snip from source, including the macOS app and capture agent.",
  },
  "/alternatives": {
    path: "/alternatives",
    title: "Mobbin, Cosmos & Design Gallery Alternatives | Snip",
    description:
      "Compare Snip with Mobbin, Cosmos, Refero and hosted design galleries. See when to browse a catalog and when to use a local agentic design gallery.",
    summary: "Compare Snip against Mobbin, Cosmos, Refero and other hosted design galleries.",
  },
  "/alternatives/mobbin": {
    path: "/alternatives/mobbin",
    title: "Mobbin Alternative: Snip Local Agentic Design Gallery",
    description:
      "Looking for a Mobbin alternative for coding agents? Snip is a free, local-first design gallery MCP that captures live pages, styles, tokens and motion.",
    summary: "A private, local-first Mobbin alternative with a 17-tool design gallery MCP.",
  },
  "/alternatives/cosmos": {
    path: "/alternatives/cosmos",
    title: "Cosmos Alternative: Snip Capture-First Design Gallery",
    description:
      "Looking for a Cosmos alternative with real styles and tokens? Snip captures live websites locally and serves screenshots, CSS and motion over MCP.",
    summary: "A capture-first Cosmos alternative for exact CSS, design tokens and motion.",
  },
  "/alternatives/refero": {
    path: "/alternatives/refero",
    title: "Refero Alternative: Snip Private Design Gallery MCP",
    description:
      "Looking for a Refero alternative you own? Snip is a free, local-first agentic design gallery and MCP server for live website styles, tokens and motion.",
    summary: "A private, agent-ready Refero alternative with local capture and MCP.",
  },
}

export const isSitePath = (path: string): path is SitePath => (ALL_SITE_PATHS as readonly string[]).includes(path)
export const isDocPath = (path: string): path is DocPath => (DOC_PATHS as readonly string[]).includes(path)
export const isAlternativesHubPath = (path: string): path is AlternativesHubPath => path === ALTERNATIVES_HUB_PATH
export const isComparePath = (path: string): path is ComparePath => (COMPARE_PATHS as readonly string[]).includes(path)

/** One paragraph that names the product, the category and the alternatives it is often confused with. */
export const entityDefinition =
  "Snip is a local-first agentic design gallery and design gallery MCP server. Source-available under Apache License 2.0 with the Commons Clause and free to self-host, it captures whole sites or single pages and makes their screenshots, computed styles, design tokens and motion searchable by Claude Code, Cursor, Codex and OpenCode. Unlike hosted design galleries, Snip builds a private library on your Mac and can optionally store it in your own Cloudflare account."

/** Summary comparison against hosted design galleries, used in llms-full.txt. Rows are label, galleries, Snip. */
export const galleryComparison = {
  heading: "Snip vs hosted design galleries",
  intro:
    "Mobbin, Cosmos, Refero, Design Gallery, Godly, Savee, Are.na and Eagle are hosted catalogs someone else assembled. Snip is a local-first agentic design gallery of the sites you choose, wired to a design gallery MCP for your coding agent.",
  rows: [
    {
      label: "Where the references come from",
      galleries: "A curated catalog from the gallery's team or community.",
      snip: "The exact sites and pages you capture, including ones behind your own login.",
    },
    {
      label: "What is stored",
      galleries: "Screenshots and, on some plans, flows or style metadata.",
      snip: "Full-page screenshots, section crops, computed styles, tokens, CSS and recorded motion.",
    },
    {
      label: "How an agent uses it",
      galleries: "Usually a search box or a separate MCP add-on; coverage and plans vary.",
      snip: "One local design gallery MCP server with 17 tools that searches your library and returns exact references.",
    },
    {
      label: "Where the library lives",
      galleries: "On the gallery's servers, under its account and retention rules.",
      snip: "On your Mac by default, or in your own Cloudflare account in cloud mode.",
    },
    {
      label: "Price and license",
      galleries: "Subscriptions, often with MCP features on a higher tier.",
      snip: "Free to use and self-host (source-available under Apache 2.0 with the Commons Clause). Cloud mode fits Cloudflare's free plan for most libraries.",
    },
  ],
} as const

export type FaqItem = { question: string; answer: string }

/** The canonical FAQ. JSON-LD, the home page and llms.txt all read this array. */
export const faqs: FaqItem[] = [
  {
    question: "What is Snip?",
    answer:
      "Snip is a local-first agentic design gallery and design gallery MCP server for macOS. Capture any live website, then ask Claude Code, Cursor, Codex, OpenCode or another MCP client to search its pages, computed styles, design tokens and motion.",
  },
  {
    question: "What makes Snip an agentic design gallery?",
    answer:
      "Traditional design galleries are built for humans scrolling screenshots in a browser. An agentic design gallery stores structured evidence alongside every screenshot (section crops, computed styles, CSS variables, design tokens and motion profiles) and exposes it through a local design gallery MCP server so coding agents can read exact values while building.",
  },
  {
    question: "How is Snip different from Mobbin, Cosmos or Refero?",
    answer:
      "Mobbin, Cosmos and Refero are hosted galleries that you browse. Snip starts empty and captures the live websites you choose, keeping full pages, computed styles, tokens and motion on your Mac. Use a hosted gallery for curated discovery; use Snip when you want a private Mobbin, Cosmos or Refero alternative that your agent can search over MCP.",
  },
  {
    question: "Does Snip work with Claude Code, Cursor, Codex, and OpenCode?",
    answer:
      "Yes. Snip exposes one local design gallery MCP server at http://localhost:5173/mcp. The docs give commands for Claude Code, Codex and OpenCode, a JSON config for Cursor, and a plugin for Claude Code or Codex. Claude.ai needs cloud mode.",
  },
  {
    question: "Can Snip extract design tokens and motion from websites?",
    answer:
      "Yes. Snip saves computed styles, CSS variables, font faces, keyframes, hover rules and design tokens. It also records scroll and hover motion, then returns timing, sampled frames and a contact sheet that a model can read.",
  },
  {
    question: "Is Snip an open-source design gallery?",
    answer:
      "Snip is source-available under Apache License 2.0 with the Commons Clause, not OSI open source. If you are looking for an open-source design gallery you can inspect, self-host, modify and fork for free, including at work, Snip covers all of that. The only restriction is that you cannot sell Snip or offer a paid service whose value comes mainly from Snip. The full source is at github.com/MaxChen04/Snip.",
  },
  {
    question: "Where is my library stored?",
    answer:
      "Local mode keeps the library on your Mac. Cloud mode stores it in your own Cloudflare account using a Worker, D1, R2 and KV. Snip does not host a shared library.",
  },
  {
    question: "Does Snip work on Windows?",
    answer:
      "There is no Windows app. Snip.app is for Apple Silicon Macs on macOS 14 or later. The capture agent runs on macOS and Linux with Node 22.18+ or 24.11+.",
  },
  {
    question: "How many MCP tools does Snip expose?",
    answer:
      "Seventeen. Snip's design gallery MCP server covers search, page and style reads, motion, captures, boards and notes. The Connect your agent page lists every tool with a one-line description.",
  },
  {
    question: "Does anyone else see the sites I capture?",
    answer:
      "No. In local mode your captures and library stay on your Mac. In cloud mode they go to the Cloudflare account that you connect. Snip has no server that receives your library, and it does not send captures to a third-party model.",
  },
  {
    question: "Does it cost anything?",
    answer:
      "Snip is free to install and use. Cloud mode is optional and runs on Cloudflare's free plan for most libraries: 10 GB of R2 storage holds roughly 3,000 to 6,000 captured pages. Cloudflare asks for a card when you enable R2.",
  },
  {
    question: "Does my laptop need to stay on?",
    answer:
      "Only while a capture runs. The app and the capture agent do the work on your Mac. You can close the laptop when the capture is done; agents read the saved library later.",
  },
  {
    question: "Can it capture pages behind a login?",
    answer:
      "Yes, for the site you are signed in to. Snip uses a real browser profile that you control. It does not bypass a login or a paywall, and some sites still block automated browsers.",
  },
  {
    question: "Can I hand the setup to my AI agent?",
    answer:
      "Yes. Point your agent at https://usesnip.dev/llms.txt, or paste the install page. The file lists the steps, commands and limits in plain Markdown.",
  },
  {
    question: "Is this legal?",
    answer:
      "Capture sites you can access and use the references the way you would use a screenshot for design research. Do not republish a site's assets or code as your own. You are responsible for the sites you capture and for their terms.",
  },
]
