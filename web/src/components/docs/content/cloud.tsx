import type { CSSProperties } from "react"
import type { DocPage } from "../types"

const docs = (name: string) => `/site/docs/${name}`

/** The kit's 12 px stepped window corners. */
const windowClip: CSSProperties = {
  clipPath:
    "polygon(12px 0, calc(100% - 12px) 0, calc(100% - 12px) 4px, calc(100% - 8px) 4px, calc(100% - 8px) 8px, calc(100% - 4px) 8px, calc(100% - 4px) 12px, 100% 12px, 100% calc(100% - 12px), calc(100% - 4px) calc(100% - 12px), calc(100% - 4px) calc(100% - 8px), calc(100% - 8px) calc(100% - 8px), calc(100% - 8px) calc(100% - 4px), calc(100% - 12px) calc(100% - 4px), calc(100% - 12px) 100%, 12px 100%, 12px calc(100% - 4px), 8px calc(100% - 4px), 8px calc(100% - 8px), 4px calc(100% - 8px), 4px calc(100% - 12px), 0 calc(100% - 12px), 0 12px, 4px 12px, 4px 8px, 8px 8px, 8px 4px, 12px 4px)",
}

const FLOW = [
  { art: docs("privacy-your-mac.webp"), face: "var(--dev-sky)", label: "This Mac", text: "Captures sites and keeps its own library" },
  { art: docs("privacy-cloudflare.webp"), face: "var(--dev-leaf)", label: "Your Cloudflare", text: "Holds the library: Worker, D1, R2 and KV" },
  { art: docs("cloud-devices.webp"), face: "var(--collage-sheet)", label: "Devices, agents", text: "Read the library after a passkey sign-in" },
]

function Arrow({ flip }: { flip?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={`size-5 shrink-0 rotate-90 text-[var(--dev-pencil)] sm:rotate-0 ${flip ? "-scale-x-100" : ""}`}>
      <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M18.5 12H5m8 6s6-4.419 6-6-6-6-6-6" />
    </svg>
  )
}

/** This Mac → your Cloudflare ← devices and agents, drawn under the intro. Stacks vertically on phones.
 * DocPage has no intro-figure slot yet, so the layout must render this after `intro`. */
