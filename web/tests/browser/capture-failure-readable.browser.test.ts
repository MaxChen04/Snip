// A failed capture's card says what happened in full, wrapped, at the app's default window width and at its minimum, so
// nothing of the reason hides behind an ellipsis or a hover, and the raw error is never on the page.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { CAPTURE_ERROR_EXAMPLES, diagnoseCaptureError } from "../../shared/capture-errors.ts"
import { reference, startApp, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

// desktop/main.cjs: the main window opens at 1280 wide and can be made no narrower than 720.
const WIDTHS = [1280, 720]

/** One recorded error for each distinct summary. */
const errors = [...new Map(CAPTURE_ERROR_EXAMPLES.map((e) => [diagnoseCaptureError(e).summary, e])).values()]

for (const width of WIDTHS) {
  test(`every failure summary reads in full on the capture card at ${width} px`, async () => {
    let failed = reference({ id: "ref1", status: "failed" })
    const t = await app.session({ viewport: { width, height: 800 } })
    // Adopted as waiting when the app loads, then read as failed: the card shows its receipt.
    t.on("GET", "/api/references", (req) => (req.query.get("status") === "queued" ? { json: { items: [{ ...failed, status: "queued" }], nextCursor: null } } : undefined))
    t.on("GET", "/api/references/ref1", () => ({ json: { reference: failed, pages: [], animations: [] } }))
    for (const error of errors) {
      failed = reference({ id: "ref1", status: "failed", error, progress: null, coverKey: null })
      const { summary } = diagnoseCaptureError(error)
      await t.goto("/")
      const text = t.page.locator("[data-capture-status]").getByText(summary, { exact: true })
      await text.waitFor()
      const fits = await text.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const card = el.closest("[data-capture-status]")!.getBoundingClientRect()
        return { clipped: el.scrollWidth > el.clientWidth + 1, inside: r.left >= card.left && r.right <= card.right && r.bottom <= card.bottom, onScreen: r.right <= innerWidth }
      })
      assert.deepEqual(fits, { clipped: false, inside: true, onScreen: true }, `${width} px: ${summary}`)
      // Nor is the raw error anywhere on the page, a tooltip included.
      assert.ok(!(await t.page.content()).includes(error), `raw error shown: ${error}`)
    }
  })
}
