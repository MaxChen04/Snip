import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_SCROLL_QUANTIZER, DEFAULT_VIDEO_QUANTIZER, parseQuantizer, resolveScrollQuantizer, resolveVideoQuantizer } from "../src/video"

test("parseQuantizer accepts decimal integers in 0..255 and preserves explicit 0", () => {
  assert.equal(parseQuantizer("0"), 0)
  assert.equal(parseQuantizer(" 0 "), 0)
  assert.equal(parseQuantizer("34"), 34)
  assert.equal(parseQuantizer("38"), 38)
  assert.equal(parseQuantizer("63"), 63)
  assert.equal(parseQuantizer("64"), 64)
  assert.equal(parseQuantizer(" 72\n"), 72)
  assert.equal(parseQuantizer("100"), 100)
  assert.equal(parseQuantizer("255"), 255)
  assert.equal(parseQuantizer("00"), 0)
})

test("parseQuantizer ignores unset, empty, non-integer, and out-of-range values", () => {
  for (const raw of [undefined, "", "   ", "-1", "-0", "256", "999", "38.5", "72.0", "1e1", "0x48", "abc", "NaN", "Infinity", "72px"]) {
    assert.equal(parseQuantizer(raw), undefined, `expected ${JSON.stringify(raw)} to be ignored`)
  }
})

test("resolveVideoQuantizer uses SNIP_VIDEO_QUANTIZER or falls back to default 34", () => {
  assert.equal(DEFAULT_VIDEO_QUANTIZER, 34)
  assert.equal(resolveVideoQuantizer({}), 34)
  assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: "0" }), 0)
  assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: "28" }), 28)
  assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: "64" }), 64)
  assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: "255" }), 255)
  // Scroll override must never affect the default video (hover) quantizer.
  assert.equal(resolveVideoQuantizer({ SNIP_SCROLL_QUANTIZER: "72" }), 34)
  assert.equal(resolveVideoQuantizer({ SNIP_SCROLL_QUANTIZER: "0", SNIP_VIDEO_QUANTIZER: "30" }), 30)
  // Invalid values fall back consistently instead of producing NaN, coercing "" to 0, or wrapping mod 256.
  for (const raw of ["", "   ", "-1", "256", "38.5", "abc"]) {
    assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: raw }), 34, `SNIP_VIDEO_QUANTIZER=${JSON.stringify(raw)}`)
  }
})

test("resolveScrollQuantizer enforces SNIP_SCROLL_QUANTIZER -> SNIP_VIDEO_QUANTIZER -> default 72", () => {
  assert.equal(DEFAULT_SCROLL_QUANTIZER, 72)
  assert.equal(resolveScrollQuantizer({}), 72)
  assert.equal(resolveScrollQuantizer({ SNIP_VIDEO_QUANTIZER: "30" }), 30)
  assert.equal(resolveScrollQuantizer({ SNIP_VIDEO_QUANTIZER: "0" }), 0)
  assert.equal(resolveScrollQuantizer({ SNIP_VIDEO_QUANTIZER: "255" }), 255)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "0", SNIP_VIDEO_QUANTIZER: "72" }), 0)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "64", SNIP_VIDEO_QUANTIZER: "30" }), 64)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "255", SNIP_VIDEO_QUANTIZER: "0" }), 255)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "invalid", SNIP_VIDEO_QUANTIZER: "30" }), 30)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "256", SNIP_VIDEO_QUANTIZER: "0" }), 0)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "-1", SNIP_VIDEO_QUANTIZER: "32" }), 32)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "", SNIP_VIDEO_QUANTIZER: "32" }), 32)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "-5", SNIP_VIDEO_QUANTIZER: "256" }), 72)
})
