// Deterministic page metadata for search: a page's type (pricing, careers, blog...) from its URL, title and headings,
// the names a website goes by, and what a saved HTML snapshot says about both. No model, no network.

export const PAGE_TAGS = [
  "homepage", "pricing", "careers", "job-posting", "blog", "article", "docs", "research", "changelog",
  "legal", "login", "support", "about", "customers", "product", "app",
] as const
export type PageTag = (typeof PAGE_TAGS)[number]

/** Query words that name a page type. Typos are matched against these too (see search.ts). */
export const TAG_WORDS: Record<string, PageTag> = Object.fromEntries(
  (
    [
      ["homepage", ["homepage", "home", "landing"]],
      ["pricing", ["pricing", "price", "prices", "plans", "plan", "cost", "costs", "subscription", "billing"]],
      ["careers", ["careers", "career", "jobs", "job", "hiring", "roles", "openings", "positions", "vacancies"]],
      ["job-posting", ["posting", "listing"]],
      ["blog", ["blog", "blogs", "articles", "posts", "news", "newsroom", "stories"]],
      ["article", ["article", "post"]],
      ["docs", ["docs", "doc", "documentation", "api", "reference", "guide", "guides", "tutorial", "tutorials", "developers"]],
      ["research", ["research", "papers", "paper", "publications"]],
      ["changelog", ["changelog", "releases", "updates"]],
      ["legal", ["legal", "privacy", "terms", "tos", "cookies", "gdpr", "conditions", "policy", "policies"]],
      ["login", ["login", "signin", "signup", "register"]],
      ["support", ["help", "support", "contact", "faq"]],
      ["about", ["about", "company", "team", "mission"]],
      ["customers", ["customers", "customer", "testimonials"]],
      ["product", ["product", "products", "features"]],
      ["app", ["app", "dashboard"]],
    ] as [PageTag, string[]][]
  ).flatMap(([tag, words]) => words.map((w) => [w, tag])),
)

