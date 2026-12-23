// The Snip plugin connects to stable Snip's fixed address. Opened from any other local library (Snip Dev on 5273, a
// dev server), the Connect MCP dialog must not offer it, or an agent would be set up against the wrong library.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { startApp, type App } from "./harness.ts"

let app: App
before(async () => void (app = await startApp()))
after(async () => app?.stop())

test("a local library on another port gets the URL steps but no plugin pointing elsewhere", async () => {
  const t = await app.session({ state: {} })
  await t.goto("/")
  await t.page.getByRole("button", { name: /connect mcp/i }).first().click()
  const dialog = t.page.getByRole("dialog")
  const url = await dialog.getByRole("textbox", { name: "MCP server URL" }).inputValue()
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  assert.notEqual(url, "http://localhost:5173/mcp")
  for (const tab of ["Claude", "Codex", "Antigravity"]) {
    await dialog.getByRole("tab", { name: tab, exact: true }).click()
    const panel = dialog.getByRole("tabpanel", { name: tab, exact: true })
    assert.ok((await panel.innerText()).includes(url), tab + " steps use this library's URL")
    assert.equal(await panel.getByText(/install the .* plugin/i).count(), 0, tab + " offers no plugin for another library")
  }
})
