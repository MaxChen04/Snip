import type { Page, PageLanding, PageWarning } from "../../shared/types"

/** What a warning the capture agent put on a page says to the person looking at it. */
const WARNING_TEXT: Record<PageWarning, string> = {
  blank: "It looks blank: the site may not have loaded.",
  incomplete: "Part of the page looks blank. An image may not have loaded.",
  truncated: "The page was taller than Snip captures and was cut off.",
  panel: "Only the first screen was saved. This page scrolls inside a panel, which Snip can't capture yet.",
  partial: "Snip couldn't finish capturing this page. Its screenshots are saved, but some details may be missing.",
}

/** What a page that is not the one asked for says it is instead. */
const LANDING_TEXT: Record<Exclude<PageLanding, "other-site">, string> = {
  "sign-in": "The site showed a sign-in page instead of this page.",
  "bot-wall": "The site showed a bot check instead of this page.",
  "consent-wall": "The site showed a cookie or consent page instead of this page.",
  error: "The site showed an error page instead of this page.",
  locale: "The site opened its version of this page for one language or region.",
}

type Flags = Pick<Page, "warnings" | "landing" | "finalUrl">

/** Where a page that left for another website was saved from: a note, not a fault, as the site's own redirect is usually the page (ietf.org to rfc-editor.org). */
const savedFrom = (finalUrl: string | null | undefined) => {
  const host = finalUrl && URL.canParse(finalUrl) ? new URL(finalUrl).hostname.replace(/^www\./, "") : null
  return host ? `Saved from ${host}, where the site sent Snip.` : "Saved from another website, where the site sent Snip."
}
const landingText = (page: Partial<Flags>) => (page.landing === "other-site" ? savedFrom(page.finalUrl) : page.landing ? LANDING_TEXT[page.landing] : null)

/** Whether a page has anything to say about how its capture went. */
export const hasWarning = (page: Partial<Flags>) => !!page.landing || !!page.warnings?.length

/** The sentences for one page's landing and warnings, or an empty string when it has none. */
export const warningText = (page: Partial<Flags>) =>
  [...(page.landing ? [landingText(page)!] : []), ...(page.warnings ?? []).map((w) => WARNING_TEXT[w])].join(" ")