type Rule = { tag: PageTag; path?: RegExp; host?: RegExp; domain?: RegExp; title?: RegExp; site?: RegExp }
// Path rules see the path without a leading locale (en-us/, us/en/). Title rules apply off the homepage only. Domain
// rules see the whole host. Site rules see the site's declared name, and on the homepage a title or first heading that
// names the site (see namesSite).
const RULES: Rule[] = [
  { tag: "job-posting", path: /^(careers?|jobs?|positions|openings)\/[^/]+/ },
  { tag: "careers", path: /^(careers?|jobs?|join(-us)?|work-with-us|hiring|open-roles|careers-home)(\/|$)/, host: /^(careers|jobs)$|^lifeat/, title: /\bcareers?\b|\bjobs\b|\bwe'?re hiring\b/i },
  { tag: "pricing", path: /(^|\/)(pricing|plans|prices)(\/|$)/, title: /\bpricing\b|\bplans\b/i },
  {
    tag: "docs",
    path: /^(docs?|documentation|api(-reference)?|reference|guides?|developers?)(\/|$)|^learn$|^[^/]+\/(docs|documentation)(\/|$)/,
    host: /^(docs?|developers?|learn)$/,
    domain: /(^|\.)(docs|documentation)\.|(^|\.)readthedocs\.io$/,
    title: /\bdocs\b|\bdocumentation\b|\bapi reference\b/i,
    site: /\b(docs|documentation)\s*(\([^()]*\)\s*)?($|[|\u2014\u2013:\u00b7\u2022]|-\s)/i,
  },
  { tag: "research", path: /^(research|papers?|publications?)(\/|$)/, title: /\bresearch\b/i },
  { tag: "changelog", path: /^(changelog|releases|release-notes|whats-new)(\/|$)/, title: /\bchangelog\b|\brelease notes\b/i },
  { tag: "blog", path: /^(blogs?|articles?|posts?|stories|news|newsroom|insights|hub)(\/|$)/, host: /^(blog|newsroom|news)$/, title: /\bblog\b|\bnewsroom\b/i },
  { tag: "legal", path: /(^|\/)(legal|privacy(-policy)?|terms(-of-(service|use))?|tos|cookies?(-policy)?|dpa|data-processing-addendum|data-privacy|trust)(\/|$)/, title: /\bprivacy policy\b|\bterms of (service|use)\b|\bdata processing\b|\blegal\b/i },
  { tag: "login", path: /(^|\/)(log-?in|sign-?in|sign-?up|register)(\/|$)/, host: /^(login|signin|accounts?|auth)$/, title: /\b(log ?in|sign ?in|sign ?up)\b/i },
  { tag: "support", path: /^(help|support|contact(-us|-sales)?|faqs?)(\/|$)/, host: /^(help|support)$/, title: /\bhelp center\b|\bsupport\b|\bcontact (us|sales)\b/i },
  { tag: "about", path: /^(about(-us)?|company|team|mission|brand|press)(\/|$)/, title: /\babout us\b|\bour (story|mission|team)\b/i },
  { tag: "customers", path: /^(customers?|case-stud(y|ies)|testimonials)(\/|$)/, title: /\bcustomers\b|\bcase stud(y|ies)\b/i },
  { tag: "product", path: /^(products?|features?|solutions?|platform)(\/|$)/ },
  { tag: "app", path: /^(app|dashboard|workspace|console)(\/|$)/, host: /^(app|dashboard|console)$/ },
]
const LOCALE = /^[a-z]{2}([-_][a-z]{2})?$/i
const HOME = /^home$/
const SEGMENTS = /\s+[|\u2014\u2013:\u00b7\u2022-]\s+|\s*[|\u2014\u2013\u00b7\u2022]\s*/
const VERSION = /\([^()]*\)|\bv?\d+(\.(\d+|x))*\b/gi

/**
 * Whether a title or heading names the site itself as what `kind` matches ("Flask Documentation (3.1.x)" on
 * flask.palletsprojects.com): a segment of at most four words whose rest, without the kind and any version, is one of
 * the host's subdomain labels. A product on its company's own domain ("Google Docs" on workspace.google.com) is not.
 */
function namesSite(text: string, kind: RegExp, subdomains: string[]) {
  if (!subdomains.length) return false
  return text.slice(0, HEADING_LIMITS.length).split(SEGMENTS).some((segment) => {
    if (segment.trim().split(/\s+/).length > 4 || !kind.test(segment)) return false
    const rest = segment.replace(kind, " ").replace(VERSION, " ").toLowerCase().replace(/[^a-z0-9]/g, "")
    return rest.length >= 2 && subdomains.includes(rest)
  })
}

/** The path's segments without leading locale segments, joined by "/" and lowercased ("" for the homepage). */
function pathKey(path: string) {
  const parts = path.toLowerCase().split(/[?#]/)[0]!.split("/").filter(Boolean)
  while (parts.length && LOCALE.test(parts[0]!)) parts.shift()
  return parts.join("/")
}

/** The page types a page reads as, from its URL, title, first heading and the site's name; empty when none fits. */
export function pageTags(p: { url: string; path: string; title: string | null; headings?: string[]; siteName?: string | null }): PageTag[] {
  let host = ""
  try {
    host = new URL(p.url).hostname.replace(/^www\./, "")
  } catch {}
  const labels = host.split(".")
  const sub = labels.length > 2 ? labels[0]! : ""
  const key = pathKey(p.path)
  const title = [p.title ?? "", ...(p.headings ?? []).slice(0, 1)].join(" ")
  const home = !key || HOME.test(key)
  const siteName = (p.siteName ?? "").slice(0, HEADING_LIMITS.length)
  const named = home ? [p.title ?? "", p.headings?.[0] ?? ""] : []
  const subdomains = labels.slice(0, -2)
  const tags = new Set<PageTag>()
  if (home) tags.add("homepage")
  for (const r of RULES) {
    if (
      (r.path && !home && r.path.test(key)) ||
      (r.host && sub && r.host.test(sub)) ||
      (r.domain && r.domain.test(host)) ||
      (r.title && !home && r.title.test(title)) ||
      (r.site && (r.site.test(siteName) || named.some((n) => namesSite(n, r.site!, subdomains))))
    )
      tags.add(r.tag)
  }
  if (tags.has("job-posting")) tags.add("careers")
  if (tags.has("blog") && /^(blogs?|articles?|posts?|news)\/[^/]+/.test(key)) tags.add("article")
  return PAGE_TAGS.filter((t) => tags.has(t))
}

/** Stored form: space-padded so `LIKE '% pricing %'` finds a whole tag. */
export const storeTags = (tags: readonly string[]) => (tags.length ? ` ${tags.join(" ")} ` : null)
export const readTags = (stored: unknown): PageTag[] => (typeof stored === "string" ? (stored.trim().split(/\s+/).filter(Boolean) as PageTag[]) : [])

/** The names a website goes by: its declared name, its label when it agrees with the domain, the domain and its main label, and the title segment that names the site. */
export function siteNames(r: { domain: string; title?: string | null; siteName?: string | null; name?: string | null }): string[] {
  const names = new Set<string>()
  if (r.siteName?.trim()) names.add(r.siteName.trim())
  const host = r.domain.toLowerCase().replace(/^www\./, "")
  names.add(host)
  const labels = host.split(".")
  const main = labels.length >= 2 ? labels[labels.length - 2]! : null
  if (main) names.add(main)
  const flat = host.replace(/[^a-z0-9]/g, "")
  // The label counts only when it plainly names this host: a short title used as a label ("Bread blog") is not a site's name.
  const label = r.name?.trim()
  const flatLabel = label?.toLowerCase().replace(/[^a-z0-9]/g, "") ?? ""
  if (label && flatLabel.length >= 2 && (flat.includes(flatLabel) || (!!main && main.length >= 3 && flatLabel.includes(main)))) names.add(label)
  for (const seg of (r.title ?? "").split(SEGMENTS)) {
    const s = seg.trim()
    const f = s.toLowerCase().replace(/[^a-z0-9]/g, "")
    if (s && s.split(/\s+/).length <= 3 && f.length >= 2 && flat.includes(f)) names.add(s)
  }
  return [...names]
}

export interface HtmlMeta {
  siteName: string | null
  headings: string[]
}

const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e: string) => {
    const k = e.toLowerCase()
    if (k[0] === "#") {
      const n = k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ""
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[k] ?? m
  })
const clean = (s: string) => decode(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim()

export const HEADING_LIMITS = { count: 40, length: 200 }

/** What a saved snapshot says that search uses: the site's declared name and the h1-h3 headings in order. */
export function htmlMeta(html: string): HtmlMeta {
  let siteName: string | null = null
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0]
    const key = /\b(?:property|name)\s*=\s*["']?(og:site_name|application-name)["'\s>]/i.exec(tag)?.[1]?.toLowerCase()
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    const value = content ? clean(content[1] ?? content[2] ?? "") : ""
    if (key && value && (key === "og:site_name" || !siteName)) siteName = value.slice(0, HEADING_LIMITS.length)
  }
  const body = html.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
  const headings: string[] = []
  for (const m of body.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)) {
    const t = clean(m[2]!).slice(0, HEADING_LIMITS.length)
    if (t && !headings.includes(t)) headings.push(t)
    if (headings.length === HEADING_LIMITS.count) break
  }
  return { siteName, headings }
}
