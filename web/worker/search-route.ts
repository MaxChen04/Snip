import { DESIGN_SLANG } from "./design-slang"
import { DESIGN_WORD_SET } from "./design-words"

// The query router: how much a query is about the look of a page. SNIP-29 measured that fusing an image retriever at
// equal weight with retrievers that have nothing to say about looks dilutes it, so a query's design words shift weight
// from the reading retrievers (site, tags, full text) to the seeing ones, in proportion to their share of the query.

export interface Route {
  /** Share of the query's terms that describe looks, 0 to 1. */
  visual: number
  /** Indexes of those terms. */
  design: Set<number>
}

/** `named` holds terms that already name a site or page type: "Bold" the website is not a style. */
export function routeQuery(words: string[], terms: string[], named: Set<number> = new Set()): Route {
  const design = new Set<number>()
  words.forEach((w, i) => {
    if (!named.has(i) && (DESIGN_WORD_SET.has(w) || DESIGN_WORD_SET.has(terms[i]!))) design.add(i)
  })
  return { visual: words.length ? design.size / words.length : 0, design }
}

/**
 * Retriever weights for a route: a fully visual query halves the reading retrievers and doubles the seeing ones.
 * Without a seeing retriever (no image index) the reading ones keep their weight: they are all there is, and a
 * section labelled "bento grid" is still the best answer to "bento grid".
 */
export function routeWeights({ visual }: Route, seeing: boolean) {
  const v = seeing ? visual : 0
  const read = 1 - 0.5 * v
  return { site: 1.5 * read, tags: 0.8 * read, text: read, summary: 1, look: 2 * v }
}

/** What a design word looks like, for the image search and the reason: slang becomes its description. */
export const looksOf = (word: string) => DESIGN_SLANG[word] ?? [word]

/**
 * The query as the image model should read it: every slang word replaced by what it looks like, and the words that
 * name a site or page type left out, since they are filters the image can't show.
 */
export function lookText(words: string[], named: Set<number> = new Set()) {
  return words.flatMap((w, i) => (named.has(i) ? [] : [looksOf(w).join(", ")])).join(" ")
}
