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
