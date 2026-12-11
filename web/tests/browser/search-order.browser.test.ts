// A query's gallery reads in search's order: All lists each page where search ranks it, its sections after it, not newest first.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { startApp, until, type App } from "./harness.ts"
import { library, mockLibrary, sectionsOf } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

const lib = library()
// Search ranks an early save first: Judgment's home, then Hone's, though Hone was saved later.
const ranked = [lib.pages.find((p) => p.id === "judgment-p0")!, lib.pages.find((p) => p.id === "hone-p0")!]

async function open(view: "grid") {
  const t = await app.session({ viewport: { width: 1280, height: 800 } })
  const mock = mockLibrary(lib)
  t.on("GET", /^\/api\/(references|pages|sections|animations|images|counts)/, async (req) => {
    if (!req.query.get("q")) return mock(req)
    const ref = (id: string) => lib.references.find((r) => r.id === id)!
    if (req.path === "/api/pages") return { json: { items: ranked.map((p) => ({ ...p, reference: { id: p.referenceId, title: ref(p.referenceId).title, domain: ref(p.referenceId).domain, favicon: null } })), nextCursor: null } }
    if (req.path === "/api/sections") return { json: { items: sectionsOf(ranked, lib.references), nextCursor: null } }
    if (req.path === "/api/counts") return { json: { websites: 2, pages: 2, sections: sectionsOf(ranked, lib.references).length, animations: 0, images: 0 } }
    return { json: { items: [], nextCursor: null } }
  })
  await t.page.addInitScript((v) => localStorage.setItem("rs.view", v), view)
  await t.goto("/?q=warm%20minimal")
  return t
}

const expected = ranked.flatMap((p) => [`page:${p.id}`, ...p.sections.map((_, i) => `section:${p.id}:${i}`)])

test("in Grid, a query's tiles follow search's order: each page, then its sections", async () => {
  const t = await open("grid")
  await t.page.locator("[data-grid]").waitFor()
  const order = async () => t.page.locator("[data-grid] [data-save]").evaluateAll((els) => els.map((e) => e.getAttribute("data-save")))
  await until("the tiles are shown", async () => (await order()).length === expected.length)
  assert.deepEqual(await order(), expected)
  assert.deepEqual(t.consoleErrors, [])
})
