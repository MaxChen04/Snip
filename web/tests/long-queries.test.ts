// Whatever search sends the gallery, the Worker answers: D1 refuses LIKE patterns over 50 bytes, so a long query (a pasted list
// of links, a long title) must never reach one.
import { test } from "node:test"
import assert from "node:assert/strict"
import { migratedDatabase } from "../../qa/discovery/load"
import { app } from "../worker/app"
import * as db from "../worker/db"

const LINKS = [
  "https://apod.nasa.gov/apod/astropix.html",
  "https://webglsamples.org/aquarium/aquarium.html",
  "https://www.pexels.com/",
  "https://www.smashingmagazine.com/",
  "https://vimeo.com/76979871",
  "https://www.reuters.com/world/",
  "https://www.lemonde.fr/international/",
  "https://www.aljazeera.net/news/",
].join(" ")

test("gallery feeds and counts answer a long query instead of failing", async () => {
  const { mf, database, files } = await migratedDatabase()
  try {
    const ref = await db.createReference(database, { url: "https://www.smashingmagazine.com/", mode: "single" })
    const job = (await db.claimJob(database))!
    await db.addPage(database, ref.id, job.lease, {
      url: "https://www.smashingmagazine.com/", path: "/", title: "Smashing Magazine", ord: 0, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null,
      animations: [{ kind: "scroll", label: "scroll", selector: null, viewport: "desktop", gifKey: "a/scroll.webm", width: 720, height: 450, sheetKey: null, meta: null }],
    })
    await db.completeJob(database, ref.id, job.lease, { title: "Smashing Magazine", description: null, favicon: null, coverKey: null, tokens: null })
    await database.prepare("INSERT INTO images (id, title, file_key, thumb_key, width, height, mime, created_at) VALUES ('img1', 'Smashing poster', 'k', 't', 10, 10, 'image/png', '2026-01-01')").run()
    const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max" } as unknown as Env
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
    const get = (path: string) => app.request(`http://localhost${path}`, {}, env, ctx)

    const long = `Smashing ${"a".repeat(60)}`
    for (const q of [LINKS, long, "x".repeat(300)]) {
      for (const path of ["/api/counts", "/api/images", "/api/sections", "/api/references", "/api/pages", "/api/animations"]) {
        const res = await get(`${path}?q=${encodeURIComponent(q)}`)
        assert.equal(res.status, 200, `${path} with a ${q.length}-character query: ${res.status} ${await res.clone().text()}`)
      }
    }
    // Short words still find what they name, in any ASCII case, and a typed % or _ is a character, not a wildcard.
    const counts = async (q: string) => (await (await get(`/api/counts?q=${encodeURIComponent(q)}`)).json()) as { images: number }
    assert.equal((await counts("POSTER")).images, 1)
    assert.equal((await counts("smash%poster")).images, 0)
    assert.equal((await counts("Smashing_poster")).images, 0)
  } finally {
    await mf.dispose()
  }
})
