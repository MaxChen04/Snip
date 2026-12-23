import type { CSSProperties } from "react"
import type { DocPage } from "../types"

const docs = (name: string) => `/site/docs/${name}`

/** The kit's 8 px stepped corners for small dark panels. */
const step8: CSSProperties = {
  clipPath:
    "polygon(8px 0, calc(100% - 8px) 0, calc(100% - 8px) 4px, calc(100% - 4px) 4px, calc(100% - 4px) 8px, 100% 8px, 100% calc(100% - 8px), calc(100% - 4px) calc(100% - 8px), calc(100% - 4px) calc(100% - 4px), calc(100% - 8px) calc(100% - 4px), calc(100% - 8px) 100%, 8px 100%, 8px calc(100% - 4px), 4px calc(100% - 4px), 4px calc(100% - 8px), 0 calc(100% - 8px), 0 8px, 4px 8px, 4px 4px, 8px 4px)",
}

const mono = "[font-family:var(--play-mono)] text-[13px] leading-[1.65]"
const label = "[font-family:var(--gallery-mono)] text-xs font-medium uppercase tracking-[1.4px] [color:var(--play-ink-soft)]"

function ConnectDialogFigure() {
  return (
    <div className="flex flex-col items-start gap-6 md:flex-row md:items-center md:gap-8">
      <div style={step8} className="flex w-[272px] shrink-0 flex-col [background-color:var(--dev-pencil)]">
        <div className="flex h-9 items-center gap-1.5 px-4">
          <span className="size-3 rounded-full [background-color:var(--video-red)]" />
          <span className="size-3 rounded-full [background-color:var(--video-yellow)]" />
          <span className="size-3 rounded-full [background-color:var(--play-mint)]" />
        </div>
        <img src={docs("connect-mcp-dialog.webp")} alt="The Connect MCP dialog in Snip" width={700} height={980} loading="lazy" className="block aspect-[0.7143] w-full object-cover object-top" />
      </div>
      <div className="flex flex-1 flex-col gap-3">
        <span className={label}>Shortcut</span>
        <span className="[font-family:var(--play-display)] text-2xl font-bold leading-[1.15] tracking-[-0.6px] [color:var(--dev-pencil)]">Snip shows these steps for you</span>
        <p className="text-base leading-[1.65] [color:var(--dev-pencil)]">
          Click <b className="font-semibold">Connect MCP</b> in the top bar of Snip. The dialog shows the steps for Claude, Codex, Antigravity, OpenCode, Cursor and other clients, with your address in each command.
        </p>
        <p className="text-sm leading-[1.55] [color:var(--play-ink-soft)]">The dialog on the left is from Snip on a Mac. Each Copy button copies one command.</p>
      </div>
    </div>
  )
}

