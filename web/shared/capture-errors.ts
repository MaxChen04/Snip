/** A plain-language reading of a capture error and what Retry will do about it. */
export type CaptureDiagnosis = { summary: string; fix: string }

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

/** A capture marked signed in is not on a Google page (one saved before Google accounts, which used any sign-in file). */
export const NOT_A_GOOGLE_PAGE = "Your Google account signs in to Google pages only, and this isn't one"

const KNOWN: { match: RegExp; diagnosis: CaptureDiagnosis }[] = [
  {
    match: /^Your saved Google sign-in has expired or was signed out$/,
    diagnosis: { summary: "Signed out of Google. Nothing was saved.", fix: "Choose Google account in Snip's account menu, sign in again, then retry." },
  },
  {
    match: /^This capture uses your Google account, but no Google account is saved in Snip$/,
    diagnosis: { summary: "This capture uses your Google account, but none is added to Snip.", fix: "Choose Add Google account in Snip's account menu, then retry." },
  },
  {
    match: /^Your Google account signs in to Google pages only, and this isn't one$/,
    diagnosis: { summary: "Snip signs in to Google pages only, and this isn't one.", fix: "Add the page again; it captures without a sign-in." },
  },
  {
    match: /^Stopped before any pages were captured$/,
    diagnosis: { summary: "You stopped this capture before any pages were saved.", fix: "Retry starts it again from the first page." },
  },
  {
    match: /^The capture agent stopped responding too many times while capturing this$/,
    diagnosis: { summary: "Capturing this site kept stopping the capture agent.", fix: "Retry starts it again from the first page." },
  },
  // Texts from PrivateAddressError in capture/src/network-guard.ts. Only the page itself fails a capture this way.
  {
    match: /^Your network blocks \S+$/,
    diagnosis: { summary: "Your network blocks this site, so Snip couldn't open it.", fix: "Allow the site in your ad blocker or DNS filter, then retry." },
  },
  {
    match: /^\S+ is on a private network, and Snip captures only public websites$/,
    diagnosis: { summary: "This address is on a private network, and Snip captures only public websites.", fix: "Check the address, then add the site again." },
  },
  {
    // The text before Snip left refused scripts out of a page: the site, or something it loads, was refused.
    match: /^Snip doesn't capture private network addresses/,
    diagnosis: { summary: "This site, or something it loads, was at a private or blocked address.", fix: "Retry captures it again and leaves out anything blocked." },
  },
  {
    match: /Browser install failed/i,
    diagnosis: { summary: "Snip couldn't download the capture browser.", fix: "Check your internet connection, then retry." },
  },
  {
    match: /Executable doesn't exist at|playwright install/i,
    diagnosis: {
      summary: "The capture browser isn't installed. This usually happens after Snip updates Playwright.",
      fix: "Retry installs the browser automatically (about a minute, once), then captures again.",
    },
  },
  {
    match: /ERR_NAME_NOT_RESOLVED|ENOTFOUND|getaddrinfo/i,
    diagnosis: { summary: "The site's address couldn't be found.", fix: "Check the URL and your connection, then retry." },
  },
  {
    match: /Timeout \d+ms exceeded|ERR_TIMED_OUT|ERR_CONNECTION_(?:RESET|CLOSED|REFUSED|TIMED_OUT)|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED/i,
    diagnosis: { summary: "The site didn't respond in time or dropped the connection.", fix: "Retry usually works. Slow sites can take a second try." },
  },
  {
    match: /Target page, context or browser has been closed|Browser has been closed|browser has disconnected|Target crashed/i,
    diagnosis: { summary: "The capture browser closed unexpectedly.", fix: "Retry starts a fresh browser." },
  },
]

export function diagnoseCaptureError(error: string | null | undefined): CaptureDiagnosis | null {
  if (!error) return null
  return KNOWN.find((k) => k.match.test(error))?.diagnosis ?? null
}
