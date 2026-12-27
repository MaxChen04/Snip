import { test } from "node:test"
import assert from "node:assert/strict"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { app } from "../worker/app"
import * as db from "../worker/db"
import { mcpApiHandler } from "../worker/mcp"
import type { AnimationMeta, Job, KeyFrames, MotionEntry } from "../shared/types"
import { applyMigrations } from "./helpers/d1"

const motion = (o: Partial<MotionEntry>): MotionEntry => ({
  type: "transition", target: "div.card", property: "opacity", durationMs: 400, delayMs: 0, easing: "ease-out", iterations: 1,
  keyframes: [{ offset: 0, opacity: "0" }, { offset: 1, opacity: "1" }], startMs: 0, scrollY: 400, ...o,
})
const meta = (kind: "scroll" | "hover", entries: MotionEntry[]): AnimationMeta => ({
  version: 1, frameCount: 20, playbackMs: 900, timing: kind === "scroll" ? "synthetic" : "measured",
  frames: [{ key: "k", width: 1440, height: 900, sourceIndex: 0, playbackMs: 0, captureOffsetMs: null, scrollY: 0, phase: kind === "scroll" ? "scroll" : "rest" }],
  sheet: null, observedStyles: kind === "hover" ? { color: "rgb(0, 0, 0)" } : null, motion: entries,
})
const keyFrames = (): KeyFrames => ({
  version: 1, summary: "Scroll recording through 2000 CSS px of page in 40 steps. 1 region changes beyond plain scrolling.", tags: ["fade", "sticky"],
  probe: { width: 720, height: 450, frames: 41, durationMs: 3000, bytes: 1000 },
  frames: [{ index: 0, ms: 0, role: "start", scrollY: 0, boxes: [] }, { index: 12, ms: 1100, role: "event 1 at its peak", scrollY: 480, boxes: [[40, 100, 200, 60]] }],
  sheet: { key: "", width: 728, height: 245, columns: 2 },
  fixed: [[0, 0, 1440, 64]],
  events: [{ kind: "animates", scrollY: [400, 560], box: [80, 600, 400, 120], frames: [10, 14], peakFrame: 12, tags: ["fade"], motion: [1], matchedBy: "box" }],
})