type ClientLine = { cmd: string } | { comment: string } | { out: string }
const clients: { name: string; tag: string; lines: ClientLine[]; then: string }[] = [
  {
    name: "Claude Code",
    tag: "CLI",
    lines: [{ cmd: "claude mcp add --scope user --transport http snip http://localhost:5173/mcp" }],
    then: "In Claude Code, enter /mcp. Select snip, then select Authenticate.",
  },
  {
    name: "Codex",
    tag: "CLI, IDE and app",
    lines: [{ cmd: "codex mcp add snip --url http://localhost:5173/mcp" }, { cmd: "codex mcp login snip" }],
    then: "The CLI, the IDE extension and the Codex app share ~/.codex/config.toml, so you do this once.",
  },
  {
    name: "Google Antigravity",
    tag: "App, CLI and IDE",
    lines: [
      { cmd: "agy mcp add --type http snip http://localhost:5173/mcp" },
      { comment: "# Or ~/.gemini/config/mcp_config.json" },
      { out: '{ "mcpServers": { "snip": { "url": "http://localhost:5173/mcp" } } }' },
    ],
    then: "Open Plugins › Installed › MCP Servers and select Authenticate, or run /mcp in the Antigravity CLI.",
  },
  {
    name: "OpenCode",
    tag: "CLI",
    lines: [
      { comment: "# ~/.config/opencode/opencode.json" },
      { out: '{ "mcp": { "snip": { "type": "remote", "url": "http://localhost:5173/mcp" } } }' },
      { cmd: "opencode mcp auth snip" },
    ],
    then: "Add the JSON to the file, or to opencode.json in a project. Then run the command to sign in.",
  },
  {
    name: "Cursor",
    tag: "App",
    lines: [{ comment: "# ~/.cursor/mcp.json" }, { out: '{ "mcpServers": { "snip": { "url": "http://localhost:5173/mcp" } } }' }],
    then: "Add the JSON to the file. Or open Cursor Settings › MCP › Add custom MCP and paste it there.",
  },
  {
    name: "Snip plugin",
    tag: "Claude Code, Codex or Antigravity",
    lines: [
      { cmd: "claude plugin marketplace add MaxChen04/Snip" },
      { cmd: "claude plugin install snip@snip" },
      { comment: "# Codex" },
      { cmd: "codex plugin marketplace add MaxChen04/Snip" },
      { cmd: "codex plugin add snip@snip" },
      { comment: "# Google Antigravity" },
      { cmd: "agy plugin install https://github.com/MaxChen04/Snip" },
    ],
    then: "The plugin connects http://localhost:5173/mcp and adds the snip skill (ships Agent Plugins 1.0.0, Claude Code, Codex and Antigravity manifests). For Codex, finish with codex mcp login snip.",
  },
  {
    name: "Cloud mode custom connector",
    tag: "Claude.ai, ChatGPT & Antigravity",
    lines: [{ comment: "# Your deployed Worker URL" }, { out: "https://snip.<your-subdomain>.workers.dev/mcp" }],
    then: "Cloud agents cannot reach localhost. In Claude.ai and Claude Desktop, open Settings › Connectors › Add custom connector and paste your URL. In ChatGPT, add a custom MCP server with the same URL. In Antigravity, use Plugins › Installed › MCP Servers › + Custom (or agy mcp add --type http snip <url>). Snip supports open RFC 7591 dynamic client registration, so Claude.ai (https://claude.ai/api/mcp/auth_callback) and Antigravity (https://antigravity.google/oauth-callback, https://antigravity.google.com/oauth/callback) register automatically.",
  },
]

function ClientCardsFigure() {
  return (
    <div className="flex flex-col gap-4">
      {clients.map((c) => (
        <div key={c.name} className="pixel-box is-card flex flex-col gap-3 pt-5 pr-8 pb-7 pl-6">
          <div className="flex items-center justify-between gap-4">
            <span className="[font-family:var(--play-display)] text-xl font-bold leading-[1.2] tracking-[-0.4px] [color:var(--dev-pencil)]">{c.name}</span>
            <span className="whitespace-nowrap rounded-md px-2 py-1 [font-family:var(--gallery-mono)] text-xs font-medium leading-none tracking-[0.4px] [background-color:var(--dev-sky)] [color:var(--dev-blue)]">{c.tag}</span>
          </div>
          <div style={step8} className="flex flex-col gap-1.5 px-4 py-3.5 [background-color:var(--dev-pencil)]">
            {c.lines.map((l, i) =>
              "cmd" in l ? (
                <div key={i} className={`flex items-start gap-2 ${i > 0 && !("cmd" in c.lines[i - 1]) ? "mt-2" : ""}`}>
                  <span className={`w-2.5 shrink-0 ${mono} [color:var(--play-mint)]`}>$</span>
                  <span className={`break-all ${mono} [color:var(--night-text)]`}>{l.cmd}</span>
                </div>
              ) : (
                <span key={i} className={`break-all ${mono} ${"comment" in l ? "[color:var(--night-muted)]" : "[color:var(--night-text)]"}`}>
                  {"comment" in l ? l.comment : l.out}
                </span>
              ),
            )}
          </div>
          <p className="text-[15px] leading-[1.6] [color:var(--dev-pencil)]">{c.then}</p>
        </div>
      ))}
    </div>
  )
}

