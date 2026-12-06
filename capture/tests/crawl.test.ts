import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { duplicateOf, isFlat, leftSite, promoteLinks, rankLinks, skipReason } from "../src/capture"

const root = new URL("https://vercel.com")

test("a page that redirected to another site has left the site", () => {
  const linear = new URL("https://linear.app")
  assert.equal(leftSite("https://linearcustomers.slack.com/join/shared_invite/abc", linear), "linearcustomers.slack.com")
  assert.equal(leftSite("https://app.linear.app/login", linear), "app.linear.app")
  assert.equal(leftSite("https://linear.app/join-slack", linear), null)
  assert.equal(leftSite("https://www.linear.app/join-slack", linear), null)
  assert.equal(leftSite("about:blank", linear), null)
  assert.equal(leftSite("not a url", linear), null)
})

test("a crawled link is skipped when it errored or left the site, not otherwise", () => {
  const linear = new URL("https://linear.app")
  assert.equal(skipReason("https://linear.app/javascript:openCookies()/", 404, linear), "returned 404")
  assert.equal(skipReason("https://linear.app/boom", 500, linear), "returned 500")
  assert.equal(skipReason("https://linearcustomers.slack.com/join/x", 200, linear), "left the site (linearcustomers.slack.com)")
  assert.equal(skipReason("https://linear.app/pricing", 200, linear), null)
  assert.equal(skipReason("https://linear.app/pricing", 304, linear), null)
  assert.equal(skipReason("https://linear.app/pricing", null, linear), null)
})
// Pages captured in the run. "/failed" was visited but not captured, so it is not here.
const titles = new Map<string, string | null>([
  ["https://vercel.com/", "Vercel: Build and deploy"],
  ["https://vercel.com/pricing", "Pricing - Vercel"],
  ["https://vercel.com/untitled", null],
])

test("a page whose canonical page was captured with the same title is a duplicate", () => {
  const home = "Vercel: Build and deploy"
  assert.equal(duplicateOf("https://vercel.com/home", "https://vercel.com/home", "https://vercel.com", home, root, titles), "https://vercel.com/")
  // An address an earlier page already landed on (both /app and /account redirected to /login) is that page.
  const landed = new Map([["https://vercel.com/app", "Sign in"], ["https://vercel.com/login", "Sign in"]])
  assert.equal(duplicateOf("https://vercel.com/login", "https://vercel.com/login", null, "Sign in", root, landed), "https://vercel.com/login")
  assert.equal(duplicateOf("https://vercel.com/account", "https://vercel.com/login?next=x", null, "Sign in", root, landed), "https://vercel.com/login")
  assert.equal(duplicateOf("https://vercel.com/home", "https://www.vercel.com/home", "https://vercel.com/?ref=x#top", home, root, titles), "https://vercel.com/")
})

test("a canonical shared by pages with different titles does not make them duplicates", () => {
  assert.equal(duplicateOf("https://vercel.com/about", "https://vercel.com/about", "https://vercel.com/", "About - Vercel", root, titles), null)
  assert.equal(duplicateOf("https://vercel.com/about", "https://vercel.com/about", "https://vercel.com/", null, root, titles), null)
  assert.equal(duplicateOf("https://vercel.com/about", "https://vercel.com/about", "https://vercel.com/untitled", null, root, titles), null)
  // After a resume the titles are gone, so a canonical alone never skips a page.
  assert.equal(duplicateOf("https://vercel.com/home", "https://vercel.com/home", "https://vercel.com/", "Vercel: Build and deploy", root, new Map()), null)
})

test("a page that redirected to a captured URL is a duplicate, whatever its title", () => {
  assert.equal(duplicateOf("https://vercel.com/old", "https://vercel.com/pricing/", null, "Old", root, titles), "https://vercel.com/pricing")
  assert.equal(duplicateOf("https://vercel.com/old", "https://vercel.com/untitled", null, null, root, titles), "https://vercel.com/untitled")
})

test("a page that redirected to a visited URL that was not captured is kept", () => {
  assert.equal(duplicateOf("https://vercel.com/old", "https://vercel.com/failed", null, "Old", root, titles), null)
  // After a resume nothing is captured in this run, so the redirect skip does not fire.
  assert.equal(duplicateOf("https://vercel.com/old", "https://vercel.com/pricing/", null, "Old", root, new Map()), null)
})

