import type { Hop } from "./types"

export const MAX_HOPS = 20
const MAX_URL = 2048

/**
 * A URL as Snip records where a capture went: http(s) only, without credentials, query or fragment, so a sign-in token
 * or session id in a redirect is never stored. Null for anything else. capture/src/redirects.ts keeps a copy.
 */
export function recordedUrl(href: unknown): string | null {
  if (typeof href !== "string" || href.length > 8192) return null
  try {
    const u = new URL(href)
    if (u.protocol !== "http:" && u.protocol !== "https:") return null
    u.username = ""
    u.password = ""
    u.search = ""
    u.hash = ""
    // Path parameters too: servers put session ids there (";jsessionid=..." on a first response).
    u.pathname = u.pathname.replace(/;[^/]*/g, "")
    return u.href.length <= MAX_URL ? u.href : null
  } catch {
    return null
  }
}

/** Hops without the ones that only changed the query or other dropped parts: a hop equal to where it led is no hop. */
export function realHops(hops: Hop[], finalUrl: string): Hop[] {
  return hops.filter((hop, i) => hop.url !== (hops[i + 1]?.url ?? finalUrl))
}

/**
 * The final URL and redirect hops an agent reported, cleaned as the agent should have: anything unrecordable is dropped, never
 * refused, because the page itself is still worth keeping. Hops after MAX_HOPS are dropped.
 */
export function cleanRedirects(finalUrl: unknown, redirects: unknown): { finalUrl: string | null; redirects: Hop[] } {
  const final = recordedUrl(finalUrl)
  if (!final) return { finalUrl: null, redirects: [] }
  const hops: Hop[] = []
  if (Array.isArray(redirects))
    for (const hop of redirects.slice(0, MAX_HOPS)) {
      if (!hop || typeof hop !== "object") continue
      const url = recordedUrl((hop as Hop).url)
      const status = (hop as Hop).status
      if (url && (status === null || (Number.isInteger(status) && status >= 100 && status <= 599))) hops.push({ url, status })
    }
  return { finalUrl: final, redirects: realHops(hops, final) }
}
