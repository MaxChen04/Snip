import assert from "node:assert/strict"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import type { SearchAll } from "../shared/search-types"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { htmlMeta, pageTags } from "../worker/page-tags"
import { search, searchMatches, searchPages, searchReferences, withSearch } from "../worker/search"
import { backfillSearchMeta, editDistance, SEARCH_INDEX_DROP } from "../worker/search-index"

type FixturePage = { path: string; title: string; headings?: string[]; body: string; snapshot?: string }
type FixtureSite = { url: string; title: string; description?: string; siteName?: string; notes?: string; pages: FixturePage[] }

const SITES: FixtureSite[] = [
  {
    url: "https://stripe.test", title: "Stripe | Financial Infrastructure", siteName: "Stripe", description: "Payments infrastructure for the internet.",
    pages: [
      { path: "/", title: "Stripe | Financial Infrastructure", headings: ["Financial infrastructure to grow your revenue"], body: "Accept payments online. Pay now or in 4 interest-free payments. Pricing Docs Careers" },
      { path: "/pricing", title: "Pricing & Fees | Stripe", headings: ["Pricing built for businesses of all sizes"], body: "Standard pricing: 2.9% + 30c per successful card charge." },
      { path: "/jobs", title: "Jobs | Stripe", headings: ["Open roles"], body: "Join us. Engineering, sales and design roles in Dublin and San Francisco." },
    ],
  },
  {
    url: "https://judgmentlabs.test", title: "Judgment Labs — Find and fix what your agents get wrong", siteName: "Judgment Labs", description: "The evaluation layer for AI agents.",
    pages: [
      { path: "/", title: "Judgment Labs", headings: ["Find and fix what your agents get wrong"], body: "Monitor AI agents in production. Pricing Blog Careers" },
      { path: "/blogs/evals-as-indexes", title: "Searching a billion tokens of agent data — Judgment Labs", headings: ["Searching a billion tokens of agent data"], body: "AI agents produce traces. Meta used tens of thousands of engineered features to personalize recommendations." },
      { path: "/careers/abc", title: "Judgment Labs — Careers — Founding Business Development Representative", headings: ["Founding Business Development Representative"], body: "Help build our outbound sales motion through cold calling, email and LinkedIn outreach." },
    ],
  },
  {
    url: "https://bakery.test", title: "Crumb Bakery", siteName: "Crumb", notes: "warm hero photography",
    pages: [
      { path: "/", title: "Crumb Bakery", body: "Sourdough baked daily. Visit our blog for recipes." },
      { path: "/blog", title: "Blog — Crumb", headings: ["Recipes and stories"], body: "How we bake sourdough. Our story." },
    ],
  },
]

async function capture(database: D1Database, sites: FixtureSite[], files?: R2Bucket, { oldAgent = false } = {}) {
  const pages = new Map<string, string>()
  for (const site of sites) {
    const ref = await db.createReference(database, { url: site.url, mode: "crawl", notes: site.notes ?? null })
    const job = (await db.claimJob(database))!
    for (const [ord, p] of site.pages.entries()) {
      const snapshotKey = p.snapshot ? `refs/${ref.id}/${job.attempt}/p${ord}/snapshot.html` : null
      if (snapshotKey && files) await files.put(snapshotKey, p.snapshot!)
      const id = await db.addPage(database, ref.id, job.lease, {
        url: site.url + p.path, path: p.path, title: p.title, ord, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
        mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey, stylesKey: null, tokens: null, animations: [],
        text: oldAgent ? { body: p.body } : { body: p.body, headings: p.headings ?? [], siteName: site.siteName ?? null },
      })
      pages.set(new URL(site.url).host + p.path, id!)
    }
    await db.completeJob(database, ref.id, job.lease, { title: site.title, description: site.description ?? null, favicon: null, coverKey: null, tokens: null })
  }
  return pages
}

const where = (hits: { reference: { domain: string }; page: { path: string } }[]) => hits.map((h) => h.reference.domain + h.page.path)

test("page types come from the URL, title and first heading", () => {
  assert.deepEqual(pageTags({ url: "https://acme.test/", path: "/", title: "Acme" }), ["homepage"])
  assert.deepEqual(pageTags({ url: "https://acme.test/en-us/pricing", path: "/en-us/pricing", title: "Plans" }), ["pricing"])
  assert.deepEqual(pageTags({ url: "https://acme.test/careers/123", path: "/careers/123", title: "Engineer" }), ["careers", "job-posting"])
  assert.deepEqual(pageTags({ url: "https://docs.acme.test/", path: "/", title: "Acme docs" }), ["homepage", "docs"])
  assert.deepEqual(pageTags({ url: "https://acme.test/blog/launch", path: "/blog/launch", title: "Launch" }), ["blog", "article"])
  assert.deepEqual(pageTags({ url: "https://acme.test/x", path: "/x", title: "Privacy Policy" }), ["legal"])
  assert.equal(editDistance("stirpe", "stripe"), 1)
  assert.equal(editDistance("spotfy", "spotify"), 1)
})

