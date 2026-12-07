import { searchPages } from "../../web/worker/search"
import { migratedDatabase } from "../discovery/load"
import { loadSpellingLibrary, REAL, TYPOS } from "./cases"

// node --import tsx qa/spelling/run.ts
// Searches every case through search_pages and prints what was corrected: real words rewritten (false corrections)
// and misspellings left alone or read as the wrong word (missed typos).

export async function scoreSpelling(database: D1Database) {
  const corrected = async (q: string) => (await searchPages(database, { q, limit: 1 })).corrected[q]
  const falseCorrections: string[] = []
  for (const r of REAL) {
    const fix = await corrected(r.word)
    if (fix) falseCorrections.push(`${r.word} -> ${fix} (${r.kind})`)
  }
  const missed: string[] = []
  const fixed: string[] = []
  for (const t of TYPOS) {
    // A misspelling is handled when it is read as the word meant, or finds the page the word meant finds first (as a page type).
    const [typo, meant] = await Promise.all([searchPages(database, { q: t.typo, limit: 3 }), searchPages(database, { q: t.meant, limit: 3 })])
    const how = typo.corrected[t.typo]
    const same = typo.items.length > 0 && typo.items[0]!.page.id === meant.items[0]?.page.id
    if (how === t.meant || (!how && same)) fixed.push(`${t.typo} -> ${how ?? "page type"}`)
    else missed.push(`${t.typo} -> ${typo.corrected[t.typo] ?? "(none)"}`)
  }
  return { real: REAL.length, falseCorrections, typos: TYPOS.length, missed, fixed }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { mf, database } = await migratedDatabase()
  try {
    await loadSpellingLibrary(database)
    const s = await scoreSpelling(database)
    console.log(`false corrections: ${s.falseCorrections.length}/${s.real}`)
    for (const f of s.falseCorrections) console.log("  " + f)
    console.log(`missed typos: ${s.missed.length}/${s.typos}`)
    for (const m of s.missed) console.log("  " + m)
    console.log(`corrected: ${s.fixed.join(", ")}`)
  } finally {
    await mf.dispose()
  }
}
