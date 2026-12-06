import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import type { PageUpload, Reference, SectionItem } from "../shared/types"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { applyMigrations } from "./helpers/d1"
import { isPlaceholderTitle, pageLabel, SITE_LABEL_VERSION, siteLabel, siteNameOf, surfaceOf } from "../shared/labels"
import { relabelSites } from "../worker/site-labels"

// What Snip calls a website and its pages: deterministic, from what the capture read, never a wall's words or a tagline.

test("a website is called by the name it declares when that agrees with its address", () => {
  const cases: [Parameters<typeof siteLabel>[0], string, string][] = [
    [{ url: "https://stripe.com", title: "Stripe | Financial Infrastructure to Grow Your Revenue", orgName: "Stripe" }, "Stripe", "org"],
    [{ url: "https://www.nike.com", title: "Nike. Just Do It. Nike.com", siteName: "Nike.com", orgName: "Nike" }, "Nike", "org"],
    [{ url: "https://www.shopify.com", title: "Shopify: The All-in-One Commerce Platform", siteName: "Shopify" }, "Shopify", "site-name"],
    [{ url: "https://www.booking.com", title: "Booking.com | Official site", orgName: "Booking.com" }, "Booking.com", "org"],
    [{ url: "https://zoom.us", finalUrl: "https://www.zoom.com/", title: "One platform to connect | Zoom", orgName: "Zoom Communications" }, "Zoom", "org"],
    [{ url: "https://www.python.org", title: "Welcome to Python.org", siteName: "Python.org" }, "Python.org", "site-name"],
    // A declared name that is someone else's (a hosting platform's) loses to the title's own segment.
    [{ url: "https://www.anthropic.com", title: "Home \\ Anthropic" }, "Anthropic", "title"],
    [{ url: "https://www.netflix.com", title: "Netflix - Watch TV Shows Online, Watch Movies Online" }, "Netflix", "title"],
    [{ url: "https://www.microsoft.com", title: "Microsoft – AI, Cloud, Productivity, Computing, Gaming & Apps" }, "Microsoft", "title"],
    [{ url: "https://kubernetes.io", title: "Kubernetes" }, "Kubernetes", "title"],
    [{ url: "https://www.gov.uk", title: "Welcome to GOV.UK" }, "GOV.UK", "title"],
    [{ url: "https://www.josh.com", title: "Josh W. Comeau" }, "Josh W. Comeau", "title"],
    // Walls, errors and empty titles are never the name: the address is.
    [{ url: "https://www.lego.com", title: "Just a moment..." }, "lego.com", "address"],
    [{ url: "https://www.sony.com", title: "Access Denied" }, "sony.com", "address"],
    [{ url: "https://www.cnn.com", title: null }, "cnn.com", "address"],
    [{ url: "https://www.medium.com", title: "Attention Required! | Cloudflare" }, "medium.com", "address"],
    // A site that moved to another domain is called what it calls itself there.
    [{ url: "https://godly.website", finalUrl: "https://recent.design/", title: "Recent — Design Inspiration" }, "Recent", "title"],
    // A tagline-only title that never names the site is not a name.
    [{ url: "https://www.example-brand.com", title: "Design Inspiration for Everyone" }, "example-brand.com", "address"],
    [{ url: "https://dashboard.stripe.com", title: "Stripe Login | Sign in to the Stripe Dashboard" }, "Stripe", "title"],
  ]
  for (const [input, name, source] of cases) assert.deepEqual(siteLabel(input), { name, source }, JSON.stringify(input))
})

test("a site on a hosting platform is named for itself, and names keep their ampersands", () => {
  assert.equal(siteLabel({ url: "https://garymarcus.substack.com", title: "Marcus on AI | Gary Marcus | Substack", siteName: "Marcus on AI" }).name, "Gary Marcus")
  assert.equal(siteLabel({ url: "https://acme.webflow.io", title: "Acme Rockets | Webflow" }).name, "Acme Rockets")
  assert.equal(siteLabel({ url: "https://foo.substack.com", title: "Substack" }).name, "foo.substack.com", "the platform's name is not the site's")
  assert.equal(siteLabel({ url: "https://www.webflow.io", title: "Webflow" }).name, "Webflow", "the platform's own site is still the platform")
  assert.equal(siteLabel({ url: "https://johnsonandco.com", title: "Johnson & Co" , orgName: "Johnson & Co" }).name, "Johnson & Co")
  assert.equal(siteLabel({ url: "https://acme.com", title: "Acme Inc." }).name, "Acme")
  assert.equal(siteLabel({ url: "http://localhost:5173", title: "Vite + React" }).name, "localhost")
  assert.equal(siteLabel({ url: "https://stripe.com", title: "https://stripe.com" }).name, "stripe.com", "a page saved under its URL for want of a title is named by its address")
  assert.equal(siteLabel({ url: "https://www.booking.com", title: "Booking.com" }).name, "Booking", "a name that looks like an address is still a name, not a placeholder")
})

