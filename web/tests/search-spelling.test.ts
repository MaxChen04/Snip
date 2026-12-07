import assert from "node:assert/strict"
import { test } from "node:test"
import { migratedDatabase } from "../../qa/discovery/load"
import { loadSpellingLibrary } from "../../qa/spelling/cases"
import { scoreSpelling } from "../../qa/spelling/run"
import { search, searchPages } from "../worker/search"

// The library in qa/spelling/cases.ts holds "back" and "worm" but not "black" or "warm", the shape of the owner's
// library where "black" was searched as "back" and "warm" as "worm".

test("a real word is never corrected to a neighbour the library has; misspellings still are", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await loadSpellingLibrary(database)
    const s = await scoreSpelling(database)
    // Brand names are not words: "framer" one letter from "frame" reads as a misspelling, and the pill offers it back.
    assert.deepEqual(s.falseCorrections, ["framer -> frame (brand)", "spline -> spine (brand)", "rive -> river (brand)"])
    // The index stems long words ("navigation" is "navig"), too far in letters from a misspelling of the whole word.
    assert.deepEqual(s.missed, ["navgation -> (none)", "illustartion -> (none)", "integratons -> (none)"])
  } finally {
    await mf.dispose()
  }
})

test("black and warm are searched as typed, and find nothing rather than back and worm", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await loadSpellingLibrary(database)
    for (const q of ["black", "warm", "warm black hero"]) {
      const res = await searchPages(database, { q })
      assert.deepEqual(res.corrected, {}, q)
      assert.ok(!res.items.some((h) => h.reasons.some((r) => /\b(back|worm)\b/.test(r))), `${q} matched back or worm`)
    }
  } finally {
    await mf.dispose()
  }
})

test("a correction reads as the word on the page, and a word in quotes is kept as typed", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await loadSpellingLibrary(database)
    const fixed = await search(database, "webiste delivry")
    assert.deepEqual(fixed.corrected, { webiste: "website", delivry: "delivery" })
    assert.ok(fixed.pages.some((h) => h.reasons.some((r) => /^text: .*\bwebsite\b/.test(r))), "the reason names the word as read, not its stem")
    const typed = await search(database, '"webiste" delivry')
    assert.deepEqual(typed.corrected, { delivry: "delivery" }, "the quoted word is searched as typed")
    assert.deepEqual((await search(database, '"webiste"')).pages, [])
    assert.deepEqual((await search(database, '"webiste delivry"')).corrected, {}, "a quoted phrase is kept as typed")
    assert.deepEqual((await search(database, '"webiste')).corrected, { webiste: "website" }, "a quote never closed keeps nothing")
  } finally {
    await mf.dispose()
  }
})
