// What Snip calls a website and its pages, from what the capture read: no model, no network, the same answer every time.
// A site's name is the name it declares when that agrees with its address, else the part of its title that does, else its
// address. A page's label is its title without the site's name and filler. See reports/SNIP-32 for how it was measured.

/** Title separators: "Home | Brand | Tagline", "Brand — Tagline", "Brand: Tagline", "Nike. Just Do It." */
const SEPARATORS = /\s+[|\u2014\u2013\u00b7\u2022:~]\s+|\s+-\s+|\s*[|\u2014\u2013\u00b7\u2022]\s*|\s+\\\s+|:\s+|(?<=\w{3})\.\s+(?=[A-Z])/u

/** Titles that are a wall, an error or a placeholder, never the site: a bot check, an access refusal, an empty app shell. */
const PLACEHOLDER = new RegExp(
  "^(" +
    [
      "just a moment", "attention required", "access denied", "access to this page has been denied", "forbidden\\W*$", "40[0-9]\\b", "429\\b", "50[0-9]\\b",
      "one more step", "checking your browser", "pardon our interruption", "request blocked", "blocked\\W*($| - )", "bot or not", "are you a (robot|human)",
      "robot or human", "security check", "please wait", "you have been blocked", "error page", "service unavailable", "verifying", "not found",
      "page not found", "error\\W*$", "oops", "an error occurred", "something went wrong", "this page (can.?t|could not) be",
      "home$", "homepage$", "index$", "untitled", "document$", "welcome$", "loading", "react app$", "vite app$", "vite \\+ react", "vite \\+ react \\+ ts", "my app$", "app$", "web app$", "new tab$",
      "default web site page", "welcome to nginx", "it works!?$", "apache2 .* default page", "index of /",
    ].join("|") +
    ")",
  "i",
)
const SIGN_IN_WORDS = /^(?:(?:log ?in|sign[ -]?in|sign[ -]?up)(?: to| for)?\s+)|\s+(?:log ?in|login|sign[ -]?in|sign[ -]?up)$/i
const COMPANY_SUFFIX = /,?\s+(?:inc|llc|ltd|corp|gmbh)\.?$|(?<!&|\band),?\s+co\.?$|\s+(?:communications|technologies|technology|holdings|group|corporation|company|international|platforms)$/i
/** Subdomains that say what a host is for rather than whose it is. */
const ROLE_SUBDOMAIN = /^(www\d?|docs?|developers?|dev|blog|help|support|app|apps|api|learn|status|careers|jobs|news|en|us|shop|store|portal|my|go|get|m)$/i
const TWO_LEVEL_SUFFIX = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/
/** Hosting and publishing platforms whose subdomains are other people's sites: on acme.webflow.io the site is "acme", not Webflow. */
const PLATFORMS = new Set([
  "substack.com", "webflow.io", "github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "wordpress.com", "blogspot.com",
  "medium.com", "notion.site", "framer.website", "framer.app", "carrd.co", "wixsite.com", "squarespace.com", "ghost.io", "tumblr.com", "herokuapp.com",
  "myshopify.com", "bubbleapps.io", "super.site", "beehiiv.com", "mailchimpsites.com", "glitch.me", "fly.dev", "onrender.com", "replit.app", "web.app", "firebaseapp.com",
])

const flat = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "")
const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length

/** A host without a leading www, its registrable label ("stripe" in docs.stripe.com) and the labels before it. */
export function hostParts(url: string) {
  let host = ""
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    host = url.toLowerCase()
  }
  host = host.replace(/^www\d?\./, "")
  const labels = host.split(".")
  const suffix = labels.slice(-2).join(".")
  const hosted = PLATFORMS.has(suffix) && labels.length > 2
  const take = TWO_LEVEL_SUFFIX.test(suffix) || hosted ? 3 : 2
  const cut = Math.max(0, labels.length - take)
  return { host, brand: labels[cut] ?? host, subdomains: labels.slice(0, cut), platform: hosted ? labels[labels.length - 2]! : null }
}

