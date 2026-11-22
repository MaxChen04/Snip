import { test } from "node:test"
import assert from "node:assert/strict"
import { enclosingElement, findInHtml } from "../worker/html-find"

// get_page html_find: section labels are rendered text, snapshots are serialized HTML, and every offset must point
// into the stored string itself.

const MAX = 40_000
const pick = (html: string, phrase: string, from = 0) => {
  const hit = findInHtml(html, phrase, from)!
  assert.ok(hit, phrase + " is found")
  const el = enclosingElement(html, hit.at, hit.end, MAX)
  return { hit, el, content: html.slice(el.start, el.end) }
}

test("characters whose lower case is longer do not shift the offsets", () => {
  const html = "<header>İstanbul İzmir</header><section><h2>Loved by teams</h2></section>"
  const { hit, content } = pick(html, "Loved by teams")
  assert.equal(html.slice(hit.at, hit.end), "Loved by teams")
  assert.equal(content, "<section><h2>Loved by teams</h2></section>")
})

test("a label matches its heading across inline tags, entities and case", () => {
  const html = '<div><section id="s"><h2>Screenshots <em>&amp;</em>\n  animations</h2><p>x</p></section></div>'
  const { hit, el } = pick(html, "screenshots & ANIMATIONS")
  assert.equal(html.slice(hit.at, hit.end), "Screenshots <em>&amp;</em>\n  animations")
  assert.equal(el.tag, "section")
  assert.equal(findInHtml("<p>Don&#39;t miss</p>", "Don't miss")?.at, 3)
  assert.equal(findInHtml("<p>Loved by</p><p>teams</p>", "Loved by teams")?.at, 3, "block boundaries count as a gap too")
  assert.equal(findInHtml("<p>a.b</p>", "a*b"), null, "the phrase is literal text, not a pattern")
})

test("a match deep inside an oversized landmark returns the block that holds it, never a chunk without it", () => {
  const filler = "<div>" + "x".repeat(30_000) + "</div>"
  const html = "<main>" + filler + filler + '<div class="quotes"><h2>Loved by teams</h2></div>' + filler + "</main>"
  const { el, content } = pick(html, "Loved by teams")
  assert.equal(el.tag, "div")
  assert.equal(content, '<div class="quotes"><h2>Loved by teams</h2></div>')
})

test("when no element fits, the window still contains the match", () => {
  const html = "<main><p>" + "y".repeat(90_000) + " Loved by teams " + "y".repeat(90_000) + "</p></main>"
  const { hit, el, content } = pick(html, "Loved by teams")
  assert.equal(el.tag, null)
  assert.ok(el.start <= hit.at && hit.end <= el.end, "match inside the window")
  assert.ok(content.length <= MAX)
  assert.equal(findInHtml(html, "Loved by teams", hit.end), null, "searching on from nextSearchFrom does not find the same match")
})

test("a phrase in an attribute, a script or split across blocks is not the visible heading", () => {
  const html = '<section id="a"><img alt="Design &amp; engineering" aria-label="Design &amp; engineering"><h2>For teams</h2></section>' +
    '<script>const t = "Design & engineering"</script><style>/* Design & engineering */</style>' +
    "<section><p>Design</p><p>er</p></section>" +
    '<section id="b"><h2>Design <em>&amp;</em> engineering</h2></section><section id="c"><h2>Designer</h2></section>'
  assert.equal(pick(html, "Design & engineering").content, '<section id="b"><h2>Design <em>&amp;</em> engineering</h2></section>')
  assert.equal(pick(html, "Designer").content, '<section id="c"><h2>Designer</h2></section>')
})

test("a match longer than one chunk is reported, not passed off as complete", () => {
  const html = '<section><h2>Design <img src="data:image/png;base64,' + "A".repeat(41_000) + '"> teams</h2></section>'
  const { hit, el } = pick(html, "Design teams")
  assert.ok(hit.end - hit.at > MAX)
  assert.equal(el.tag, null)
  assert.ok(hit.end > el.end, "the caller can see the match runs past what is returned")
})

test("offsets stay right after emoji and inside them, and the next search moves on", () => {
  const html = "<section><h2>🚀 Launch</h2></section><section><h2>X 🎉 marks</h2></section>"
  const x = findInHtml(html, "X 🎉 marks")!
  assert.equal(html.slice(x.at, x.end), "X 🎉 marks")
  const launch = findInHtml(html, "launch")!
  assert.equal(html.slice(launch.at, launch.end), "Launch")
  assert.equal(findInHtml(html, "x", x.end), null, "searching from nextSearchFrom does not find the same X")
})

test("typed phrases find typeset text: curly quotes, a final sigma, SVG labels and textarea values", () => {
  assert.ok(findInHtml("<section><h2>Don’t miss</h2></section>", "Don't miss"))
  assert.ok(findInHtml("<section><h2>“Fast”</h2></section>", '"fast"'))
  for (const q of ["ΟΡΟΣ", "ορος", "οροσ"]) assert.ok(findInHtml("<section><h2>ΟΡΟΣ</h2></section>", q), q)
  assert.ok(findInHtml("<section><h2>όρος</h2></section>", "ΌΡΟΣ"))
  const svg = '<section><svg><title>chart</title><desc>notes</desc><text x="10" y="20">Quarterly revenue</text></svg></section>'
  assert.equal(pick(svg, "Quarterly revenue").el.tag, "section")
  assert.equal(findInHtml(svg, "chart"), null, "an SVG title is not rendered")
  assert.ok(findInHtml("<form><textarea>Tell us more</textarea></form>", "tell us more"))
})