test("wall, error and placeholder titles are recognised", () => {
  for (const t of ["Just a moment...", "Access Denied", "404 Not Found", "Page not found", "Bot or Not?", "", "  ", null, "Home", "React App", "Loading…", "Error", "Blocked", "Forbidden", "Blocked - Indeed.com"])
    assert.equal(isPlaceholderTitle(t), true, String(t))
  for (const t of ["Stripe", "Homebrew", "Access Control | Okta", "Errors and warnings", "Error handling in Rust", "Blocked domains in Pi-hole", "Forbidden Planet"]) assert.equal(isPlaceholderTitle(t), false, t)
})

test("a site's app, docs and other hosts read as parts of the same site, not as a second site of the same name", () => {
  const notion = siteLabel({ url: "https://www.notion.com", title: "Notion: The AI workspace that works for you.", siteName: "Notion" }).name
  const app = siteLabel({ url: "https://app.notion.com", title: "Home | Notion", siteName: "Notion" }).name
  assert.equal(notion, "Notion")
  assert.equal(app, "Notion", "the label chain names the brand on either host")
  assert.equal(siteNameOf({ name: notion, domain: "www.notion.com" }), "Notion")
  assert.equal(siteNameOf({ name: app, domain: "app.notion.com" }), "Notion · App")
  assert.equal(siteNameOf({ name: "Stripe", domain: "dashboard.stripe.com" }), "Stripe · App")
  assert.equal(siteNameOf({ name: "Stripe Docs", domain: "docs.stripe.com" }), "Stripe Docs", "a label that says it already")
  assert.equal(siteNameOf({ name: "docs.example.com", domain: "docs.example.com" }), "docs.example.com", "an address label already shows its host")
  assert.equal(siteNameOf({ name: null, domain: "app.example.com" }), "app.example.com")
  assert.equal(siteNameOf({ name: "BBC", domain: "www.bbc.co.uk" }), "BBC")
  assert.equal(siteNameOf({ name: "Wikipedia", domain: "en.wikipedia.org" }), "Wikipedia", "a language host is not a part of the site")
  assert.deepEqual(["app.linear.app", "help.figma.com", "status.openai.com", "careers.google.com", "shop.lego.com", "linear.app", "www.app.com", "api.github.com", "dev.azure.com", "docs.acme.webflow.io", "acme.webflow.io"].map(surfaceOf),
    ["App", "Help", "Status", "Careers", "Store", null, null, null, null, "Docs", null])
  // A name that contains the part's word is not a name that says it.
  assert.equal(siteNameOf({ name: "WhatsApp", domain: "web.whatsapp.com" }), "WhatsApp · App")
  assert.equal(siteNameOf({ name: "Apple", domain: "apps.apple.com" }), "Apple · App")
  assert.equal(siteNameOf({ name: "Blogger", domain: "blog.blogger.com" }), "Blogger · Blog")
  // A name that says it in other words is left alone.
  assert.equal(siteNameOf({ name: "Stripe Dashboard", domain: "dashboard.stripe.com" }), "Stripe Dashboard")
  assert.equal(siteNameOf({ name: "Google Accounts", domain: "accounts.google.com" }), "Google Accounts")
  assert.equal(siteNameOf({ name: "Stripe Documentation", domain: "docs.stripe.com" }), "Stripe Documentation")
  assert.equal(siteNameOf({ name: "LEGO Shop", domain: "shop.lego.com" }), "LEGO Shop")
})

test("a page is labelled by its title without the site's name, else its path", () => {
  const uber = { name: "Uber", domain: "www.uber.com" }
  assert.equal(pageLabel({ title: "About Us | Uber", path: "/about" }, uber), "About Us")
  assert.equal(pageLabel({ title: "Pricing – Linear", path: "/pricing" }, { name: "Linear", domain: "linear.app" }), "Pricing")
  assert.equal(pageLabel({ title: "React Blog – React", path: "/blog" }, { name: "React", domain: "react.dev" }), "React Blog")
  assert.equal(pageLabel({ title: "Just a moment...", path: "/careers/open-roles" }, uber), "Open roles")
  assert.equal(pageLabel({ title: null, path: "/" }, uber), "Uber")
  assert.equal(pageLabel({ title: "Uber", path: "/" }, uber), "Uber", "a title that only names the site falls back to the site")
  assert.equal(pageLabel({ title: "", path: "/caf%C3%A9-menu" }, uber), "Café menu")
  assert.equal(pageLabel({ title: "", path: "/%E0%A4" }, uber), "%E0%A4", "a broken escape is shown as it is")
  assert.equal(siteNameOf({ name: null, domain: "www.example.com" }), "example.com")
  assert.equal(siteNameOf({ name: "Example", domain: "www.example.com" }), "Example")
})

const upload = (ord: number, extra: Record<string, unknown> = {}) => ({
  url: `https://zoom.us/${ord ? ord : ""}`, path: `/${ord ? ord : ""}`, title: `Page ${ord}`, ord,
  desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null, mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null,
  snapshotKey: null, stylesKey: null, tokens: null, animations: [], ...extra,
}) as PageUpload

