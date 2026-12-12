import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import { applyMigrations } from "./helpers/d1"
import { IMAGE_TYPE_NAMES } from "../shared/image-types"

// The upload error names the formats from the same list the file picker, the search row and the docs read.
test("an upload Snip can't read is refused with every accepted format named", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  try {
    const database = (await mf.getD1Database("DB")) as unknown as D1Database
    await applyMigrations(database)
    const env = { DB: database, FILES: await mf.getR2Bucket("FILES"), SESSION_SECRET: "test-secret", DEV_LOGIN: "max" } as unknown as Env
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
    const form = new FormData()
    form.set("file", new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"], { type: "image/svg+xml" }), "logo.svg")
    const res = await app.request("http://localhost/api/images", { method: "POST", body: form, headers: { origin: "http://localhost" } }, env, ctx)
    assert.equal(res.status, 400)
    const { error } = (await res.json()) as { error: string }
    assert.equal(error, `Only ${IMAGE_TYPE_NAMES} images can be uploaded`)
  } finally {
    await mf.dispose()
  }
})
