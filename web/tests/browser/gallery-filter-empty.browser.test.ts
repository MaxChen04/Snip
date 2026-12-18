// A dock filter narrows the gallery: its caption counts what the filter shows, and a filter with nothing in it says so with
// the way back to All saves, in Canvas and Grid alike.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { startApp, until, type App } from "./harness.ts"
import { library, mockLibrary } from "./site-library.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

/** A library with pages and images but no sections. */
async function open(path: string) {
  const lib = library()
  lib.pages = lib.pages.map((p) => ({ ...p, sections: [] }))
  const t = await app.session()
  const mock = mockLibrary(lib)
  t.on("GET", /^\/api\/(references|pages|sections|animations|images|counts)$/, mock)
  t.on("GET", /^\/api\/references\/[^/]+$/, mock)
  await t.goto(path)
  await t.page.getByRole("toolbar", { name: "Filter saves" }).waitFor()
  return { t, page: t.page, lib }
}

test("in Grid, the caption counts the filter's saves, not the whole library", async () => {
  const { page, lib } = await open("/?filter=images")
  await page.getByRole("button", { name: "Grid", exact: true }).click()
  await page.getByText(`${lib.images.length} images · newest first`, { exact: true }).waitFor()
  assert.equal(await page.getByText(/\d+ saved · newest first/).count(), 0)
  // The dock names each filter's count: the caption says the same number.
  const dock = page.getByRole("toolbar", { name: "Filter saves" })
  const countIn = async (name: string) => Number((await dock.getByRole("button", { name: new RegExp(`^${name}, \\d+$`) }).getAttribute("aria-label"))!.split(", ")[1])
  await dock.getByRole("button", { name: /^Pages/ }).click()
  await page.getByText(`${await countIn("Pages")} pages · newest first`, { exact: true }).waitFor()
  await dock.getByRole("button", { name: /^All/ }).click()
  await page.getByText(`${await countIn("All")} saved · newest first`, { exact: true }).waitFor()
})

for (const view of ["Canvas", "Grid"] as const) {
  test(`${view}: a filter with nothing in it says so, and Show all saves goes back to everything`, async () => {
    const { page } = await open("/?filter=sections")
    await page.getByRole("button", { name: view, exact: true }).click()
    await page.getByText("No sections saved yet", { exact: true }).waitFor()
    await page.getByRole("button", { name: "Show all saves" }).click()
    await until("back to All saves", () => new URL(page.url()).searchParams.get("filter") === null)
    await page.getByText("No sections saved yet").waitFor({ state: "detached" })
  })
}
