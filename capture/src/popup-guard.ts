import type { BrowserContext, CDPSession, Page } from "playwright"

/**
 * Enforcing document sandbox injected into committing HTTP(S) Document responses on guarded capture pages before commit.
 * Omits allow-popups and allow-popups-to-escape-sandbox so Blink blocks auxiliary browsing contexts at CreateWindow
 * and inherits that restriction across every frame, srcdoc, blank, and blob descendant.
 */
export const POPUP_SANDBOX_CSP =
  "sandbox allow-same-origin allow-scripts allow-forms allow-modals allow-downloads allow-pointer-lock allow-orientation-lock allow-presentation allow-top-navigation allow-storage-access-by-user-activation"

export const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024
export const MAX_JOB_DOCUMENT_BYTES = 32 * 1024 * 1024
export const IO_READ_CHUNK_BYTES = 65_536

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const NON_COMMITTING_STATUSES = new Set([204, 205])
const STRIPPED_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "upgrade",
])
const PROTECTED_SECURITY_HEADERS = new Set([
  "content-security-policy",
  "content-security-policy-report-only",
  "x-content-type-options",
  "x-frame-options",
  "cross-origin-opener-policy",
  "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
  "referrer-policy",
  "permissions-policy",
  "strict-transport-security",
  "set-cookie",
  "location",
])
const DEFAULT_CDP_TIMEOUT_MS = 5_000
const DEFAULT_STREAM_TIMEOUT_MS = 15_000
const DEFAULT_CLOSE_TIMEOUT_MS = 5_000
const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export type PopupGuardReason =
  | "unexpected-page"
  | "guard-setup-failed"
  | "session-closed"
  | "interception-error"
  | "unclassifiable-response"
  | "invalid-headers"
  | "cache-revalidation"
  | "partial-response"
  | "body-too-large"
  | "job-body-budget-exceeded"
  | "stream-failed"
  | "continue-failed"
  | "non-http-response"
  | "aborted"

export class PopupGuardError extends Error {
  readonly reason: PopupGuardReason
  constructor(reason: PopupGuardReason, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "PopupGuardError"
    this.reason = reason
  }
}

export type PopupGuardDiagnostics = {
  armedPages: number
  fulfilledResponses: number
  redirectPassthroughs: number
  errorPassthroughs: number
  nonCommittingPassthroughs: number
  unexpectedPages: number
  unexpectedPageCloseFailures: number
  failedRequests: number
  totalBodyBytes: number
  maxDocumentBytesSeen: number
  fatalReason: PopupGuardReason | null
}

/** Shared retained-body budget across desktop and mobile guards in a single capture job. */
export type DocumentBodyBudget = {
  readonly limitBytes: number
  readonly retainedBytes: number
  readonly peakRetainedBytes: number
  reserve(bytes: number): boolean
  release(bytes: number): void
}

export function createDocumentBodyBudget(limitBytes = MAX_JOB_DOCUMENT_BYTES): DocumentBodyBudget {
  let retained = 0
  let peak = 0
  return {
    limitBytes,
    get retainedBytes() { return retained },
    get peakRetainedBytes() { return peak },
    reserve(bytes: number) {
      if (!Number.isFinite(bytes) || bytes < 0) return false
      if (retained + bytes > limitBytes) return false
      retained += bytes
      if (retained > peak) peak = retained
      return true
    },
    release(bytes: number) {
      retained = Math.max(0, retained - bytes)
    },
  }
}

type HeaderEntry = { name: string; value: string }
type RequestPausedEvent = {
  requestId: string
  request: { url: string }
  responseErrorReason?: string
  responseStatusCode?: number
  responseStatusText?: string
  responseHeaders?: HeaderEntry[]
}

function validHeaderEntries(entries: unknown): entries is HeaderEntry[] {
  if (!Array.isArray(entries)) return false
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") return false
    const { name, value } = entry as { name?: unknown; value?: unknown }
    if (typeof name !== "string" || typeof value !== "string") return false
    if (!name.length || /[\r\n\0:]/.test(name) || /[\r\n\0]/.test(value)) return false
  }
  return true
}

