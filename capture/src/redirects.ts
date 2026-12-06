import type { Response as PwResponse } from "playwright"

/** One URL a navigation left on its way to the page it ended on: by an HTTP redirect (its status), or by script or a meta refresh (null). */
export interface Hop {
  url: string
  status: number | null
}

/** At most this many hops are reported; a longer chain keeps its first ones. */
export const MAX_HOPS = 20
const MAX_URL = 2048

/**
 * A URL as Snip records where a capture went: http(s) only, without credentials, query or fragment, so a sign-in token
 * or session id in a redirect is never stored. Null for anything else.
 * Copy of web/shared/redirects.ts (released apps ship capture/src without web/shared).
 */
export function recordedUrl(href: string): string | null {
  try {
    const u = new URL(href)
    if (u.protocol !== "http:" && u.protocol !== "https:") return null
    u.username = ""
    u.password = ""
    u.search = ""
    u.hash = ""
    return u.href.length <= MAX_URL ? u.href : null
  } catch {
    return null
  }
}

/**
 * Where a page load ended and the hops on the way, from the main document's response and the page's URL once it settled.
 * The response's redirect chain gives the HTTP redirects; a page whose URL changed after its document loaded (script, meta
 * refresh) adds the document's own URL as a hop with a null status. Null when the final URL can't be recorded.
 */
export async function redirectChain(response: PwResponse | null, settledUrl: string): Promise<{ finalUrl: string; redirects: Hop[] } | null> {
  const finalUrl = recordedUrl(settledUrl)
  if (!finalUrl) return null
  const hops: Hop[] = []
  let request = response?.request().redirectedFrom() ?? null
  const back: Hop[] = []
  while (request && back.length < 100) {
    const status = (await request.response().catch(() => null))?.status() ?? null
    const url = recordedUrl(request.url())
    if (url) back.push({ url, status })
    request = request.redirectedFrom()
  }
  hops.push(...back.reverse())
  const documentUrl = response ? recordedUrl(response.url()) : null
  if (documentUrl && documentUrl !== finalUrl) hops.push({ url: documentUrl, status: null })
  return { finalUrl, redirects: hops.slice(0, MAX_HOPS) }
}
