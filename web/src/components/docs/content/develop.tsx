import type { CSSProperties } from "react"
import type { DocPage } from "../types"

const docs = (name: string) => `/site/docs/${name}`
const face = (color: string) => ({ "--pb-face": color }) as CSSProperties

const sourceSteps = [
  {
    paper: "var(--dev-sky)",
    title: "Install and follow main",
    command: "npm run setup -- --main",
    text: "Setup writes the config files, installs the dependencies, creates the database and builds Snip.app. --main follows main, not releases.",
  },
  { paper: "var(--dev-butter)", title: "Start the app", command: "npm run dev", text: "Vite serves the app with hot reload at http://localhost:5173." },
  {
    paper: "var(--dev-leaf)",
    title: "Start the capture agent",
    command: "npm run capture",
    text: "Run it in the second Terminal window. Captures wait in the queue until it runs.",
  },
  { paper: "var(--collage-sheet)", title: "Examine the setup", command: "npm run doctor", text: "The doctor prints one line for each problem, with its fix." },
]

function SourceSteps() {
  return (
    <ol className="flex w-full flex-col">
      {sourceSteps.map((step, i) => (
        <li key={step.title} className="flex w-full items-start gap-4 border-t border-[var(--dev-fiber)] py-5 sm:gap-5">
          <span className="pixel-box flex size-11 shrink-0 items-center justify-center pb-1 font-[family-name:var(--play-display)] text-[19px] leading-none font-bold" style={face(step.paper)}>
            {i + 1}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
            <span className="text-[17px] leading-[1.4] font-semibold">{step.title}</span>
            <code className="flex w-fit max-w-full items-center gap-2 bg-[var(--dev-pencil)] px-3 py-1.5 font-[family-name:var(--play-mono)] text-[13px] leading-[1.6] [clip-path:polygon(4px_0,calc(100%-4px)_0,calc(100%-4px)_4px,100%_4px,100%_calc(100%-4px),calc(100%-4px)_calc(100%-4px),calc(100%-4px)_100%,4px_100%,4px_calc(100%-4px),0_calc(100%-4px),0_4px,4px_4px)]">
              <span className="text-[var(--play-mint)]">$</span>
              <span className="break-all text-[var(--night-text)]">{step.command}</span>
            </code>
            <p className="max-w-[600px] text-[15px] leading-[1.6] text-[var(--play-ink-soft)]">{step.text}</p>
          </div>
        </li>
      ))}
    </ol>
  )
}

const apps = [
  {
    name: "Snip",
    icon: docs("develop-snip-icon.webp"),
    paper: "var(--dev-butter)",
    rows: [
      ["Icon", "Golden tile"],
      ["Library", "Your real library"],
      ["MCP", "http://localhost:5173/mcp"],
    ],
  },
  {
    name: "Snip Dev",
    icon: docs("develop-snip-dev-icon.webp"),
    paper: "var(--dev-sky)",
    rows: [
      ["Icon", "Blue blueprint tile"],
      ["Library", "A separate test library"],
      ["MCP", "http://localhost:5273/mcp"],
    ],
  },
]

