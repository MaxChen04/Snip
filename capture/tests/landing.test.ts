import { test } from "node:test"
import assert from "node:assert/strict"
import { landingOf, registrable, type LandingInput } from "../src/landing"

// A capture that ended somewhere other than the page asked for says where, from the address, title and visible text alone.

const page = (over: Partial<LandingInput>): LandingInput => ({
  requestedUrl: "https://acme.com/pricing", finalUrl: "https://acme.com/pricing", title: "Pricing | Acme",
  text: "Plans for every team. ".repeat(200), textLength: 4400, password: false, ...over,
})

test("the page that was asked for is just that page", () => {
  assert.equal(landingOf(page({})), null)
  assert.equal(landingOf(page({ finalUrl: "https://www.acme.com/pricing" })), null, "www is the same site")
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/plans" })), null, "a same-site move is not a landing")
  assert.equal(landingOf(page({ requestedUrl: "https://acme.com/login", finalUrl: "https://acme.com/login", title: "Sign in", textLength: 300, text: "Sign in", password: true })), null, "a sign-in page that was asked for")
  assert.equal(landingOf(page({ title: "Docs: error handling", text: "An error occurred is what users see when... ".repeat(60) })), null, "a long page that talks about errors")
  assert.equal(landingOf(page({ password: true })), null, "a long page with a password field in its header is not a sign-in page")
  assert.equal(landingOf(page({ finalUrl: "not a url" })), null)
  for (const title of ["404 Media", "500 Global | Venture capital", "401(k) plans | Fidelity", "Oops! Ice Cream Co.", "Not Found: the podcast"])
    assert.equal(landingOf(page({ title })), null, `a long page titled "${title}"`)
  assert.equal(landingOf(page({ requestedUrl: "https://acme.com/get-started", finalUrl: "https://acme.com/signup" })), null, "a long signup page reached from a link")
  assert.equal(landingOf(page({ requestedUrl: "https://acme.com/events", finalUrl: "https://acme.com/events/register" })), null)
  assert.equal(landingOf(page({ requestedUrl: "https://acme.com/docs/authentication", finalUrl: "https://acme.com/docs/auth" })), null)
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/go/pricing" })), null, "two letters that are no language")
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/my/pricing" })), null)
})

test("a sign-in page is told apart by its address, its host, or a password field on a short page", () => {
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/login" })), "sign-in")
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/users/sign_in" })), "sign-in")
  assert.equal(landingOf(page({ finalUrl: "https://accounts.acme.com/" })), "sign-in")
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/app", title: "Acme", text: "Email Password Continue", textLength: 40, password: true })), "sign-in")
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/register", text: "Create your account", textLength: 300 })), "sign-in", "a short register page")
  assert.equal(landingOf(page({ finalUrl: "https://auth0.com/authorize" })), "sign-in", "a sign-in page on another host is still a sign-in page")
})

test("bot checks, consent pages and error pages served as success are named", () => {
  assert.equal(landingOf(page({ title: "Just a moment...", text: "Performing security verification", textLength: 200 })), "bot-wall")
  assert.equal(landingOf(page({ title: "Acme", text: "Verify you are human by completing the action below.", textLength: 120 })), "bot-wall")
  assert.equal(landingOf(page({ title: "Acme", text: "Before you continue to Acme We use cookies and data to...", textLength: 900 })), "consent-wall")
  assert.equal(landingOf(page({ title: "404 Not Found", text: "Not Found", textLength: 9 })), "error")
  assert.equal(landingOf(page({ title: "Page not found | Acme", text: "We couldn't find that page.", textLength: 30 })), "error")
  assert.equal(landingOf(page({ title: "Error 404 - Not Found" })), "error", "a 404 that says so counts however long the page")
  assert.equal(landingOf(page({ title: "Acme", text: "Application error: a client-side exception has occurred", textLength: 60 })), "error")
})

test("another site and a locale version are named, and registrable domains handle two-level suffixes", () => {
  assert.equal(landingOf(page({ finalUrl: "https://acme-store.com/pricing" })), "other-site")
  assert.equal(landingOf(page({ finalUrl: "https://docs.acme.com/pricing" })), null, "a subdomain is the same site")
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/en-us/pricing" })), "locale")
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/de/pricing" })), "locale")
  assert.equal(landingOf(page({ requestedUrl: "https://acme.com/", finalUrl: "https://acme.com/en" })), "locale")
  assert.equal(landingOf(page({ finalUrl: "https://acme.com/blog/pricing" })), null, "only locale segments count")
  assert.equal(registrable("www.bbc.co.uk"), "bbc.co.uk")
  assert.equal(registrable("docs.stripe.com"), "stripe.com")
})
