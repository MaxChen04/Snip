import { SITE_LABEL_VERSION, siteLabel } from "../shared/labels"

type LabelRow = { id: string; url: string; title: string | null; site_name: string | null; org_name: string | null }

const labelOf = (r: LabelRow) => siteLabel({ url: r.url, title: r.title, siteName: r.site_name, orgName: r.org_name }).name

/**
 * Label the websites whose label is missing or older than SITE_LABEL_VERSION, `limit` at a time, oldest first. Each row is
 * written with its version in one statement, and only if its inputs haven't changed since they were read, so the pass can be
 * cut off anywhere and simply run again. Returns how many it labelled and whether any are left.
 */
export async function relabelSites(db: D1Database, { limit = 200, ids }: { limit?: number; ids?: string[] } = {}) {
  const where = ids ? `id IN (${ids.map(() => "?").join(", ")})` : `name_version < ?`
  const { results } = await db
    .prepare(`SELECT id, url, title, site_name, org_name FROM refs WHERE ${where} ORDER BY created_at, id LIMIT ?`)
    .bind(...(ids ?? [SITE_LABEL_VERSION]), ids ? ids.length : limit)
    .all<LabelRow>()
  if (results.length)
    await db.batch(
      results.map((r) =>
        db
          .prepare(`UPDATE refs SET name = ?, name_version = ? WHERE id = ? AND title IS ? AND site_name IS ? AND org_name IS ?`)
          .bind(labelOf(r), SITE_LABEL_VERSION, r.id, r.title, r.site_name, r.org_name),
      ),
    )
  return { done: results.length, more: !ids && results.length === limit }
}

/** A website's label from its row, using the stored one when it is current. For reads that must never show a stale label. */
export function nameOf(r: Record<string, unknown>): string | null {
  if (typeof r.name === "string" && r.name_version === SITE_LABEL_VERSION) return r.name
  if (typeof r.url !== "string") return typeof r.name === "string" ? r.name : null
  return labelOf({ id: "", url: r.url, title: (r.title as string) ?? null, site_name: (r.site_name as string) ?? null, org_name: (r.org_name as string) ?? null })
}
