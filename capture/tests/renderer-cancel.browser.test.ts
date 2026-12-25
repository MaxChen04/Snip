import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions } from "playwright"
import { JobGoneError } from "../src/api"
import { createSheetRenderer, renderJpegDocument, SheetRendererDisposedError } from "../src/sheet"

// Helper-page lifecycle for SheetRenderer owners: cancellation closes pending/active contexts, release resets
// without terminal disposal, generation fences isolate timed-out work, and failures never leak contexts.
let browser: Browser
before(async () => { browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined }) })
after(async () => { await browser?.close() })

const within = <T>(ms: number, p: Promise<T>, what: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(what)), ms) })]).finally(() => clearTimeout(timer))
}

/** A browser whose helper context waits at `context` (before it exists) or never loads its page (`page`). */
function stalled(at: "context" | "page") {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const fake = Object.create(browser, {
    newContext: { value: async (options: BrowserContextOptions) => {
      if (at === "context") { entered.resolve(); await release.promise }
      const ctx: BrowserContext = await browser.newContext(options)
      if (at === "page") {
        const newPage = ctx.newPage.bind(ctx)
        ctx.newPage = async () => {
          const page = await newPage()
          const route = page.route.bind(page)
          // The helper's document is never answered, so its goto waits until the context closes.
          page.route = (async (url: string) => route(url, () => entered.resolve())) as typeof page.route
          return page
        }
      }
      return ctx
    } },
  }) as Browser
  return { fake, entered: entered.promise, release: release.resolve }
}

for (const at of ["context", "page"] as const) test(`a Cancel while the helper's ${at === "context" ? "context is being created" : "page is loading"} closes it and fails the helper`, { timeout: 15_000 }, async () => {
  const cancelled = new AbortController()
  const { fake, entered, release: go } = stalled(at)
  const owner = createSheetRenderer(fake, { signal: cancelled.signal })
  try {
    const opening = owner.open()
    const settled = opening.then(() => "opened", (error: unknown) => error)
    await entered
    cancelled.abort(new JobGoneError())
    await owner.dispose()
    go()
    const result = await within(3000, settled, "the helper kept opening after the cancel")
    assert.ok(result instanceof Error, "the helper did not open")
    await within(3000, (async () => { while (browser.contexts().length) await new Promise((r) => setTimeout(r, 20)) })(), "the helper's context was left open")
  } finally {
    await owner.dispose()
  }
})

test("once an owner is cancelled or disposed, no helper opens for it, and a fresh owner opens one again", { timeout: 15_000 }, async () => {
  const cancelled = new AbortController()
  const owner = createSheetRenderer(browser, { signal: cancelled.signal })
  const open = await owner.open()
  cancelled.abort(new JobGoneError())
  await owner.dispose()
  await owner.dispose() // idempotent
  assert.ok(open.isClosed())
  await assert.rejects(owner.open(), JobGoneError)
  assert.equal(browser.contexts().length, 0)

  const disposedOnly = createSheetRenderer(browser)
  const p = await disposedOnly.open()
  await disposedOnly.dispose()
  assert.ok(p.isClosed())
  assert.equal(disposedOnly.disposed, true)
  await assert.rejects(disposedOnly.open(), SheetRendererDisposedError)
  await disposedOnly.release() // safe no-op after terminal dispose

  const next = createSheetRenderer(browser, { signal: new AbortController().signal })
  try {
    const page = await next.open()
    assert.equal(page.isClosed(), false)
  } finally {
    await next.dispose()
  }
  assert.equal(browser.contexts().length, 0)
})

test("concurrent open() calls on one owner are single-flight", { timeout: 15_000 }, async () => {
  let contexts = 0
  const counting = Object.create(browser, {
    newContext: { value: async (options: BrowserContextOptions) => {
      contexts++
      await new Promise((r) => setTimeout(r, 50))
      return browser.newContext(options)
    } },
  }) as Browser
  const owner = createSheetRenderer(counting)
  try {
    const [a, b, c] = await Promise.all([owner.open(), owner.open(), owner.open()])
    assert.equal(contexts, 1)
    assert.equal(a, b)
    assert.equal(b, c)
  } finally {
    await owner.dispose()
  }
  assert.equal(browser.contexts().length, 0)
})