test("a saved snapshot gives the site's name and its headings", () => {
  const meta = htmlMeta(`<html><head><meta property="og:site_name" content="Acme &amp; Co"><style>h1{}</style></head>
    <body><h1 class="x">Simple <b>pricing</b></h1><script>"<h2>no</h2>"</script><h2>FAQ</h2><h3>FAQ</h3><h4>skip</h4></body></html>`)
  assert.deepEqual(meta, { siteName: "Acme & Co", headings: ["Simple pricing", "FAQ"] })
})

test("sites are found by name, misspelled name and domain, start page first", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await capture(database, SITES)
    for (const q of ["stripe", "stirpe", "stripe.test", "Stripe"]) assert.equal(where((await searchPages(database, { q })).items)[0], "stripe.test/", q)
    assert.equal(where((await searchPages(database, { q: "judgement labs" })).items)[0], "judgmentlabs.test/")
    const all = await search(database, "stripe.test")
    assert.equal(all.site?.reference.domain, "stripe.test")
    assert.equal(all.site?.exact, true, "exact domain")
    assert.equal((await search(database, "strip")).site?.exact, false, "a prefix is the closest site, not the site itself")
    assert.equal((await search(database, "figma.com")).site, null, "a site that is not saved")
    const refs = await searchReferences(database, { q: "stirpe" })
    assert.equal(refs.items[0]?.reference.domain, "stripe.test")
    assert.ok(refs.items[0]?.reasons.includes("Stripe"), JSON.stringify(refs.items[0]?.reasons))
  } finally {
    await mf.dispose()
  }
})

test("page types combine with sites and words", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await capture(database, SITES)
    const pricing = (await searchPages(database, { q: "stripe pricing" })).items
    assert.equal(where(pricing)[0], "stripe.test/pricing")
    assert.ok(pricing[0]!.reasons.includes("pricing page"))
    assert.deepEqual(pricing[0]!.page.tags, ["pricing"])
    assert.equal(where((await searchPages(database, { q: "stripe careers" })).items)[0], "stripe.test/jobs", "jobs is a careers page")
    assert.equal(where((await searchPages(database, { q: "carrers" })).items).filter((k) => /jobs|careers/.test(k)).length, 2, "misspelled type word")
    // "AI" is in Judgment's description and text, "blogs" is the blog tag: neither retriever matches both words alone.
    assert.equal(where((await searchPages(database, { q: "AI blogs" })).items)[0], "judgmentlabs.test/blogs/evals-as-indexes")
    assert.equal(where((await searchPages(database, { q: "founding business development representative" })).items)[0], "judgmentlabs.test/careers/abc")
  } finally {
    await mf.dispose()
  }
})

test("misspelled words in a remembered phrase are corrected from the index", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await capture(database, SITES)
    const res = await searchPages(database, { q: "tens of thousnds of engineerd featres" })
    assert.equal(where(res.items)[0], "judgmentlabs.test/blogs/evals-as-indexes")
    assert.equal(res.corrected.thousnds, "thousand")
    assert.match(res.items[0]!.excerpt!, /engineered features/)
  } finally {
    await mf.dispose()
  }
})

test("the index is rebuilt after an export drops it, and follows recaptures", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await capture(database, SITES)
    assert.equal(where((await searchPages(database, { q: "sourdough" })).items)[0], "bakery.test/")
    await database.batch(SEARCH_INDEX_DROP.map((s) => database.prepare(s)))
    assert.equal(where((await searchPages(database, { q: "sourdough" })).items)[0], "bakery.test/")
    const counts = await db.tableCounts(database)
    assert.ok(!Object.keys(counts.tables).some((t) => t.startsWith("search_")), "a move does not count derived search tables")
    const bakery = (await db.listReferences(database, { q: "bakery.test" })).items[0]!
    await db.requeueReference(database, bakery.id)
    assert.equal((await searchPages(database, { q: "sourdough" })).items.length, 0)
    const left = await database.prepare("SELECT (SELECT count(*) FROM search_fts) AS fts, (SELECT count(*) FROM pages) AS pages").first<{ fts: number; pages: number }>()
    assert.equal(left?.fts, left?.pages, "a recaptured page's entry leaves the index with it")
  } finally {
    await mf.dispose()
  }
})

