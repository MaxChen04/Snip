/**
 * A plain-language reading of a capture error: what happened, what the person can do, and whether Retry can help. The raw
 * error stays in the capture agent's log and in the database; only this reaches the person.
 */
export type CaptureDiagnosis = { summary: string; fix: string; retry: boolean }

/** The progress text of a capture that is queued: nothing is capturing it, whether the agent is busy, asleep or not running. */
export const WAITING = "Waiting for the capture agent"

/** Error recorded when a capture is stopped before its first page finished. */
export const STOPPED_EMPTY = "Stopped before any pages were captured"

/** Error recorded when the capture agent has died on a capture too often to hand it out again. */
export const ABANDONED = "The capture agent stopped responding too many times while capturing this"

/** A capture with "Use my Google account" was shown Google's sign-in page, or its saved sign-in has run out: nothing was saved. */
export const SIGN_IN_AGAIN = "Your saved Google sign-in has expired or was signed out"

/** A capture with "Use my Google account" ran with no Google account saved in Snip.app on the capturing Mac. */
export const NO_GOOGLE_ACCOUNT = "This capture uses your Google account, but no Google account is saved in Snip"

/** The page asked for was a robot check (a CAPTCHA or challenge page): there was nothing of the page to save. */
export const BOT_CHECK = "The site showed a robot check instead of the page"

/** A page cut short (PageUpload.partial) at a path the website already has: the Worker kept the earlier page, and this one failed. */
export const PARTIAL_KEPT = "Snip couldn't finish this page this time, and kept the copy it saved before"

/** A capture marked signed in is not on a Google page (one saved before Google accounts, which used any sign-in file). */
export const NOT_A_GOOGLE_PAGE = "Your Google account signs in to Google pages only, and this isn't one"

/** `examples`: errors as the capture agent records them that this rule reads, so every diagnosis can be shown and checked. */
type Known = { match: RegExp; examples: string[]; diagnosis: CaptureDiagnosis | ((m: RegExpMatchArray) => CaptureDiagnosis) }

/** What an HTTP status on the requested page means for the person. */
function httpStatus(status: number): CaptureDiagnosis {
  if (status === 401 || status === 403)
    return {
      summary: `The site refused to show this page to Snip (HTTP ${status}).`,
      fix: "It may require sign-in or block automated browsers. Try a public page or save a screenshot from your browser.",
      retry: false,
    }
  if (status === 404 || status === 410)
    return { summary: `The site says this page doesn't exist (HTTP ${status}).`, fix: "Check the address, then add the page again.", retry: false }
  if (status === 429)
    return { summary: "The site is turning away requests for now (HTTP 429, too many requests).", fix: "Wait a few minutes, then retry.", retry: true }
  if (status >= 500)
    return { summary: `The site had a problem of its own and couldn't show the page (HTTP ${status}).`, fix: "Retry in a few minutes.", retry: true }
  return { summary: `The site refused the request for this page (HTTP ${status}).`, fix: "Check the address, then add the page again.", retry: false }
}

