import type { Page } from "./types"

/**
 * What every serializer of a captured page says about it: who it is, and what the capture agent noticed (blank, truncated).
 * The MCP tools and the exported reference.json spread this and add their own fields, so a fact added here reaches all of them.
 */
export const pageSummary = (p: Pick<Page, "id" | "url" | "path" | "title" | "warnings" | "finalUrl" | "redirects" | "landing">) => ({
  id: p.id,
  url: p.url,
  path: p.path,
  title: p.title,
  warnings: p.warnings,
  // Only for a page whose load was redirected, so a page that loaded where it was asked reads as before.
  ...(p.redirects?.length && p.finalUrl ? { finalUrl: p.finalUrl, redirects: p.redirects } : {}),
  // Only for a page that is not the one asked for: "sign-in", "bot-wall", "consent-wall", "error", "other-site" or "locale".
  ...(p.landing ? { landing: p.landing } : {}),
})
