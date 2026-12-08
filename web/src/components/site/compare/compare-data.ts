import type { ComparePath } from "@/site/seo-copy"

/**
 * Copy and comparison rows for /alternatives/{mobbin,cosmos,refero}.
 *
 * The pages are deliberately opinionated about the split: galleries are for discovering a pattern, Snip is for
 * keeping the exact page and turning it into evidence an agent can use. Prices and plan names change, so the copy
 * avoids quoting a number and points people at each product's current pricing instead.
 */

export type CompareSlug = "mobbin" | "cosmos" | "refero"
export type CompareFaq = { question: string; answer: string }
export type CompareRow = { label: string; tool: string; snip: string }
export type ComparePoint = { title: string; body: string }

export type ComparePageData = {
  slug: CompareSlug
  path: ComparePath
  tool: string
  toolUrl: string
  toolTagline: string
  title: string
  eyebrow: string
  lede: string
  summary: string
  shortVersion: { tool: string; snip: string }
  intro: string[]
  toolStrengths: ComparePoint[]
  snipDifferences: string[]
  rows: CompareRow[]
  pickTool: string[]
  pickSnip: string[]
  together: string[]
  workflow: ComparePoint[]
  faqs: CompareFaq[]
}

export const COMPARE_SLUGS = ["mobbin", "cosmos", "refero"] as const
export const isCompareSlug = (slug: string | undefined): slug is CompareSlug => !!slug && (COMPARE_SLUGS as readonly string[]).includes(slug)