function CloudFlowFigure() {
  return (
    <div className="flex flex-col items-stretch gap-2 sm:grid sm:grid-cols-[minmax(0,1fr)_40px_minmax(0,1fr)_40px_minmax(0,1fr)] sm:items-center sm:gap-0">
      {FLOW.map((node, i) => (
        <div key={node.label} className="contents">
          {i > 0 && (
            <div className="flex justify-center">
              <Arrow flip={i === 2} />
            </div>
          )}
          <div
            className="pixel-box flex flex-col items-center gap-1.5 px-5 pt-4 pb-6 text-center sm:min-h-[212px]"
            style={{ "--pb-face": node.face } as CSSProperties}
          >
            <img src={node.art} alt="" width={144} height={144} loading="lazy" decoding="async" className="size-[72px] object-contain" />
            <span className="mt-1 [font-family:var(--gallery-mono)] text-[11.5px] font-medium tracking-[1.2px] text-[var(--play-ink-soft)] uppercase">
              {node.label}
            </span>
            <span className="text-sm leading-[1.45] font-medium text-[var(--dev-pencil)]">{node.text}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

const STEPS = [
  { face: "var(--dev-sky)", title: "Open Cloud library › Enable cloud", text: "Snip shows what it copies and what stays on this Mac. Nothing leaves your Mac before you approve." },
  { face: "var(--dev-butter)", title: "Sign in to Cloudflare and choose Allow", text: "Your browser opens on Cloudflare. If you have more than one account, select the account that will own the library." },
  { face: "var(--dev-leaf)", title: "Turn on R2 if Cloudflare asks", text: "Cloudflare asks for a card one time, even though storage is free up to 10 GB. Snip waits, then continues by itself." },
  {
    face: "var(--collage-sheet)",
    title: "Wait for the copy",
    text: "Snip creates the database, key-value store, bucket and Worker. It copies the library and examines the result. Then a one-time owner link opens and signs Snip.app in.",
  },
]

/** The four numbered steps of the in-app setup, each with a pastel pixel badge. */
function TurnOnStepsFigure() {
  return (
    <ol className="flex flex-col">
      {STEPS.map((step, i) => (
        <li key={step.title} className="flex items-start gap-4 border-t border-[var(--dev-fiber)] py-5 sm:gap-5">
          <span
            className="pixel-box flex size-11 shrink-0 items-center justify-center pb-1 [font-family:var(--play-display)] text-[19px] leading-none font-bold text-[var(--dev-pencil)]"
            style={{ "--pb-face": step.face } as CSSProperties}
          >
            {i + 1}
          </span>
          <div className="flex flex-1 flex-col gap-1.5 pt-1">
            <span className="text-[17px] leading-[1.4] font-semibold text-[var(--dev-pencil)]">{step.title}</span>
            <span className="max-w-[600px] text-[15px] leading-[1.6] text-[var(--play-ink-soft)]">{step.text}</span>
          </div>
        </li>
      ))}
    </ol>
  )
}

/** A dark app window with a screenshot of Snip, and a caption under it. */
function WindowFigure({ src, alt, ratio, width, height, caption }: { src: string; alt: string; ratio: string; width: number; height: number; caption: string }) {
  return (
    <figure className="mx-auto flex w-full flex-col gap-3" style={{ maxWidth: width }}>
      <div className="flex flex-col bg-[var(--dev-pencil)]" style={windowClip}>
        <div className="flex h-9 items-center gap-2 px-4" aria-hidden>
          <span className="size-3 rounded-full bg-[#ff5f57]" />
          <span className="size-3 rounded-full bg-[#febc2e]" />
          <span className="size-3 rounded-full bg-[#28c840]" />
        </div>
        <img src={src} alt={alt} width={width} height={height} loading="lazy" decoding="async" className="w-full object-cover object-top" style={{ aspectRatio: ratio }} />
      </div>
      <figcaption className="text-sm leading-[1.55] text-[var(--play-ink-soft)]">{caption}</figcaption>
    </figure>
  )
}

export const cloud: DocPage = {
  slug: "cloud",
  title: "Cloud mode",
  lede: "Copy your library to your own Cloudflare account. Then open it on other devices and connect cloud agents.",
  art: docs("cloud-hero.webp"),
  facts: [
    { label: "Optional", color: "blue" },
    { label: "Your own Cloudflare account", color: "green" },
    { label: "Free up to 10 GB on R2", color: "yellow" },
  ],
  intro:
    "Snip works without cloud mode. Turn it on to read your library from another Mac, a phone or Claude.ai. The Cloudflare account is yours, and there is no Snip server. Capture still runs on this Mac.",
  introNode: <CloudFlowFigure />,
  sections: [
    {
      id: "before-you-turn-it-on",
      title: "Before you turn it on",
      lede: "Read what changes. You can turn cloud mode off later, and your local library stays on this Mac.",
      blocks: [
        {
          t: "table",
          head: [],
          cols: "170px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["What copies", "Every reference, page, animation, collection, note, token, screenshot, recording, HTML snapshot and style file."],
            ["What stays", "Your local library stays on this Mac. the Cloud library window lists it as This Mac’s library."],
            ["What does not move", "Browser sessions and agent connections. Agents connect again at the new address."],
            ["Capture", "Capture stays on this Mac. After the copy, the capture agent uses the cloud library."],
            ["Address", "https://snip.<your-subdomain>.workers.dev. Custom domains are not supported."],
            ["People", "One owner: you. You cannot share the library with a second person yet."],
            ["Cost", "The free plan includes R2 10 GB (about 3,000 to 6,000 pages), D1 5 GB and Workers 100,000 requests a day."],
          ],
        },
      ],
    },
    {
      id: "turn-on",
      title: "Turn on cloud mode",
      lede: "Do these four steps on the Mac that has your library. There are no IDs to copy and no secrets to paste.",
      blocks: [
        { t: "node", node: <TurnOnStepsFigure /> },
        { t: "result", text: "The window opens on your cloud address. Cloud library shows Connected and the address of your library." },
        {
          t: "node",
          node: (
            <WindowFigure
              src={docs("cloud-library-v2.webp")}
              alt="Snip's Cloud library window, connected to a cloud library"
              ratio="1"
              width={480}
              height={960}
              caption="Cloud library in cloud mode. This Mac’s library stays on your Mac, with one action: Switch back to it."
            />
          ),
        },
        {
          t: "callout",
          kind: "note",
          label: "If a step fails",
          text: "Click Retry. Snip examines the steps that passed and continues. Cancel stops after the current action. Enable cloud continues from there later.",
        },
      ],
    },
    {
      id: "other-device",
      title: "Sign in on another device",
      lede: "Each device signs in with a passkey. A device without a passkey gets its first sign-in from a one-time link.",
      blocks: [
        { t: "p", size: "body", text: [{ b: "If the device has a passkey" }] },
        { t: "p", size: "body", text: "Open your cloud address and go to /sign-in. Use the passkey on the device: Touch ID, a device PIN or a security key." },
        { t: "p", size: "body", text: [{ b: "If the device has no passkey" }] },
        {
          t: "actions",
          items: [
            ["On the Mac that owns the library, open ", { b: "Cloud library › Sign in another browser › Create link…" }, "."],
            "Open the link on the other device. The link works once and expires in 10 minutes.",
            ["Select ", { b: "Add a passkey for this device" }, "."],
          ],
        },
        {
          t: "node",
          node: (
            <WindowFigure
              src={docs("cloud-sign-in-v2.webp")}
              alt="Snip’s Sign in another browser dialog with a link ready"
              ratio="0.9195"
              width={460}
              height={1001}
              caption="Sign in another browser on the Mac. Link ready means that the link exists. It does not mean that the other browser signed in."
            />
          ),
        },
        {
          t: "callout",
          kind: "note",
          label: "Manage devices",
          text: "Open /passkeys, or select Passkeys and devices in the account menu. Remove retires one device and signs out the other browsers.",
        },
      ],
    },
    {
      id: "cloud-agent",
      title: "Connect a cloud agent",
      lede: "Cloud agents, such as Claude.ai, run on their own servers. They need your cloud address. They cannot reach localhost.",
      blocks: [
        {
          t: "actions",
          items: [
            ["In Claude.ai, open ", { b: "Settings › Connectors › Add custom connector" }, "."],
            "Name it Snip. Paste your cloud address with /mcp at the end.",
            ["Click ", { b: "Connect" }, ". Sign in with your passkey, then approve the request."],
          ],
        },
        { t: "terminal", lines: [{ out: "# Your cloud MCP address" }, { out: "https://snip.<your-subdomain>.workers.dev/mcp" }] },
        { t: "result", text: "Your cloud agent can use the Snip tools. Connect your agent lists all 17." },
        {
          t: "callout",
          kind: "note",
          label: "Captures while you are away",
          text: "A capture from another device or a cloud agent shows Waiting for the capture agent. It starts when this Mac’s capture agent checks in. Nothing captures while the Mac is off.",
        },
      ],
    },
    {
      id: "turn-off",
      title: "Turn off cloud mode",
      lede: "Cloud library › Turn off cloud points this Mac back at its local library. It does not delete the cloud library.",
      blocks: [
        {
          t: "table",
          head: ["Choice", "Result"],
          cols: "230px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["Stay in cloud", "Nothing changes. This is the default."],
            ["Turn off and keep local", "This Mac uses its local library now. Nothing is deleted on this Mac or on Cloudflare."],
            [
              "Bring the cloud library back to this Mac",
              "Snip downloads and examines the cloud library, then uses it. The button is Copy back now. The library from before stays as Previous library.",
            ],
          ],
        },
        {
          t: "callout",
          kind: "caution",
          text: "Delete cloud resources removes the Worker, D1 database, KV namespace and R2 bucket. You cannot undo it. Snip asks you to type the library address first. Your local library stays.",
        },
        {
          t: "callout",
          kind: "note",
          label: "If you lose a device",
          text: "Open /passkeys and select Sign out everywhere, including connected agents. Every session ends. Passkeys stay registered.",
        },
      ],
    },
    {
      id: "command-line",
      title: "Use the command line",
      lede: "Scripts and agents can run the same setup engine. Each line of output is one JSON event.",
      blocks: [
        {
          t: "terminal",
          title: "Terminal",
          lines: [
            { out: "# Preflight. Changes nothing." },
            { cmd: "npm run setup:cloudflare -- --check --json" },
            { gap: true },
            { out: "# Turn on cloud mode. Never prompts." },
            { cmd: "npm run setup:cloudflare -- --yes --json" },
            { gap: true },
            { out: "# Mode, address and last error. Offline." },
            { cmd: "npm run setup:cloudflare -- status --json" },
          ],
        },
        {
          t: "table",
          head: ["Event", "What it means"],
          cols: "150px minmax(0,1fr)",
          code: [0],
          rows: [
            ["human", "A URL that only a person can open. The run waits there."],
            ["choice", "A decision with consequences. The run exits with code 2 until you choose."],
            ["needs_input", "A value is missing. The run exits with code 2 and names the flags to add."],
          ],
        },
        { t: "p", size: "small", text: [{ code: "--yes" }, " never adopts a library that is already in the account. Pass ", { code: "--adopt-existing" }, " when you want that."] },
      ],
    },
  ],
}
