// What a search query means: words stay a search, a web address can also add a site, and saved sites rank closest first.
import assert from "node:assert/strict"
import { test } from "node:test"
import { lookupTerm, rankSites, readQuery } from "../src/lib/search-intent.ts"

test("addresses are links, words and file names stay words", () => {
  for (const text of ["stripe.com", "https://stripe.com/pricing", "www.linear.app", "localhost:3000", "192.168.1.4"]) assert.equal(readQuery(text).kind, "link", text)
  for (const text of ["hockey", "hockey/", "pricing page", "node.js", "e.g.", "file:///etc/passwd", "exa mple.com"]) assert.equal(readQuery(text).kind, "words", text)
  assert.equal(readQuery("  ").kind, "empty")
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

const site = (domain: string, status = "ready", title: string | null = null) => ({ domain, status, title })

test("the same site ranks first, then its subdomains and namesakes; unrelated sites are left out", () => {
  const sites = [site("stripe.dev"), site("vercel.com"), site("dashboard.stripe.com"), site("stripe.com")]
  assert.deepEqual(rankSites(readQuery("stripe.com/pricing"), sites).map((s) => s.domain), ["stripe.com", "dashboard.stripe.com", "stripe.dev"])
  assert.deepEqual(rankSites(readQuery("figma.com"), sites), [])
})

test("words match a site by name, domain or title", () => {
  const sites = [site("vercel.com", "ready", "Stripe-like checkout demo"), site("stripe.com"), site("linear.app")]
  assert.deepEqual(rankSites(readQuery("stripe"), sites).map((s) => s.domain), ["stripe.com", "vercel.com"])
  assert.deepEqual(rankSites(readQuery("lin"), sites).map((s) => s.domain), ["linear.app"])
})

test("one row per site, and a capture still running wins over an older copy", () => {
  const ranked = rankSites(readQuery("stripe.com"), [site("stripe.com"), site("www.stripe.com", "capturing")])
  assert.equal(ranked.length, 1)
  assert.equal(ranked[0]!.status, "capturing")
})

test("the lookup asks for the site's name", () => {
  assert.equal(lookupTerm(readQuery("dashboard.stripe.com")), "stripe")
  assert.equal(lookupTerm(readQuery("bbc.co.uk/news")), "bbc")
  assert.equal(lookupTerm(readQuery("pricing page")), "pricing page")
  assert.equal(lookupTerm(readQuery("")), null)
})
