import type { DocPage } from "../types"

const docs = (name: string) => `/site/docs/${name}`

const REPORT_URL = "https://github.com/MaxChen04/Snip/security/advisories/new"

/** One place Snip can live: sprite, label and three lines on a pastel pixel frame. */
function PlaceBox({ art, label, labelColor, dot, face, lines }: { art: string; label: string; labelColor: string; dot: string; face: string; lines: string[] }) {
  return (
    <div className="pixel-box flex items-center gap-4 py-5 pr-6 pl-5 sm:gap-6 sm:pr-9 sm:pl-6" style={{ ["--pb-face" as string]: face }}>
      <img src={art} alt="" width={176} height={176} loading="lazy" decoding="async" className="size-14 shrink-0 object-contain sm:size-[88px]" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="font-[family-name:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] uppercase" style={{ color: labelColor }}>
          {label}
        </span>
        {lines.map((line) => (
          <div key={line} className="flex items-start gap-3">
            <span className="mt-2 size-2 shrink-0" style={{ backgroundColor: dot }} />
            <span className="flex-1 text-[15px] leading-[1.55] font-medium text-[var(--dev-pencil)]">{line}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Your Mac, a dashed "optional" link, then your Cloudflare account. */
function DataLocationFigure() {
  return (
    <div className="mt-3 flex w-full flex-col">
      <PlaceBox
        art={docs("privacy-your-mac.webp")}
        label="Your Mac"
        labelColor="var(--dev-blue)"
        dot="var(--dev-blue)"
        face="var(--dev-sky)"
        lines={["Snip.app: the gallery, the API and /mcp", "D1, R2 and KV: files in the library folder", "Capture agent: Playwright and Chromium"]}
      />
      <div className="flex items-center gap-4 py-3 pl-[46px] sm:pl-[66px]">
        <div className="h-12 w-0 shrink-0 border-l-2 border-dashed border-[var(--ink-8)]" />
        <span className="rounded-md bg-[var(--ink-3)] px-2.5 py-1 font-[family-name:var(--gallery-mono)] text-[12.5px] leading-[1.4] font-medium text-[var(--dev-pencil)]">
          Optional: Settings › Cloud › Enable cloud
        </span>
      </div>
      <PlaceBox
        art={docs("privacy-cloudflare.webp")}
        label="Your Cloudflare account"
        labelColor="var(--green-11)"
        dot="var(--green-9)"
        face="var(--dev-leaf)"
        lines={["The same Worker, app and library", "D1, R2 and KV in your own account", "Capture still runs on your Mac"]}
      />
    </div>
  )
}

/** Dark link strip to GitHub's private vulnerability reporting. */
function ReportLink() {
  return (
    <a
      href={REPORT_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="flex w-full items-center justify-between gap-4 bg-[var(--dev-pencil)] px-5 py-4 [clip-path:polygon(8px_0,calc(100%-8px)_0,calc(100%-8px)_4px,calc(100%-4px)_4px,calc(100%-4px)_8px,100%_8px,100%_calc(100%-8px),calc(100%-4px)_calc(100%-8px),calc(100%-4px)_calc(100%-4px),calc(100%-8px)_calc(100%-4px),calc(100%-8px)_100%,8px_100%,8px_calc(100%-4px),4px_calc(100%-4px),4px_calc(100%-8px),0_calc(100%-8px),0_8px,4px_8px,4px_4px,8px_4px)]"
    >
      <span className="flex min-w-0 items-center gap-3">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="size-[18px] shrink-0 text-[var(--night-text)]">
          <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
        </svg>
        <span className="min-w-0 font-[family-name:var(--play-mono)] text-[13px] leading-[1.6] [overflow-wrap:anywhere] text-[var(--night-text)]">
          github.com/MaxChen04/Snip/security/advisories/new
        </span>
      </span>
      <svg viewBox="0 0 24 24" fill="none" aria-hidden className="size-4 shrink-0 text-[var(--night-muted)]">
        <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M18.5 12H5m8 6s6-4.419 6-6-6-6-6-6" />
      </svg>
    </a>
  )
}

export const privacy: DocPage = {
  slug: "privacy",
  title: "Privacy and security",
  lede: "Your library stays on your Mac, or in your own Cloudflare account. No Snip server sees it, and the app sends zero analytics.",
  art: docs("privacy-locking-snip.webp"),
  facts: [
    { label: "Local by default", color: "blue" },
    { label: "Passkeys only", color: "green" },
    { label: "File links expire in 24 hours", color: "yellow" },
  ],
  intro: "This page says where Snip keeps your data, what leaves your Mac, who can read your library, and how to report a security problem.",
  sections: [
    {
      id: "where-data-lives",
      title: "Where your data lives",
      lede: "Snip is one app in one or two places. The capture agent always runs on your Mac.",
      blocks: [
        { t: "node", node: <DataLocationFigure /> },
        {
          t: "table",
          head: ["Store", "Holds"],
          cols: "120px minmax(0,1fr)",
          code: [0],
          rows: [
            ["Worker", "The gallery, the API and the /mcp endpoint."],
            ["D1", "References, pages, animations and collections."],
            ["R2", "Screenshots, recordings, HTML snapshots and styles."],
            ["KV", "The OAuth tokens of connected agents."],
          ],
        },
      ],
    },
    {
      id: "what-leaves-your-mac",
      title: "What leaves your Mac",
      lede: "In local mode, Snip uploads nothing. These four things are the only traffic that Snip.app sends.",
      blocks: [
        {
          t: "table",
          head: [],
          cols: "150px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["Capture", "The capture agent opens the sites that you capture, from your Mac, in Chromium. No shared crawler sees your list."],
            ["Cloud mode", "Snip copies your library to Cloudflare resources in your own account. This happens only if you turn on cloud mode."],
            ["Your agent", "An agent reads only what you approve. It sends what it reads to its own model provider."],
            ["Update checks", "Snip.app asks GitHub for new releases every hour and when your Mac wakes."],
          ],
        },
        {
          t: "callout",
          kind: "note",
          label: "The public site is separate",
          text: "Snip.app sends zero analytics in local mode, and zero analytics in your own Cloudflare cloud mode. The public documentation site at usesnip.dev uses cookieless Cloudflare Web Analytics for aggregate page-load metrics: no cookies, no cross-site tracking and no personal data.",
        },
      ],
    },
    {
      id: "who-can-read",
      title: "Who can read your library",
      lede: "Access depends on where your library is. Every agent needs your approval first.",
      blocks: [
        {
          t: "table",
          head: ["Who", "How they get in", "Lasts"],
          cols: "170px minmax(0,1fr) 110px",
          strong: [0],
          code: [2],
          rows: [
            ["Agents on this Mac", "A consent screen in Snip. There is no sign-in on this Mac.", "7 days"],
            ["You, in cloud mode", ["A passkey at ", { code: "/sign-in" }, ". Your first sign-in comes from a one-time owner link."], "30 days"],
            ["Agents, in cloud mode", "A sign-in with your passkey, then a consent screen.", "7 days"],
            ["A file link", "The links that the tools return are signed.", "24 hours"],
          ],
        },
        {
          t: "callout",
          kind: "note",
          label: "End every session",
          text: ["Open ", { code: "/passkeys" }, " and select ", { b: "Sign out everywhere, including connected agents" }, ". Browsers, the app and agents sign in again. Passkeys stay registered."],
        },
      ],
    },
    {
      id: "capture-safety",
      title: "Capture safety",
      lede: "The capture agent follows rules that protect your Mac and your network. A connected agent cannot make your Mac capture internal pages.",
      blocks: [
        {
          t: "cards",
          cols: 3,
          items: [
            {
              label: "Private addresses",
              title: "Off by default",
              text: ["The capture agent refuses localhost and private-network addresses. To capture your own dev server, set ", { code: "ALLOW_PRIVATE_URLS=true" }, " in ", { code: "capture/.env" }, "."],
              paper: "sky",
            },
            {
              label: "Saved sign-ins",
              title: "Stay on your Mac",
              text: ["Your Google sign-in stays on this Mac, outside the library: a copy of Google's cookies in a file only your user can read, and Snip's own Chrome profile beside it. Neither is ever uploaded, exported or copied to the cloud, and agents can't start a capture that uses them. Snip never sees your password; if you let Chrome save it in that profile, Chrome keeps it as it does in your everyday Chrome and fills it in when you sign in again. Removing the account from the account menu deletes both. Pages captured with it are marked, and agents and .zip exports skip them unless you allow it in the site's details."],
              paper: "leaf",
            },
            {
              label: "HTML snapshots",
              title: "No scripts",
              text: "Snip removes the scripts from each snapshot. It serves snapshots with a sandboxing Content Security Policy.",
              paper: "sheet",
            },
          ],
        },
        {
          t: "callout",
          kind: "caution",
          text: ["Do not set ", { code: "DEV_LOGIN" }, " on a deployed Worker. ", { code: "DEV_LOGIN" }, " skips sign-in for requests to localhost. It is for development on your Mac only."],
        },
      ],
    },
    {
      id: "report",
      title: "Report a security problem",
      lede: "Do not open a public issue. Report the problem in private.",
      blocks: [
        {
          t: "actions",
          items: [
            ["Open GitHub’s ", { a: "private vulnerability reporting", href: REPORT_URL }, " for the Snip repository."],
            "Write what you found, how to reproduce it, and what an attacker could do with it.",
            "Send the report. You get a reply within a week.",
          ],
        },
        { t: "node", node: <ReportLink /> },
        {
          t: "callout",
          kind: "note",
          label: "Supported versions",
          text: ["Only the latest commit on main and the latest release get fixes. Run ", { code: "npm run update" }, " to stay current."],
        },
      ],
    },
  ],
}