test("a late newContext from a released generation is closed and cannot poison or close the next generation", { timeout: 15_000 }, async () => {
  const firstEntered = Promise.withResolvers<void>()
  const releaseFirst = Promise.withResolvers<void>()
  let calls = 0
  const fake = Object.create(browser, {
    newContext: { value: async (options: BrowserContextOptions) => {
      const n = ++calls
      if (n === 1) {
        firstEntered.resolve()
        await releaseFirst.promise
      }
      return browser.newContext(options)
    } },
  }) as Browser
  const owner = createSheetRenderer(fake)
  try {
    const gen0 = owner.open().then(() => "opened", (error: unknown) => error)
    await firstEntered.promise
    await owner.release()
    assert.equal(owner.generation, 1)
    // Open generation 1 while generation 0's newContext is still pending.
    const gen1Page = await owner.open()
    assert.equal(gen1Page.isClosed(), false)
    // Let generation 0's late context resolve now.
    releaseFirst.resolve()
    const gen0Result = await within(3000, gen0, "generation 0 did not settle")
    assert.ok(gen0Result instanceof Error, "stale generation must fail instead of publishing")
    assert.equal(gen1Page.isClosed(), false, "late generation 0 must not close generation 1")
    await within(3000, (async () => { while (browser.contexts().length !== 1) await new Promise((r) => setTimeout(r, 20)) })(), "late context from generation 0 leaked")
  } finally {
    await owner.dispose()
  }
  assert.equal(browser.contexts().length, 0)
})

test("a failed goto closes its context and leaves the owner able to reopen", { timeout: 15_000 }, async () => {
  let failOnce = true
  const fake = Object.create(browser, {
    newContext: { value: async (options: BrowserContextOptions) => {
      const ctx = await browser.newContext(options)
      if (failOnce) {
        failOnce = false
        const newPage = ctx.newPage.bind(ctx)
        ctx.newPage = async () => {
          const page = await newPage()
          const route = page.route.bind(page)
          page.route = (async (url: string) => route(url, (r) => r.abort("failed"))) as typeof page.route
          return page
        }
      }
      return ctx
    } },
  }) as Browser
  const owner = createSheetRenderer(fake)
  try {
    await assert.rejects(owner.open())
    assert.equal(browser.contexts().length, 0, "failed goto closed its context")
    const reopened = await owner.open()
    assert.equal(reopened.isClosed(), false)
    assert.equal(browser.contexts().length, 1)
  } finally {
    await owner.dispose()
  }
  assert.equal(browser.contexts().length, 0)
})

test("cancelling during setContent closes the helper immediately without hanging on DOM cleanup", { timeout: 15_000 }, async () => {
  const cancelled = new AbortController()
  const entered = Promise.withResolvers<void>()
  let clearCalls = 0
  const fake = Object.create(browser, {
    newContext: { value: async (options: BrowserContextOptions) => {
      const ctx = await browser.newContext(options)
      const newPage = ctx.newPage.bind(ctx)
      ctx.newPage = async () => {
        const page = await newPage()
        const setContent = page.setContent.bind(page)
        page.setContent = async (html: string, opts?: Parameters<typeof page.setContent>[1]) => {
          if (html === "") { clearCalls++; return setContent(html, opts) }
          entered.resolve()
          return new Promise<void>((_, reject) => {
            page.once("close", () => reject(new Error("Target page closed")))
          })
        }
        return page
      }
      return ctx
    } },
  }) as Browser
  const owner = createSheetRenderer(fake, { signal: cancelled.signal })
  try {
    const rendering = renderJpegDocument(owner, { width: 200, height: 100, html: "<div>hi</div>" }).then(() => "done", (error: unknown) => error)
    await entered.promise
    cancelled.abort(new JobGoneError())
    await owner.dispose()
    const result = await within(3000, rendering, "renderJpegDocument hung after cancel during setContent")
    assert.ok(result instanceof Error)
    assert.equal(clearCalls, 0, "cancelled cleanup skips setContent('')")
    assert.equal(browser.contexts().length, 0)
  } finally {
    await owner.dispose()
  }
})

