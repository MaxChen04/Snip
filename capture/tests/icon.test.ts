import { test } from "node:test"
import assert from "node:assert/strict"
import { iconType } from "../src/capture"

test("a site's icon is recognised by its bytes, not by what the site called it", () => {
  const bytes = (...b: number[]) => Buffer.from(b)
  assert.equal(iconType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))?.ext, "png")
  assert.equal(iconType(bytes(0, 0, 1, 0, 1, 0))?.ext, "ico")
  assert.equal(iconType(Buffer.from("GIF89a"))?.ext, "gif")
  assert.equal(iconType(bytes(0xff, 0xd8, 0xff, 0xe0))?.ext, "jpg")
  assert.equal(iconType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))?.ext, "webp")
  assert.equal(iconType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))?.type, "image/svg+xml")
  assert.equal(iconType(Buffer.from("<svg viewBox='0 0 1 1'/>"))?.ext, "svg")
  // An SVG DOCTYPE before the root, as Flask's icon and SVG 1.1 exports have it, with or without an internal subset.
  const svg11 = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg width="100%" viewBox="0 0 500 500" xmlns="http://www.w3.org/2000/svg"/>'
  assert.equal(iconType(Buffer.from(svg11))?.ext, "svg")
  assert.equal(iconType(Buffer.from('<?xml version="1.0"?>\n<!-- Generator: Adobe Illustrator -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd" [\n<!ENTITY ns_svg "http://www.w3.org/2000/svg">\n]>\n<svg xmlns="&ns_svg;"/>'))?.ext, "svg")
  assert.equal(iconType(Buffer.from("<svg/>"))?.ext, "svg")
  // An HTML page can't pass as an SVG DOCTYPE, and XML's names are case-sensitive.
  assert.equal(iconType(Buffer.from("<!DOCTYPE svg-but-html>\n<html><svg></svg></html>")), null)
  assert.equal(iconType(Buffer.from("<!DOCTYPE svg>\n<html><body><svg></svg></body></html>")), null)
  assert.equal(iconType(Buffer.from("<SVG viewBox='0 0 1 1'/>")), null)
  // A soft 404 served for the icon URL is a page, not an icon, even when it contains inline SVG.
  assert.equal(iconType(Buffer.from("<!doctype html><html><body><svg></svg>Not found</body></html>")), null)
  assert.equal(iconType(Buffer.from("")), null)
})

test("a site's icon bytes can't make the SVG check take long, however many comments or DOCTYPEs they repeat", () => {
  for (const hostile of ["<!---->".repeat(585) + "x", "<!DOCTYPE svg []>".repeat(240) + "x", "<!-- a -->".repeat(400) + "<svg"]) {
    const started = performance.now()
    assert.equal(iconType(Buffer.from(hostile)), null)
    assert.ok(performance.now() - started < 100, `${hostile.slice(0, 20)}... took ${Math.round(performance.now() - started)} ms`)
  }
})
