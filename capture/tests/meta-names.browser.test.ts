import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"

// The names a page declares for its site's label: og:site_name, and the JSON-LD organization at the top level or in an @graph.

const META = readFileSync(new URL("../src/inpage/meta.js", import.meta.url), "utf8")
const ld = (json: unknown) => `<script type="application/ld+json">${JSON.stringify(json)}</script>`

test("meta.js reads the JSON-LD organization's name, whatever shape the JSON-LD has", { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
  try {
    const page = await browser.newPage()
    const read = async (head: string) => {
      await page.setContent(`<!doctype html><html><head><title>T</title>${head}</head><body><h1>H</h1></body></html>`)
      return page.evaluate(`(${META})()`) as Promise<{ orgName: string | null; siteName: string | null }>
    }
    assert.equal((await read(ld({ "@type": "Organization", name: " Acme   Rockets " }))).orgName, "Acme Rockets")
    assert.equal((await read(ld({ "@graph": [{ "@type": "WebPage", name: "Pricing" }, { "@type": ["Thing", "WebSite"], name: "Acme" }] }))).orgName, "Acme")
    assert.equal((await read(ld([{ "@type": "BreadcrumbList", name: "x" }, { "@type": "Corporation", name: "Acme Corp" }]))).orgName, "Acme Corp")
    assert.equal((await read(`<script type="application/ld+json">{not json</script>${ld({ "@type": "LocalBusiness", name: "Cafe" })}`)).orgName, "Cafe", "a broken block is skipped")
    assert.equal((await read(ld({ "@type": "Product", name: "Widget" }))).orgName, null)
    assert.equal((await read(ld({ "@type": "Organization", name: "Johnson &amp; Co &#039;s <b>x</b>" }))).orgName, "Johnson & Co 's <b>x</b>", "entities decoded, markup kept as text")
    const both = await read(`<meta property="og:site_name" content="Acme">`)
    assert.deepEqual([both.siteName, both.orgName], ["Acme", null])
  } finally {
    await browser.close()
  }
})
