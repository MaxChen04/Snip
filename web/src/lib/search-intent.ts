import { checkSiteUrl } from "../../shared/site-url"

// What a search query means. Typing is always a search; a query that is a web address can also start a capture.

export type Intent =
  | { kind: "empty" }
  | { kind: "words"; text: string }
  | { kind: "link"; url: URL; host: string; path: string | null }
  | { kind: "links"; urls: URL[] }

/** The host as saved sites name it, without www. */
export const bareHost = (host: string) => host.replace(/^www\./, "")

/** A web address, or null. Needs a scheme or a real-looking top-level domain, so "node.js" or "e.g." stay words. */
function asLink(token: string): URL | null {
  const checked = checkSiteUrl(token)
  if (!("url" in checked)) return null
  const { hostname } = checked.url
  const scheme = /^https?:\/\//i.test(token)
  const tld = hostname.split(".").at(-1) ?? ""
  if (scheme || hostname === "localhost" || hostname.startsWith("[") || /^\d+$/.test(tld)) return checked.url
  return /^[a-z]{2,24}$/i.test(tld) && !/^(js|ts|py|md|rb|go|rs|sh|css|html|json|txt|png|jpe?g|gif|svg|pdf|mp4)$/i.test(tld) ? checked.url : null
}

export function readQuery(text: string): Intent {
  const trimmed = text.trim()
  if (!trimmed) return { kind: "empty" }
  const tokens = trimmed.split(/[\s,]+/).filter(Boolean)
  const links = tokens.map(asLink)
  if (links.every(Boolean)) {
    const urls = [...new Map((links as URL[]).map((u) => [u.href, u])).values()]
    if (urls.length > 1) return { kind: "links", urls }
    const url = urls[0]!
    const path = url.pathname === "/" && !url.search ? null : url.pathname + url.search
    return { kind: "link", url, host: bareHost(url.hostname), path }
  }
  return { kind: "words", text: trimmed }
}

type Site = { domain: string; title: string | null }

/** How close a saved site is to the query: 0 is the same site, higher is further, null is no match. */
export function siteScore(intent: Intent, site: Site): number | null {
  const domain = bareHost(site.domain).toLowerCase()
  const name = domain.split(".")[0]!
  if (intent.kind === "link") {
    const host = intent.host.toLowerCase()
    if (domain === host) return 0
    if (host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`)) return 1
    return host.split(".")[0] === name ? 2 : null
  }
  if (intent.kind !== "words") return null
  const words = intent.text.toLowerCase()
  if (name === words || domain === words) return 0
  if (name.startsWith(words)) return 1
  if (domain.includes(words)) return 2
  return site.title?.toLowerCase().includes(words) ? 3 : null
}

/** Saved sites closest first, one per domain (the one still capturing wins, then the first given). */
export function rankSites<T extends Site & { status: string }>(intent: Intent, sites: T[], limit = 5): T[] {
  const best = new Map<string, { site: T; score: number; at: number }>()
  sites.forEach((site, at) => {
    const score = siteScore(intent, site)
    if (score === null) return
    const key = bareHost(site.domain)
    const had = best.get(key)
    if (!had || (isRunning(site) && !isRunning(had.site))) best.set(key, { site, score, at: had?.at ?? at })
  })
  return [...best.values()].sort((a, b) => a.score - b.score || a.at - b.at).slice(0, limit).map((x) => x.site)
}

export const isRunning = (site: { status: string }) => site.status === "queued" || site.status === "capturing" || site.status === "paused"

/** The word the saved-site lookup asks the server for: a link's site name, or the words. */
export function lookupTerm(intent: Intent): string | null {
  if (intent.kind === "link") {
    const labels = intent.host.split(".").slice(0, -1).filter((l) => !/^(co|com|org|net|ac|gov|edu)$/.test(l))
    return labels.at(-1) ?? intent.host
  }
  return intent.kind === "words" ? intent.text : null
}
