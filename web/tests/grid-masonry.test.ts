import { test } from "node:test"
import assert from "node:assert/strict"
import { masonry } from "../src/lib/prefs"

test("Grid masonry fills the top row left to right before stacking", () => {
  const { at } = masonry([1, 2, 0.5, 1, 1.5, 1], 4, 100, 16)
  assert.deepEqual(at.slice(0, 4), [{ column: 0, top: 0 }, { column: 1, top: 0 }, { column: 2, top: 0 }, { column: 3, top: 0 }])
  // The fifth goes under the shortest column: column 1 (a 2:1 tile, 50 tall).
  assert.deepEqual(at[4], { column: 1, top: 66 })
})

test("Grid masonry reports the tallest column without a trailing gap", () => {
  assert.equal(masonry([1, 1, 1], 2, 100, 16).height, 216)
  assert.equal(masonry([], 3, 100, 16).height, 0)
})