// Real local D1 and R2 bindings; no deployed resources are used.
test("the capture agent fetches pending recordings and stores key frames, which MCP serves and animation search uses", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const pending: Promise<unknown>[] = []
  try {
    const database = (await mf.getD1Database("DB")) as unknown as D1Database
    const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
    await applyMigrations(database)
    const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {}, props: { ownerId: "max" } } as unknown as ExecutionContext
    const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max", CAPTURE_TOKEN: "test-token" } as unknown as Env
    const agent = (path: string, init: RequestInit = {}) => app.request(`http://localhost/agent${path}`, {
      ...init, headers: { authorization: "Bearer test-token", "x-snip-capture-protocol": "4", "content-type": "application/json", ...(init.headers ?? {}) },
    }, env, ctx)

    const ref = await db.createReference(database, { url: "https://example.com", mode: "single" })
    const job = await (await agent("/jobs/claim", { method: "POST" })).json() as Job
    const p = `refs/${ref.id}/${job.attempt}/p0`
    const anim = (kind: "scroll" | "hover", gifKey: string, m: AnimationMeta | null) => ({ kind, label: kind === "scroll" ? "Home" : "Pricing", selector: null, viewport: "desktop" as const, gifKey, width: 720, height: 450, sheetKey: null, meta: m })
    const fadeHere = motion({ box: [80, 600, 400, 120] })
    await db.addPage(database, ref.id, job.lease, {
      url: "https://example.com/", path: "/", title: "Home", ord: 0,
      desktopKey: `${p}/desktop.jpg`, desktopThumbKey: `${p}/desktop-thumb.jpg`, desktopWidth: 1440, desktopHeight: 900,
      mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null,
      animations: [
        anim("scroll", `${p}/scroll.webm`, meta("scroll", [motion({ target: "nav a", property: "color", keyframes: [{ offset: 0, color: "red" }, { offset: 1, color: "blue" }] }), fadeHere])),
        anim("hover", `${p}/hover-0.webm`, meta("hover", [motion({ property: "background-color", keyframes: [] })])),
        anim("hover", `${p}/hover-1.gif`, null),
      ],
    })
    await db.completeJob(database, ref.id, job.lease, { title: "Example", description: null, favicon: null, coverKey: null, tokens: null })
    await files.put(`${p}/scroll.webm`, new Uint8Array([1, 2, 3, 4]), { httpMetadata: { contentType: "video/webm" } })

    // Pending: recordings with metadata and no key frames yet, newest first; one captured before metadata is left out.
    const list = await (await agent("/key-frames/pending?version=1&limit=10")).json() as { items: { id: string; kind: string; recordingKey: string; frames: unknown[]; motion: MotionEntry[] }[] }
    assert.equal(list.items.length, 2)
    const scroll = list.items.find((i) => i.kind === "scroll")!
    const hover = list.items.find((i) => i.kind === "hover")!
    assert.equal(scroll.recordingKey, `${p}/scroll.webm`)
    assert.deepEqual(scroll.motion[1]!.box, [80, 600, 400, 120])
    assert.equal(scroll.frames.length, 1)

    const recording = await agent(`/animations/${scroll.id}/recording`)
    assert.deepEqual([...new Uint8Array(await recording.arrayBuffer())], [1, 2, 3, 4])
    assert.equal((await agent(`/animations/${hover.id}/recording`)).status, 404, "a recording missing from storage")

    const sheet = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64")
    const webpSheet = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64").toString("base64")
    const save = (id: string, body: unknown) => agent(`/animations/${id}/key-frames`, { method: "POST", body: JSON.stringify(body) })
    assert.equal((await save(scroll.id, { recordingKey: scroll.recordingKey, keyFrames: { ...keyFrames(), tags: "fade" } })).status, 400)
    // Key-frame sheets stay strictly JPEG-only; WebP magic is rejected even after Family 3 WebP rollout.
    assert.equal((await save(scroll.id, { recordingKey: scroll.recordingKey, keyFrames: keyFrames(), sheet: webpSheet })).status, 400)
    // A recording recaptured meanwhile (its key changed) is refused, and its sheet isn't left behind.
    const stale = await save(scroll.id, { recordingKey: `${p}/old.webm`, keyFrames: keyFrames(), sheet })
    assert.equal(stale.status, 404)
    assert.equal(await files.head(`${p}/old-keys.jpg`), null)
    const saved = await save(scroll.id, { recordingKey: scroll.recordingKey, keyFrames: keyFrames(), sheet })
    assert.equal(saved.status, 200)
    assert.equal(((await saved.json()) as { sheetKey: string }).sheetKey, `${p}/scroll-keys.jpg`)
    assert.ok(await files.head(`${p}/scroll-keys.jpg`), "the sheet sits next to the recording, under the capture's prefix")
    assert.deepEqual(((await (await agent("/key-frames/pending?version=1")).json()) as { items: { id: string }[] }).items.map((i) => i.id), [hover.id])
    assert.equal(((await (await agent("/key-frames/pending?version=2")).json()) as { items: unknown[] }).items.length, 2, "a newer analysis asks for all of them again")
    const stored = await db.getAnimation(database, scroll.id)
    assert.equal(stored!.meta!.frames.length, 1, "the rest of the metadata is kept")
    assert.equal(stored!.meta!.keyFrames!.sheet!.key, `${p}/scroll-keys.jpg`)

    const rpc = async (name: string, args: unknown) => {
      const request = new Request("http://localhost/mcp", {
        method: "POST",
        headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
      const body = await (await mcpApiHandler.fetch(request, env, ctx)).text()
      return JSON.parse(body.split("\n").find((line) => line.startsWith("data: "))!.slice(6)).result
    }

    // key_frames: a compact result of its own, with the motion entries that ran where things moved, and the sheet inline.
    const k = await rpc("get_animation", { animation_id: scroll.id, representation: "key_frames" })
    const kf = k.structuredContent.keyFrames
    assert.equal(kf.summary, keyFrames().summary)
    assert.equal(kf.events[0].motion.length, 1)
    assert.match(kf.events[0].motion[0], /^#1 \S+ opacity /, "one line per motion entry, with its index in the manifest's motion log")
    assert.equal(kf.sheet, undefined)
    assert.equal(k.structuredContent.frames, undefined, "no sampled-frame list")
    assert.equal(k.structuredContent.motion, undefined, "no full motion log")
    assert.equal(k.content[1].mimeType, "image/jpeg")
    assert.deepEqual(k.structuredContent.returned, { representation: "key_frames", width: 728, height: 245, columns: 2, frameOrder: "left to right, top to bottom; matches keyFrames.frames" })

    // The default is unchanged apart from saying key frames exist; motion entries don't grow their new box field there.
    const d = await rpc("get_animation", { animation_id: scroll.id })
    assert.equal(d.structuredContent.returned.representation, "contact_sheet")
    assert.equal(d.structuredContent.representations.key_frames, true)
    assert.equal(d.structuredContent.keyFrames, undefined)
    assert.equal(d.structuredContent.motion.items[1].box, undefined)

    const notYet = await rpc("get_animation", { animation_id: hover.id, representation: "key_frames" })
    assert.equal(notYet.structuredContent.returned.included, false)
    assert.match(notYet.structuredContent.returned.reason, /capture agent/)

    // Search: kinds and motion words must match; site and label words need only one to.
    const search = async (query: string) => ((await rpc("search_animations", { query })).structuredContent.items as { id: string; motionTags?: string[] }[])
    const ids = async (query: string) => (await search(query)).map((i) => i.id).sort()
    const all = [scroll.id, hover.id, (await db.getReference(database, ref.id))!.animations.find((a) => a.gifKey.endsWith(".gif"))!.id].sort()
    assert.deepEqual(await ids("scroll"), [scroll.id])
    assert.deepEqual(await ids("scrolling animations"), [scroll.id])
    assert.deepEqual(await ids("hover"), all.filter((id) => id !== scroll.id))
    assert.deepEqual(await ids("fade"), [scroll.id], "a key-frame tag (and the logged opacity)")
    assert.deepEqual(await ids("fixed"), [scroll.id], "fixed is a word for sticky")
    assert.deepEqual(await ids("colour hover"), [hover.id], "the logged background-color, before any key frames")
    assert.deepEqual(await ids("example.com scroll"), [scroll.id])
    assert.deepEqual(await ids("pricing nowhere"), all.filter((id) => id !== scroll.id), "the label Pricing, on both hovers")
    assert.deepEqual(await ids("pinned"), [])
    assert.deepEqual((await search("scroll"))[0]!.motionTags, ["fade", "sticky"])
  } finally {
    await Promise.allSettled(pending)
    await mf.dispose()
  }
})

async function localWorker() {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ["DB"], r2Buckets: ["FILES"] }))
  const database = (await mf.getD1Database("DB")) as unknown as D1Database
  const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket
  await applyMigrations(database)
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p) }, passThroughOnException() {}, props: { ownerId: "max" } } as unknown as ExecutionContext
  const env = { DB: database, FILES: files, SESSION_SECRET: "test-secret", DEV_LOGIN: "max", CAPTURE_TOKEN: "test-token" } as unknown as Env
  const agent = (path: string, init: RequestInit = {}) => app.request(`http://localhost/agent${path}`, {
    ...init, headers: { authorization: "Bearer test-token", "x-snip-capture-protocol": "4", "content-type": "application/json", ...(init.headers ?? {}) },
  }, env, ctx)
  const rpc = async (name: string, args: unknown) => {
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
    const body = await (await mcpApiHandler.fetch(request, env, ctx)).text()
    return JSON.parse(body.split("\n").find((line) => line.startsWith("data: "))!.slice(6)).result
  }
  const dispose = async () => { await Promise.allSettled(pending); await mf.dispose() }
  return { database, files, agent, rpc, dispose }
}

