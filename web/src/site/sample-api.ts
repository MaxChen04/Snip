// The site build's stand-in for the app's api (vite.site.config.ts points @/lib/api here): the homepage's sample library,
// read-only. Reads answer from the library.json in /site/sample/<version>/, which web/scripts/sample-library.ts exports from one capture;
// saving, capturing and boards answer that they happen in the app. Nothing is written anywhere.
import SAMPLE from "../components/site/sample-library.json"
import * as app from "../lib/api"
import type { Animation, Page, PageAsset, Reference, SiteAsset } from "../lib/api"

export * from "../lib/api"

type Api = typeof app.api
type Detail = { reference: Reference; pages: Page[]; animations: Animation[] }
export type SampleLibrary = { references: Record<string, Detail>; assets: Record<string, PageAsset[]> }

export const IN_APP = "This is a sample library. Saving and capturing happen in the Snip app."

let library: Promise<SampleLibrary> | undefined
export const sampleLibrary = () =>
  (library ??= fetch(SAMPLE.base + "library.json")
    .then((res) => {
      if (!res.ok) throw new app.ApiError(res.status, "Couldn't load the sample library")
      return res.json() as Promise<SampleLibrary>
    })
    .catch((e: unknown) => {
      // A failed read is not kept: the next open reads again.
      library = undefined
      throw e
    }))

const detail = async (id: string) => {
  const d = (await sampleLibrary()).references[id]
  if (!d) throw new app.NotFoundError("Not in the sample library")
  return d
}

const reads: Partial<Api> = {
  reference: async (id) => structuredClone(await detail(id)),
  pageAssets: async (id, section) => {
    const lib = await sampleLibrary()
    const page = Object.values(lib.references).flatMap((d) => d.pages).find((p) => p.id === id)
    const items = lib.assets[id] ?? []
    return { status: page?.assetsStatus ?? null, items: section === undefined ? items : items.filter((a) => a.section === section) }
  },
  referenceAssets: async (id, opts = {}) => {
    const lib = await sampleLibrary()
    const byFile = new Map<string, SiteAsset>()
    for (const page of (await detail(id)).pages)
      for (const a of lib.assets[page.id] ?? []) {
        const file = a.sha256 ?? a.id
        const seen = byFile.get(file)
        if (seen) seen.pages += 1
        else byFile.set(file, { ...a, pages: 1 })
      }
    const all = [...byFile.values()]
    const roles: Partial<Record<SiteAsset["role"], number>> = {}
    for (const a of all) roles[a.role] = (roles[a.role] ?? 0) + 1
    const items = opts.roles ? all.filter((a) => opts.roles!.includes(a.role)) : all
    return { items, total: items.length, nextOffset: null, statuses: {}, roles }
  },
  assetStorage: async () => ({ usedBytes: 0, limitBytes: 1, full: false }),
  collections: async () => [],
  // A website note stays in this tab: it shows saved, and goes when the page does.
  setNotes: async (id, notes) => {
    ;(await detail(id)).reference.notes = notes || null
    return { ok: true }
  },
}

const inApp = () => Promise.reject(new app.ApiError(403, IN_APP))
export const api = Object.fromEntries(Object.keys(app.api).map((name) => [name, reads[name as keyof Api] ?? inApp])) as Api

export const fileUrl = (key: string | null | undefined) => (key ? SAMPLE.base + key : undefined)
