// A real library behind the search pill: sites saved in a Miniflare D1 and /api/search, /api/pages and each site's detail answered by
// the Worker itself, so the pill is tested against what the ranker actually returns.
import { migratedDatabase } from "../../../qa/discovery/load"
import type { Reference } from "../../shared/types"
import { app as worker } from "../../worker/app"
import * as db from "../../worker/db"
import type { Req, Reply } from "./harness.ts"

export type LibrarySite = { url: string; title: string; status?: "ready" | "capturing" | "queued"; pages?: { path: string; title: string; body?: string }[] }

export async function realLibrary(sites: LibrarySite[]) {
  const { mf, database, files } = await migratedDatabase()
  const pages = new Map<string, string>()
  const leases = new Map<string, { id: string; lease: string }>()
  // A queued site keeps its job unclaimed, so it is saved after the ones that claim theirs.
  for (const site of [...sites.filter((s) => s.status !== "queued"), ...sites.filter((s) => s.status === "queued")]) {
    const ref = await db.createReference(database, { url: site.url, mode: "crawl" })
    if (site.status === "queued") continue
    const job = (await db.claimJob(database))!
    for (const [ord, p] of (site.pages ?? []).entries()) {
      const id = await db.addPage(database, ref.id, job.lease, {
        url: new URL(p.path, site.url).href, path: p.path, title: p.title, ord, desktopKey: null, desktopThumbKey: null, desktopWidth: null, desktopHeight: null,
        mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null, animations: [],
        text: { body: p.body ?? p.title, headings: [], siteName: null },
      })
      pages.set(new URL(p.path, site.url).href, id!)
    }
    if (site.status === "capturing") leases.set(site.url, { id: ref.id, lease: job.lease })
    if (site.status !== "capturing") await db.completeJob(database, ref.id, job.lease, { title: site.title, description: null, favicon: null, coverKey: null, tokens: null })
  }
  const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max" } as unknown as Env
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  const ask = async (req: Req): Promise<Reply> => {
    const res = await worker.request(`http://localhost${req.path}?${req.query}`, {}, env, ctx)
    return { status: res.status, json: await res.json() }
  }
  const references = (await db.listReferences(database, { sort: "oldest", limit: 100 })).items
  return {
    references,
    /** The site saved at this URL. */
    site: (url: string): Reference => references.find((r) => r.url.replace(/\/$/, "") === url.replace(/\/$/, ""))!,
    /** The id of the page saved at this URL. */
    page: (url: string) => pages.get(url)!,
    /** Puts the website saved at this URL on a board with this id (made if new), as the app would. */
    pin: async (boardId: string, url: string) => {
      await database.prepare("INSERT OR IGNORE INTO collections (id, name, created_at) VALUES (?, ?, '2026-01-01')").bind(boardId, boardId).run()
      await db.setReferenceCollection(database, references.find((r) => r.url.replace(/\/$/, "") === url.replace(/\/$/, ""))!.id, boardId, true)
    },
    /** Finishes the capture of a site saved as capturing, under this title, as the capture agent would. */
    finish: async (url: string, title: string) => {
      const job = leases.get(url)!
      await db.completeJob(database, job.id, job.lease, { title, description: null, favicon: null, coverKey: null, tokens: null })
    },
    /** Renames a saved site, as another writer would. */
    rename: async (url: string, title: string) => {
      const ref = references.find((r) => r.url.replace(/\/$/, "") === url.replace(/\/$/, ""))!
      await database.prepare("UPDATE refs SET title = ?, name = NULL, site_name = NULL WHERE id = ?").bind(title, ref.id).run()
    },
    /** Answers the pill's lookups from this library. */
    serve(t: { on(method: string, path: string | RegExp, h: (req: Req) => Promise<Reply | undefined>): void }) {
      t.on("GET", "/api/search", ask)
      t.on("GET", /^\/api\/references\/[^/]+$/, async (req) => (references.some((r) => req.path.endsWith(`/${r.id}`)) ? ask(req) : undefined))
      t.on("GET", "/api/pages", async (req) => (req.query.get("reference") && req.query.get("path") ? ask(req) : undefined))
    },
    dispose: () => mf.dispose(),
  }
}