function hasValidLocationHeader(headers: HeaderEntry[]): boolean {
  return headers.some((h) => h.name.toLowerCase() === "location" && h.value.trim().length > 0)
}

function isHttpUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw)
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}

/**
 * Strip encoding, framing, and hop-by-hop headers (plus fields nominated in Connection) while preserving ordered
 * duplicates such as Set-Cookie and existing Content-Security-Policy. Rejects contradictory nominations of security
 * headers in Connection.
 */
export function prepareFulfillHeaders(headers: HeaderEntry[]): { ok: true; headers: HeaderEntry[] } | { ok: false; message: string } {
  const drop = new Set(STRIPPED_HEADERS)
  for (const entry of headers) {
    if (entry.name.toLowerCase() !== "connection") continue
    for (const part of entry.value.split(",")) {
      const token = part.trim().toLowerCase()
      if (!token) continue
      if (!TOKEN_RE.test(token)) return { ok: false, message: `Invalid Connection header token: ${token.slice(0, 40)}` }
      if (PROTECTED_SECURITY_HEADERS.has(token)) {
        return { ok: false, message: `Refusing Connection header nomination of security header ${token}` }
      }
      drop.add(token)
    }
  }
  const out: HeaderEntry[] = []
  for (const entry of headers) {
    if (!drop.has(entry.name.toLowerCase())) out.push({ name: entry.name, value: entry.value })
  }
  out.push({ name: "Content-Security-Policy", value: POPUP_SANDBOX_CSP })
  return { ok: true, headers: out }
}

