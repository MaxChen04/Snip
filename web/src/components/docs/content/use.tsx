import { IMAGE_TYPE_NAMES } from "../../../../shared/image-types"
import type { DocPage } from "../types"

const docs = (name: string) => `/site/docs/${name}`

/** Stepped 12 px corners, same as the pixel frames elsewhere on the site. */
const windowClip =
  "polygon(12px 0,calc(100% - 12px) 0,calc(100% - 12px) 4px,calc(100% - 8px) 4px,calc(100% - 8px) 8px,calc(100% - 4px) 8px,calc(100% - 4px) 12px,100% 12px,100% calc(100% - 12px),calc(100% - 4px) calc(100% - 12px),calc(100% - 4px) calc(100% - 8px),calc(100% - 8px) calc(100% - 8px),calc(100% - 8px) calc(100% - 4px),calc(100% - 12px) calc(100% - 4px),calc(100% - 12px) 100%,12px 100%,12px calc(100% - 4px),8px calc(100% - 4px),8px calc(100% - 8px),4px calc(100% - 8px),4px calc(100% - 12px),0 calc(100% - 12px),0 12px,4px 12px,4px 8px,8px 8px,8px 4px,12px 4px)"

/** A dark Snip window around one app screenshot, with a caption under it. */
function AppScreenshot({ src, caption }: { src: string; caption: string }) {
  return (
    <figure className="flex w-full flex-col gap-3">
      <div className="flex w-full flex-col [background-color:var(--dev-pencil)]" style={{ clipPath: windowClip }}>
        <div className="flex h-10 shrink-0 items-center justify-between px-5">
          <div className="flex gap-1.5" aria-hidden>
            <span className="size-[9px] rounded-full [background-color:var(--video-red)]" />
            <span className="size-[9px] rounded-full [background-color:var(--video-yellow)]" />
            <span className="size-[9px] rounded-full [background-color:var(--play-mint)]" />
          </div>
          <span className="[font-family:var(--gallery-mono)] text-xs leading-none [color:var(--night-muted)]">Snip</span>
          <span className="w-[39px]" />
        </div>
        <div className="relative aspect-[1.6] w-full overflow-hidden">
          <img src={src} alt={caption} width={960} height={600} loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover object-top" />
        </div>
      </div>
      <figcaption className="text-sm leading-[1.55] [color:var(--play-ink-soft)]">{caption}</figcaption>
    </figure>
  )
}

const keys = [
  ["/", "Search"],
  ["L", "Lens"],
  ["F", "Frame"],
  ["⌘ Z", "Undo"],
] as const

/** Four pixel keycaps with the action each key does. */
function KeysFigure() {
  return (
    <div className="grid w-full grid-cols-2 gap-3 md:grid-cols-4">
      {keys.map(([glyph, action]) => (
        <div key={glyph} className="flex items-center gap-3">
          <kbd className="pixel-box is-card flex h-12 min-w-12 shrink-0 items-center justify-center px-3.5 pb-1 [font-family:var(--gallery-mono)] text-base font-medium leading-none whitespace-nowrap [color:var(--dev-pencil)]">
            {glyph}
          </kbd>
          <span className="text-[15px] font-medium leading-[1.3] [color:var(--dev-pencil)]">{action}</span>
        </div>
      ))}
    </div>
  )
}