async function labelledRecordings(w: Awaited<ReturnType<typeof localWorker>>, labels: string[]) {
  const ref = await db.createReference(w.database, { url: "https://example.com", mode: "single" })
  const job = await (await w.agent("/jobs/claim", { method: "POST" })).json() as Job
  const p = `refs/${ref.id}/${job.attempt}/p0`
  await db.addPage(w.database, ref.id, job.lease, {
    url: "https://example.com/", path: "/", title: "Home", ord: 0,
    desktopKey: `${p}/desktop.jpg`, desktopThumbKey: `${p}/desktop-thumb.jpg`, desktopWidth: 1440, desktopHeight: 900,
    mobileKey: null, mobileThumbKey: null, mobileWidth: null, mobileHeight: null, snapshotKey: null, stylesKey: null, tokens: null,
    animations: labels.map((label, i) => ({ kind: "scroll" as const, label, selector: null, viewport: "desktop" as const, gifKey: `${p}/scroll-${i}.webm`, width: 720, height: 450, sheetKey: null, meta: meta("scroll", []) })),
  })
  await db.completeJob(w.database, ref.id, job.lease, { title: "Example", description: null, favicon: null, coverKey: null, tokens: null })
  const animations = (await db.getReference(w.database, ref.id))!.animations
  return { p, byLabel: (label: string) => animations.find((a) => a.label === label)! }
}

