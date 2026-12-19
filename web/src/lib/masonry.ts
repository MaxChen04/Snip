// Pure leftmost-shortest-column placement shared by grid masonry and board auto-placement.
// Free of `@/` imports so Node unit tests can import it directly.

/**
 * Places items sequentially into the shortest column so far (ties broken leftmost).
 * Returns each item's `{ column, top }` and the tallest column's height without trailing `gap`.
 */
export function placeInShortestColumns(itemHeights: readonly number[], columns: number, gap: number) {
  const heights = new Array<number>(Math.max(1, columns)).fill(0)
  const at = itemHeights.map((h) => {
    const column = heights.indexOf(Math.min(...heights))
    const top = heights[column]!
    heights[column] = top + h + gap
    return { column, top }
  })
  return { at, height: Math.max(0, Math.max(...heights) - gap) }
}
