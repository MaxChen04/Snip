// What a search query means: words stay a search, and a web address can also add a site.
import assert from "node:assert/strict"
import { test } from "node:test"
import { readQuery } from "../src/lib/search-intent.ts"

test("addresses are links, words and file names stay words", () => {
  for (const text of ["stripe.com", "https://stripe.com/pricing", "www.linear.app", "localhost:3000", "192.168.1.4"]) assert.equal(readQuery(text).kind, "link", text)
  for (const text of ["hockey", "hockey/", "pricing page", "node.js", "e.g.", "exa mple.com", "note:pricing"]) assert.equal(readQuery(text).kind, "words", text)
  assert.equal(readQuery("  ").kind, "empty")
  for (const text of ["file:///etc/passwd", "ftp://example.com/file", "javascript:alert(1)", "https://user:pw@example.com", `https://example.com/${"a".repeat(3000)}`]) {
    const q = readQuery(text)
    assert.equal(q.kind, "refused", text)
    assert.ok(q.kind === "refused" && q.error.length > 0, text)
  }
  const several = readQuery("one.example.com two.example.com, one.example.com")
  assert.equal(several.kind, "links")
  assert.equal(several.kind === "links" && several.urls.length, 2)
})

test("a link names its host without www, and its path only when there is one", () => {
  const bare = readQuery("https://www.stripe.com/")
  assert.ok(bare.kind === "link")
  assert.equal(bare.host, "stripe.com")
  assert.equal(bare.path, null)
  const deep = readQuery("stripe.com/pricing?plan=pro")
  assert.ok(deep.kind === "link")
  assert.equal(deep.path, "/pricing?plan=pro")
})

test("an address broken by a space says what is wrong instead of searching its words", () => {
  for (const text of ["https://bad address/", "http://exa mple.com", "https://stripe.com/pri cing"]) {
    const q = readQuery(text)
    assert.equal(q.kind, "refused", text)
    assert.ok(q.kind === "refused" && /space/.test(q.error), text)
  }
  assert.equal(readQuery("exa mple.com").kind, "words", "without a scheme it may still be words")
})