test("a hung context.close() is bounded by teardownMs and quarantined", { timeout: 15_000 }, async () => {
  const releaseClose = Promise.withResolvers<void>()
  let realClose: (() => Promise<void>) | undefined
  const fake = Object.create(browser, {
    newContext: { value: async (options: BrowserContextOptions) => {
      const ctx = await browser.newContext(options)
      const close = ctx.close.bind(ctx)
      realClose = close
      ctx.close = async () => {
        await releaseClose.promise
        await close()
      }
      return ctx
    } },
  }) as Browser
  const owner = createSheetRenderer(fake, { teardownMs: 100 })
  await owner.open()
  const start = performance.now()
  await owner.dispose()
  assert.ok(performance.now() - start < 1500, "dispose returned within teardownMs")
  releaseClose.resolve()
  await within(3000, (async () => { while (browser.contexts().length) await new Promise((r) => setTimeout(r, 20)) })(), "quarantined close never completed")
  assert.ok(realClose)
})

test("acquire() reserves ownership during waiter handoff and skips cancelled waiters", { timeout: 15_000 }, async () => {
  const owner = createSheetRenderer(browser)
  try {
    const first = await owner.acquire()
    const order: string[] = []
    const secondPromise = owner.acquire().then((lease) => {
      order.push("second")
      return lease
    })
    first.release()
    // Calling acquire() synchronously after release() must queue behind the woken waiter.
    const thirdPromise = owner.acquire().then((lease) => {
      order.push("third")
      return lease
    })

    const second = await secondPromise
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(second.active(), true)
    assert.deepEqual(order, ["second"])

    // Queue a waiter whose abort fires synchronously after second.release() settles its handoff,
    // followed by a healthy waiter that must receive ownership instead.
    const abortFourth = new AbortController()
    const fourthPromise = owner.acquire(abortFourth.signal).then(() => "acquired", (error: unknown) => error)
    const fifthPromise = owner.acquire().then((lease) => {
      order.push("fifth")
      return lease
    })

    second.release()
    const third = await thirdPromise
    assert.equal(second.active(), false)
    assert.equal(third.active(), true)
    assert.deepEqual(order, ["second", "third"])

    third.release()
    abortFourth.abort(new JobGoneError())
    const fourthResult = await fourthPromise
    assert.ok(fourthResult instanceof JobGoneError)
    const fifth = await fifthPromise
    assert.equal(fifth.active(), true)
    assert.deepEqual(order, ["second", "third", "fifth"])
    fifth.release()
    assert.equal(fifth.active(), false)
  } finally {
    await owner.dispose()
  }
})

test("a released lease cannot open another lease's helper on the same generation, before or after async open", { timeout: 15_000 }, async () => {
  const owner = createSheetRenderer(browser)
  try {
    const leaseA = await owner.acquire()
    leaseA.release()
    const leaseB = await owner.acquire()
    assert.equal(leaseA.generation, leaseB.generation)
    const pageB = await leaseB.open()
    assert.equal(leaseA.active(), false)
    assert.equal(leaseB.active(), true)
    await assert.rejects(leaseA.open(), /released/)
    assert.equal(pageB.isClosed(), false)
    leaseB.release()
  } finally {
    await owner.dispose()
  }

  const entered = Promise.withResolvers<void>()
  const releaseContext = Promise.withResolvers<void>()
  const fake = Object.create(browser, {
    newContext: { value: async (options: BrowserContextOptions) => {
      entered.resolve()
      await releaseContext.promise
      return browser.newContext(options)
    } },
  }) as Browser
  const asyncOwner = createSheetRenderer(fake)
  try {
    const leaseA = await asyncOwner.acquire()
    const openA = leaseA.open().then(() => "opened", (error: unknown) => error)
    await entered.promise
    leaseA.release()
    const leaseB = await asyncOwner.acquire()
    assert.equal(leaseA.generation, leaseB.generation)
    const openB = leaseB.open()
    releaseContext.resolve()
    const resultA = await within(3000, openA, "released leaseA.open() hung")
    assert.ok(resultA instanceof Error && /released/.test(resultA.message), `expected released error, got ${String(resultA)}`)
    const pageB = await within(3000, openB, "active leaseB.open() hung")
    assert.equal(pageB.isClosed(), false)
    leaseB.release()
  } finally {
    await asyncOwner.dispose()
  }
  assert.equal(browser.contexts().length, 0)
})
