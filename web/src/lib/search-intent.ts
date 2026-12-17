import { checkSiteUrl, FILE_ENDING, MAX_SITE_URL_LENGTH } from "../../shared/site-url"

// What a search query means. Typing is always a search; a query that is a web address can also start a capture.

export type Intent =
  | { kind: "empty" }
  | { kind: "words"; text: string }
  | { kind: "link"; url: URL; host: string; path: string | null }
  | { kind: "links"; urls: URL[] }
  /** Written as an address (a scheme, or an over-long link) that capture refuses, with the reason. */
  | { kind: "refused"; text: string; error: string }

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
  return /^[a-z]{2,24}$/i.test(tld) && !FILE_ENDING.test(tld) ? checked.url : null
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
  // Words after an address that isn't one ("https://bad address/") are a broken address, not a search.
  const refused = tokens.length === 1 || looksLikeAddress(tokens[0]!) ? checkSiteUrl(trimmed) : null
  if (refused && "error" in refused && looksLikeAddress(trimmed)) return { kind: "refused", text: trimmed, error: refused.error }
  return { kind: "words", text: trimmed }
}

/** A scheme ("ftp://", "javascript:") or a link too long to save: meant as an address, not as words. */
const looksLikeAddress = (token: string) =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(token) || /^(javascript|data|mailto|file|blob|about):/i.test(token) || (token.length > MAX_SITE_URL_LENGTH && /^[\w-]+(\.[\w-]+)+[/?#]/.test(token))

/** What a gallery filters by for this query: several links are addresses to save, not words to find, so they filter nothing. */
export const galleryQuery = (text: string) => (readQuery(text).kind === "links" ? "" : text)

export const isRunning = (site: { status: string }) => site.status === "queued" || site.status === "capturing" || site.status === "paused"
