/** Text-only chapter metadata shared by the SSR WatchPoster and the lazy WatchSnipWork demo. */
export type WatchChapterId = "capture" | "lens" | "board" | "styles" | "agent"

export interface WatchChapterMeta {
  readonly id: WatchChapterId
  readonly num: string
  readonly short: string
  readonly title: string
  readonly desc: string
}

export const WATCH_CHAPTERS: readonly WatchChapterMeta[] = [
  {
    id: "capture",
    num: "01",
    short: "Paste once",
    title: "Paste once. Watch pages land.",
    desc: "Paste a link in search. Enter saves that page; Save linked pages reads the sitemap, then follows the site\u2019s own links, pricing first.",
  },
  {
    id: "lens",
    num: "02",
    short: "The lens",
    title: "Skim it all with the lens.",
    desc: "Zoom out and glide over your saves. The one under your pointer grows and its neighbours make room. Click a site to frame it.",
  },
  {
    id: "board",
    num: "03",
    short: "Boards",
    title: "Make a board of the good bits.",
    desc: "Put one project\u2019s saves on a board and press G to group them.",
  },
  {
    id: "styles",
    num: "04",
    short: "Styles",
    title: "Read the styles it really uses.",
    desc: "Colors, fonts, sizes, spacing, radii, shadows and transitions, ranked by how often the page uses them. Click one to copy it.",
  },
  {
    id: "agent",
    num: "05",
    short: "Agent",
    title: "Your agent asks. Snip answers.",
    desc: "Connect Claude Code, Codex, OpenCode or Cursor over MCP. Your agent finds the save and reads its section and styles.",
  },
] as const