test("a website is labelled when its capture finishes, and saved websites are relabelled in batches that can stop anywhere", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  try {
    const database = (await mf.getD1Database("DB")) as unknown as D1Database
    await applyMigrations(database)
    const env = { DB: database, SESSION_SECRET: "test-secret", DEV_LOGIN: "max", CAPTURE_TOKEN: "test-token" } as unknown as Env
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
    const read = async <T>(path: string) => (await app.request(`http://localhost${path}`, {}, env, ctx)).json() as Promise<T>

    // A capture through the agent API: the JSON-LD name arrives with the first page; the label is there when it completes.
    const ref = await db.createReference(database, { url: "https://zoom.us", mode: "single" })
    const job = (await db.claimJob(database))!
    const agent = (path: string, body: unknown) => app.request(`https://snip.test/agent/jobs/${ref.id}/${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { authorization: "Bearer test-token", "content-type": "application/json", "x-snip-capture-protocol": "4", "x-snip-capture-lease": job.lease } }, env, ctx)
    assert.equal((await agent("pages", upload(0, { title: "One platform to connect | Zoom", text: { body: "", orgName: "  Zoom   Communications " }, sections: [{ kind: "section", label: "Hero", y: 0, height: 100, key: `refs/${ref.id}/${job.attempt}/hero.jpg` }] }))).status, 200)
    assert.equal((await agent("complete", { title: "One platform to connect | Zoom", description: null, favicon: null, coverKey: null, tokens: null })).status, 200)
    const row = await database.prepare("SELECT org_name, name, name_version FROM refs WHERE id = ?").bind(ref.id).first()
    assert.deepEqual(row, { org_name: "Zoom Communications", name: "Zoom", name_version: SITE_LABEL_VERSION })
    const { reference } = await read<{ reference: Reference }>(`/api/references/${ref.id}`)
    assert.equal(reference.name, "Zoom")
    // Feeds that carry a page's website say its label too, so a tile never names the site from less than the server knows.
    const sections = await read<{ items: SectionItem[] }>(`/api/sections`)
    assert.equal(sections.items[0]!.reference.name, "Zoom")

    // Saved websites from before labels: the pass labels them a batch at a time, and running it again changes nothing.
    const titles = ["Just a moment...", "Pricing | Acme", "Netflix - Watch TV Shows Online", null]
    const domains = ["lego.com", "acme.com", "netflix.com", "cnn.com"]
    for (let i = 0; i < titles.length; i++) {
      const r = await db.createReference(database, { url: `https://www.${domains[i]}`, mode: "single" })
      await database.prepare("UPDATE refs SET title = ?, status = 'ready' WHERE id = ?").bind(titles[i], r.id).run()
    }
    assert.deepEqual(await relabelSites(database, { limit: 2 }), { done: 2, more: true })
    assert.deepEqual(await relabelSites(database, { limit: 2 }), { done: 2, more: true })
    assert.deepEqual(await relabelSites(database, { limit: 2 }), { done: 0, more: false })
    const names = await database.prepare("SELECT domain, name FROM refs WHERE domain != 'zoom.us' ORDER BY domain").all<{ domain: string; name: string }>()
    assert.deepEqual(names.results.map((r) => r.name), ["Acme", "cnn.com", "lego.com", "Netflix"])

    // A label is only written over inputs it was computed from: a title, declared name or org name that changes between the pass
    // reading a row and writing its label leaves the row for the next pass.
    const acme = (await database.prepare("SELECT id FROM refs WHERE domain = 'acme.com'").first<{ id: string }>())!.id
    for (const column of ["title", "site_name", "org_name"]) {
      await database.prepare("UPDATE refs SET name = 'before', name_version = 0 WHERE id = ?").bind(acme).run()
      const racing = new Proxy(database, {
        get: (target, key) => key === "batch"
          ? async (statements: D1PreparedStatement[]) => {
            await target.prepare(`UPDATE refs SET ${column} = 'Acme Rockets — Home' WHERE id = ?`).bind(acme).run()
            return target.batch(statements)
          }
          : Reflect.get(target, key, target),
      }) as D1Database
      await relabelSites(racing, { ids: [acme] })
      const after = await database.prepare("SELECT name, name_version FROM refs WHERE id = ?").bind(acme).first()
      assert.deepEqual(after, { name: "before", name_version: 0 }, `a ${column} changed mid-pass is not labelled over`)
    }
    await database.prepare("UPDATE refs SET site_name = NULL, org_name = NULL WHERE id = ?").bind(acme).run()
    // Reads never show a stale label, and the website list sorts by it.
    const list = await read<{ items: Reference[] }>(`/api/references?sort=name`)
    assert.equal(list.items.find((r) => r.id === acme)!.name, "Acme Rockets")
    assert.deepEqual(list.items.map((r) => siteNameOf(r)), ["Acme Rockets", "cnn.com", "lego.com", "Netflix", "Zoom"])
  } finally {
    await mf.dispose()
  }
})
