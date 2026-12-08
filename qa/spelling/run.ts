import { searchPages } from "../../web/worker/search"
import { migratedDatabase } from "../discovery/load"
import { loadSpellingLibrary, NAME_TYPOS, REAL, TYPOS } from "./cases"

// node --import tsx qa/spelling/run.ts
// Searches every case through search_pages and prints what was corrected: real words rewritten (false corrections)
// and misspellings left alone, read as the wrong word or corrected without saying so (missed typos).

export async function scoreSpelling(database: D1Database) {
  const corrected = async (q: string) => (await searchPages(database, { q, limit: 1 })).corrected[q]
  const falseCorrections: string[] = []
  for (const r of REAL) {
    const fix = await corrected(r.word)
    if (fix) falseCorrections.push(`${r.word} -> ${fix} (${r.kind})`)
  }
  const missed: string[] = []
  const fixed: string[] = []
  for (const t of [...TYPOS, ...NAME_TYPOS]) {
    // Handled when it is read as the word meant and says so. Finding the right page without saying so is a silent correction.
    const how = await corrected(t.typo)
    if (how === t.meant) fixed.push(`${t.typo} -> ${how}`)
    else missed.push(`${t.typo} -> ${how ?? "(none)"}`)
  }
  return { real: REAL.length, falseCorrections, typos: TYPOS.length + NAME_TYPOS.length, missed, fixed }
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