test("pages from before tags are backfilled from their saved HTML, a few at a time", async () => {
  const { mf, database, files } = await migratedDatabase()
  try {
    const html = (h1: string) => `<html><head><meta property="og:site_name" content="Kiln Studio"></head><body><h1>${h1}</h1></body></html>`
    const pages = await capture(database, [{
      url: "https://kiln.test", title: "kiln.test",
      pages: [
        { path: "/", title: "Home", body: "Studio", snapshot: html("Ceramics for everyday tables") },
        { path: "/work", title: "Work", body: "Projects", snapshot: html("Selected commissions") },
      ],
    }], files, { oldAgent: true })
    assert.equal((await searchPages(database, { q: "commissions" })).items.length, 0, "the heading is only in the snapshot")
    assert.deepEqual(await backfillSearchMeta(database, files, { limit: 1 }), { done: 1, more: true })
    assert.deepEqual(await backfillSearchMeta(database, files, { limit: 1 }), { done: 1, more: true })
    assert.deepEqual(await backfillSearchMeta(database, files, { limit: 1 }), { done: 0, more: false }, "nothing left: a rerun is a no-op")
    assert.equal(where((await searchPages(database, { q: "commissions" })).items)[0], "kiln.test/work")
    const ref = await database.prepare("SELECT site_name FROM refs").first<{ site_name: string }>()
    assert.equal(ref?.site_name, "Kiln Studio")
    assert.equal(where((await searchPages(database, { q: "kiln studio" })).items)[0], "kiln.test/")
    const home = await database.prepare("SELECT tags FROM pages WHERE id = ?").bind(pages.get("kiln.test/")).first<{ tags: string }>()
    assert.equal(home?.tags, " homepage ")
  } finally {
    await mf.dispose()
  }
})

test("the app's feeds keep what search matched", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await capture(database, SITES)
    const m = (await searchMatches(database, "stirpe pricing"))!
    const pages = await db.listPages(database, await withSearch(database, { q: "stirpe pricing" }))
    const kept = where(pages.items.map((p) => ({ reference: p.reference, page: p })))
    assert.ok(kept.includes("stripe.test/pricing"))
    assert.ok(kept.every((k) => k.startsWith("stripe.test/")), "pages that cover both words: Stripe's, with pricing in them")
    assert.equal(m.refs.length, 1)
    const refs = await db.listReferences(database, await withSearch(database, { q: "judgement" }))
    assert.deepEqual(refs.items.map((r) => r.domain), ["judgmentlabs.test"])
    assert.equal(await searchMatches(database, "a the"), null, "no searchable words: the feed keeps its plain filter")
  } finally {
    await mf.dispose()
  }
})

test("the search field's call returns the named site, websites and pages", async () => {
  const { mf, database, files } = await migratedDatabase()
  try {
    await capture(database, SITES)
    const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max" } as unknown as Env
    const pending: Promise<unknown>[] = []
    const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {} } as unknown as ExecutionContext
    const res = await app.request("http://localhost/api/search?q=stirpe%20pricing&limit=5", {}, env, ctx)
    assert.equal(res.status, 200)
    const body = (await res.json()) as SearchAll
    assert.equal(body.site?.reference.domain, "stripe.test")
    assert.equal(body.site?.exact, false)
    assert.equal(body.sites[0]?.reference.domain, "stripe.test")
    assert.equal(where(body.pages)[0], "stripe.test/pricing")
    assert.ok(body.pages[0]!.reasons.includes("pricing page"))
    await Promise.all(pending)
  } finally {
    await mf.dispose()
  }
})

test("a pasted link or a very long word is still a search", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await capture(database, SITES)
    const all = await search(database, "https://www.stripe.test/pricing")
    assert.equal(all.site?.exact, true)
    assert.equal(where(all.pages)[0], "stripe.test/pricing")
    assert.deepEqual((await searchPages(database, { q: "x".repeat(80) + " éééééééééééééééééééééééééééééééééééé" })).items, [])
  } finally {
    await mf.dispose()
  }
})

test("a domain's ending is not a search word, so an unsaved domain matches nothing", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await capture(database, SITES)
    const unsaved = await search(database, "figma.test")
    assert.equal(unsaved.site, null)
    assert.deepEqual(unsaved.terms, ["figma"])
    assert.deepEqual(where(unsaved.pages), [])
    const saved = await search(database, "stripe.test")
    assert.equal(saved.site?.exact, true)
    assert.ok(where(saved.pages).every((p) => p.startsWith("stripe.test/")))
    assert.deepEqual((await search(database, "bakery test")).terms, ["bakery", "test"], "an ending typed as its own word still counts")
    assert.deepEqual((await search(database, "bbc.co.uk news")).terms, ["bbc", "new"], "a country ending takes its co with it")
    assert.deepEqual((await search(database, "next.config")).terms, ["next", "config"], "a file name keeps its ending")
  } finally {
    await mf.dispose()
  }
})