const asks: [string, string][] = [
  ["“Use Snip to capture linear.app.”", "add_reference"],
  ["“Find the pricing pages that I saved.”", "search_pages"],
  ["“What colors and fonts does stripe.com use?”", "get_reference"],
  ["“How does vercel.com animate its hero?”", "get_motion_profile"],
  ["“Show me the hover effects on linear.app.”", "search_animations"],
]

function AskRowsFigure() {
  return (
    <div className="flex flex-col gap-3">
      {asks.map(([ask, tool]) => (
        <div key={tool} className="grid items-center gap-2 md:grid-cols-[minmax(0,1fr)_220px] md:gap-4">
          <div className="pixel-box pt-3.5 pr-8 pb-5 pl-5 [--pb-face:var(--dev-sky)]">
            <span className="text-base font-medium [color:var(--dev-pencil)]">{ask}</span>
          </div>
          <div className="flex items-center gap-2.5">
            <svg viewBox="0 0 24 24" fill="none" aria-hidden className="size-4 shrink-0 [color:var(--play-ink-soft)]">
              <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M18.5 12H5m8 6s6-4.419 6-6-6-6-6-6" />
            </svg>
            <code className="rounded-md px-2 py-1 [font-family:var(--play-mono)] text-[13px] [background-color:var(--ink-3)] [color:var(--dev-pencil)]">{tool}</code>
          </div>
        </div>
      ))}
    </div>
  )
}