/** Whether a title is a wall, error page or placeholder rather than anything a person would call the site or page. */
/** No title, a wall's or error's words, or just an address (a page without a <title> is saved under its URL). */
export const isPlaceholderTitle = (title: string | null | undefined) => !title?.trim() || PLACEHOLDER.test(title.trim()) || /^[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(title.trim())

/** A candidate name cleaned of greetings, "Home", company suffixes and sign-in words, or null when it can't be a name. */
function cleanName(raw: string | null | undefined, brand: string, keepDomainEnding = false): string | null {
  if (!raw) return null
  let name = raw.replace(/\s+/g, " ").trim()
    .replace(/^welcome to\s+/i, "")
    .replace(/^home\s*[|\\\u2013\u2014-]\s*/i, "")
    .replace(COMPANY_SUFFIX, "")
    .replace(/\s+(?:home(?: ?page)?|official site)$/i, "")
    .replace(SIGN_IN_WORDS, "")
    .replace(/[\s&,\u2013\u2014-]+$/u, "")
    .trim()
  const dotCom = /^(.*?)\.com$/i.exec(name)
  if (!keepDomainEnding && dotCom && flat(dotCom[1]!) === flat(brand)) name = dotCom[1]!
  if (!name || name.length > 40 || wordCount(name) > 5 || isPlaceholderTitle(name)) return null
  return name
}

/** Whether a name is plainly this host's: it contains the registrable label, is most of it, or contains a telling subdomain. */
function agrees(name: string, brand: string, subdomains: string[]) {
  const a = flat(name)
  const b = flat(brand)
  if (a.length < 2 || b.length < 2) return false
  return a.includes(b) || (b.includes(a) && a.length >= Math.max(3, Math.ceil(b.length * 0.6))) || subdomains.some((s) => flat(s).length >= 3 && a.includes(flat(s)))
}

export interface SiteLabelInput {
  /** The URL the capture was asked for. */
  url: string
  /** Where the first page's load ended, when known: a redirect to another domain makes that domain's name count too. */
  finalUrl?: string | null
  /** The first page's title. */
  title?: string | null
  /** og:site_name, else application-name. */
  siteName?: string | null
  /** The name in the page's JSON-LD Organization or WebSite. */
  orgName?: string | null
}

export type SiteLabelSource = "org" | "site-name" | "title" | "address"

/** What to call a website, and which of its signals said so. Falls back to its address, never to a wall's or a tagline's words. */
export function siteLabel(input: SiteLabelInput): { name: string; source: SiteLabelSource } {
  const asked = hostParts(input.url)
  const landed = input.finalUrl ? hostParts(input.finalUrl) : asked
  const telling = asked.subdomains.filter((s) => !ROLE_SUBDOMAIN.test(s) && s.length >= 3)
  const ours = (name: string) => agrees(name, asked.brand, telling) || agrees(name, landed.brand, telling)
  const declared = ([["org", cleanName(input.orgName, landed.brand, true)], ["site-name", cleanName(input.siteName, landed.brand)]] as const)
    .filter((c): c is readonly ["org" | "site-name", string] => !!c[1])
  const agreeing = declared.find(([, name]) => ours(name))
  if (agreeing) return { name: agreeing[1], source: agreeing[0] }
  const title = isPlaceholderTitle(input.title) ? "" : input.title!.replace(/\s+/g, " ").trim()
  const segments = title.split(SEPARATORS).map((s) => s.trim()).filter(Boolean)
  const named = segments
    .map((s) => cleanName(s, asked.brand))
    .filter((s): s is string => !!s && ours(s))
    .sort((a, b) => wordCount(a) - wordCount(b) || a.length - b.length)[0]
  if (named) return { name: named, source: "title" }
  // A declared name that doesn't look like the address counts when the title says it too (a brand on someone else's domain).
  const first = declared[0]
  if (first && title && flat(title).includes(flat(first[1]))) return { name: first[1], source: first[0] }
  const short = segments.length === 1 ? cleanName(title, asked.brand) : null
  if (short && wordCount(short) <= 3 && !(asked.platform && agrees(short, asked.platform, []))) return { name: short, source: "title" }
  return { name: asked.host, source: "address" }
}

/**
 * What to call one page of a site: its title without the segments that only name the site ("About us | Uber" is "About us"),
 * else its path's last part ("/pricing" is "Pricing"), else the site's name for its home page.
 */
export function pageLabel(page: { title?: string | null; path?: string | null }, site: { name?: string | null; domain?: string | null; title?: string | null }): string {
  const siteNames = [site.name, site.domain ? hostParts(site.domain).brand : null, site.domain].filter((n): n is string => !!n).map(flat).filter((n) => n.length >= 2)
  if (!isPlaceholderTitle(page.title)) {
    const kept = page.title!.split(SEPARATORS).map((s) => s.trim()).filter((s) => s && !siteNames.includes(flat(s)) && !isPlaceholderTitle(s))
    if (kept.length) return kept[0]!.slice(0, 120)
  }
  const last = (page.path ?? "/").split(/[?#]/)[0]!.split("/").filter(Boolean).pop()
  if (last) {
    let part = last
    try {
      part = decodeURIComponent(last)
    } catch {}
    return part.replace(/[-_]+/g, " ").replace(/^\p{Ll}/u, (c) => c.toUpperCase()).slice(0, 120)
  }
  return site.name || page.title?.trim() || site.domain || "Home"
}

/** Bumped whenever siteLabel's answer can change for the same inputs, so saved sites are labelled again (worker/site-labels.ts). */
export const SITE_LABEL_VERSION = 2

/** What a host is for, said by its first subdomain, so app.notion.com reads as Notion's app rather than a second Notion. */
const SURFACES: [RegExp, string][] = [
  [/^(app|apps|dashboard|console|portal|my|admin|account|accounts|web)$/, "App"],
  [/^(docs?|developers?|documentation|reference)$/, "Docs"],
  [/^(help|support|kb)$/, "Help"],
  [/^blog$/, "Blog"],
  [/^status$/, "Status"],
  [/^(careers|jobs)$/, "Careers"],
  [/^(community|forum|forums)$/, "Community"],
  [/^(shop|store)$/, "Store"],
  [/^learn$/, "Learn"],
]

const surfaceEntry = (domain: string) => {
  const first = hostParts(domain).subdomains[0]
  return (first && SURFACES.find(([re]) => re.test(first))) || null
}

/** The part of a site a saved host is ("App", "Docs"...), or null for the site's main host (example.com, www.example.com). */
export const surfaceOf = (domain: string): string | null => surfaceEntry(domain)?.[1] ?? null

/**
 * What the app calls a saved website: its label, with the part of the site it is when that is not its main host and the label
 * doesn't say so already ("Notion · App", but "Stripe Docs"), or its domain until it has a label.
 */
export function siteNameOf(r: { name?: string | null; domain: string; url?: string; title?: string | null; siteName?: string | null }) {
  if (!r.domain) return r.name || ""
  const host = r.domain.replace(/^www\./, "")
  // A Worker older than labels sends none: the same label is worked out here.
  const name = r.name || siteLabel({ url: r.url || `https://${r.domain}/`, title: r.title, siteName: r.siteName }).name
  const entry = surfaceEntry(r.domain)
  if (!entry || flat(name) === flat(host)) return name
  // A word of the label that already names the part ("Stripe Docs", "Stripe Dashboard", "LEGO Shop"), never a word that merely
  // contains it ("WhatsApp", "Appian").
  const [re, surface] = entry
  const words = name.toLowerCase().normalize("NFKD").split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (words.some((w) => re.test(w) || w === surface.toLowerCase())) return name
  return `${name} · ${surface}`
}