const KNOWN: Known[] = [
  {
    match: /^Your saved Google sign-in has expired or was signed out$/,
    examples: ["Your saved Google sign-in has expired or was signed out"],
    diagnosis: { summary: "Signed out of Google. Nothing was saved.", fix: "Sign in again from Google account in Snip's account menu, then retry.", retry: true },
  },
  {
    match: /^This capture uses your Google account, but no Google account is saved in Snip$/,
    examples: ["This capture uses your Google account, but no Google account is saved in Snip"],
    diagnosis: { summary: "This capture uses your Google account, but none is added to Snip.", fix: "Add your Google account from Snip's account menu, then retry.", retry: true },
  },
  {
    match: /^Your Google account signs in to Google pages only, and this isn't one$/,
    examples: ["Your Google account signs in to Google pages only, and this isn't one"],
    diagnosis: { summary: "Snip signs in to Google pages only, and this isn't one.", fix: "Add the page again; it captures without a sign-in.", retry: false },
  },
  {
    match: /^Stopped before any pages were captured$/,
    examples: ["Stopped before any pages were captured"],
    diagnosis: { summary: "You stopped this capture before any pages were saved.", fix: "Retry starts it again from the first page.", retry: true },
  },
  {
    match: /^The site showed a robot check instead of the page$/,
    examples: ["The site showed a robot check instead of the page"],
    diagnosis: { summary: "The site asked Snip to prove it isn't a robot, so there was no page to save.", fix: "Try again later. The site often lets a later visit through; Snip doesn't answer robot checks.", retry: true },
  },
  {
    match: /^(Snip couldn't finish this page this time, and kept the copy it saved before|partial result not saved; the earlier complete page is kept)$/,
    examples: ["Snip couldn't finish this page this time, and kept the copy it saved before", "partial result not saved; the earlier complete page is kept"],
    diagnosis: { summary: "Snip couldn't finish this page this time.", fix: "The copy saved before is kept. Retry in a few minutes; slow pages can take a second try.", retry: true },
  },
  {
    match: /^The capture agent stopped responding too many times while capturing this$/,
    examples: ["The capture agent stopped responding too many times while capturing this"],
    diagnosis: { summary: "Capturing this site kept stopping the capture agent.", fix: "Retry starts it again from the first page.", retry: true },
  },
  // Texts from PrivateAddressError in capture/src/network-guard.ts. Only the page itself fails a capture this way.
  {
    match: /^Your network blocks \S+$/,
    examples: ["Your network blocks www.googletagmanager.com"],
    diagnosis: { summary: "Your network blocks this site, so Snip couldn't open it.", fix: "Allow the site in your ad blocker or DNS filter, then retry.", retry: true },
  },
  {
    match: /^\S+ is on a private network, and Snip captures only public websites$/,
    examples: ["intranet.corp is on a private network, and Snip captures only public websites"],
    diagnosis: { summary: "This address is on a private network, and Snip captures only public websites.", fix: "Check the address, then add the site again.", retry: false },
  },
  {
    // The text before Snip left refused scripts out of a page: the site, or something it loads, was refused.
    match: /^Snip doesn't capture private network addresses/,
    examples: ["Snip doesn't capture private network addresses (www.googletagmanager.com). To capture a local site, set ALLOW_PRIVATE_URLS=true in capture/.env and restart the capture agent."],
    diagnosis: { summary: "This site, or something it loads, was at a private or blocked address.", fix: "Retry captures it again and leaves out anything blocked.", retry: true },
  },
  // A PDF or another download: there is no page to capture. Agents before this text failed with Playwright's "Download is starting".
  {
    match: /^This address opens a PDF file, not a web page/,
    examples: ["This address opens a PDF file, not a web page (dummy.pdf)"],
    diagnosis: { summary: "Snip saves web pages, not PDF files.", fix: "Open the PDF in your browser to keep it, or add the web page that links to it.", retry: false },
  },
  {
    match: /^This address downloads a file instead of opening a web page|Download is starting/,
    examples: ["This address downloads a file instead of opening a web page (setup.dmg)", "page.goto: Download is starting"],
    diagnosis: { summary: "This link downloads a file instead of opening a web page.", fix: "Download the file in your browser, or add the web page that links to it.", retry: false },
  },
  {
    match: /^The site returned HTTP (\d{3}) for the requested page/,
    examples: ["The site returned HTTP 400 for the requested page.", "The site returned HTTP 401 for the requested page.", "The site returned HTTP 403 for the requested page.", "The site returned HTTP 404 for the requested page.", "The site returned HTTP 410 for the requested page.", "The site returned HTTP 429 for the requested page.", "The site returned HTTP 503 for the requested page."],
    diagnosis: (m) => httpStatus(Number(m[1])),
  },
  {
    match: /Browser install failed/i,
    examples: ["Browser install failed: Error: Download failed"],
    diagnosis: { summary: "Snip couldn't download the capture browser.", fix: "Check your internet connection, then retry.", retry: true },
  },
  {
    match: /Executable doesn't exist at|playwright install/i,
    examples: ["browserType.launch: Executable doesn't exist at /Users/x/chrome-headless-shell"],
    diagnosis: {
      summary: "The capture browser isn't installed. It may be missing after an update.",
      fix: "Retry installs the browser automatically (about a minute, once), then captures again.",
      retry: true,
    },
  },
  {
    match: /ERR_NAME_NOT_RESOLVED|ENOTFOUND|getaddrinfo/i,
    examples: ["page.goto: net::ERR_NAME_NOT_RESOLVED at https://nope.example/"],
    diagnosis: { summary: "The site's address couldn't be found.", fix: "Check the URL and your connection, then retry.", retry: true },
  },
  {
    match: /ERR_CERT_DATE_INVALID/,
    examples: ["page.goto: net::ERR_CERT_DATE_INVALID at https://info.cern.ch/"],
    diagnosis: { summary: "The site's security certificate has expired or isn't valid yet.", fix: "Check your device’s date and time. If they’re correct, wait for the site to renew its certificate.", retry: false },
  },
  {
    match: /ERR_CERT_|ERR_SSL_|ERR_BAD_SSL/,
    examples: ["page.goto: net::ERR_CERT_COMMON_NAME_INVALID at https://wrong.host.badssl.com/"],
    diagnosis: { summary: "Snip couldn't verify the site's secure connection.", fix: "Check the address. The site has to fix its certificate before Snip can capture it.", retry: false },
  },
  {
    match: /ERR_TOO_MANY_REDIRECTS/,
    examples: ["page.goto: net::ERR_TOO_MANY_REDIRECTS at https://example.com/"],
    diagnosis: { summary: "The site kept redirecting to itself and never showed a page.", fix: "Open the address in your browser to check it works, then add the page it ends on.", retry: false },
  },
  {
    match: /^Page took too long to capture|^(?:page|frame|locator|elementHandle)\.(?!goto|waitForLoadState|waitForNavigation|reload)\w+: Timeout \d+ms exceeded/,
    examples: ["page.screenshot: Timeout 30000ms exceeded.", "Page took too long to capture: Timeout 900000ms exceeded."],
    diagnosis: {
      summary: "Snip's capture browser couldn’t finish rendering this page in time.",
      fix: "Retry when no other captures are running.",
      retry: true,
    },
  },
  {
    match: /^Page stopped making progress/,
    examples: ["Page stopped making progress: Timeout 90000ms exceeded."],
    diagnosis: { summary: "A capture step didn't respond in time.", fix: "Retry usually works. Slow sites can take a second try.", retry: true },
  },
  {
    match: /Timeout \d+ms exceeded|ERR_TIMED_OUT|ERR_CONNECTION_(?:RESET|CLOSED|REFUSED|TIMED_OUT)|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_EMPTY_RESPONSE|ERR_HTTP2_|ERR_QUIC_/i,
    examples: ["page.goto: Timeout 45000ms exceeded.", "page.goto: net::ERR_EMPTY_RESPONSE at https://example.com/"],
    diagnosis: { summary: "The site didn't respond in time or dropped the connection.", fix: "Retry usually works. Slow sites can take a second try.", retry: true },
  },
  {
    match: /Target page, context or browser has been closed|Browser has been closed|browser has disconnected|Target crashed|The capture browser closed/i,
    examples: ["Target page, context or browser has been closed"],
    diagnosis: { summary: "The capture browser closed unexpectedly.", fix: "Retry starts a fresh browser.", retry: true },
  },
  {
    match: /net::ERR_/,
    examples: ["page.goto: net::ERR_BLOCKED_BY_CLIENT at https://example.com/"],
    diagnosis: { summary: "Snip couldn't connect to the site.", fix: "Check the address and your connection, then retry.", retry: true },
  },
]

/** Anything not recognised above: the raw text is for the log, never for the person. */
const UNKNOWN: CaptureDiagnosis = { summary: "Snip couldn't capture this page.", fix: "Retry. If it fails again, this page may not work with Snip.", retry: true }

/** The rules in the order they are tried, each with the recorded errors it reads. */
export const CAPTURE_ERROR_RULES: readonly Pick<Known, "match" | "examples">[] = KNOWN

/** One recorded error for every diagnosis a person can be shown, the unrecognised one last. */
export const CAPTURE_ERROR_EXAMPLES: readonly string[] = [...KNOWN.flatMap((k) => k.examples), "Something new"]

/** What a capture error means for the person, or null when there is no error. Every error gets one: raw text is never shown. */
export function diagnoseCaptureError(error: string): CaptureDiagnosis
export function diagnoseCaptureError(error: string | null | undefined): CaptureDiagnosis | null
export function diagnoseCaptureError(error: string | null | undefined): CaptureDiagnosis | null {
  if (error == null) return null
  for (const k of KNOWN) {
    const m = error.match(k.match)
    if (m) return typeof k.diagnosis === "function" ? k.diagnosis(m) : k.diagnosis
  }
  return UNKNOWN
}