test("a page is kept when its canonical is itself, uncaptured, off-site or missing", () => {
  const keep = (final: string, canonical: string | null) => duplicateOf("https://vercel.com/about", final, canonical, "Pricing - Vercel", root, titles)
  assert.equal(keep("https://vercel.com/about", "https://vercel.com/about/"), null)
  assert.equal(keep("https://vercel.com/about", "https://vercel.com/company"), null)
  assert.equal(keep("https://vercel.com/about", "https://example.com/"), null)
  assert.equal(keep("https://login.example.com/", null), null)
  assert.equal(keep("https://vercel.com/about", null), null)
  assert.equal(keep("https://vercel.com/about", "not a url"), null)
})

test("links are ranked: pricing and enterprise early, login and legal last but kept", () => {
  const paths = [
    "/home", "/passport", "/connect", "/eve", "/security", "/cdn", "/products/ai", "/products/previews", "/products/rendering",
    "/for/startups", "/for/agencies", "/partners/aws", "/contact/sales", "/customers/openai", "/login", "/signup", "/docs", "/blog", "/legal/terms",
    "/privacy-policy", "/careers", "/templates", "/customers", "/changelog", "/help", "/pricing", "/enterprise", "/new", "/news",
  ]
  const ranked = rankLinks(paths.map((href) => ({ href: `https://vercel.com${href}`, nav: true }))).map((l) => new URL(l.href).pathname)
  assert.deepEqual([...ranked].sort(), [...paths].sort())
  assert.ok(ranked.indexOf("/pricing") < 10 && ranked.indexOf("/enterprise") < 10)
  assert.deepEqual(ranked.slice(-6), ["/login", "/signup", "/privacy-policy", "/careers", "/new", "/legal/terms"])
  assert.ok(ranked.indexOf("/news") < ranked.indexOf("/login"), "/news is not /new")
  assert.ok(ranked.indexOf("/customers") < ranked.indexOf("/docs") && ranked.indexOf("/docs") < ranked.indexOf("/customers/openai"), "only the top-level /customers is boosted")
  assert.ok(ranked.indexOf("/docs") < ranked.indexOf("/products/ai"), "only the top-level /products is boosted")
})

test("link ranking keeps nav links ahead of body links and DOM order for ties", () => {
  const link = (href: string, nav: boolean) => ({ href: `https://example.com${href}`, nav })
  const ranked = rankLinks([link("/zeta", false), link("/beta", true), link("/alpha", true), link("/deep/page", true), link("/top", false)])
  assert.deepEqual(ranked.map((l) => new URL(l.href).pathname), ["/beta", "/alpha", "/deep/page", "/zeta", "/top"])
})

test("the first page's links go ahead of a sitemap queue and low-value pages stay last", () => {
  const at = (path: string) => `https://linear.app${path}`
  const asLinks = (list: string[], nav: boolean) => list.map((path) => ({ href: at(path), nav }))
  const paths = (urls: string[]) => urls.map((u) => new URL(u).pathname)
  // The sitemap seed as capturePages ranks it ("/" is the page being captured), then the first page's ranked links.
  const queue = rankLinks(asLinks(["/about", "/agents", "/ai", "/careers", "/changelog", "/enterprise", "/pricing", "/login"], false)).map((l) => l.href)
  assert.deepEqual(paths(queue), ["/about", "/enterprise", "/pricing", "/agents", "/ai", "/changelog", "/careers", "/login"])
  const links = rankLinks(asLinks(["/", "/pricing", "/enterprise", "/homepage", "/login", "/features", "/signup"], true)).map((l) => l.href)

  const merged = promoteLinks(queue, links, [at("/")])
  // Queued links move up, visited "/" is not re-added, /login stays behind the other queued pages, unqueued /signup goes last.
  assert.deepEqual(paths(merged), ["/pricing", "/enterprise", "/features", "/homepage", "/about", "/agents", "/ai", "/changelog", "/careers", "/login", "/signup"])
})

test("a shot of one color, grain included, is flat; a line of text or a picture on it is not", async () => {
  const raw = (width: number, height: number, level: (i: number) => number) => sharp(Buffer.from(Array.from({ length: width * height * 3 }, (_, i) => level(i))), { raw: { width, height, channels: 3 } }).jpeg({ quality: 80 }).toBuffer()
  const grain = await raw(300, 200, (i) => 244 + ((i * 7) % 13) - 6) // as on heronaiapp.com: off-white with noise
  assert.equal(await isFlat(grain), true)
  assert.equal(await isFlat(await sharp(grain).composite([{ input: Buffer.from(`<svg width="300" height="200"><rect x="20" y="90" width="60" height="10" fill="#222"/></svg>`) }]).jpeg().toBuffer()), false, "a line of text")
  assert.equal(await isFlat(await raw(300, 200, (i) => (i % 900 < 450 ? 20 : 240))), false, "a picture")
})