export const COMPARE_DATA: Record<CompareSlug, ComparePageData> = {
  mobbin: {
    slug: "mobbin",
    path: "/alternatives/mobbin",
    tool: "Mobbin",
    toolUrl: "https://mobbin.com",
    toolTagline: "Curated screens and flows from shipped apps",
    title: "Mobbin alternative: capture the exact live site",
    eyebrow: "Mobbin alternative",
    lede:
      "Mobbin is a curated catalog of real app screens and flows. Snip is a local-first agentic design gallery and design gallery MCP that captures the exact live sites you are studying, with the computed styles and motion behind every page.",
    summary: "Compare Mobbin's curated screen catalog with Snip's private, capture-your-own reference library.",
    shortVersion: {
      tool: "Browse a large, curated catalog of iOS, Android and web screens and flows.",
      snip: "Capture the exact live pages you choose, then read their styles, tokens and motion over MCP.",
    },
    intro: [
      "Mobbin solved a real problem for designers: finding a polished example of a checkout, onboarding flow or settings screen used to mean digging through bookmarks, screenshots and half-remembered product demos. Mobbin turns that hunt into a searchable catalog. You can browse by app, platform and screen type, save the references that fit, and study how established products handle a familiar interaction.",
      "Snip starts from a different question. Instead of asking what is already in a shared catalog, it asks what is on the specific live page in front of you. Paste a URL, capture one page or a whole site, and Snip keeps the evidence: desktop and mobile screenshots, full-page images, section crops, computed styles, CSS variables, design tokens and recordings of scroll and hover motion. The library stays on your Mac by default. A local MCP server makes that evidence searchable from Claude Code, Cursor, Codex, OpenCode or another MCP client.",
      "That difference matters most when the reference is not a generic pattern. A client's pricing page, a competitor's documentation layout, an unusual editorial grid or a page behind your own sign-in are all easy to lose in a screenshot folder. Snip keeps the page, its styles and its movement together, so an agent can answer a question with the actual values instead of a visual approximation.",
    ],
    toolStrengths: [
      {
        title: "A curated starting point",
        body: "Mobbin is useful before you know what you want to build. Its editors and community have already collected screens across many products, so you can compare several approaches to the same problem without capturing anything yourself.",
      },
      {
        title: "Flows, not just isolated screens",
        body: "The catalog groups screens into flows for common journeys, which makes it easier to see how a product moves from a landing screen to a form, a confirmation state and the next step. That is a faster way to study sequencing than opening a dozen live sites.",
      },
      {
        title: "A shared vocabulary for teams",
        body: "A link to a Mobbin screen is easy to drop into a design review. Everyone sees the same reference, the same platform and the same state, which reduces the ambiguity of saying “make it feel more like that app.”",
      },
    ],
    snipDifferences: [
      "Snip captures the live page, not a catalog thumbnail. The screenshot, computed styles, CSS variables, tokens and motion recording come from the same page state.",
      "It can sign in to Google pages with your own Google account, added once in the Mac app. Snip keeps Google's sign-in and its own Chrome profile for it on your Mac, and never sees your password.",
      "The library is private by default. It lives on your Mac, or in your own Cloudflare account if you turn on cloud mode; there is no shared Snip gallery and no Snip account.",
      "The local MCP server exposes 17 tools for search, page reads, style reads, motion, captures, boards and notes. Your agent can request the exact reference and the exact CSS values behind it.",
      "Snip is free to use and self-host under the Apache 2.0 with Commons Clause license. Cloud mode uses Cloudflare's free plan for most libraries, but it is optional.",
    ],
    rows: [
      {
        label: "Where references come from",
        tool: "A curated catalog assembled by Mobbin's team and community.",
        snip: "The exact sites and pages you capture, including pages behind your own login.",
      },
      {
        label: "Coverage",
        tool: "A broad catalog of iOS, Android and web screens and flows from shipped products.",
        snip: "Only what you choose to capture, but any page your browser can reach.",
      },
      {
        label: "What is saved",
        tool: "Screens and flows, organized for browsing and saved lists.",
        snip: "Full-page and mobile screenshots, section crops, HTML snapshots, computed styles, CSS variables, tokens and motion recordings.",
      },
      {
        label: "Agent access",
        tool: "Mobbin has offered MCP access on higher-tier plans; check its current plan page for the exact availability.",
        snip: "A local MCP server with 17 tools, included with the app and available to Claude Code, Cursor, Codex and OpenCode.",
      },
      {
        label: "Where the library lives",
        tool: "In Mobbin's hosted service, under its account and retention rules.",
        snip: "On your Mac by default, or in your own Cloudflare account in cloud mode.",
      },
      {
        label: "Price",
        tool: "A paid subscription; features and limits depend on the current plan.",
        snip: "Free to use and self-host. Cloud mode is optional and runs on Cloudflare's free plan for most libraries.",
      },
      {
        label: "Best for",
        tool: "Finding a proven pattern quickly and getting a team onto the same visual reference.",
        snip: "Keeping the exact reference from a site you are studying, with the code-level details an agent needs.",
      },
      {
        label: "Workflow",
        tool: "Search, filter, browse, save and share.",
        snip: "Capture, search your own library, inspect styles and motion, then copy a prompt or let an agent query it.",
      },
    ],
    pickTool: [
      "You are early in discovery and want to see how many products solve a pattern before you commit to an approach.",
      "You need native iOS or Android app screens, not just the responsive web experience.",
      "You want a curated, always-available catalog without deciding what to capture or maintaining a library.",
      "You are sharing references with a team that already works inside Mobbin.",
    ],
    pickSnip: [
      "You have a specific live site in mind and need the exact layout, type scale, colors, spacing or motion.",
      "The page is behind your own login, on staging, or likely to change before the next design review.",
      "You want an agent to search the reference and return real CSS values, not just describe a screenshot.",
      "You would rather own the library and keep it private than pay for another subscription.",
    ],
    together: [
      "Use Mobbin to find candidates and to understand the range of patterns. When one screen looks close to the problem, open the live product and capture that page with Snip. Mobbin gives you the map; Snip keeps the coordinates.",
      "The handoff is especially useful in an agent workflow. Ask your agent to look at the Snip reference for the exact card padding, type scale or hover transition, while the Mobbin link remains the shared visual target for the team.",
    ],
    workflow: [
      {
        title: "Capture the page you actually mean",
        body: "Paste the URL into Snip, choose one page or a crawl, and pick desktop, mobile, light or dark. Snip stores the page as a reference instead of sending a thumbnail into someone else's catalog.",
      },
      {
        title: "Read the parts a screenshot hides",
        body: "Open the captured page to see computed styles, CSS variables, font faces, keyframes, hover rules and design tokens. Recordings preserve how the page enters, scrolls and responds.",
      },
      {
        title: "Hand the exact reference to your agent",
        body: "Connect the local MCP server and ask for the page, its styles or its motion profile. The agent gets a searchable reference with stable ids instead of a folder of images.",
      },
    ],
    faqs: [
      {
        question: "Is Snip a replacement for Mobbin?",
        answer:
          "No. Mobbin is a curated catalog for discovery; Snip is a private capture library for the pages you choose. Many teams will use Mobbin to find a direction and Snip to keep the exact implementation details from the live site.",
      },
      {
        question: "Does Snip have as many screens as Mobbin?",
        answer:
          "No. Snip starts empty and contains only what you capture. That is the point: every reference is relevant to your project, and you can search the exact pages, styles and motion you decided to keep.",
      },
      {
        question: "Can Snip capture native iOS or Android app screens?",
        answer:
          "Snip captures websites in a desktop or mobile browser viewport. It does not capture native app binaries. For native screens and flows, Mobbin is the better first stop; Snip is the stronger fit when the reference is a live web page.",
      },
      {
        question: "Can Snip capture a page behind a login?",
        answer:
          "Google pages, yes. Add your Google account once from the Mac app's account menu: you sign in in your own Chrome, and Snip keeps Google's sign-in, and its own Chrome profile for it, on your Mac. Other sites are captured as a signed-out visitor sees them. Snip does not bypass authentication or a paywall.",
      },
      {
        question: "Does Snip have an MCP server like Mobbin?",
        answer:
          "Snip includes a local MCP server with 17 tools at http://localhost:5173/mcp. It works with Claude Code, Cursor, Codex, OpenCode and other MCP clients. Cloud mode adds a remote endpoint for clients such as Claude.ai.",
      },
      {
        question: "Is Snip free?",
        answer:
          "Yes. Snip is free to use and self-host under the Apache License 2.0 with the Commons Clause. Cloud mode is optional and runs in your own Cloudflare account; it is not required to capture, browse or query your library locally.",
      },
    ],
  },
  cosmos: {
    slug: "cosmos",
    path: "/alternatives/cosmos",
    tool: "Cosmos",
    toolUrl: "https://www.cosmos.so",
    toolTagline: "A visual field for taste and aesthetic discovery",
    title: "Cosmos alternative: exact styles, not just moodboards",
    eyebrow: "Cosmos alternative",
    lede:
      "Cosmos is a place to wander, collect and sharpen a visual point of view. Snip is a capture-first agentic design gallery and design gallery MCP for the exact page you are building from, with the styles, tokens and motion an agent can read.",
    summary: "Compare Cosmos's visual discovery and moodboards with Snip's exact, agent-ready page captures.",
    shortVersion: {
      tool: "Explore clusters and moodboards to develop taste and find a visual direction.",
      snip: "Capture a live page and keep its exact layout, styles, tokens and motion for an agent.",
    },
    intro: [
      "Cosmos is built for the early, fuzzy part of design work: noticing a color relationship, a type pairing, a texture or a composition before you can explain why it works. Its clusters and moodboards make it easy to collect images that share a feeling, then return to that feeling when a project needs a direction. The value is breadth and serendipity. You are not looking for one correct answer; you are training your eye.",
      "Snip is built for the moment after that. You have chosen a live site, or a set of sites, and need to know what the page actually does. Snip captures the page in desktop and mobile viewports, light and dark where relevant, and stores full-page screenshots, section crops, computed styles, CSS variables, font faces, keyframes, hover rules and motion recordings. The result is less like a moodboard and more like a lab notebook for the web.",
      "The two tools can sit comfortably in the same process. Cosmos helps you decide what feels right. Snip helps you preserve the exact implementation evidence from the site that made the feeling concrete. Neither one replaces the other, and neither one requires the other.",
    ],
    toolStrengths: [
      {
        title: "Taste before specifications",
        body: "Cosmos is good at the part of the work that has no ticket yet. You can collect a wide range of visual inputs, notice a recurring palette or composition, and build a moodboard that communicates a direction before anyone has chosen a component library.",
      },
      {
        title: "Clusters make connections visible",
        body: "Grouping references by visual affinity makes it easier to see why unlike things belong together. That is useful for brand exploration, art direction and the first pass of a redesign, where a literal screenshot would be too specific too early.",
      },
      {
        title: "A generous visual library",
        body: "Cosmos is a hosted, community-shaped place to discover work you might not have searched for. The browsing experience is the product; you are there to encounter something unexpected, not to extract a token table.",
      },
    ],
    snipDifferences: [
      "Snip is capture-first. You give it a URL and it returns a page-specific record, not a recommendation or a visual cluster.",
      "The record includes the machinery behind the look: computed styles, CSS variables, font faces, keyframes, hover rules, design tokens and recordings of scroll and hover motion.",
      "Snip is local-first by default, with an optional library in your own Cloudflare account. Your references are not part of a public moodboard or a shared gallery.",
      "The local MCP server lets Claude Code, Cursor, Codex or OpenCode ask for a page, a style, a token set or a motion profile by tool name rather than describing an image.",
      "Snip is free to use and self-host. It is not a subscription feed, and it does not need an account to work locally.",
    ],
    rows: [
      {
        label: "Primary job",
        tool: "Visual discovery, aesthetic exploration and moodboards.",
        snip: "Capture, inspect and query a specific live website.",
      },
      {
        label: "Source of references",
        tool: "A hosted, community-shaped visual library and your own collections.",
        snip: "The exact pages you capture, including ones behind your own login.",
      },
      {
        label: "What you can learn",
        tool: "Color, composition, type, texture, art direction and the relationships between them.",
        snip: "The same page's layout, computed values, CSS variables, tokens, assets and motion timing.",
      },
      {
        label: "Output",
        tool: "A visual collection that communicates a direction.",
        snip: "A searchable reference with screenshots, HTML snapshots, styles and recordings.",
      },
      {
        label: "Agent access",
        tool: "Integrations and plans vary; visual discovery remains the core workflow.",
        snip: "A local MCP server with 17 tools, designed for coding agents from the start.",
      },
      {
        label: "Where it lives",
        tool: "In Cosmos's hosted service.",
        snip: "On your Mac by default, or in your own Cloudflare account in cloud mode.",
      },
      {
        label: "Price",
        tool: "A hosted product with its own plans and limits.",
        snip: "Free to use and self-host; cloud mode is optional.",
      },
      {
        label: "Best for",
        tool: "Finding a feeling, widening your references and aligning a team on taste.",
        snip: "Turning a chosen site into exact, reusable evidence for a build.",
      },
    ],
    pickTool: [
      "You are exploring a new visual direction and do not yet know which sites or components you need.",
      "You want to build a moodboard around color, texture, typography or composition rather than a single page.",
      "You need a broad, hosted library that surfaces work you would not have searched for.",
      "You want a shared aesthetic reference for a brand, editorial or art-direction conversation.",
    ],
    pickSnip: [
      "You already know the live page that has the layout, component or motion you want to learn from.",
      "You need the exact CSS values, tokens or transition timings rather than a visual impression.",
      "The page is behind your own login or is likely to change before implementation starts.",
      "You want an agent to search the reference and return specific evidence while you build.",
    ],
    together: [
      "Start in Cosmos when the brief is still a feeling. Collect the clusters and moodboards that point toward a direction, then identify the real sites that carry the details you want. Capture those pages in Snip so the implementation conversation has exact references instead of another round of screenshots.",
      "A useful split is taste versus evidence. Cosmos answers “what should this feel like?” Snip answers “what exactly is happening on this page?” Keeping those questions separate makes both tools more useful and keeps the final build grounded in the real thing.",
    ],
    workflow: [
      {
        title: "Choose the real page behind the mood",
        body: "A moodboard can point to a direction, but a build needs a page. Pick the live site that best expresses the direction and capture it while the state is available.",
      },
      {
        title: "Inspect what the image cannot show",
        body: "Snip records full-page and mobile screenshots, section crops, computed styles, CSS variables, font faces, keyframes and hover rules. The same reference answers both visual and implementation questions.",
      },
      {
        title: "Let the agent work from evidence",
        body: "Ask your MCP client for a page, a style, a token set or a motion profile. The agent works from stored values and stable references instead of guessing from a screenshot.",
      },
    ],
    faqs: [
      {
        question: "Is Snip a Cosmos replacement?",
        answer:
          "No. Cosmos is a discovery and moodboard tool; Snip is a page-capture and inspection tool. Use Cosmos to find a direction and Snip to keep the exact live page that makes the direction buildable.",
      },
      {
        question: "Does Snip make moodboards?",
        answer:
          "Snip organizes captured websites, pages and sections into a searchable library, and you can group references into boards. It is not a social inspiration feed or a visual clustering tool. The emphasis is on exact evidence, not aesthetic browsing.",
      },
      {
        question: "Can Snip capture the visual details Cosmos shows?",
        answer:
          "Snip captures the actual page, including full-page and mobile screenshots, section crops and the styles behind the visuals. If you need a broad visual collection across many unrelated images, Cosmos is the more natural fit.",
      },
      {
        question: "Does Snip work with AI coding agents?",
        answer:
          "Yes. Snip exposes a local MCP server with 17 tools. Claude Code, Cursor, Codex, OpenCode and other MCP clients can search references, read pages and styles, inspect motion, start captures and organize boards.",
      },
      {
        question: "Can I use both Cosmos and Snip?",
        answer:
          "Yes. A common workflow is to explore in Cosmos, choose the live site that best carries the direction, capture it in Snip, and let an agent query the exact styles and motion while you build.",
      },
      {
        question: "Is Snip private?",
        answer:
          "Yes, by default. Captures stay on your Mac, and the app sends zero analytics. Cloud mode copies the library to your own Cloudflare account only when you enable it.",
      },
    ],
  },
  refero: {
    slug: "refero",
    path: "/alternatives/refero",
    tool: "Refero",
    toolUrl: "https://refero.design",
    toolTagline: "Curated UI references and flows for product teams",
    title: "Refero alternative: private capture with a local MCP",
    eyebrow: "Refero alternative",
    lede:
      "Refero is a focused search engine for curated web and mobile UI references. Snip is a private agentic design gallery and design gallery MCP for the exact live pages you want your coding agent to understand.",
    summary: "Compare Refero's curated UI search with Snip's private capture library and local MCP server.",
    shortVersion: {
      tool: "Search curated web and mobile UI references, screens and flows.",
      snip: "Capture your own live pages and query their styles, tokens and motion over MCP.",
    },
    intro: [
      "Refero is built around a focused research question: show me how good products have solved this interface problem. Its curated library covers web and mobile screens, with flows and filters that help you move from a vague idea to a set of relevant examples. It is especially useful when you want to compare several approaches to the same screen without assembling a research board from scratch.",
      "Snip is built around the next question: what is actually happening on this page? Paste a URL, capture the page and Snip keeps full-page and mobile screenshots, section crops, HTML snapshots, computed styles, CSS variables, font faces, keyframes, hover rules, design tokens and recordings of scroll and hover motion. The library lives on your Mac by default, and a local MCP server makes it searchable by coding agents.",
      "The practical distinction is curated breadth versus exact depth. Refero helps you find a pattern across many products. Snip helps you preserve the specific page, including the details a catalog screenshot cannot carry: the real spacing, the font stack, the token names and the timing of the interaction.",
    ],
    toolStrengths: [
      {
        title: "Search shaped for interface work",
        body: "Refero lets you search curated UI references by product, screen or flow instead of scrolling an undifferentiated inspiration feed. That structure is useful when you need to compare onboarding, pricing, search or account screens across several products.",
      },
      {
        title: "Web and mobile in one place",
        body: "A single research session can move between responsive web pages and native mobile screens, which is useful for product teams designing a feature that has to work across both contexts.",
      },
      {
        title: "A curated research layer",
        body: "Refero's value is the selection and organization. You get a head start on the research, and you can use its references to align a team before anyone starts capturing or rebuilding a page.",
      },
    ],
    snipDifferences: [
      "Snip captures the live page you choose, so the reference includes the current layout, copy, styles and motion rather than a curated snapshot from another context.",
      "It stores computed styles, CSS variables, font faces, keyframes, hover rules and design tokens alongside screenshots and HTML snapshots.",
      "It can capture pages behind your own sign-in and keep them private on your Mac or in your own Cloudflare account.",
      "The local 17-tool MCP server lets Claude Code, Cursor, Codex or OpenCode query the library directly instead of describing a reference to the model.",
      "It is free to use and self-host, with no mandatory subscription or hosted account.",
    ],
    rows: [
      {
        label: "Primary job",
        tool: "Search curated web and mobile UI references and flows.",
        snip: "Capture and inspect the exact live pages you choose.",
      },
      {
        label: "Source of references",
        tool: "A curated catalog with product and flow organization.",
        snip: "Your own captures, including pages behind your login.",
      },
      {
        label: "What is saved",
        tool: "Curated screens and flows for research.",
        snip: "Screenshots, section crops, HTML, computed styles, tokens and motion recordings.",
      },
      {
        label: "Agent access",
        tool: "Research and search features; MCP availability varies by product and plan.",
        snip: "A local MCP server with 17 tools, included and ready for coding agents.",
      },
      {
        label: "Where the library lives",
        tool: "In Refero's hosted service.",
        snip: "On your Mac by default, or in your own Cloudflare account in cloud mode.",
      },
      {
        label: "Price",
        tool: "A paid research product with its own plans and limits.",
        snip: "Free to use and self-host; cloud mode is optional.",
      },
      {
        label: "Best for",
        tool: "Finding a set of curated examples before choosing a direction.",
        snip: "Keeping exact implementation evidence from a page you are already studying.",
      },
      {
        label: "Workflow",
        tool: "Search, filter, compare and save references.",
        snip: "Capture, inspect, query over MCP and hand the evidence to an agent.",
      },
    ],
    pickTool: [
      "You need a curated set of examples for a specific screen or flow before you commit to a direction.",
      "You want to compare web and mobile approaches in one research session.",
      "You need a hosted catalog and do not want to decide what to capture or maintain a local library.",
      "You are aligning a product team around a shared set of references.",
    ],
    pickSnip: [
      "You have a specific live page and need its exact layout, styles, tokens or motion.",
      "The page is behind your own login, on staging, or changing while the project is underway.",
      "You want an agent to search the reference and return real values rather than a description.",
      "You want the library to stay private and free of a mandatory subscription.",
    ],
    together: [
      "Use Refero to scan the range of patterns and find the products whose approach feels closest to the problem. Then open the live page and capture it in Snip when you need the actual implementation details. Refero gives you a shortlist; Snip gives you a specimen.",
      "This is particularly effective for a flow. Refero can show several onboarding or checkout sequences side by side, while Snip preserves the exact page states you are responsible for building. The team can agree on the reference and the agent can work from the evidence.",
    ],
    workflow: [
      {
        title: "Find the pattern, then the page",
        body: "Use curated search to identify the product and flow worth learning from. The reference is a starting point, not a substitute for the live page.",
      },
      {
        title: "Capture the exact state",
        body: "Open the live page and capture the desktop or mobile view. Snip stores the full page, section crops, styles, tokens and motion in one reference.",
      },
      {
        title: "Query the details over MCP",
        body: "Ask Claude Code, Cursor, Codex or OpenCode for the page, its styles or its motion profile. The agent gets a specific record it can cite while implementing.",
      },
    ],
    faqs: [
      {
        question: "Is Snip a Refero replacement?",
        answer:
          "No. Refero is a curated UI research catalog; Snip is a private capture and inspection tool. Refero is better for finding candidates across many products, and Snip is better for preserving the exact page you will build from.",
      },
      {
        question: "Does Snip have a curated UI catalog?",
        answer:
          "No. Snip starts empty and contains only the pages you capture. That keeps every reference relevant and private, but it means Snip is not a substitute for discovery-focused galleries such as Refero.",
      },
      {
        question: "Can Snip capture mobile views?",
        answer:
          "Yes. Snip captures desktop and mobile viewports, including light and dark where the site supports them. It captures responsive web pages, not native iOS or Android app binaries.",
      },
      {
        question: "Does Snip work with coding agents?",
        answer:
          "Yes. The local MCP server exposes 17 tools for search, page and style reads, motion, captures, boards and notes. It works with Claude Code, Cursor, Codex, OpenCode and other MCP clients.",
      },
      {
        question: "Can I use Refero and Snip together?",
        answer:
          "Yes. Use Refero for curated discovery, then capture the live pages that deserve a closer look in Snip. The team gets a shared visual reference; the agent gets exact styles, tokens and motion.",
      },
      {
        question: "Where does Snip keep my references?",
        answer:
          "Local mode keeps the library on your Mac. Cloud mode stores it in your own Cloudflare account. There is no shared Snip library, and the app sends zero analytics.",
      },
    ],
  },
}

