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

test("a site's name, a page type or a path word read through a typo says so, and in quotes is searched as typed", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await loadSpellingLibrary(database)
    const name = await search(database, "kilm")
    assert.deepEqual(name.corrected, { kilm: "kiln" })
    assert.equal(name.site?.reference.domain, "kiln.test")
    const asTyped = await search(database, '"kilm"')
    assert.deepEqual(asTyped.corrected, {})
    assert.equal(asTyped.site, null, "a quoted word is not read as a site's name")
    assert.deepEqual((await search(database, "judgemnt tmpo")).corrected.tmpo, "tempo", "a misspelt name among other words")

    const type = await search(database, "pricng")
    assert.deepEqual(type.corrected, { pricng: "pricing" })
    assert.equal(type.pages[0]?.page.path, "/pricing")
    const typeAsTyped = await search(database, '"pricng"')
    assert.deepEqual(typeAsTyped.corrected, {})
    assert.deepEqual(typeAsTyped.pages, [], "a quoted word is not read as a page type")

    // A site's name tolerates typos even from a real word ("judgement" for Judgment Labs), so the reading is shown.
    const word = await search(database, "fork")
    assert.deepEqual(word.corrected, { fork: "folk" })
    assert.equal(word.site?.reference.domain, "folk.test")
    assert.deepEqual((await search(database, '"fork"')).corrected, {})

    const path = await search(database, "manifsto")
    assert.deepEqual(path.corrected, { manifsto: "manifesto" })
    assert.equal(path.pages[0]?.page.path, "/manifesto")
  } finally {
    await mf.dispose()
  }
})

test("a word matched as typed shows no correction: a name or page type it starts", async () => {
  const { mf, database } = await migratedDatabase()
  try {
    await loadSpellingLibrary(database)
    for (const [q, domain] of [["kil", "kiln.test"], ["kiln", "kiln.test"], ["folk", "folk.test"]] as const) {
      const res = await search(database, q)
      assert.deepEqual(res.corrected, {}, q)
      assert.equal(res.site?.reference.domain, domain, q)
    }
    const typing = await search(database, "pricin")
    assert.deepEqual(typing.corrected, {}, "a page type still being typed")
    assert.equal(typing.pages[0]?.page.path, "/pricing")
  } finally {
    await mf.dispose()
  }
})