function AppCompare() {
  return (
    <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2">
      {apps.map((app) => (
        <div key={app.name} className="pixel-box flex flex-col gap-4 pt-5 pr-7 pb-7 pl-5" style={face(app.paper)}>
          <div className="flex items-center gap-3">
            <img src={app.icon} alt="" width={48} height={48} loading="lazy" decoding="async" className="size-12 shrink-0" />
            <span className="font-[family-name:var(--play-display)] text-[21px] leading-none font-bold tracking-[-0.5px]">{app.name}</span>
          </div>
          <dl className="flex w-full flex-col">
            {app.rows.map(([key, value]) => (
              <div key={key} className="grid w-full grid-cols-[72px_minmax(0,1fr)] items-start gap-x-3 border-t border-[var(--dev-fiber)] py-2">
                <dt className="font-[family-name:var(--gallery-mono)] text-xs leading-[1.8] font-medium tracking-[1.2px] text-[var(--play-ink-soft)] uppercase">{key}</dt>
                <dd className="text-[14.5px] leading-[1.55] font-medium [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  )
}

function SubHeading({ children }: { children: string }) {
  return <h3 className="mt-6 font-[family-name:var(--play-display)] text-[21px] leading-[1.2] font-bold tracking-[-0.5px]">{children}</h3>
}

function LicenseCard() {
  return (
    <div className="pixel-box mt-3 flex w-full flex-col gap-2 pt-5 pr-8 pb-7 pl-6" style={face("var(--dev-butter)")}>
      <span className="font-[family-name:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-[var(--note-ink)] uppercase">License</span>
      <span className="font-[family-name:var(--play-display)] text-xl leading-[1.2] font-bold tracking-[-0.4px]">Apache License 2.0 with the Commons Clause</span>
      <p className="max-w-[620px] text-[15px] leading-[1.6]">
        You can use, self-host, change and fork Snip for free, also at work. You cannot sell it: no paid product, hosted service or paid support whose value comes mainly from Snip.
      </p>
    </div>
  )
}

export const develop: DocPage = {
  slug: "develop",
  title: "Develop Snip",
  lede: "Run Snip from source, change it, and send a pull request.",
  art: docs("develop-blueprint-snip.webp"),
  facts: [
    { label: "Node.js 22.18+ or 24.11+", color: "blue" },
    { label: "React 19, Hono, Playwright", color: "green" },
    { label: "Source-available", color: "yellow" },
  ],
  intro:
    "Snip is one Cloudflare Worker that runs in two places: on your Mac through Wrangler, or in your Cloudflare account. A capture agent on your Mac does the browsing. This page shows how the parts fit and how to work on them.",
  sections: [
    {
      id: "how-snip-is-built",
      title: "How Snip is built",
      lede: "The repository has one folder for each part. Start in the folder of the part that you change.",
      blocks: [
        {
          t: "table",
          head: ["Folder", "What it holds"],
          cols: "150px minmax(0,1fr)",
          code: [0],
          rows: [
            ["web/", ["The gallery (Vite, React 19, Tailwind v4, shadcn/ui) and the Worker API (Hono on Cloudflare Workers, with D1, R2 and KV). The Worker also serves MCP at ", { code: "/mcp" }, "."]],
            ["capture/", "The capture agent: Node.js and Playwright. It records VP9 WebM video with WebCodecs."],
            ["desktop/", "Snip.app, the Electron menu-bar app for Apple silicon Macs."],
            ["plugins/snip/", "The agent plugin: the MCP config and the snip skill."],
            ["web/site/", "The public site on usesnip.dev. It is static files only."],
          ],
        },
      ],
    },
    {
      id: "run-from-source",
      title: "Run from source",
      lede: "Do these four steps in your clone of the repository. Use two Terminal windows.",
      blocks: [
        { t: "node", node: <SourceSteps /> },
        { t: "result", text: ["The app runs at ", { code: "http://localhost:5173" }, " with no sign-in. You appear as the ", { code: "DEV_LOGIN" }, " name in ", { code: "web/.dev.vars" }, "."] },
        {
          t: "callout",
          kind: "caution",
          text: [
            "Quit Snip.app before you run ",
            { code: "npm run dev" },
            ". Both use the same library in ",
            { code: "web/.wrangler/state" },
            ". Stop ",
            { code: "npm run dev" },
            " and ",
            { code: "npm run capture" },
            " before you run ",
            { code: "npm run update" },
            ".",
          ],
        },
      ],
    },
    {
      id: "snip-dev",
      title: "Test with Snip Dev",
      lede: "Snip Dev.app is a second app with its own test library. Use it to test a change without touching your real library.",
      blocks: [
        { t: "command", text: "npm run app:dev:build" },
        { t: "node", node: <AppCompare /> },
      ],
    },
    {
      id: "configuration",
      title: "Configuration",
      lede: "Setup writes two config files with new secrets. It never changes a file that exists.",
      blocks: [
        {
          t: "cards",
          cols: 2,
          items: [
            { label: "web/.dev.vars", text: [{ code: "SESSION_SECRET" }, ", ", { code: "CAPTURE_TOKEN" }, " and ", { code: "DEV_LOGIN" }, " for the app."], paper: "card" },
            { label: "capture/.env", text: [{ code: "SNIP_URL" }, ", ", { code: "CAPTURE_TOKEN" }, " and the options for the capture agent."], paper: "card" },
          ],
        },
        { t: "node", node: <SubHeading>Capture agent options</SubHeading> },
        {
          t: "table",
          head: ["Variable", "Default", "What it does"],
          cols: "210px 150px minmax(0,1fr)",
          code: [0],
          rows: [
            ["SNIP_URL", "localhost:5173", "The app that the capture agent serves. Cloud mode sets it for you."],
            ["HEADLESS", "true", "Set false to see the browser while it captures."],
            ["DISMISS_POPUPS", "true", "Set false to keep cookie banners and popups in captures."],
            ["ALLOW_PRIVATE_URLS", "false", "Set true to capture localhost and private-network sites."],
            ["STORAGE_STATE", "none", ["A Playwright sign-in file for ", { b: "Use my saved sign-in" }, "."]],
            ["CHROMIUM_PATH", "Playwright", "Use your own Chrome in place of the Playwright Chromium."],
            ["BROWSER_IDLE_SECONDS", "120", "Seconds that Chromium stays open after the last capture."],
          ],
        },
        {
          t: "p",
          size: "small",
          text: ["The README lists all 16 options, with the settings for recording quality and contact sheets. ", { code: "CAPTURE_TOKEN" }, " must match in both files."],
        },
      ],
    },
    {
      id: "run-the-checks",
      title: "Run the checks",
      lede: "Run these checks before you open a pull request. CI runs the same core checks, and the core check must pass.",
      blocks: [
        {
          t: "terminal",
          title: "Terminal",
          lines: [
            { cmd: "npm run typecheck" },
            { cmd: "npm run build -w web" },
            { cmd: "npx playwright install chromium  # one time, for the browser tests" },
            { cmd: "npm test" },
            { cmd: "npm run test:browser" },
          ],
        },
        {
          t: "callout",
          kind: "note",
          label: "If you change capture/",
          text: ["Run ", { code: "npm run bench -w capture" }, " before and after your change. Put both summaries in the pull request."],
        },
      ],
    },
    {
      id: "pull-request",
      title: "Send a pull request",
      lede: "Bug reports, ideas and pull requests are welcome. Do these steps for each pull request.",
      blocks: [
        {
          t: "actions",
          items: [
            "Fork the repository and make a branch from main.",
            "Keep each pull request to one change. For a large change, open an issue first.",
            "Run the checks above.",
            "Open the pull request and fill in the template.",
            "On your first pull request, a bot asks you to agree to the CLA. Reply with the sentence that it gives you. You do this one time.",
          ],
        },
        { t: "result", text: "The maintainer reviews your pull request. Only the maintainer merges into main." },
        { t: "node", node: <LicenseCard /> },
      ],
    },
  ],
}