function withTimeout<T>(ms: number, promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

export type GuardedDecision =
  | { action: "continue-request" }
  | { action: "fulfill"; responseCode: number; responsePhrase?: string; responseHeaders: HeaderEntry[] }
  | { action: "fail"; reason: PopupGuardReason; message: string }

/**
 * Pure classification for a Fetch.requestPaused event at Document Response stage.
 * Only actual redirects (301/302/303/307/308 with valid Location), 204/205, and network errors pass via continueRequest.
 * Bare 304 and partial/multipart 206 fail closed. Every committing Document (including attachments, SVG/XML, empty 200,
 * and 4xx-5xx) is fulfilled with the enforcing CSP sandbox header.
 */
export function classifyDocumentResponse(
  event: Pick<RequestPausedEvent, "request" | "responseErrorReason" | "responseStatusCode" | "responseStatusText" | "responseHeaders">,
): GuardedDecision {
  if (event.responseErrorReason) return { action: "continue-request" }
  const code = event.responseStatusCode
  if (typeof code !== "number" || !Number.isInteger(code) || code < 100 || code > 599) {
    return { action: "fail", reason: "unclassifiable-response", message: `Unclassifiable document response status: ${String(code)}` }
  }
  if (NON_COMMITTING_STATUSES.has(code)) return { action: "continue-request" }
  if (code === 304) {
    return { action: "fail", reason: "cache-revalidation", message: "Unexpected bare 304 cache revalidation on guarded document" }
  }
  if (code === 206) {
    return { action: "fail", reason: "partial-response", message: "Unsupported 206 partial document response on guarded page" }
  }
  if (!isHttpUrl(event.request?.url ?? "")) {
    return { action: "fail", reason: "non-http-response", message: "Intercepted non-HTTP(S) document response on guarded page" }
  }
  if (!validHeaderEntries(event.responseHeaders)) {
    return { action: "fail", reason: "invalid-headers", message: "Invalid or unrepresentable document response headers" }
  }
  if (REDIRECT_STATUSES.has(code) && hasValidLocationHeader(event.responseHeaders)) {
    return { action: "continue-request" }
  }
  const prepared = prepareFulfillHeaders(event.responseHeaders)
  if (!prepared.ok) {
    return { action: "fail", reason: "invalid-headers", message: prepared.message }
  }
  // HTTP/2 and HTTP/3 send an empty reason phrase; omit empty, whitespace-only, or non-printable phrases so CDP supplies the default.
  const phrase = typeof event.responseStatusText === "string"
    && event.responseStatusText.trim().length > 0
    && /^[\t\x20-\x7e]+$/.test(event.responseStatusText)
    ? event.responseStatusText
    : undefined
  return {
    action: "fulfill",
    responseCode: code,
    ...(phrase !== undefined ? { responsePhrase: phrase } : {}),
    responseHeaders: prepared.headers,
  }
}

export type PopupGuardHooks = {
  /** Shared per-job retained body budget (defaults to 32 MiB for this guard). */
  bodyBudget?: DocumentBodyBudget
  /** Per-document decoded byte ceiling (defaults to 16 MiB). */
  maxDocumentBytes?: number
  /** Optional abort signal (job cancellation / lease loss / page deadline). */
  signal?: AbortSignal
  /** Called immediately when a fatal containment or interception error latches. */
  onFatal?: (error: PopupGuardError) => void
  /** Test seam: inspect or override CDP decision handling for fault-injection tests. */
  onResponseEvent?: (event: RequestPausedEvent, session: CDPSession) => Promise<boolean> | boolean
  cdpTimeoutMs?: number
  streamTimeoutMs?: number
  closeTimeoutMs?: number
}

export type ArmedPageHandle = {
  /** Release expected teardown state and detach the interceptor session (call after closing the page). */
  release(): Promise<void>
  /** Wait for all in-flight pause decisions to settle. */
  drain(): Promise<void>
}

export type ContextPopupGuard = {
  readonly fatalError: PopupGuardError | null
  readonly diagnostics: PopupGuardDiagnostics
  readonly bodyBudget: DocumentBodyBudget
  assertHealthy(): void
  /**
   * Create one owned page under serialized lane tracking, quarantine any early page events until identity is known,
   * reconcile context.pages(), and arm the page-session Fetch interceptor before any site navigation can run.
   */
  createOwnedPage(hooks?: {
    onRegistered?: (page: Page) => void
    shouldAbort?: () => Error | null
  }): Promise<{ page: Page; release: () => Promise<void> }>
  /** Arm an already-created empty trusted page (used by focused fixtures). */
  armPage(page: Page): Promise<ArmedPageHandle>
  /** Reconcile current pages in the context and close any non-owner pages promptly. */
  reconcile(): Promise<void>
  /** Drain in-flight work and close any tracked extra pages without throwing on expected teardown. */
  close(): Promise<void>
}

type ArmedEntry = {
  page: Page
  session: CDPSession
  closing: boolean
  released: boolean
  pending: Set<Promise<void>>
  onPaused: (event: RequestPausedEvent) => void
  onClose: () => void
  onPageClose: () => void
}

/**
 * Per-context popup containment guard using bounded byte-preserving response streaming and Fetch.fulfillRequest
 * CSP sandbox injection at Fetch Response stage, paired with serialized page ownership and unexpected-page cleanup.
 *
 * Known Chromium 158 behavior: Fetch.continueResponse (and Fetch.fulfillRequest with body omitted) expose injected
 * CSP headers to Playwright without Blink enforcing them; explicit Fetch.fulfillRequest with the body enforces sandbox.
 */
export function createPopupGuard(context: BrowserContext, hooks: PopupGuardHooks = {}): ContextPopupGuard {
  const cdpTimeoutMs = hooks.cdpTimeoutMs ?? DEFAULT_CDP_TIMEOUT_MS
  const streamTimeoutMs = hooks.streamTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS
  const closeTimeoutMs = hooks.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS
  const maxDocumentBytes = hooks.maxDocumentBytes ?? MAX_DOCUMENT_BYTES
  const bodyBudget = hooks.bodyBudget ?? createDocumentBodyBudget(MAX_JOB_DOCUMENT_BYTES)
  const owned = new Set<Page>()
  const armed = new Map<Page, ArmedEntry>()
  const pendingOrphanCloses = new Set<Promise<void>>()
  let quarantine: Page[] | null = null
  let creating = false
  let closed = false
  let fatal: PopupGuardError | null = null
  let closingContext: Promise<void> | null = null
  let generation = 0

  const diagnostics: PopupGuardDiagnostics = {
    armedPages: 0,
    fulfilledResponses: 0,
    redirectPassthroughs: 0,
    errorPassthroughs: 0,
    nonCommittingPassthroughs: 0,
    unexpectedPages: 0,
    unexpectedPageCloseFailures: 0,
    failedRequests: 0,
    totalBodyBytes: 0,
    maxDocumentBytesSeen: 0,
    fatalReason: null,
  }

  const closeContextNow = () => {
    if (closingContext) return closingContext
    closingContext = withTimeout(closeTimeoutMs, context.close().catch(() => {}), "context.close").catch(() => {})
    return closingContext
  }

  const closeUnexpectedPage = (page: Page) => {
    diagnostics.unexpectedPages++
    const task = withTimeout(
      closeTimeoutMs,
      page.close({ runBeforeUnload: false }),
      "unexpected page.close",
    ).catch(() => {
      diagnostics.unexpectedPageCloseFailures++
    }).finally(() => {
      pendingOrphanCloses.delete(task)
    })
    pendingOrphanCloses.add(task)
    return task
  }

  const latchFatal = (reason: PopupGuardReason, message: string, cause?: unknown): PopupGuardError => {
    if (!fatal) {
      fatal = new PopupGuardError(reason, message, cause !== undefined ? { cause } : undefined)
      diagnostics.fatalReason = reason
      hooks.onFatal?.(fatal)
      // Fail closed immediately: close the affected site context so no live untrusted page can run unguarded.
      void closeContextNow()
    }
    return fatal
  }

  const onPage = (page: Page) => {
    if (closed) return
    if (owned.has(page)) return
    if (quarantine) {
      quarantine.push(page)
      return
    }
    latchFatal("unexpected-page", "An unexpected extra page opened in a guarded capture context")
    void closeUnexpectedPage(page)
  }

  context.on("page", onPage)

  const reconcile = async () => {
    const extras: Promise<void>[] = []
    for (const page of context.pages()) {
      if (!owned.has(page)) {
        latchFatal("unexpected-page", "An unexpected extra page was found in a guarded capture context")
        extras.push(closeUnexpectedPage(page))
      }
    }
    if (extras.length) await Promise.allSettled(extras)
  }

  const armPage = async (page: Page): Promise<ArmedPageHandle> => {
    if (fatal) throw fatal
    if (closed) throw new PopupGuardError("session-closed", "Popup guard is already closed")
    owned.add(page)
    let session: CDPSession
    try {
      session = await withTimeout(cdpTimeoutMs, context.newCDPSession(page), "newCDPSession")
    } catch (error) {
      throw latchFatal("guard-setup-failed", "Failed to create CDP session for popup guard", error)
    }

    const entry: ArmedEntry = {
      page,
      session,
      closing: false,
      released: false,
      pending: new Set(),
      onPaused: () => {},
      onClose: () => {},
      onPageClose: () => {},
    }

    const isInactive = () => entry.closing || closed || page.isClosed() || Boolean(fatal) || Boolean(hooks.signal?.aborted)

    const failAndLatch = async (requestId: string | null, reason: PopupGuardReason, message: string, cause?: unknown) => {
      if (entry.closing || closed || page.isClosed()) return
      if (requestId) {
        diagnostics.failedRequests++
        await withTimeout(cdpTimeoutMs, session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }), "Fetch.failRequest").catch(() => {})
      }
      latchFatal(reason, message, cause)
    }

    const readStreamBounded = async (
      requestId: string,
    ): Promise<{ ok: true; bodyBase64: string; bytes: number; releaseBudget: () => void } | { ok: false; reason: PopupGuardReason; message: string; cause?: unknown }> => {
      let handle: string | null = null
      let docBytes = 0
      let reserved = 0
      const chunks: Buffer[] = []
      const releaseBudget = () => {
        if (reserved > 0) {
          bodyBudget.release(reserved)
          reserved = 0
        }
      }
      const streamDeadline = Date.now() + streamTimeoutMs
      try {
        const taken = await withTimeout(
          cdpTimeoutMs,
          session.send("Fetch.takeResponseBodyAsStream", { requestId }),
          "Fetch.takeResponseBodyAsStream",
        )
        handle = taken.stream
        while (true) {
          if (isInactive()) {
            releaseBudget()
            return { ok: false, reason: "aborted", message: "Guarded document stream aborted before completion" }
          }
          const remaining = streamDeadline - Date.now()
          if (remaining <= 0) {
            releaseBudget()
            return { ok: false, reason: "stream-failed", message: `Guarded document stream timed out after ${streamTimeoutMs}ms` }
          }
          const read = await withTimeout(
            Math.min(cdpTimeoutMs, remaining),
            session.send("IO.read", { handle, size: IO_READ_CHUNK_BYTES }),
            "IO.read",
          )
          if (isInactive()) {
            releaseBudget()
            return { ok: false, reason: "aborted", message: "Guarded document stream aborted during read" }
          }
          if (read.data.length > 0) {
            const chunk = read.base64Encoded ? Buffer.from(read.data, "base64") : Buffer.from(read.data, "utf8")
            if (docBytes + chunk.length > maxDocumentBytes) {
              releaseBudget()
              return { ok: false, reason: "body-too-large", message: `Document body exceeded ${maxDocumentBytes} byte limit` }
            }
            if (!bodyBudget.reserve(chunk.length)) {
              releaseBudget()
              return { ok: false, reason: "job-body-budget-exceeded", message: `Aggregate document body budget (${bodyBudget.limitBytes} bytes) exceeded` }
            }
            reserved += chunk.length
            docBytes += chunk.length
            chunks.push(chunk)
          }
          if (read.eof) break
        }
        diagnostics.totalBodyBytes += docBytes
        if (docBytes > diagnostics.maxDocumentBytesSeen) diagnostics.maxDocumentBytesSeen = docBytes
        return {
          ok: true,
          bodyBase64: docBytes === 0 ? "" : Buffer.concat(chunks, docBytes).toString("base64"),
          bytes: docBytes,
          releaseBudget,
        }
      } catch (error) {
        releaseBudget()
        return { ok: false, reason: "stream-failed", message: "Failed while streaming guarded document body", cause: error }
      } finally {
        if (handle) {
          await withTimeout(cdpTimeoutMs, session.send("IO.close", { handle }), "IO.close").catch(() => {})
        }
      }
    }

    const handlePaused = async (event: RequestPausedEvent) => {
      const requestId = event?.requestId
      if (typeof requestId !== "string" || !requestId) {
        await failAndLatch(null, "interception-error", "Fetch.requestPaused arrived without a requestId")
        return
      }
      if (isInactive()) {
        if (!entry.closing && !closed && !page.isClosed()) {
          diagnostics.failedRequests++
          await withTimeout(cdpTimeoutMs, session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }), "Fetch.failRequest").catch(() => {})
        }
        return
      }
      let releaseBudget: (() => void) | null = null
      try {
        if (hooks.onResponseEvent) {
          const handled = await hooks.onResponseEvent(event, session)
          if (handled) return
        }
        const decision = classifyDocumentResponse(event)
        if (decision.action === "continue-request") {
          if (event.responseErrorReason) diagnostics.errorPassthroughs++
          else if (NON_COMMITTING_STATUSES.has(event.responseStatusCode ?? 0)) diagnostics.nonCommittingPassthroughs++
          else diagnostics.redirectPassthroughs++
          await withTimeout(cdpTimeoutMs, session.send("Fetch.continueRequest", { requestId }), "Fetch.continueRequest")
          return
        }
        if (decision.action === "fail") {
          await failAndLatch(requestId, decision.reason, decision.message)
          return
        }

        // Stream and bound the decoded document body before fulfilling; once taken, never continue the original response.
        const bodyResult = await readStreamBounded(requestId)
        if (!bodyResult.ok) {
          if (bodyResult.reason === "aborted") {
            if (!entry.closing && !closed && !page.isClosed()) {
              diagnostics.failedRequests++
              await withTimeout(cdpTimeoutMs, session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }), "Fetch.failRequest").catch(() => {})
            }
            return
          }
          await failAndLatch(requestId, bodyResult.reason, bodyResult.message, bodyResult.cause)
          return
        }
        releaseBudget = bodyResult.releaseBudget

        // Final liveness check: a timed-out, closed, or failed operation must never fulfill later.
        if (isInactive()) {
          if (!entry.closing && !closed && !page.isClosed()) {
            diagnostics.failedRequests++
            await withTimeout(cdpTimeoutMs, session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }), "Fetch.failRequest").catch(() => {})
          }
          return
        }

        await withTimeout(
          cdpTimeoutMs,
          session.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: decision.responseCode,
            ...(decision.responsePhrase !== undefined ? { responsePhrase: decision.responsePhrase } : {}),
            responseHeaders: decision.responseHeaders,
            body: bodyResult.bodyBase64,
          }),
          "Fetch.fulfillRequest",
        )
        diagnostics.fulfilledResponses++
      } catch (error) {
        if (entry.closing || closed || page.isClosed()) return
        await failAndLatch(requestId, "continue-failed", "Failed to enforce document sandbox header", error)
      } finally {
        releaseBudget?.()
      }
    }

    entry.onPaused = (event: RequestPausedEvent) => {
      const task = handlePaused(event).catch((error) => {
        if (!entry.closing && !closed && !page.isClosed()) {
          latchFatal("interception-error", "Unhandled popup guard interception error", error)
        }
      }).finally(() => {
        entry.pending.delete(task)
      })
      entry.pending.add(task)
    }

    entry.onClose = () => {
      if (entry.closing || closed || page.isClosed()) return
      latchFatal("session-closed", "Popup guard CDP session closed while page was active")
    }

    entry.onPageClose = () => {
      entry.closing = true
      owned.delete(page)
      armed.delete(page)
    }

    // Register listeners before enabling interception so no paused response can slip through or hang unhandled.
    session.on("Fetch.requestPaused", entry.onPaused)
    session.on("close", entry.onClose)
    page.on("close", entry.onPageClose)
    armed.set(page, entry)

    try {
      await withTimeout(
        cdpTimeoutMs,
        session.send("Fetch.enable", {
          patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Response" }],
        }),
        "Fetch.enable",
      )
      diagnostics.armedPages++
    } catch (error) {
      entry.closing = true
      session.off("Fetch.requestPaused", entry.onPaused)
      session.off("close", entry.onClose)
      page.off("close", entry.onPageClose)
      armed.delete(page)
      owned.delete(page)
      await session.detach().catch(() => {})
      throw latchFatal("guard-setup-failed", "Failed to enable Fetch response interception for popup guard", error)
    }

    const drain = async () => {
      while (entry.pending.size) await Promise.allSettled([...entry.pending])
    }

    const release = async () => {
      if (entry.released) return
      entry.released = true
      entry.closing = true
      session.off("close", entry.onClose)
      page.off("close", entry.onPageClose)
      await withTimeout(closeTimeoutMs, drain(), "popup guard drain").catch(() => {})
      session.off("Fetch.requestPaused", entry.onPaused)
      armed.delete(page)
      owned.delete(page)
      await withTimeout(cdpTimeoutMs, session.detach().catch(() => {}), "popup guard detach").catch(() => {})
    }

    return { release, drain }
  }

  const createOwnedPage = async ({
    onRegistered,
    shouldAbort,
  }: {
    onRegistered?: (page: Page) => void
    shouldAbort?: () => Error | null
  } = {}) => {
    if (fatal) throw fatal
    if (closed) throw new PopupGuardError("session-closed", "Popup guard is already closed")
    if (creating) throw latchFatal("guard-setup-failed", "Concurrent createOwnedPage on the same guarded lane")
    const gen = ++generation
    creating = true
    const early: Page[] = []
    quarantine = early
    let created: Page | undefined
    try {
      created = await context.newPage()
      if (closed || fatal || gen !== generation) {
        await withTimeout(closeTimeoutMs, created.close({ runBeforeUnload: false }).catch(() => {}), "stale page.close").catch(() => {})
        throw fatal ?? new PopupGuardError("session-closed", "Guarded lane invalidated while creating page")
      }
      owned.add(created)
      quarantine = null
      // Any page event that fired before context.newPage() resolved belongs to an orphan unless it is the exact returned object.
      const extras = early.filter((p) => p !== created)
      if (extras.length) {
        latchFatal("unexpected-page", "An unexpected page opened while creating the owned page")
        await Promise.allSettled(extras.map(closeUnexpectedPage))
      }
      await reconcile()
      if (fatal) throw fatal
      const abortErr = shouldAbort?.()
      if (abortErr) {
        owned.delete(created)
        await withTimeout(closeTimeoutMs, created.close({ runBeforeUnload: false }).catch(() => {}), "aborted page.close").catch(() => {})
        throw abortErr
      }
      onRegistered?.(created)
      const handle = await armPage(created)
      if (fatal) {
        await handle.release()
        throw fatal
      }
      await reconcile()
      if (fatal) {
        await handle.release()
        throw fatal
      }
      const abortAfterArm = shouldAbort?.()
      if (abortAfterArm) {
        await withTimeout(closeTimeoutMs, created.close({ runBeforeUnload: false }).catch(() => {}), "aborted page.close").catch(() => {})
        await handle.release()
        throw abortAfterArm
      }
      return { page: created, release: handle.release }
    } catch (error) {
      quarantine = null
      for (const p of early) {
        if (p !== created && !owned.has(p)) {
          latchFatal("unexpected-page", "An unexpected page opened while creating the owned page")
          void closeUnexpectedPage(p)
        }
      }
      if (created && owned.has(created) && !armed.has(created)) {
        owned.delete(created)
        await withTimeout(closeTimeoutMs, created.close({ runBeforeUnload: false }).catch(() => {}), "failed setup page.close").catch(() => {})
      }
      throw error
    } finally {
      quarantine = null
      creating = false
    }
  }

  const close = async () => {
    if (closed) return
    closed = true
    generation++
    context.off("page", onPage)
    const entries = [...armed.values()]
    for (const entry of entries) {
      entry.closing = true
      entry.session.off("close", entry.onClose)
      entry.page.off("close", entry.onPageClose)
    }
    await withTimeout(closeTimeoutMs, Promise.allSettled(entries.map((e) => Promise.allSettled([...e.pending]))), "popup guard close drain").catch(() => {})
    for (const entry of entries) {
      entry.session.off("Fetch.requestPaused", entry.onPaused)
      await withTimeout(cdpTimeoutMs, entry.session.detach().catch(() => {}), "popup guard detach").catch(() => {})
    }
    armed.clear()
    owned.clear()
    if (pendingOrphanCloses.size) {
      await withTimeout(closeTimeoutMs, Promise.allSettled([...pendingOrphanCloses]), "orphan close drain").catch(() => {})
    }
    if (closingContext) await closingContext
  }

  return {
    get fatalError() { return fatal },
    diagnostics,
    bodyBudget,
    assertHealthy() { if (fatal) throw fatal },
    createOwnedPage,
    armPage,
    reconcile,
    close,
  }
}