test("animation search matches the words typed as well as their motion tag, and filler alone falls back to the plain text filter", async () => {
  const w = await localWorker()
  try {
    const { byLabel } = await labelledRecordings(w, ["Parallax hero", "Video background", "Spin wheel", "Zoom gallery", "Animation demo"])
    const ids = async (query: string) => ((await w.rpc("search_animations", { query })).structuredContent.items as { id: string }[]).map((i) => i.id)
    assert.deepEqual(await ids("parallax"), [byLabel("Parallax hero").id], "parallax also means pinned, but the label says parallax")
    assert.deepEqual(await ids("video"), [byLabel("Video background").id])
    assert.deepEqual(await ids("canvas"), [])
    assert.deepEqual(await ids("spin"), [byLabel("Spin wheel").id])
    assert.deepEqual(await ids("zoom"), [byLabel("Zoom gallery").id])
    assert.deepEqual(await ids("animation"), [byLabel("Animation demo").id], "only filler: the label, title and link filter")
    assert.deepEqual(await ids("the motion effects"), [], "filler that no label contains finds nothing, not everything")
  } finally {
    await w.dispose()
  }
})

test("animation search treats words that name Object members as plain words", async () => {
  const w = await localWorker()
  try {
    const { byLabel } = await labelledRecordings(w, ["Constructor kit", "Plain"])
    for (const query of ["constructor", "constructor scroll"]) {
      const result = await w.rpc("search_animations", { query })
      assert.notEqual(result.isError, true, `${query}: ${JSON.stringify(result.content)}`)
      const ids = (result.structuredContent.items as { id: string }[]).map((i) => i.id)
      assert.deepEqual(ids, [byLabel("Constructor kit").id], query)
    }
  } finally {
    await w.dispose()
  }
})

test("key frames from an older analysis never replace newer ones, and leave their sheet in place", async () => {
  const w = await localWorker()
  try {
    const { p, byLabel } = await labelledRecordings(w, ["Home"])
    const a = byLabel("Home")
    const newer = { ...keyFrames(), version: 2, summary: "newer" }
    const older = { ...keyFrames(), version: 1, summary: "older" }
    const sheet = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n]).toString("base64")
    const save = (body: unknown) => w.agent(`/animations/${a.id}/key-frames`, { method: "POST", body: JSON.stringify(body) })
    assert.equal((await save({ recordingKey: a.gifKey, keyFrames: newer, sheet: sheet(2) })).status, 200)
    const late = await save({ recordingKey: a.gifKey, keyFrames: older, sheet: sheet(1) })
    assert.equal(late.status, 409)
    const stored = (await db.getAnimation(w.database, a.id))!.meta!.keyFrames!
    assert.equal(stored.version, 2)
    assert.equal(stored.summary, "newer")
    const object = await w.files.get(`${p}/scroll-0-keys.jpg`)
    assert.ok(object, "the newer sheet is still stored")
    assert.deepEqual([...new Uint8Array(await object.arrayBuffer())], [0xff, 0xd8, 0xff, 0xe0, 2])
    assert.equal(await db.setKeyFrames(w.database, a.id, a.gifKey, older), false, "the database refuses a lower version too")
    assert.equal((await db.getAnimation(w.database, a.id))!.meta!.keyFrames!.version, 2)
    assert.equal(await db.setKeyFrames(w.database, a.id, a.gifKey, { ...newer, summary: "again" }), true, "the same version may be written again")
  } finally {
    await w.dispose()
  }
})

test("pending key frames endpoint pages past the 20-row cap with cursor and stays backward compatible", async () => {
  const w = await localWorker()
  try {
    const labels = Array.from({ length: 25 }, (_, i) => `rec-${String(i).padStart(2, "0")}`)
    await labelledRecordings(w, labels)

    // Older agents omit cursor and still receive items capped at 20.
    const first = (await (await w.agent("/key-frames/pending?version=1&limit=25")).json()) as { items: { id: string }[]; nextCursor: string | null }
    assert.equal(first.items.length, 20)
    assert.equal(typeof first.nextCursor, "string")

    const second = (await (await w.agent(`/key-frames/pending?version=1&limit=20&cursor=${encodeURIComponent(first.nextCursor!)}`)).json()) as { items: { id: string }[]; nextCursor: string | null }
    assert.equal(second.items.length, 5)
    assert.equal(second.nextCursor, null)

    const allIds = [...first.items, ...second.items].map((i) => i.id)
    assert.equal(new Set(allIds).size, 25, "all 25 pending recordings returned without duplicates")

    // Malformed cursor without separator falls back to the first page instead of skipping rows.
    const malformed = (await (await w.agent(`/key-frames/pending?version=1&limit=5&cursor=${encodeURIComponent(btoa("no-separator"))}`)).json()) as { items: { id: string }[]; nextCursor: string | null }
    assert.deepEqual(malformed.items.map((i) => i.id), first.items.slice(0, 5).map((i) => i.id))
  } finally {
    await w.dispose()
  }
})
