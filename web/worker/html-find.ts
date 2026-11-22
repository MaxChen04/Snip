// Finding a phrase of visible text in a stored HTML snapshot and the element around it, for get_page html_find.
// The search runs over the page's text as a browser would render it (tags, attributes, comments, scripts and styles
// removed, entities decoded, block boundaries and whitespace as one space), and every offset maps back into the
// original string: nothing here rewrites the HTML, because even case folding can change a string's length.

const BLOCK_TAGS = ["section", "article", "header", "footer", "main", "aside", "nav", "figure", "form", "li", "div"]

/** Tags that run inside a line of text: crossing them joins words, crossing any other tag separates them. */
const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "font", "i", "img", "kbd", "label", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "wbr"])
/** Elements whose content is not rendered text. */
const RAW = new Set(["script", "style", "noscript", "template", "title", "desc"])
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" }

const TAG = /<(\/?)([a-zA-Z][\w:-]*)(?:[^>"']|"[^"]*"|'[^']*')*>/y
const ENTITY = /&(#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});/y

/** Curly quotes compare as straight ones, so a typed phrase finds typeset text. */
const QUOTES: Record<string, string> = { "’": "'", "‘": "'", "”": '"', "“": '"' }

/** One code point folded the same way for the page and the phrase: lowercased on its own, so context can't change it, and a final sigma as a plain one. */
const fold = (c: string) => QUOTES[c] ?? (c === "ς" ? "σ" : c.toLowerCase())

/** The page's visible text, folded, with the start and end offset in the HTML of every UTF-16 unit it holds. */
function visibleText(html: string) {
  const units: string[] = []
  const from: number[] = []
  const to: number[] = []
  const push = (c: string, start: number, end: number) => {
    if (/\s/.test(c)) {
      if (!units.length || units[units.length - 1] === " ") return
      c = " "
    }
    const folded = fold(c)
    for (let k = 0; k < folded.length; k++) {
      from.push(start)
      to.push(end)
      units.push(folded[k]!)
    }
  }
  let i = 0
  while (i < html.length) {
    const ch = html[i]!
    if (ch === "<") {
      if (html.startsWith("<!--", i)) {
        const close = html.indexOf("-->", i + 4)
        i = close < 0 ? html.length : close + 3
        continue
      }
      TAG.lastIndex = i
      const tag = TAG.exec(html)
      if (tag) {
        const name = tag[2]!.toLowerCase()
        i = TAG.lastIndex
        if (!tag[1] && RAW.has(name)) {
          const close = new RegExp("</" + name + "\\s*>", "gi")
          close.lastIndex = i
          i = close.exec(html)?.index ?? html.length
        } else if (!INLINE.has(name)) push(" ", tag.index, tag.index)
        continue
      }
    } else if (ch === "&") {
      ENTITY.lastIndex = i
      const e = ENTITY.exec(html)
      const name = e?.[1]
      const decoded = !name ? null : name[0] === "#" ? String.fromCodePoint(Number.parseInt(name[1] === "x" || name[1] === "X" ? name.slice(2) : name.slice(1), name[1] === "x" || name[1] === "X" ? 16 : 10) || 32) : (NAMED[name.toLowerCase()] ?? null)
      if (decoded !== null) {
        push(decoded, i, ENTITY.lastIndex)
        i = ENTITY.lastIndex
        continue
      }
    }
    const code = html.codePointAt(i)!
    const c = String.fromCodePoint(code)
    push(c, i, i + c.length)
    i += c.length
  }
  return { text: units.join(""), from, to, length: units.length }
}

/**
 * Where a phrase of visible text (a section label, a sentence) occurs in the HTML, starting at or after offset from:
 * matched case-insensitively against the rendered text, so it is found across inline tags and entities and never
 * inside an attribute, a script or across a block boundary. Offsets are into the HTML. null when it does not occur.
 */
export function findInHtml(html: string, phrase: string, from = 0): { at: number; end: number } | null {
  const needle = [...phrase.trim().replace(/\s+/g, " ")].map(fold).join("")
  if (!needle) return null
  const v = visibleText(html)
  let start = 0
  while (start < v.length && v.from[start]! < from) start++
  const idx = v.text.indexOf(needle, start)
  if (idx < 0) return null
  return { at: v.from[idx]!, end: v.to[idx + needle.length - 1]! }
}

/**
 * The smallest block element that holds html[at, end) and fits in maxChars, with its start and end offsets and tag.
 * A landmark (section, article, header...) wins over a div when both qualify. Looks at the 8 nearest openings of each
 * tag before the match and at most 200,000 characters past it. When no element fits, returns maxChars of the document
 * from the nearest tag before the match (tag null), which holds the whole match unless the match itself is longer.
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