export const connect: DocPage = {
  slug: "connect",
  title: "Design gallery MCP",
  lede: "Connect Claude Code, Codex, Google Antigravity, Cursor, OpenCode or Claude.ai to your local Snip design gallery over MCP.",
  art: docs("connect-plugging-in.webp"),
  facts: [
    { label: "MCP server at /mcp", color: "blue" },
    { label: "17 tools", color: "green" },
    { label: "You approve each agent", color: "yellow" },
  ],
  intro:
    "Snip includes a local design gallery MCP server with 17 tools. After you connect, your agent can search your saved websites, read pages, computed styles, tokens and motion, and start captures. Snip asks you to approve each agent first.",
  sections: [
    {
      id: "before-you-connect",
      title: "Before you connect",
      lede: "Use the address that matches how you run Snip. The server runs only while Snip runs.",
      blocks: [
        {
          t: "table",
          head: ["Where", "Address", "Who can connect"],
          cols: "120px minmax(0,1fr) 190px",
          strong: [0],
          code: [1],
          rows: [
            ["This Mac", "http://localhost:5173/mcp", "Agents on this Mac. No sign-in, only a consent screen."],
            ["Cloud mode", "https://snip.<your-subdomain>.workers.dev/mcp", "Agents anywhere, after you sign in with your passkey."],
            ["Snip Dev", "http://localhost:5273/mcp", "Agents on this Mac, while Snip Dev runs."],
          ],
        },
        { t: "node", node: <ConnectDialogFigure /> },
      ],
    },
    {
      id: "add-snip",
      title: "Add Snip to your agent",
      lede: "Find your agent below and run its commands in Terminal. When the browser shows Allow Snip, click Allow.",
      blocks: [{ t: "node", node: <ClientCardsFigure /> }],
    },
    {
      id: "ask-your-agent",
      title: "Ask your agent",
      lede: "Ask in plain words. Your agent selects the Snip tool. These requests are examples.",
      blocks: [{ t: "node", node: <AskRowsFigure /> }],
    },
    {
      id: "agent-captures",
      title: "Captures that your agent starts",
      lede: "A capture can take minutes. How your agent waits for it depends on the client.",
      blocks: [
        {
          t: "cards",
          cols: 2,
          items: [
            {
              label: "MCP Tasks",
              title: "Claude Code 2.1.319 or later, in an interactive session",
              text: "The capture runs as a background task. Claude gets a message when it is done. If you cancel the task, the capture stops and Snip keeps the pages that are done.",
              paper: "leaf",
            },
            {
              label: "Polling",
              title: "Codex, Cursor and other clients",
              text: ["The agent calls ", { code: "wait_for_capture" }, " until it returns done. Each call waits 40 seconds by default (up to 50), under the 60-second Codex time limit."],
              paper: "sheet",
            },
          ],
        },
        {
          t: "callout",
          kind: "caution",
          text: ["Keep Snip open, or run ", { code: "npm run capture" }, ". If no capture agent checked in recently, ", { code: "add_reference" }, " returns at once and your agent asks you to start Snip."],
        },
        {
          t: "callout",
          kind: "note",
          text: ["If your agent asks for the same address again while it is still capturing, Snip returns that capture instead of starting another."],
        },
      ],
    },
    {
      id: "tools",
      title: "Tools reference",
      lede: "Snip gives your agent 17 tools. Your agent selects them, but you can name a tool in your request.",
      blocks: [
        {
          t: "table",
          head: ["Read", ""],
          cols: "250px minmax(0,1fr)",
          code: [0],
          rows: [
            ["search_references", "Ranks your websites by notes, titles, section labels and captured text."],
            ["search_pages", "Ranks pages by title, section label, note and captured text."],
            ["search_animations", "Finds scroll and hover animations in all your websites."],
            ["get_reference", "Reads one website in parts: overview, pages, animations or tokens."],
            ["get_page", "Reads one page: screenshot links, a token summary and optional HTML."],
            ["get_page_styles", "Reads computed styles, keyframes, hover rules, font faces and CSS variables."],
            ["get_motion_profile", "Reads how a site moves: easing, durations, staggers and entrances."],
            ["get_animation", "Reads one animation: its timing, sampled frames and a contact sheet."],
            ["resolve_selection", "Finds the items of a copied prompt again after a recapture."],
          ],
        },
        {
          t: "table",
          head: ["Capture", ""],
          cols: "250px minmax(0,1fr)",
          code: [0],
          rows: [
            ["add_reference", "Puts a link in the capture queue, as one page or as a crawl."],
            ["get_capture_status", "Reads the state of a capture and when the capture agent last checked in."],
            ["wait_for_capture", "Waits 40 seconds by default (up to 50). Then it returns the capture or says to call again."],
          ],
        },
        {
          t: "table",
          head: ["Organize", ""],
          cols: "250px minmax(0,1fr)",
          code: [0],
          rows: [
            ["list_collections", "Lists your boards, with their website and page counts."],
            ["create_collection", "Makes a new board."],
            ["set_collection_membership", "Adds a whole website to a board, or removes it."],
            ["set_page_collection_membership", "Adds pages to a board, or removes them."],
            ["set_reference_notes", "Replaces the note on a website."],
          ],
        },
        {
          t: "p",
          size: "small",
          text: ["File links that a tool returns are signed and expire after 24 hours. Recordings are WebM video, so ", { code: "get_animation" }, " also returns frames that a model can read."],
        },
      ],
    },
    {
      id: "troubleshooting",
      title: "If something goes wrong",
      lede: "Find the problem that you see. Then do the action in the same row.",
      blocks: [
        {
          t: "table",
          head: ["If you see", "Do this"],
          cols: "250px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["Your agent cannot reach localhost:5173.", "Open Snip. The MCP server runs only while Snip runs."],
            ["Claude.ai does not accept a localhost address.", ["Turn on cloud mode. Then use your cloud address with ", { code: "/mcp" }, " at the end."]],
            ["The plugin does not find Snip Dev.", ["The plugin uses port 5173. For Snip Dev, add ", { code: "http://localhost:5273/mcp" }, " by address."]],
            ["Your agent cannot watch a recording.", ["Ask it to use ", { code: "get_animation" }, ". It returns sampled frames and a contact sheet."]],
            ["A file link stopped working.", "File links expire after 24 hours. Ask your agent to read the page again."],
          ],
        },
      ],
    },
  ],
}
