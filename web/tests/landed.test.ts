import { test } from "node:test"
import assert from "node:assert/strict"
import { isLanded, markLanded, seenLanded } from "../src/lib/landed"

test("a long crawl reported on every poll keeps the same New saves instead of churning", () => {
  const keys = Array.from({ length: 40 }, (_, i) => `page:crawl${i}`)
  markLanded(keys)
  const first = keys.filter(isLanded)
  for (let poll = 0; poll < 4; poll++) markLanded(keys)
  assert.deepEqual(keys.filter(isLanded), first, "the set holds still across polls")
  assert.equal(isLanded("page:crawl39"), true, "the newest page says New")
})

test("a save opened while its capture still polls stays seen", () => {
  markLanded(["page:a", "page:b"])
  seenLanded("page:a")
  markLanded(["page:a", "page:b"])
  assert.equal(isLanded("page:a"), false)
  assert.equal(isLanded("page:b"), true)
})
