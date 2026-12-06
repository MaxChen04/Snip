// What a capture actually landed on, when it isn't the page that was asked for: a sign-in page, a bot check, a consent page, an
// error page shown with a success status, another site, or the site's locale version. Deterministic, from the page's address,
// title and visible text. web/shared/types.ts PAGE_LANDINGS lists the same codes.

import type { PageLanding as Landing } from "../../web/shared/types"
export type { Landing }

export interface LandingInput {
  requestedUrl: string
  finalUrl: string
  title: string | null
  /** The start of the page's visible text. */
  text: string
  /** The length of the page's whole visible text. */
  textLength: number
  /** A visible password field. */
  password: boolean
}

/** Text under this many characters is a page with little else on it: a wall, a form, an error. */
const SHORT = 1500
const SIGN_IN_PATH = /(^|\/)(log-?in|sign-?in|sign-?up|register|auth|sso|oauth2?|authorize|authenticate|accounts?\/(login|signin)|session\/new|users\/sign_in|servicelogin)(\/|$)/i
const SIGN_IN_HOST = /^(accounts|login|signin|auth|sso|id|identity|idp)\./i
const WALL_TITLE = /^(just a moment|attention required|access denied|access to this page has been denied|one more step|checking your browser|pardon our interruption|request blocked|blocked\W*($| - )|bot or not|are you a (robot|human)|robot or human|security check|please wait|you have been blocked|verifying)/i
const WALL_TEXT = /performing security verification|enable javascript and cookies to continue|verify you are (a )?human|checking if the site connection is secure|access to this page has been denied|you have been blocked|unusual traffic from your|press & hold|show us your human side|complete the security check/i
const CONSENT_TEXT = /^(before you continue|we value your privacy|your privacy (choices|matters)|privacy (choices|settings|center)|cookie (consent|settings|preferences)|we use cookies)/i
const ERROR_TITLE = /^((40[0-9]|50[0-9])\b|(page )?not found\b|error\W*$|oops\b|an error occurred|something went wrong|this page (can.?t|could not) be)/i
const ERROR_TEXT = /^(unknown error|an error occurred|something went wrong|application error|internal server error|bad gateway|404\b|page not found)/i
const LOCALE = /^[a-z]{2}([-_][a-z]{2,4})?$/i
const TWO_LEVEL_SUFFIX = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/

/** The registrable domain of a host: "docs.stripe.com" is "stripe.com", "www.bbc.co.uk" is "bbc.co.uk". */
export function registrable(host: string) {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".")
  return labels.slice(-(TWO_LEVEL_SUFFIX.test(labels.slice(-2).join(".")) ? 3 : 2)).join(".")
}

const segments = (path: string) => path.split("/").filter(Boolean)

/** Whether `final` is `asked` with only locale segments added in front ("/pricing" opened as "/en-us/pricing"). */
function addsLocale(asked: string, final: string) {
  const a = segments(asked)
  const f = segments(final)
  const added = f.length - a.length
  if (added < 1 || added > 2) return false
  return f.slice(0, added).every((s) => LOCALE.test(s)) && f.slice(added).join("/").toLowerCase() === a.join("/").toLowerCase()
}

/** What the capture landed on instead of the page asked for, or null when it is that page. */
export function landingOf(i: LandingInput): Landing | null {
  let asked: URL
  let final: URL
  try {
    asked = new URL(i.requestedUrl)
    final = new URL(i.finalUrl)
  } catch {
    return null
  }
  const title = (i.title ?? "").trim()
  const short = i.textLength < SHORT
  const text = i.text.replace(/\s+/g, " ").trim()
  if ((WALL_TITLE.test(title) && (short || WALL_TEXT.test(text))) || (short && WALL_TEXT.test(text))) return "bot-wall"
  const askedForSignIn = SIGN_IN_PATH.test(asked.pathname) || SIGN_IN_HOST.test(asked.hostname)
  if (!askedForSignIn && (SIGN_IN_PATH.test(final.pathname) || SIGN_IN_HOST.test(final.hostname) || (i.password && short))) return "sign-in"
  if (short && CONSENT_TEXT.test(text)) return "consent-wall"
  if (ERROR_TITLE.test(title) || (short && ERROR_TEXT.test(text)) || (/(^|\W)404(\W|$)/.test(title) && /not found|error/i.test(title))) return "error"
  if (registrable(final.hostname) !== registrable(asked.hostname)) return "other-site"
  if (final.hostname.replace(/^www\./, "") === asked.hostname.replace(/^www\./, "") && addsLocale(asked.pathname, final.pathname)) return "locale"
  return null
}
