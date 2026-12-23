import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_SCROLL_QUANTIZER, DEFAULT_VIDEO_QUANTIZER, parseQuantizer, resolveScrollQuantizer, resolveVideoQuantizer } from "../src/video"

test("parseQuantizer accepts decimal integers in 0..63 and preserves explicit 0", () => {
  assert.equal(parseQuantizer("0"), 0)
  assert.equal(parseQuantizer(" 0 "), 0)
  assert.equal(parseQuantizer("34"), 34)
  assert.equal(parseQuantizer("38"), 38)
  assert.equal(parseQuantizer(" 42\n"), 42)
  assert.equal(parseQuantizer("63"), 63)
  assert.equal(parseQuantizer("00"), 0)
})

test("parseQuantizer ignores unset, empty, non-integer, and out-of-range values", () => {
  for (const raw of [undefined, "", "   ", "-1", "-0", "64", "999", "38.5", "38.0", "1e1", "0x20", "abc", "NaN", "Infinity", "38px"]) {
    assert.equal(parseQuantizer(raw), undefined, `expected ${JSON.stringify(raw)} to be ignored`)
  }
})

test("resolveVideoQuantizer uses SNIP_VIDEO_QUANTIZER or falls back to default 34", () => {
  assert.equal(DEFAULT_VIDEO_QUANTIZER, 34)
  assert.equal(resolveVideoQuantizer({}), 34)
  assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: "0" }), 0)
  assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: "28" }), 28)
  assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: "63" }), 63)
  // Scroll override must never affect the default video (hover) quantizer.
  assert.equal(resolveVideoQuantizer({ SNIP_SCROLL_QUANTIZER: "42" }), 34)
  assert.equal(resolveVideoQuantizer({ SNIP_SCROLL_QUANTIZER: "0", SNIP_VIDEO_QUANTIZER: "30" }), 30)
  // Invalid values fall back consistently instead of producing NaN or coercing "" to 0.
  for (const raw of ["", "   ", "-1", "64", "38.5", "abc"]) {
    assert.equal(resolveVideoQuantizer({ SNIP_VIDEO_QUANTIZER: raw }), 34, `SNIP_VIDEO_QUANTIZER=${JSON.stringify(raw)}`)
  }
})

test("resolveScrollQuantizer enforces SNIP_SCROLL_QUANTIZER -> SNIP_VIDEO_QUANTIZER -> default 38", () => {
  assert.equal(DEFAULT_SCROLL_QUANTIZER, 38)
  assert.equal(resolveScrollQuantizer({}), 38)
  assert.equal(resolveScrollQuantizer({ SNIP_VIDEO_QUANTIZER: "30" }), 30)
  assert.equal(resolveScrollQuantizer({ SNIP_VIDEO_QUANTIZER: "0" }), 0)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "0", SNIP_VIDEO_QUANTIZER: "42" }), 0)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "42", SNIP_VIDEO_QUANTIZER: "30" }), 42)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "invalid", SNIP_VIDEO_QUANTIZER: "30" }), 30)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "64", SNIP_VIDEO_QUANTIZER: "0" }), 0)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "", SNIP_VIDEO_QUANTIZER: "32" }), 32)
  assert.equal(resolveScrollQuantizer({ SNIP_SCROLL_QUANTIZER: "-5", SNIP_VIDEO_QUANTIZER: "99" }), 38)
})
