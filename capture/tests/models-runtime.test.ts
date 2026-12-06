import { test } from "node:test"
import assert from "node:assert/strict"
import { BusyError, ModelRuntime, NotReadyError, SerialQueue } from "../src/models/runtime"

test("a full queue refuses requests but still takes internal jobs, in order", async () => {
  const queue = new SerialQueue(1)
  let release!: () => void
  const order: string[] = []
  const first = queue.run(() => new Promise<void>(resolve => { release = () => { order.push("first"); resolve() } }))
  await new Promise(resolve => setImmediate(resolve))
  const second = queue.run(async () => { order.push("second") })
  await assert.rejects(queue.run(async () => order.push("refused")), BusyError)
  const internal = queue.run(async () => { order.push("internal") }, { internal: true })
  release()
  await Promise.all([first, second, internal])
  assert.deepEqual(order, ["first", "second", "internal"])
})

test("a request for a model that stopped being ready fails before any decode or load", async () => {
  const runtime = new ModelRuntime({ dirFor: () => "/nonexistent", stateOf: () => "off" })
  await assert.rejects(runtime.encodeImage(Buffer.from("not an image")), (error: unknown) => error instanceof NotReadyError && error.state === "off")
  assert.equal(runtime.isLoaded("clip-b32"), false)
})

test("files that fail to load are reported and the request answers not ready", async () => {
  const broken: string[] = []
  const runtime = new ModelRuntime({ dirFor: () => "/nonexistent", stateOf: () => "ready", onLoadError: id => broken.push(id) })
  await assert.rejects(runtime.rerank("q", ["d"]), (error: unknown) => error instanceof NotReadyError && error.state === "error")
  assert.deepEqual(broken, ["minilm-rerank"])
})

test("image decoding happens inside the queue, so a full queue refuses before decoding", async () => {
  const runtime = new ModelRuntime({ dirFor: () => "/nonexistent", queueLimit: 1, stateOf: () => "ready" })
  let release!: () => void
  const blocker = runtime.queue.run(() => new Promise<void>(resolve => { release = resolve }))
  await new Promise(resolve => setImmediate(resolve))
  const waiting = runtime.encodeImage(Buffer.from("x")).catch(error => error)
  await assert.rejects(runtime.encodeImage(Buffer.from("y")), BusyError)
  release()
  await blocker
  assert.ok((await waiting) instanceof NotReadyError, "the queued request ran its load inside the job")
})

test("an image over the decode cap says it is too large", async () => {
  const sharp = (await import("sharp")).default
  const { clipPixels } = await import("../src/models/runtime")
  const huge = await sharp({ create: { width: 6000, height: 4500, channels: 3, background: "#fff" } }).png({ compressionLevel: 1 }).toBuffer()
  await assert.rejects(clipPixels(huge), /Image is too large \(over 25 megapixels\)/)
})

test("text-embedding requests are refused sooner than others when the queue backs up", async () => {
  const { TEXT_QUEUE_LIMIT } = await import("../src/models/runtime")
  const runtime = new ModelRuntime({ dirFor: () => "/nonexistent", queueLimit: 16, stateOf: () => "off" })
  let release!: () => void
  const blocker = runtime.queue.run(() => new Promise<void>(resolve => { release = resolve }))
  await new Promise(resolve => setImmediate(resolve))
  const waiting = Array.from({ length: TEXT_QUEUE_LIMIT }, () => runtime.encodeTexts(["q"], "gemma2-text").catch(error => error))
  const extra = runtime.encodeTexts(["q"], "bge-small").catch(error => error)
  const rerank = runtime.rerank("q", ["d"]).catch(error => error)
  release()
  await blocker
  assert.ok((await extra) instanceof BusyError, "a fifth waiting text request is refused")
  for (const result of await Promise.all(waiting)) assert.ok(result instanceof NotReadyError)
  assert.ok((await rerank) instanceof NotReadyError, "other requests still queue")
  assert.equal(TEXT_QUEUE_LIMIT, 4)
})