export type AlternativesHubRow = {
  label: string
  snip: string
  mobbin: string
  cosmos: string
  refero: string
}

export type AlternativesHubData = {
  path: "/alternatives"
  eyebrow: string
  title: string
  lede: string
  intro: string[]
  openSourceHeading: string
  openSourceBody: string[]
  matrixRows: AlternativesHubRow[]
  faqs: CompareFaq[]
}

export const ALTERNATIVES_HUB: AlternativesHubData = {
  path: "/alternatives",
  eyebrow: "Design gallery alternatives",
  title: "Mobbin, Cosmos & Design Gallery Alternatives",
  lede:
    "Hosted design galleries help you browse curated screenshots. Snip is a local-first agentic design gallery and design gallery MCP that captures the exact live websites you choose, with styles, tokens and motion your coding agent can read.",
  intro: [
    "Most design inspiration tools assume you want to search a shared catalog that someone else assembled. Mobbin curates iOS, Android and web app flows; Cosmos collects visual clusters and aesthetic moodboards; Refero organizes web and mobile UI screens for product research. Each one solves discovery well, and each one stops at the boundary of its hosted catalog.",
    "Snip is built for the step where discovery turns into engineering. Instead of browsing someone else's gallery, you paste any URL you can reach (a competitor's pricing page, a client's marketing site, or a page behind your own sign-in), and Snip captures desktop and mobile screenshots, section crops, self-contained HTML, computed styles, CSS variables, design tokens and scroll or hover motion.",
    "Everything stays in a private library on your Mac (or in your own Cloudflare account if you turn on cloud mode) and is served through a local 17-tool design gallery MCP server. Claude Code, Cursor, Codex and OpenCode read the real CSS values and motion timings directly instead of guessing from a static screenshot.",
  ],
  openSourceHeading: "Looking for an open-source design gallery?",
  openSourceBody: [
    "Many teams compare hosted tools because they want an open-source design gallery they can inspect, self-host and keep private. Snip's full source code is public on GitHub under the Apache License 2.0 with the Commons Clause.",
    "To be completely accurate about licensing: Apache 2.0 with the Commons Clause is source-available, not OSI-approved open source. You can download, self-host, inspect, modify and fork Snip for free, including for commercial work inside your team. You simply cannot sell Snip itself or run a paid hosted service whose primary value comes from Snip.",
  ],
  matrixRows: [
    {
      label: "Primary model",
      snip: "Local-first agentic design gallery: capture any live website you choose.",
      mobbin: "Curated iOS, Android and web app screen & flow catalog.",
      cosmos: "Hosted visual inspiration clusters and aesthetic moodboards.",
      refero: "Curated web and mobile UI reference search and flows.",
    },
    {
      label: "What gets saved",
      snip: "Screenshots, section crops, HTML, computed styles, CSS variables, tokens and motion recordings.",
      mobbin: "Curated screens and user flows organized by app and pattern.",
      cosmos: "Images, visual elements and curated aesthetic collections.",
      refero: "Curated UI screens, product patterns and flow sequences.",
    },
    {
      label: "Coding agent MCP",
      snip: "Built-in local design gallery MCP server (17 tools) for Claude Code, Cursor, Codex and OpenCode.",
      mobbin: "MCP access has been tied to higher-tier plans; verify current availability.",
      cosmos: "Built around visual browsing; agent integrations vary.",
      refero: "Focused on UI research search; agent workflows vary by plan.",
    },
    {
      label: "Pages behind your login",
      snip: "Supported using your own saved Chromium profile on your Mac.",
      mobbin: "Limited to what exists in Mobbin's shared catalog.",
      cosmos: "Public or uploaded visual saves; not a live page crawler.",
      refero: "Limited to what exists in Refero's curated catalog.",
    },
    {
      label: "Storage & privacy",
      snip: "Private on your Mac by default, or self-hosted in your own Cloudflare account.",
      mobbin: "Hosted on Mobbin's servers under a Mobbin account.",
      cosmos: "Hosted on Cosmos's servers under a Cosmos account.",
      refero: "Hosted on Refero's servers under a Refero account.",
    },
    {
      label: "Pricing & license",
      snip: "Free to use and self-host; source-available (Apache 2.0 + Commons Clause).",
      mobbin: "Paid subscription tiers with feature limits.",
      cosmos: "Hosted product with its own free and paid tiers.",
      refero: "Paid research subscription tiers.",
    },
  ],
  faqs: [
    {
      question: "Which design gallery alternative is right for me?",
      answer:
        "Pick Mobbin or Refero when you want a pre-built catalog of product flows and native mobile screens during early discovery. Pick Cosmos when you are exploring art direction and moodboards. Pick Snip when you already have live websites you want to capture, inspect for CSS tokens and motion, and query from Claude Code, Cursor, Codex or OpenCode over MCP.",
    },
    {
      question: "What is an agentic design gallery?",
      answer:
        "An agentic design gallery stores design references in a format coding agents can inspect programmatically, not just flat images. Snip pairs desktop and mobile screenshots with section crops, computed styles, CSS variables, design tokens and motion recordings, then exposes all of it over a local 17-tool MCP server.",
    },
    {
      question: "Is Snip an open-source alternative to Mobbin, Cosmos and Refero?",
      answer:
        "Snip is source-available under Apache License 2.0 with the Commons Clause, not OSI open source. You can read every line of code, self-host it, modify it and fork it for free (including at work), with no subscription. The Commons Clause only prevents selling Snip or running a paid hosted competitor built mainly on Snip.",
    },
    {
      question: "Can I use Snip alongside Mobbin, Cosmos or Refero?",
      answer:
        "Yes. Many designers and engineers browse Mobbin, Cosmos or Refero to discover a visual direction or flow pattern, then open the live website and capture it in Snip so their coding agent has exact computed styles, design tokens and motion timing.",
    },
    {
      question: "Does Snip include a design gallery MCP server?",
      answer:
        "Yes. Snip ships with a local MCP server at http://localhost:5173/mcp exposing 17 tools for searching references, pages and animations, reading computed styles and motion profiles, starting captures and organizing boards. Cloud mode adds a remote endpoint for clients like Claude.ai.",
    },
  ],
}
