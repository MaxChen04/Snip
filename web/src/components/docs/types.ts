import type { ReactNode } from "react"

/**
 * Docs content model. Each page is plain data rendered by docs-blocks.tsx, so copy edits never touch layout code.
 *
 * Rich text: a string, or an array of runs. `{ b }` is a UI label or emphasis (semibold), `{ code }` is inline code,
 * `{ a, href }` is a link, `{ key: "plus" }` draws the dock's + key.
 */
export type Run = string | { b: string } | { code: string } | { a: string; href: string } | { key: "plus" }
export type Rich = string | Run[]

/** One terminal line. `$` lines are commands; the rest are output. */
export type TermLine =
  | { cmd: string }
  | { out: string }
  | { ok: string } // ✓ line, green mark
  | { fail: string } // ✗ line
  | { warn: string } // ! line
  | { success: string } // final green line
  | { summary: string } // bright closing line
  | { gap: true }

/** Pastel paper behind step badges, art pockets and callouts (site.css tokens). */
export type Paper = "sky" | "butter" | "leaf" | "sheet" | "bluewash" | "card" | "paper"

export type Block =
  | { t: "p"; text: Rich; size?: "lede" | "body" | "small" }
  | { t: "actions"; items: Rich[]; start?: string } // lettered A, B, C… rows; `start` continues the letters
  | { t: "terminal"; title?: string; lines: TermLine[]; caption?: Rich }
  | { t: "command"; text: string } // one-line command chip with Copy
  | { t: "result"; text: Rich }
  | { t: "conditions"; rows: [Rich, Rich][] } // "If …" / "then …" rows
  | { t: "callout"; kind: "note" | "caution" | "tip"; text: Rich; label?: string; art?: string }
  | {
      t: "table"
      /** Column labels; an empty array draws no header row. */
      head: string[]
      rows: Rich[][]
      /** CSS grid template for desktop columns, for example "104px minmax(0,1fr) 232px". */
      cols: string
      /** Column indexes shown as code chips. */
      code?: number[]
      /** Column indexes shown semibold. */
      strong?: number[]
      /** Column indexes shown as green leaf chips (durations, states). */
      chips?: number[]
      sticker?: string
    }
  | { t: "cards"; cols: 2 | 3; items: { label?: string; title?: string; text?: Rich; command?: string; art?: string; paper?: Paper }[] }
  | { t: "tabs"; tabs: { label: string; blocks: Block[] }[] }
  | { t: "list"; items: Rich[]; cols?: 1 | 2 } // pixel-bullet list, optionally two columns
  | { t: "h3"; text: string } // sub-heading inside a section
  | { t: "node"; node: ReactNode } // a one-off figure drawn in JSX

export type Section = {
  id: string
  title: string
  /** Numbered install-style step: draws the badge and indents the body. */
  step?: number
  paper?: Paper
  lede?: Rich
  blocks: Block[]
}

export type NextCard = { slug: DocSlug; title: string; text: string; art: string; paper: Paper }

export type DocSlug = "install" | "use" | "connect" | "cloud" | "privacy" | "develop"

export type DocPage = {
  slug: DocSlug
  title: string
  /** Shown under the title and as the meta description. */
  lede: string
  /** Hero illustration to the right of the title (public path). */
  art?: string
  facts?: { label: string; color: "blue" | "green" | "yellow" | "red" | "lilac" }[]
  intro?: Rich
  /** A figure drawn right after the intro, outside any section (no table-of-contents entry). */
  introNode?: ReactNode
  sections: Section[]
  /** "Next" cards at the bottom of the article. */
  next?: NextCard[]
}