export const use: DocPage = {
  slug: "use",
  title: "Use Snip",
  lede: "Capture sites, find what you saved, and hand exact references to your agent.",
  art: docs("use-snipping-snip.webp"),
  facts: [
    { label: "Up to 100 pages per crawl", color: "blue" },
    { label: "Desktop and mobile, light and dark", color: "green" },
    { label: "Export any site as .zip", color: "yellow" },
  ],
  intro:
    "Snip keeps each site that you capture as one website, with its pages, sections, animations and tokens. This page shows the four daily jobs: capture a site, find it, inspect it, and hand it to your agent.",
  sections: [
    {
      id: "capture",
      title: "Capture a site",
      lede: "You can add a site in four ways. All four put the site in the same capture queue on your Mac.",
      blocks: [
        {
          t: "table",
          head: ["Method", "How"],
          cols: "150px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["Search", "Type or paste a link in the search bar. Press Enter to save that page, or to open it if you saved it before. Select Save linked pages to save it and the pages it links to, up to 25 in all, or More options for another page count, sign-in or board. Several links at once open the Add dialog."],
            ["Bookmarklet", "Open the account menu and select Browser bookmarklet. Drag it to your bookmarks bar. Click it on any page to save that page."],
            ["Your agent", "Ask your agent: “Use Snip to capture linear.app.” Connect your agent shows how."],
            ["Images", `Click the search bar, then Upload images. Or drop ${IMAGE_TYPE_NAMES} files on Snip.`],
          ],
        },
        { t: "p", size: "body", text: [{ b: "What Snip saves for each page" }] },
        {
          t: "list",
          items: [
            "Full-page screenshots: desktop at 1440 px and mobile at 390 px, light or dark",
            "Computed styles for each element, with :hover rules, keyframes and CSS variables",
            "An HTML snapshot with its CSS and fonts inside it and its scripts removed",
            "Scroll recordings, and hover recordings for elements that have hover effects",
            "Design tokens: colors, fonts, type scale, spacing, radii, shadows and transitions",
            "Page sections, each with its own crop",
            "Motion measurements, and a motion profile for the whole site",
          ],
        },
        { t: "p", size: "body", text: [{ b: "Control a capture" }] },
        {
          t: "table",
          head: [],
          cols: "150px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["Pause", "The crawl stops after the page that it is on."],
            ["Resume", "The crawl continues from the page where it stopped."],
            ["Cancel", "The capture stops now. Snip keeps the pages that are done."],
            ["Retry", "A failed capture starts again. Snip shows the cause of the failure first."],
            ["Re-capture", "Snip captures the site again. It asks before it replaces the pages that you have."],
          ],
        },
        {
          t: "callout",
          kind: "note",
          label: "Google pages behind a sign-in",
          text: [
            "In Snip.app, open the account menu (your initial, top right), choose ",
            { b: "Add Google account" },
            " and click it again in the pop-up. Sign in in the Chrome window that opens; Chrome may offer to save your password there. Snip notices, keeps a copy of Google’s sign-in and closes the window. After that, Google pages you add are captured signed in. Untick ",
            { b: "Use my Google account" },
            " when adding a page to capture it signed out.",
          ],
        },
      ],
    },
    {
      id: "find",
      title: "Find what you saved",
      lede: "The home canvas shows each save once. Search, the dock and site scopes make it smaller.",
      blocks: [
        { t: "node", node: <AppScreenshot src={docs("use-home-canvas.webp")} caption="The home canvas. The dock at the bottom filters your saves." /> },
        {
          t: "table",
          head: ["To", "Do this"],
          cols: "170px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["Search", "Press / and type."],
            ["Filter", "In the dock, select Websites, Pages, Sections, Animations or Images."],
            ["Open one website", "Click the site chip on a tile, or zoom out and click the site’s name. To go back, click All saves at the top left."],
            ["Select tiles", "Shift-click or Command-click the tiles. Or drag across empty canvas."],
            ["Move tiles", "Drag a tile by its edge. Snip keeps your layout."],
            ["Use a grid", "Choose Grid in the View switch at the bottom left. Grid shows newest first, in rows, with its tile size beside the switch."],
          ],
        },
        { t: "p", size: "body", text: [{ b: "Keys" }] },
        { t: "node", node: <KeysFigure /> },
        {
          t: "p",
          size: "small",
          text: "The lens works when you zoom out: the save under the pointer grows. F frames the tiles that you selected. With nothing selected, F centers the canvas.",
        },
      ],
    },
    {
      id: "inspect",
      title: "Inspect a page",
      lede: "Click a tile to open the inspector. It shows the parts of a page that you can reuse.",
      blocks: [
        {
          t: "node",
          node: <AppScreenshot src={docs("use-inspector.webp")} caption="The inspector for one page. Desktop and Mobile switch the capture." />,
        },
        {
          t: "table",
          head: ["Tab", "Shows"],
          cols: "170px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["Sections", "Each section of the page, with its own crop and size."],
            ["Assets", "The logos, icons, images, backgrounds and motion files that the page uses."],
            ["Tokens", "The colors, type, spacing, radii and shadows that the page uses."],
            ["Motion", "The motion on the page: its scroll and hover recordings and their timings."],
          ],
        },
        {
          t: "p",
          size: "body",
          text: "Click Full screen to open the page viewer. Its sidebar adds HTML and CSS tabs where available. Static shows the screenshot. Live plays the saved section clips, not the live website.",
        },
        { t: "p", size: "body", text: "To see the tokens of a whole site, open the site and select Tokens in the dock." },
      ],
    },
    {
      id: "hand-off",
      title: "Hand references to your agent",
      lede: "Copy prompt tells your agent which pages, viewport, theme and tokens to use. Connect your agent before you do this.",
      blocks: [
        {
          t: "actions",
          items: [
            ["Open a website. Click ", { b: "Select" }, " at the top right."],
            ["Click the pages and animations that you want. Select ", { b: "Tokens" }, " to add the tokens of the site."],
            ["Click ", { b: "Copy prompt" }, "."],
            "Paste the prompt in the chat with your agent.",
          ],
        },
        {
          t: "node",
          node: <AppScreenshot src={docs("use-copy-prompt.webp")} caption="Select mode in one site. The bar shows what you picked: here, 2 pages and the tokens." />,
        },
        { t: "result", text: "Snip shows Prompt copied. Paste it into your agent chat. Your agent reads the exact items over MCP." },
        {
          t: "callout",
          kind: "note",
          text: [
            "In the page viewer, Add to prompt keeps the viewport and theme that you see. If you capture the site again later, your agent finds the same items with ",
            { code: "resolve_selection" },
            ".",
          ],
        },
      ],
    },
    {
      id: "organize",
      title: "Organize and keep notes",
      lede: "Boards, notes and exports keep your references in order.",
      blocks: [
        {
          t: "cards",
          cols: 3,
          items: [
            {
              label: "Boards",
              title: "Group saves on a board",
              text: "Open Boards in the dock. Put saves and images on a free-form board. Then add sticky notes and groups.",
              paper: "sky",
            },
            {
              label: "Notes",
              title: "Say why you saved it",
              text: "Type in Website note. Search reads your notes, your agent reads them, and Copy prompt includes them.",
              paper: "butter",
            },
            {
              label: "Export",
              title: "Take a site with you",
              text: "Click the site chip in search, then More › Export as .zip. You get screenshots, HTML, styles, recordings and tokens.",
              paper: "leaf",
            },
          ],
        },
      ],
    },
    {
      id: "limits",
      title: "Capture limits",
      lede: "These limits are known in v0.2.0. Read them before you report a capture as broken.",
      blocks: [
        {
          t: "table",
          head: [],
          cols: "190px minmax(0,1fr)",
          strong: [0],
          rows: [
            ["Screenshot height", "A full-page screenshot stops at 16,000 px. This is a Chromium limit."],
            ["Crawl scope", "A crawl stays on the same hostname, with or without www. It ignores query strings."],
            ["Bot walls", "Snip saves what the browser sees. It closes cookie banners that have an obvious Accept button."],
            ["Hover recordings", "Up to 6 elements on each page. Snip records shared navigation and footer effects once for each site."],
            ["Canvas size", "The canvas loads up to 400 items for each feed. Use search to find older saves."],
            ["Live clips and themes", "Not every page has live clips or a dark version. Capture older sites again to get newer data."],
          ],
        },
      ],
    },
  ],
}