for (const order of ["stripe.test first", "stripe.dev first"]) {
  test(`the domain typed is the named site, exact, even with a namesake on another ending (${order})`, async () => {
    const { mf, database } = await migratedDatabase()
    try {
      const dev: FixtureSite = { url: "https://stripe.dev", title: "Stripe Developers", siteName: "Stripe", pages: [{ path: "/", title: "Stripe Developers", body: "Build on Stripe." }] }
      const stripe = SITES[0]!
      await capture(database, order === "stripe.test first" ? [stripe, dev] : [dev, stripe])
      for (const q of ["stripe.test", "STRIPE.TEST", "https://stripe.test/docs"]) {
        const all = await search(database, q)
        assert.equal(all.site?.reference.domain, "stripe.test", q)
        assert.equal(all.site?.exact, true, q)
        assert.equal(all.sites[0]?.reference.domain, "stripe.test", `${q} ranks its own site first`)
      }
      const other = await search(database, "stripe.dev")
      assert.equal(other.site?.reference.domain, "stripe.dev")
      assert.equal(other.site?.exact, true)
    } finally {
      await mf.dispose()
    }
  })
}

test("a typed domain finds its saved site whatever the words or ranking", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    const acme: FixtureSite = { url: "https://acme.test", title: "Acme", pages: [{ path: "/pricing", title: "Linear app pricing plans", body: "Pricing plans for the linear app." }] }
    const x: FixtureSite = { url: "https://x.com", title: "X", pages: [{ path: "/", title: "X", body: "What is happening" }] }
    await capture(database, [acme, x])
    const queued = await db.createReference(database, { url: "https://linear.app", mode: "crawl" })
    for (const q of ["x.com", "https://x.com", "X.COM/home"]) {
      const r = await search(database, q)
      assert.equal(r.site?.reference.domain, "x.com", q)
      assert.equal(r.site?.exact, true, q)
    }
    for (const q of ["linear.app/pricing", "https://linear.app/pricing/plans"]) {
      const r = await search(database, q)
      assert.equal(r.site?.reference.id, queued.id, q)
      assert.equal(r.site?.exact, true, q)
      assert.equal(r.sites.filter((h) => h.reference.id === queued.id).length, 1, q)
    }
    assert.equal((await search(database, "t.co")).site, null, "an unsaved domain is not a site")
    const only = await withSearch(database, { q: "x.com" })
    assert.deepEqual(only.match?.refs.length, 1, "a domain alone lists that site")
    const listed = (await db.listPages(database, only)).items
    assert.ok(listed.length > 0)
    assert.equal(listed.every((p) => p.referenceId === only.match!.refs[0]), true)
    for (const [url, q] of [["http://localhost:3000", "localhost:3000"], ["http://localhost:3000", "http://localhost:3000/docs"], ["http://127.0.0.1:8080", "127.0.0.1:8080"], ["https://münchen.de", "münchen.de"]] as const) {
      const ref = (await db.listReferences(database, { limit: 100 })).items.find((r) => r.url.startsWith(url)) ?? (await db.createReference(database, { url, mode: "crawl" }))
      const r = await search(database, q)
      assert.equal(r.site?.reference.id, ref.id, q)
      assert.equal(r.site?.exact, true, q)
    }
  } finally {
    await mf.dispose()
  }
})

test("with two copies of a site, the named site is the one still capturing", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await capture(database, [SITES[0]!])
    const again = await db.createReference(database, { url: "https://www.stripe.test", mode: "crawl" })
    for (const q of ["stripe.test", "stripe.test/pricing"]) {
      const r = await search(database, q)
      assert.equal(r.site?.reference.id, again.id, q)
      assert.equal(r.site?.exact, true, q)
    }
  } finally {
    await mf.dispose()
  }
})

test("a word on hundreds of pages finds every one of them, in the feeds and across search pages", { timeout: 120_000 }, async () => {
  const { mf, database } = await migratedDatabase()
  try {
    const sites: FixtureSite[] = Array.from({ length: 30 }, (_, s) => ({
      url: `https://shop${s}.test`, title: `Shop ${s}`,
      pages: Array.from({ length: 21 }, (_, o) => ({ path: o ? `/blog/post-${o}` : "/", title: `Widget ${o}`, body: "Our widget catalogue." })),
    }))
    await capture(database, sites)
    const all = async (q: string) => {
      let n = 0
      let cursor: string | null = null
      do {
        const r = await searchPages(database, { q, limit: 100, cursor })
        n += r.items.length
        cursor = r.nextCursor
      } while (cursor)
      return n
    }
    for (const [q, n] of [["widget", 630], ["blog", 600]] as const) {
      assert.equal((await searchMatches(database, q))!.pages.length, n, `feed for ${q}`)
      assert.equal(await all(q), n, `search_pages for ${q}`)
    }
  } finally {
    await mf.dispose()
  }
})
