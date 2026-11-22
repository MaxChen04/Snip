// Finding a phrase in a stored HTML snapshot and the element around it, for get_page html_find.
// Offsets are always into the original string: nothing here lowercases or rewrites the HTML, because case folding can
// change a string's length (İ becomes two code units) and would shift every offset after it.

const BLOCK_TAGS = ["section", "article", "header", "footer", "main", "aside", "nav", "figure", "form", "li", "div"]

/** How a character of the phrase may be written in serialized HTML. */
const ENTITIES: Record<string, string> = {
  "&": "(?:&|&amp;|&#0*38;|&#x0*26;)",
  "<": "(?:&lt;|&#0*60;|&#x0*3c;)",
  ">": "(?:>|&gt;|&#0*62;|&#x0*3e;)",
  '"': '(?:"|&quot;|&#0*34;|&#x0*22;)',
  "'": "(?:'|&apos;|&#0*39;|&#x0*27;|’)",
}
/** Between words: whitespace, non-breaking spaces and inline tags, as rendered text would collapse them. */
const GAP = "(?:\\s|&nbsp;|&#0*160;|<[^>]*>)+"
/** Inside a word: tags only, e.g. a letter wrapped in a span. */
const TAGS = "(?:<[^>]*>)*"

/**
 * Where a phrase of rendered text (a section label, a sentence) occurs in the HTML, at or after from: matched
 * case-insensitively, across inline tags and character entities. null when it does not occur.
 */
export function findInHtml(html: string, phrase: string, from = 0): { at: number; end: number } | null {
  const words = phrase.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return null
  const word = (w: string) => [...w].map((c) => ENTITIES[c] ?? c.replace(/[.*+?^$()|[\]{}\\/]/g, "\\$&")).join(TAGS)
  const re = new RegExp(words.map(word).join(GAP), "giu")
  re.lastIndex = from
  const m = re.exec(html)
  return m ? { at: m.index, end: m.index + m[0].length } : null
}

/**
 * The smallest block element that holds html[at, end) and fits in maxChars, with its start and end offsets and tag.
 * A landmark (section, article, header...) wins over a div when both qualify. Looks at the 8 nearest openings of each
 * tag before the match and at most 200,000 characters past it. When no element fits, returns maxChars of the document
 * from the nearest tag before the match (tag null), so the match is always in what is returned.
 */
export function enclosingElement(html: string, at: number, end: number, maxChars: number): { start: number; end: number; tag: string | null } {
  const limit = end + 200_000
  const closeOf = (tag: string, from: number) => {
    const re = new RegExp("<(/?)" + tag + "(?=[\\s>/])[^>]*>", "gi")
    re.lastIndex = from
    let depth = 0
    for (let m = re.exec(html); m && m.index < limit; m = re.exec(html)) {
      depth += m[1] ? -1 : 1
      if (depth === 0) return m.index + m[0].length
    }
    return -1
  }
  let best: { start: number; end: number; tag: string } | null = null
  for (const tag of BLOCK_TAGS) {
    const opening = new RegExp("<" + tag + "(?=[\\s>/])", "gi")
    const starts: number[] = []
    for (let m = opening.exec(html); m && m.index < at; m = opening.exec(html)) starts.push(m.index)
    for (const start of starts.slice(-8).reverse()) {
      const close = closeOf(tag, start)
      if (close < end) continue
      if (close - start > maxChars) break
      const landmark = tag !== "div"
      if (!best || (landmark && best.tag === "div") || (start > best.start && landmark === (best.tag !== "div"))) best = { start, end: close, tag }
      break
    }
  }
  if (best) return best
  const tagStart = html.lastIndexOf("<", at)
  const start = tagStart >= 0 && end - tagStart <= maxChars ? tagStart : at
  return { start, end: Math.min(html.length, start + maxChars), tag: null }
}
