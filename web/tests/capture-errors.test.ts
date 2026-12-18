import { test } from "node:test"
import assert from "node:assert/strict"
import { CAPTURE_ERROR_EXAMPLES, CAPTURE_ERROR_RULES, diagnoseCaptureError } from "../shared/capture-errors"

test("known capture errors get a plain-language diagnosis", () => {
  assert.match(diagnoseCaptureError("browserType.launch: Executable doesn't exist at /Users/x/chrome-headless-shell")!.fix, /installs the browser/)
  assert.match(diagnoseCaptureError("page.goto: net::ERR_NAME_NOT_RESOLVED at https://nope.example")!.summary, /address/)
  assert.match(diagnoseCaptureError("page.goto: Timeout 45000ms exceeded.")!.summary, /in time/)
  assert.match(diagnoseCaptureError("Target page, context or browser has been closed")!.fix, /fresh browser/)
  assert.match(diagnoseCaptureError("Browser install failed: Error: Download failed")!.fix, /connection/)
  assert.match(diagnoseCaptureError("Your network blocks www.googletagmanager.com")!.fix, /ad blocker/)
  assert.match(diagnoseCaptureError("intranet.corp is on a private network, and Snip captures only public websites")!.summary, /private network/)
  assert.match(diagnoseCaptureError("Snip doesn't capture private network addresses (www.googletagmanager.com). To capture a local site, set ALLOW_PRIVATE_URLS=true in capture/.env and restart the capture agent.")!.fix, /Retry/)
  for (const k of ["Your network blocks x.com", "x is on a private network, and Snip captures only public websites"]) {
    const d = diagnoseCaptureError(k)!
    assert.doesNotMatch(`${d.summary} ${d.fix}`, /[A-Z]{2,}_[A-Z]|\.env/)
  }
  assert.equal(diagnoseCaptureError(null), null)
})

test("every rule's examples are read by that rule and no earlier one, so each diagnosis a person can be shown has a recorded error", () => {
  CAPTURE_ERROR_RULES.forEach((rule, i) => {
    assert.ok(rule.examples.length > 0, String(rule.match))
    for (const raw of rule.examples) assert.equal(CAPTURE_ERROR_RULES.findIndex((r) => r.match.test(raw)), i, raw)
  })
  const unknown = CAPTURE_ERROR_EXAMPLES.at(-1)!
  assert.equal(CAPTURE_ERROR_RULES.findIndex((r) => r.match.test(unknown)), -1)
})

// The failures of the pre-beta QA run (SNIP-59), as the capture agent recorded them, plus texts the agent records today.
const RECORDED = [
  "page.screenshot: Timeout 30000ms exceeded.",
  "page.goto: Download is starting",
  "This address opens a PDF file, not a web page (dummy.pdf)",
  "This address downloads a file instead of opening a web page (setup.dmg)",
  "The site returned HTTP 401 for the requested page.",
  "The site returned HTTP 403 for the requested page.",
  "The site returned HTTP 404 for the requested page.",
  "The site returned HTTP 429 for the requested page.",
  "The site returned HTTP 503 for the requested page.",
  "The site returned HTTP 400 for the requested page.",
  "Page stopped making progress: Timeout 90000ms exceeded.",
  "Page took too long to capture: Timeout 900000ms exceeded.",
  "page.goto: net::ERR_CERT_DATE_INVALID at https://info.cern.ch/",
  "page.goto: net::ERR_CERT_COMMON_NAME_INVALID at https://wrong.host.badssl.com/",
  "page.goto: Timeout 45000ms exceeded.",
  "page.goto: net::ERR_TOO_MANY_REDIRECTS at https://example.com/",
  "page.goto: net::ERR_EMPTY_RESPONSE at https://example.com/",
  "page.goto: net::ERR_BLOCKED_BY_CLIENT at https://example.com/",
  "No pages could be captured",
  "Something new",
]

test("every recorded failure reads as plain words, with nothing of the browser's internals", () => {
  for (const raw of RECORDED) {
    const d = diagnoseCaptureError(raw)
    const text = `${d.summary} ${d.fix}`
    assert.doesNotMatch(text, /net::|ERR_|page\.\w+|locator\.|Timeout \d+ms|Playwright|\d{4,}ms/, raw)
    assert.match(d.summary, /\.$/, raw)
  }
})

test("a screenshot or capture timeout is the capture browser's, not the site's", () => {
  const site = diagnoseCaptureError("page.goto: Timeout 45000ms exceeded.").summary
  assert.match(site, /site didn't respond/)
  for (const raw of ["page.screenshot: Timeout 30000ms exceeded.", "Page took too long to capture: Timeout 900000ms exceeded."]) {
    const d = diagnoseCaptureError(raw)
    assert.match(d.summary, /capture browser/, raw)
    assert.doesNotMatch(d.summary, /didn't respond|dropped the connection/, raw)
  }
  assert.notEqual(diagnoseCaptureError("Page stopped making progress: Timeout 90000ms exceeded.").summary, site)
})

test("a PDF or download says so and offers no retry", () => {
  for (const raw of ["page.goto: Download is starting", "This address opens a PDF file, not a web page (dummy.pdf)"]) {
    const d = diagnoseCaptureError(raw)
    assert.match(d.summary, /PDF|downloads a file/, raw)
    assert.equal(d.retry, false, raw)
  }
  assert.match(diagnoseCaptureError("This address opens a PDF file, not a web page (dummy.pdf)").summary, /PDF/)
})

test("HTTP refusals and certificates say what the person can do, and Retry is offered only where it can help", () => {
  assert.equal(diagnoseCaptureError("The site returned HTTP 403 for the requested page.").retry, false)
  assert.match(diagnoseCaptureError("The site returned HTTP 403 for the requested page.").fix, /automated browsers/)
  assert.equal(diagnoseCaptureError("The site returned HTTP 429 for the requested page.").retry, true)
  assert.equal(diagnoseCaptureError("The site returned HTTP 503 for the requested page.").retry, true)
  assert.equal(diagnoseCaptureError("The site returned HTTP 404 for the requested page.").retry, false)
  const cert = diagnoseCaptureError("page.goto: net::ERR_CERT_DATE_INVALID at https://info.cern.ch/")
  assert.match(cert.summary, /certificate has expired/)
  assert.doesNotMatch(cert.fix, /http:/)
  assert.equal(cert.retry, false)
})
