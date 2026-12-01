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
export const COMPARE_PATHS = ["/alternatives/mobbin", "/alternatives/cosmos", "/alternatives/refero"] as const
export type DocPath = (typeof DOC_PATHS)[number]
export type ComparePath = (typeof COMPARE_PATHS)[number]
export type SitePath = "/" | DocPath | ComparePath
export const ALL_SITE_PATHS: readonly SitePath[] = ["/", ...DOC_PATHS, ...COMPARE_PATHS]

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
    title: "Snip: Website Design References & MCP for Coding Agents",
    description:
      "Snip is a local-first website design reference library and MCP server for coding agents. Capture any site, then search pages, styles, tokens and motion.",
    summary: "A local-first website design reference library and MCP server for coding agents.",
  },
  "/docs/install": {
    path: "/docs/install",
    title: "Install Snip: Local Design Reference Library for macOS",
    description:
      "Install Snip on an Apple Silicon Mac, connect Claude Code, Cursor, Codex or OpenCode over MCP, and keep every captured website in a local library.",
    summary: "Install Snip on macOS and connect the first coding agent over MCP.",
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
    title: "Connect Snip to Claude Code, Cursor, Codex & MCP",
    description:
      "Connect Snip's local MCP server to Claude Code, Cursor, Codex, OpenCode or Claude.ai. Each client takes one command or one small JSON config.",
    summary: "Connect the Snip MCP server to Claude Code, Cursor, Codex, OpenCode or Claude.ai.",
  },
  "/docs/cloud": {
    path: "/docs/cloud",
    title: "Snip Cloud Mode: Your Library in Your Own Cloudflare",
    description:
      "Run Snip's library in your own Cloudflare account: Worker, D1, R2 and KV. Use it from any device and connect Claude.ai with a passkey sign-in.",
    summary: "Put the library in your own Cloudflare account and read it from any device.",
  },
  "/docs/privacy": {
    path: "/docs/privacy",
    title: "Snip Privacy: Local-First Website Design References",
    description:
      "Snip sends zero analytics from the app or your own cloud mode. The public usesnip.dev site uses cookieless Cloudflare Web Analytics for aggregate page metrics.",
    summary: "No analytics in the app or your own cloud; the public site uses cookieless page metrics.",
  },
  "/docs/develop": {
    path: "/docs/develop",
    title: "Develop Snip: Run the Reference Library from Source",
    description:
      "Run Snip from source with Node 22.18+ or 24.11+, build the macOS app and capture agent, and follow the repository's test and release workflow.",
    summary: "Build and run Snip from source, including the macOS app and capture agent.",
  },
  "/alternatives/mobbin": {
    path: "/alternatives/mobbin",
    title: "Snip vs Mobbin: Local-First Design Reference Capture",
    description:
      "Mobbin is a curated app and web screen catalog. Snip is a local-first alternative that captures the exact live pages, styles, tokens and motion you choose.",
    summary: "A private, local-first alternative to Mobbin's curated screen catalog.",
  },
  "/alternatives/cosmos": {
    path: "/alternatives/cosmos",
    title: "Snip vs Cosmos: Capture Exact References, Not Moodboards",
    description:
      "Cosmos is a hosted visual inspiration library for aesthetic discovery. Snip is a local-first capture tool for exact pages, computed styles, tokens and motion.",
    summary: "A capture-first alternative to Cosmos when you need exact design evidence.",
  },
  "/alternatives/refero": {
    path: "/alternatives/refero",
    title: "Snip vs Refero: Private Website Capture for AI Agents",
    description:
      "Refero is a curated UI reference search for web and mobile flows. Snip captures the exact live pages you choose, with styles, tokens and motion for your agent.",
    summary: "A private, agent-ready alternative to Refero's curated UI search.",
  },
}

export const isSitePath = (path: string): path is SitePath => (ALL_SITE_PATHS as readonly string[]).includes(path)
export const isDocPath = (path: string): path is DocPath => (DOC_PATHS as readonly string[]).includes(path)
export const isComparePath = (path: string): path is ComparePath => (COMPARE_PATHS as readonly string[]).includes(path)

/** One paragraph that names the product, the category and the alternatives it is often confused with. */
export const entityDefinition =
  "Snip is a local-first website design reference library and MCP server. It captures whole sites or single pages, then makes their screenshots, computed styles, design tokens and motion searchable by coding agents such as Claude Code, Cursor, Codex and OpenCode. Unlike hosted design galleries, Snip builds a private library on your Mac and can optionally store it in your own Cloudflare account."

/** Copy for the “Snip vs design galleries” section. Rows are label, galleries, Snip. */
export const galleryComparison = {
  heading: "Snip vs hosted design galleries",
  intro:
    "Mobbin, Cosmos, Refero, Design Gallery, Godly, Savee, Are.na and Eagle are places to browse a catalog that someone else assembled. Snip is a private library of the sites you chose, built for an agent to read.",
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
      snip: "One local MCP server with 17 tools that searches your library and returns exact references.",
    },
    {
      label: "Where the library lives",
      galleries: "On the gallery's servers, under its account and retention rules.",
      snip: "On your Mac by default, or in your own Cloudflare account in cloud mode.",
    },
    {
      label: "Price",
      galleries: "Subscriptions, often with the MCP features on a higher tier.",
      snip: "Free to use and self-host. Cloud mode runs on Cloudflare's free plan for most libraries.",
    },
  ],
} as const

export type FaqItem = { question: string; answer: string }

/** The canonical FAQ. JSON-LD, the home page and llms.txt all read this array. */
export const faqs: FaqItem[] = [
  {
    question: "What is Snip?",
    answer:
      "Snip is a macOS app and MCP server that builds a private library of website design references. Capture a site, then ask Claude Code, Cursor, Codex, OpenCode or another MCP client to search its pages, styles, tokens and motion.",
  },
  {
    question: "How is Snip different from Mobbin or Cosmos?",
    answer:
      "Mobbin and Cosmos are hosted galleries that you browse. Snip starts empty and captures the sites you choose, keeping full pages, computed styles, tokens and motion on your Mac. Use a gallery for a curated catalog; use Snip when you want your own references that an agent can search over MCP.",
  },
  {
    question: "Does Snip work with Claude Code, Cursor, Codex, and OpenCode?",
    answer:
      "Yes. Snip exposes one local MCP server at http://localhost:5173/mcp. The docs give commands for Claude Code, Codex and OpenCode, a JSON config for Cursor, and a plugin for Claude Code or Codex. Claude.ai needs cloud mode.",
  },
  {
    question: "Can Snip extract design tokens and motion from websites?",
    answer:
      "Yes. Snip saves computed styles, CSS variables, font faces, keyframes, hover rules and design tokens. It also records scroll and hover motion, then returns timing, sampled frames and a contact sheet that a model can read.",
  },
  {
    question: "Is Snip free and open source?",
    answer:
      "Snip is free to use, self-host, modify and fork. It is source-available under Apache 2.0 with the Commons Clause, not OSI open source: you cannot sell Snip or offer a paid service whose value comes mainly from Snip. The source is at github.com/MaxChen04/Snip.",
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
      "Seventeen. They cover search, page and style reads, motion, captures, boards and notes. The Connect your agent page lists every tool with a one-line description.",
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
