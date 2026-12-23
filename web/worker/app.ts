import { Hono, type Context, type Next } from "hono"
import { ASSET_LIMITS, ASSETS_STATUSES, PAGE_LANDINGS, PAGE_WARNINGS, isGzipKey, ungzipKey, type CaptureMode, type CrawlState, type JobComplete, type KeyFrames, type PageUpload, type PageWarning } from "../shared/types"
import { acceptsGzip, DEFAULT_OBJECT_CONTENT_TYPE, getFile, objectKeyFromPath, objectResponseHeaders } from "./files"
import {
  type AppEnv,
  finishLogin,
  getSession,
  githubEnabled,
  logout,
  requireCaptureToken,
  crossSiteWrite,
  currentEpoch,
  requireSession,
  signOutAll,
  startLogin,
  verifyFileSig,
} from "./auth"
import * as db from "./db"
import { search, withSearch } from "./search"
import { searchUpkeep } from "./search-index"
import { modelServiceReach } from "./models"
import { validStylesSummary } from "../shared/style-parts"
import { canvas } from "./canvas"
import { assetFile, assetStorage, assetsApi, checkAssetBody, dropUnlisted, readCapped, usableAssets } from "./assets"
import { libraryPositions } from "./library-positions"
import { signInPath } from "../shared/safe-next"
import { CAPTURE_PROTOCOL, CAPTURE_PROTOCOL_HEADER, parseProtocol, refusalMessage } from "../shared/capture-protocol"
import { loginOptions, loginVerify, registerOptions, registerVerify, listDevices, removeDevice } from "./passkeys"
import { escapeHtml, ownerLinkPage, ownerLinkSubmit } from "./owner"
import { transfer } from "./transfer"
import { WORKER_VERSION } from "./version"
import { cachedStorageUsage } from "./storage-usage"

export const app = new Hono<AppEnv>()

app.onError((err, c) => {
  console.error(err)
  return c.json({ error: err.message || "Internal error" }, 500)
})

// ---------- Auth ----------

// GitHub is optional: a passkeys-only install has no GitHub App, and an MCP client authorizes through `/sign-in`.
app.get("/auth/login", (c) => startLogin(c))
app.get("/auth/callback", (c) => finishLogin(c))
app.get("/auth/logout", (c) => logout(c))

// The owner link: GET renders the form and burns nothing, POST burns the nonce and signs in.
app.get("/auth/owner", (c) => ownerLinkPage(c))
app.post("/auth/owner", (c) => ownerLinkSubmit(c))

// Passkeys: registration is owner-only, sign-in is anonymous, both single-use in D1.
app.get("/auth/passkey/register/options", (c) => registerOptions(c))
app.post("/auth/passkey/register/verify", (c) => registerVerify(c))
app.get("/auth/passkey/login/options", (c) => loginOptions(c))
app.post("/auth/passkey/login/verify", (c) => loginVerify(c))

/**
 * What this install can sign in with, for the anonymous sign-in page. It needs both facts to avoid
 * offering a dead end: a passkey button when none is registered, or a GitHub link on a passkeys-only
 * install. Nothing here is secret — the login page already reveals the same two things by trying.
 */
app.get("/auth/methods", async (c) => c.json({ github: githubEnabled(c.env), hasPasskeys: await db.hasPasskeys(c.env.DB) }))

// ---------- Transfer (TRANSFER_TOKEN only; 404 when unset) ----------
// Mounted before /api and outside its middleware: a move must not inherit session auth.
app.route("/transfer", transfer)

// ---------- MCP OAuth consent ----------
// MCP clients are sent here by the OAuth provider. Max signs in with the same
// GitHub session as the web app, then approves the client explicitly.

app.get("/authorize", async (c) => {
  const session = await getSession(c)
  if (!session) {
    // `/sign-in` works on a passkeys-only install and returns to this exact URL, query included, so the client's
    // authorization request survives the detour.
    const url = new URL(c.req.url)
    return c.redirect(signInPath(url.pathname + url.search))
  }
  const login = session.ownerId
  const authReq = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw)
  const consent = await c.env.OAUTH_PROVIDER.describeConsent(authReq)
  const { handle, headers } = await c.env.OAUTH_PROVIDER.beginConsent(authReq)
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect to Snip</title>
<style>
  body{font-family:Inter,system-ui,sans-serif;background:#fcfcfc;color:#222;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
  .card{background:#fff;border:1px solid #0001;border-radius:14px;padding:28px;max-width:420px;box-shadow:0 10px 15px -3px #0000000f}
  h1{font-size:18px;margin:0 0 8px} p{font-size:14px;color:#555;line-height:1.5}
  code{background:#0000000a;padding:2px 6px;border-radius:6px}
  .row{display:flex;gap:8px;margin-top:20px}
  button{font:inherit;font-size:13px;font-weight:500;border-radius:8px;padding:8px 14px;cursor:pointer;border:1px solid #0002;background:#fff}
  button.primary{background:oklch(0.585 0.233 277.117);color:#fff;border-color:transparent}
  @media (prefers-color-scheme: dark){body{background:#111;color:#eee}.card{background:#1b1b1b;border-color:#fff2}p{color:#aaa}button{background:#222;color:#eee;border-color:#fff3}}
</style></head><body><form class="card" method="post" action="/authorize">
<h1>Allow ${escapeHtml(consent.clientName || "this app")} to use Snip?</h1>
<p>Signed in as <code>${escapeHtml(login)}</code>. The client will be able to search, read and add design references and collections.</p>
<p>It will be redirected to <code>${escapeHtml(consent.redirectHost)}</code>.</p>
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<div class="row"><button class="primary" name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></div>
</form></body></html>`
  return new Response(html, {
    headers: new Headers([
      ...headers,
      ["content-type", "text/html; charset=utf-8"],
      // The consent page must never be framed (clickjacking).
      ["content-security-policy", "frame-ancestors 'none'"],
      ["x-frame-options", "DENY"],
    ]),
  })
})

app.post("/authorize", async (c) => {
  const refused = crossSiteWrite(c.req.raw, { json: false })
  if (refused) return c.text(refused, 403)
  const session = await getSession(c)
  if (!session) return c.text("Not signed in", 401)
  const form = await c.req.formData()
  const handle = String(form.get("handle") ?? "")
  if (form.get("decision") !== "approve") {
    const denied = await c.env.OAUTH_PROVIDER.denyConsent(c.req.raw, handle)
    return new Response(null, { status: 302, headers: denied.headers })
  }
  const approved = await c.env.OAUTH_PROVIDER.approveConsent(c.req.raw, handle)
  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request: approved.request,
    // Grants are bound to the owner identity, not to whichever method signed in.
    userId: session.ownerId,
    metadata: { label: session.label },
    scope: approved.request.scope,
    // The epoch is read from the database, not the session: a dev session reports -1 ("never
    // checked"), and a grant must still stop working at the next sign-out everywhere.
    props: { ownerId: session.ownerId, epoch: await currentEpoch(c.env.DB) },
  })
  const headers = new Headers(approved.headers)
  headers.set("location", redirectTo)
  return new Response(null, { status: 302, headers })
})

// ---------- Files (R2) ----------

app.get("/files/*", async (c) => {
  const key = objectKeyFromPath(c.req.path, "/files/")
  if (!key) return c.notFound()
  const signedOk = await verifyFileSig(c.env, key, c.req.query("exp"), c.req.query("sig"))
  if (!signedOk && !(await getSession(c))) return c.json({ error: "unauthorized" }, 401)
  // Byte ranges, which Safari needs before it will play a video. R2 reads the Range header itself. A gzipped file has
  // two representations, so R2's byte offsets fit neither safely: it is always sent whole, which HTTP allows.
  const gzipped = isGzipKey(key)
  const ranged = !gzipped && c.req.header("range")?.startsWith("bytes=")
  // A client that takes gzip gets the stored bytes as they are; any other gets them unzipped (worker/files.ts).
  const passthrough = gzipped && acceptsGzip(c.req.raw)
  // A range R2 can't satisfy is ignored and the whole file sent, which HTTP allows.
  const file = ranged
    ? await getFile(c.env.FILES, key, { range: c.req.raw.headers }).catch(() => getFile(c.env.FILES, key))
    : await getFile(c.env.FILES, key, undefined, { unzip: !passthrough })
  if (!file) return c.notFound()
  const obj = file.object
  const headers = objectResponseHeaders(obj, "metadata")
  // R2's ETag names the stored bytes. The unzipped body is the same content in another encoding: a weak validator.
  if (gzipped && !passthrough) headers.set("etag", `W/${obj.httpEtag}`)
  headers.set("accept-ranges", gzipped ? "none" : "bytes")
  if (gzipped) headers.set("vary", "accept-encoding")
  // No content-length on either: the unzipped size isn't stored, and the edge may re-encode a passed-through body.
  if (passthrough) headers.set("content-encoding", "gzip")
  headers.set("cache-control", "private, max-age=86400, immutable")
  headers.set("x-content-type-options", "nosniff")
  if (/^refs\/[^/]+\/[^/]+\/assets\//.test(key)) {
    // Any file a page used, opened on its own: no scripts, no popups, and nothing fetched from anywhere, so an SVG can't track who opened it.
    headers.set("content-security-policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'")
  } else if (key.endsWith(".html") || key.endsWith(".svg")) {
    // Captured third-party HTML, or a site's SVG icon opened on its own: no scripts, opaque origin, no access to our cookies.
    headers.set("content-security-policy", "sandbox allow-popups; script-src 'none'; object-src 'none'; base-uri *")
  }
  if (key.endsWith(".json") && c.req.query("download")) {
    headers.set("content-disposition", `attachment; filename="${ungzipKey(key).split("/").slice(-2).join("-")}"`)
  }
  const range = ranged && obj.body ? obj.range : undefined
  if (range) {
    // Runtimes differ in which keys they set (some set suffix: undefined), so check values, not keys.
    const r = range as { offset?: number; length?: number; suffix?: number }
    const start = typeof r.suffix === "number" ? Math.max(0, obj.size - r.suffix) : (r.offset ?? 0)
    const length = Math.min(obj.size - start, typeof r.suffix === "number" ? obj.size - start : (r.length ?? obj.size - start))
    headers.set("content-range", `bytes ${start}-${start + length - 1}/${obj.size}`)
    headers.set("content-length", String(length))
    return new Response(obj.body, { status: 206, headers })
  }
  // "manual": the body is already gzip, so the runtime must send it as is instead of compressing it again.
  return new Response(file.body, { headers, encodeBody: passthrough ? "manual" : "automatic" })
})

// ---------- Web API ----------

const api = new Hono<AppEnv>()
api.use("*", async (c, next) => {
  // An image upload is multipart, so it skips the JSON-only rule. It is still refused from any
  // other origin or site, and the Lax session cookie never rides a cross-site POST.
  const upload = c.req.method === "POST" && c.req.path === "/api/images"
  const refused = crossSiteWrite(c.req.raw, { json: !upload })
  if (refused) return c.json({ error: refused }, 403)
  // Without the JSON rule, an upload must prove it comes from this origin rather than merely not deny it.
  if (upload && c.req.header("origin") !== new URL(c.req.url).origin && c.req.header("sec-fetch-site") !== "same-origin")
    return c.json({ error: "upload must come from this site" }, 403)
  await next()
})
api.use("*", requireSession)
// A capture merged into its site's one website (migration 0035) keeps its id: its paths answer as that website's.
const mergedId = async (c: Context<AppEnv>, next: Next) => {
  const id = c.req.param("id")
  const canonical = id ? await db.canonicalReferenceId(c.env.DB, id) : id
  if (canonical === id) return next()
  const url = new URL(c.req.url)
  url.pathname = url.pathname.replace(`/references/${id}`, `/references/${canonical}`)
  return c.redirect(url.toString(), 307)
}
api.use("/references/:id", mergedId)
api.use("/references/:id/*", mergedId)
api.route("/library-positions", libraryPositions)

api.get("/me", (c) => {
  const session = c.get("session")
  return c.json({ login: session.ownerId, ownerId: session.ownerId, method: session.method })
})

// Signs everything out: the counter in the owners row moves, and every cookie and every MCP
// grant minted before it stops being accepted. Agents have to connect again.
api.post("/sign-out-all", async (c) => c.json({ ok: true, epoch: await signOutAll(c.env, c.get("session")) }))

// The owner's signed-in devices (passkeys only; GitHub sign-ins leave no device row).
api.get("/passkeys", (c) => listDevices(c))
api.delete("/passkeys/:id", (c) => removeDevice(c))

api.get("/cloud-status", async (c) => {
  const [owner, passkeys, counts, signedInPages] = await Promise.all([db.firstOwner(c.env.DB), db.hasPasskeys(c.env.DB), db.libraryCounts(c.env.DB), db.signedInPageCount(c.env.DB)])
  const methods: ("passkey" | "github")[] = []
  if (passkeys) methods.push("passkey")
  if (githubEnabled(c.env)) methods.push("github")
  return c.json({
    version: WORKER_VERSION,
    hasOwner: !!owner,
    ownerId: owner?.id ?? null,
    methods,
    counts,
    // Pages captured while signed in, which the enable-cloud sheet names before the library is copied.
    signedInPages,
  })
})

// Whether search reaches the desktop model service it was given; the account menu says so when it doesn't.
api.get("/search-models", async (c) => c.json({ service: await modelServiceReach(c.env) }))

const listFilter = (q: Record<string, string>): db.ListFilter => ({
  q: q.q || undefined,
  collectionId: q.collection || undefined,
  referenceId: q.reference || undefined,
  path: q.path || undefined,
  domain: q.domain || undefined,
  status: q.status || undefined,
  // No sort: newest first, or search's order for a query.
  sort: (q.sort as db.SortOrder) || undefined,
  limit: q.limit ? Number(q.limit) : undefined,
  cursor: q.cursor || null,
})

/** Search upkeep after the response, where the runtime gives a context to wait on. */
const upkeep = (c: Context<AppEnv>) => {
  try {
    c.executionCtx.waitUntil(searchUpkeep(c.env.DB, c.env.FILES, { env: c.env }))
  } catch {}
}

api.get("/references", async (c) => {
  upkeep(c)
  return c.json(await db.listReferences(c.env.DB, await withSearch(c.env.DB, listFilter(c.req.query()), c.env)))
})
api.get("/pages", async (c) => c.json(await db.listPages(c.env.DB, await withSearch(c.env.DB, listFilter(c.req.query()), c.env))))
/** The search field's one call: the saved site the query names, then ranked websites and pages (search.ts search). */
api.get("/search", async (c) => {
  const q = c.req.query("q") ?? ""
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 20, 1), 50)
  upkeep(c)
  return c.json(await search(c.env.DB, q, { limit, env: c.env, debug: c.req.query("debug") === "1", collectionId: c.req.query("board") || undefined }))
})
api.get("/animations", async (c) => c.json(await db.listAnimations(c.env.DB, listFilter(c.req.query()))))

api.post("/references", async (c) => {
  const body = await c.req.json<{ url: string; mode: CaptureMode; maxPages?: number; collectionIds?: string[]; notes?: string; options?: unknown; allowDuplicate?: boolean }>()
  if (typeof body.url !== "string") return c.json({ error: "url is required" }, 400)
  try {
    if (!body.allowDuplicate) {
      const saved = await db.findSaved(c.env.DB, body.url, body.mode === "crawl" ? "crawl" : "single")
      if (saved) return c.json({ error: "This URL is already saved", existing: saved.reference, page: saved.page }, 409)
    }
    // The page joins its site's one website (a new one for a new site). The answer stays that website, with the capture run that
    // saves the page (`run`) and the page's own address (`pageUrl`) added.
    const saved = await db.saveToSite(c.env.DB, {
      url: body.url,
      mode: body.mode === "crawl" ? "crawl" : "single",
      maxPages: body.maxPages,
      collectionIds: body.collectionIds,
      notes: body.notes,
      options: db.cleanOptions(body.options),
    })
    return c.json({ ...saved.reference, run: saved.run, pageUrl: saved.url }, 201)
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400)
  }
})

api.patch("/references/:id", async (c) => {
  type Body = { notes?: unknown; notesBase?: unknown; shareSignedIn?: unknown }
  const body = await c.req.json<Body | null>().catch((): Body => ({}))
  if (!body || typeof body !== "object") return c.json({ error: "Send a JSON object" }, 400)
  if (!("notes" in body) && !("shareSignedIn" in body)) return c.json({ error: "notes or shareSignedIn is required" }, 400)
  if ("shareSignedIn" in body && typeof body.shareSignedIn !== "boolean") return c.json({ error: "shareSignedIn must be true or false" }, 400)
  if (typeof body.notes === "string" && body.notes.length > db.MAX_NOTES) return c.json({ error: `Notes are limited to ${db.MAX_NOTES} characters` }, 400)
  const id = c.req.param("id")
  // With notesBase (the note as the editor last read it), a note saved meanwhile by another writer is not replaced.
  if ("notes" in body && "notesBase" in body) {
    const saved = await db.setNotesOver(c.env.DB, id, body.notes, body.notesBase)
    if (saved === "not found") return c.json({ error: "not found" }, 404)
    if (saved !== "saved") return c.json({ error: "This note changed since you opened it", notes: saved.current }, 409)
  }
  const found = await Promise.all([
    "notes" in body && !("notesBase" in body) ? db.setNotes(c.env.DB, id, body.notes) : true,
    typeof body.shareSignedIn === "boolean" ? db.setShareSignedIn(c.env.DB, id, body.shareSignedIn) : true,
  ])
  return found.every(Boolean) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404)
})

api.get("/agent", async (c) => c.json(await db.getPresence(c.env.DB)))
api.get("/library/revision", async (c) => {
  c.header("cache-control", "private, no-store")
  return c.json({ revision: await db.libraryRevision(c.env.DB) })
})
api.get("/storage", async (c) => {
  c.header("cache-control", "private, no-store")
  return c.json(await cachedStorageUsage({ files: c.env.FILES, requestUrl: c.req.url, sessionSecret: c.env.SESSION_SECRET }))
})

api.get("/references/:id", async (c) => {
  const r = await db.getReference(c.env.DB, c.req.param("id"))
  return r ? c.json(r) : c.json({ error: "not found" }, 404)
})

api.post("/references/:id/recapture", async (c) => {
  const id = c.req.param("id")
  if (!(await db.requeueReference(c.env.DB, id))) {
    return (await db.getReferenceRecord(c.env.DB, id)) ? c.json({ error: "This capture is still in progress. Stop it or wait for it to finish, then recapture." }, 409) : c.json({ error: "not found" }, 404)
  }
  return c.json({ ok: true })
})

// Pause, resume and stop take effect between pages: the page being captured always finishes.
const control = (action: (database: D1Database, id: string) => Promise<boolean>) => async (c: Context<AppEnv>) => {
  const id = c.req.param("id")!
  if (!(await action(c.env.DB, id))) return c.json({ error: "This capture can't do that right now" }, 409)
  const ref = await db.getReference(c.env.DB, id)
  return c.json(ref?.reference ?? null)
}
api.post("/references/:id/pause", control(db.requestPause))
api.post("/references/:id/resume", control(db.resumeReference))
api.post("/references/:id/stop", control(db.requestStop))
// Unlike the graceful Stop endpoint, Cancel revokes the running lease immediately. It names the capture run the user is looking
// at: a Recapture started from another window reuses the id with the next run, and a stale Cancel must not end it.
api.post("/references/:id/cancel", async (c) => {
  const id = c.req.param("id")
  const { run } = await c.req.json<{ run?: unknown }>().catch(() => ({ run: undefined }))
  if (typeof run !== "number" || !Number.isInteger(run)) return c.json({ error: "Cancel needs the capture run it is for" }, 400)
  if (!(await db.cancelReference(c.env.DB, id, run))) {
    const current = await db.getReference(c.env.DB, id)
    const restarted = current && current.reference.captureRun !== run
    return c.json({ error: restarted ? "This website was captured again since this window loaded it, so nothing was cancelled" : "This capture can't do that right now" }, 409)
  }
  c.executionCtx.waitUntil(db.cleanupRetiredFiles(c.env.DB, c.env.FILES))
  const ref = await db.getReference(c.env.DB, id)
  return c.json(ref?.reference ?? null)
})

api.delete("/references/:id", async (c) => {
  await db.deleteReference(c.env.DB, c.req.param("id"))
  c.executionCtx.waitUntil(db.cleanupRetiredFiles(c.env.DB, c.env.FILES))
  return c.json({ ok: true })
})

api.delete("/pages/:id", async (c) => {
  const result = await db.deletePage(c.env.DB, c.req.param("id"))
  if (result.status === "not_found") return c.json({ error: "not found" }, 404)
  if (result.status === "busy") return c.json({ error: "This capture is still in progress. Stop it or wait for it to finish, then delete." }, 409)
  c.executionCtx.waitUntil(db.cleanupRetiredFiles(c.env.DB, c.env.FILES))
  return c.json({
    ok: true,
    referenceId: result.referenceId,
    deletedReference: result.deletedReference,
    ...(result.deletedReference ? {} : { remainingPages: result.remainingPages }),
  })
})

api.put("/references/:id/collections/:cid", async (c) => {
  const result = await db.setReferenceCollection(c.env.DB, c.req.param("id"), c.req.param("cid"), true)
  return result === "ok" ? c.json({ ok: true }) : c.json({ error: result === "no collection" ? "collection not found" : "not found" }, 404)
})
api.delete("/references/:id/collections/:cid", async (c) => {
  const result = await db.setReferenceCollection(c.env.DB, c.req.param("id"), c.req.param("cid"), false)
  return result === "ok" ? c.json({ ok: true }) : c.json({ error: result === "no collection" ? "collection not found" : "not found" }, 404)
})

// Save selected pages to a collection, or take them out. Pages keep their files and their website.
api.post("/collections/:cid/pages", async (c) => {
  const body = await c.req.json<{ pageIds?: unknown; member?: unknown }>().catch(() => ({}) as { pageIds?: unknown; member?: unknown })
  const pageIds = Array.isArray(body.pageIds) ? body.pageIds.filter((x): x is string => typeof x === "string") : []
  if (!pageIds.length) return c.json({ error: "pageIds is required" }, 400)
  if (pageIds.length > db.MAX_PAGES_PER_CHANGE) return c.json({ error: `At most ${db.MAX_PAGES_PER_CHANGE} pages at a time` }, 400)
  let changed: number | null
  try {
    changed = await db.setPageCollection(c.env.DB, c.req.param("cid"), pageIds, body.member !== false)
  } catch (e) {
    if (e instanceof db.StalePagesError) return c.json({ error: e.message, missingPageIds: e.missing }, 409)
    throw e
  }
  return changed === null ? c.json({ error: "collection not found" }, 404) : c.json({ ok: true, changed })
})

api.get("/collections", async (c) => c.json(await db.listCollections(c.env.DB)))
api.post("/collections", async (c) => {
  const { name, description } = await c.req.json<{ name: string; description?: string }>()
  const invalid = db.nameError(name)
  if (invalid) return c.json({ error: invalid }, 400)
  return c.json({ id: await db.createCollection(c.env.DB, name, description) }, 201)
})
api.patch("/collections/:id", async (c) => {
  const { name, description } = await c.req.json<{ name: string; description?: string | null }>()
  const invalid = db.nameError(name)
  if (invalid) return c.json({ error: invalid }, 400)
  await db.updateCollection(c.env.DB, c.req.param("id"), name, description)
  return c.json({ ok: true })
})
api.delete("/collections/:id", async (c) => {
  await db.deleteCollection(c.env.DB, c.req.param("id"))
  return c.json({ ok: true })
})

// Images, sections, counts and board canvases.
api.route("/", canvas)
// A page's and a website's assets, and the asset storage limit.
api.route("/", assetsApi)

app.route("/api", api)

// ---------- Capture agent API (bearer CAPTURE_TOKEN) ----------

const agent = new Hono<AppEnv>()
agent.use("*", requireCaptureToken)
agent.use("*", async (c, next) => {
  const sent = c.req.header(CAPTURE_PROTOCOL_HEADER)
  // `expectedProtocol` lets an agent tell which side is out of date from the numbers, which a Worker before 1.5.0 never said.
  if (sent !== String(CAPTURE_PROTOCOL)) {
    // Remembered for the browser's banner, which would call this agent offline. The agent hears why whether or not the note is kept.
    c.executionCtx.waitUntil(db.noteRefusedAgent(c.env.DB, parseProtocol(sent)).catch((error) => console.error("refused agent not recorded", error)))
    return c.json({ error: refusalMessage(sent), expectedProtocol: CAPTURE_PROTOCOL }, 426)
  }
  await next()
})

// The lease a claim issued. One agent holds a job at a time; a missing or replaced lease matches no job, so the call is answered "job is gone".
const leaseFrom = (c: { req: { header(name: string): string | undefined } }) => c.req.header("x-snip-capture-lease") ?? ""

// Lets `npm run doctor` check the URL and token without claiming a job or touching presence.
agent.get("/ping", (c) => c.json({ ok: true }))

agent.post("/jobs/claim", async (c) => {
  const job = await db.claimJob(c.env.DB).catch(async (error) => {
    // The agent that asked is running: record it, so the failure is not reported as "start the agent".
    await db.touchPresence(c.env.DB, "idle", null).catch(() => {})
    throw error
  })
  c.executionCtx.waitUntil(db.cleanupRetiredFiles(c.env.DB, c.env.FILES))
  await db.touchPresence(c.env.DB, job ? "busy" : "idle", job?.id ?? null)
  // An idle agent asks every few seconds: the time to index in the background, never during a capture.
  if (!job) upkeep(c)
  // Advertise on every claim, including resumed jobs: the destination may have been upgraded since the last one.
  if (!job) return c.body(null, 204)
  // The asset budget is what the library's limit leaves: at or below 0 the agent keeps none and says so on each page.
  const storage = await assetStorage(c.env.DB)
  return c.json({
    ...job,
    recordingFormats: ["gif", "webm"],
    features: ["sections", "live", "schemes", "icon", "gzip", "sectionThumbs", "text", "style-parts", "assets", "incomplete", "partial", "panel"],
    assetBudget: storage.limitBytes - storage.usedBytes,
  })
})

agent.post("/heartbeat", async (c) => {
  const { jobId } = await c.req.json<{ jobId?: string | null }>().catch(() => ({ jobId: null }))
  if (jobId && !(await db.renewLease(c.env.DB, jobId, leaseFrom(c)))) return c.json({ error: "job is gone" }, 410)
  await db.touchPresence(c.env.DB, jobId ? "busy" : "idle", jobId ?? null)
  return c.json({ ok: true })
})

agent.post("/jobs/:id/progress", async (c) => {
  const { message } = await c.req.json<{ message: string }>()
  if (!(await db.setProgress(c.env.DB, c.req.param("id"), leaseFrom(c), message))) return c.json({ error: "job is gone" }, 410)
  await db.touchPresence(c.env.DB, "busy", c.req.param("id"))
  return c.json({ ok: true })
})

agent.get("/jobs/:id/control", async (c) => {
  const result = await db.getControl(c.env.DB, c.req.param("id"), leaseFrom(c))
  return result ? c.json(result) : c.json({ error: "job is gone" }, 410)
})

agent.post("/jobs/:id/pause", async (c) => {
  const state = await c.req.json<CrawlState>()
  // ?release: the agent is stopping and hands the crawl back whether or not a pause was asked for.
  const result = await db.pauseJob(c.env.DB, c.req.param("id"), leaseFrom(c), state, c.req.query("release") !== undefined)
  if (result === "gone") return c.json({ error: "job is gone" }, 410)
  if (result === "changed") return c.json({ error: "pause no longer requested" }, 409)
  await db.touchPresence(c.env.DB, "idle", null)
  return c.json({ ok: true })
})

agent.put("/files/*", async (c) => {
  const key = objectKeyFromPath(c.req.path, "/agent/files/", { decode: false })
  const lease = leaseFrom(c)
  if (!key?.startsWith("refs/")) return c.json({ error: "bad key" }, 400)
  const parts = key.split("/")
  // The file goes in the namespace of the capture this lease holds.
  const attempt = await db.leasedAttempt(c.env.DB, parts[1]!, lease)
  if (!attempt || parts[2] !== attempt) return c.json({ error: "job is gone" }, 410)
  const upload = await db.beginUpload(c.env.DB, parts[1]!, lease, key)
  if (!upload) return c.json({ error: "job is gone" }, 410)
  let contentType = c.req.header("content-type") ?? DEFAULT_OBJECT_CONTENT_TYPE
  let body: ReadableStream | ArrayBuffer | null = c.req.raw.body
  // An asset file is untrusted bytes from a website: its type comes from its name, never the agent's header, and it is checked before it is kept.
  if (parts[3] === "assets") {
    const file = assetFile(key, `refs/${parts[1]}/${parts[2]}/`)
    if (!file) {
      await db.finishUpload(c.env.DB, upload)
      return c.json({ error: "bad key" }, 400)
    }
    // A file over its cap is refused as soon as it shows it, never buffered whole.
    const bytes = await readCapped(c.req.raw, file.kind === "thumb" ? ASSET_LIMITS.thumbBytes : ASSET_LIMITS.fileBytes)
    if (!bytes) {
      await db.finishUpload(c.env.DB, upload)
      return c.json({ error: "asset too large" }, 413)
    }
    const refused = await checkAssetBody(file, bytes)
    if (refused) {
      await db.finishUpload(c.env.DB, upload)
      return c.json({ error: refused }, refused === "asset too large" ? 413 : 400)
    }
    contentType = file.mime
    body = bytes
  }
  // The pin outlives a failed postcheck or stale-key deletion, where the object may exist. A failed write stored nothing, so its pin goes.
  try {
    await c.env.FILES.put(key, body, { httpMetadata: { contentType } })
  } catch (error) {
    await db.finishUpload(c.env.DB, upload)
    throw error
  }
  if (!(await db.isCapturing(c.env.DB, parts[1]!, lease))) {
    await c.env.FILES.delete(key)
    await db.finishUpload(c.env.DB, upload)
    return c.json({ error: "job is gone" }, 410)
  }
  await db.finishUpload(c.env.DB, upload)
  return c.json({ key })
})

const num = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0
/** Sections as the agent sends them: the viewer and MCP position clips and crops from these numbers. */
function validSections(sections: unknown): sections is NonNullable<PageUpload["sections"]> {
  return Array.isArray(sections) && sections.length <= 64 && sections.every((s) =>
    s && typeof s === "object" && typeof s.key === "string" && (s.thumbKey === undefined || typeof s.thumbKey === "string") && typeof s.label === "string" && s.label.length <= 200 &&
    ["header", "hero", "section", "footer"].includes(s.kind) && num(s.y) && num(s.height) &&
    (s.live === undefined || (s.live && typeof s.live.key === "string" && num(s.live.height) && num(s.live.durationMs) && (s.live.y === undefined || num(s.live.y)))))
}

/** Warnings as the agent sends them: the known codes, each at most once. */
const validWarnings = (warnings: unknown): warnings is PageWarning[] =>
  Array.isArray(warnings) && new Set(warnings).size === warnings.length && warnings.every((code) => (PAGE_WARNINGS as readonly unknown[]).includes(code))
/** Page text for search, within the caps the capture agent keeps to (capture/src/text.ts). */
function validText(text: unknown): text is NonNullable<PageUpload["text"]> {
  if (!text || typeof text !== "object") return false
  const t = text as Record<string, unknown>
  return typeof t.body === "string" && t.body.length <= 12_000 &&
    (t.sections === undefined || (Array.isArray(t.sections) && t.sections.length <= 64 && t.sections.every((s) => typeof s === "string" && s.length <= 1_500)))
}

agent.post("/jobs/:id/pages", async (c) => {
  const id = c.req.param("id")
  const lease = leaseFrom(c)
  const attempt = await db.leasedAttempt(c.env.DB, id, lease)
  if (!attempt) return c.json({ error: "job is gone" }, 410)
  const page = await c.req.json<PageUpload>()
  const prefix = `refs/${id}/${attempt}/`
  if (page.sections !== undefined && !validSections(page.sections)) return c.json({ error: "bad sections" }, 400)
  const alt = page.altScheme
  if (alt !== undefined && !(alt && (alt.scheme === "light" || alt.scheme === "dark") && typeof alt.desktopKey === "string" && typeof alt.desktopThumbKey === "string" &&
    num(alt.desktopWidth) && num(alt.desktopHeight) && Array.isArray(alt.sectionKeys) && alt.sectionKeys.length <= 64 && alt.sectionKeys.every((k) => k === null || typeof k === "string")))
    return c.json({ error: "bad altScheme" }, 400)
  if (page.text !== undefined && !validText(page.text)) return c.json({ error: "bad text" }, 400)
  if (page.warnings !== undefined && !validWarnings(page.warnings)) return c.json({ error: "bad warnings" }, 400)
  if (page.partial !== undefined && page.partial !== true) return c.json({ error: "bad partial" }, 400)
  if (page.landing !== undefined && !(PAGE_LANDINGS as readonly unknown[]).includes(page.landing)) return c.json({ error: "bad landing" }, 400)
  const keys = [page.desktopKey, page.desktopThumbKey, page.mobileKey, page.mobileThumbKey, page.snapshotKey, page.stylesKey, ...(page.sections ?? []).flatMap((s) => [s.key, s.thumbKey, s.live?.key]), alt?.desktopKey, alt?.desktopThumbKey, ...(alt?.sectionKeys ?? []), ...page.animations.flatMap((a) => [a.gifKey, a.sheetKey])]
  if (keys.some((key) => key && !key.startsWith(prefix))) return c.json({ error: "bad file key" }, 400)
  const usable = page.assets === undefined ? undefined : usableAssets(page.assets, prefix)
  if (usable === null) return c.json({ error: "bad assets" }, 400)
  if (usable && usable.length < page.assets!.length) console.warn(`page assets: kept ${usable.length} of ${page.assets!.length}`)
  if (usable) page.assets = usable
  if (page.assetsStatus !== undefined && !(ASSETS_STATUSES as readonly unknown[]).includes(page.assetsStatus)) return c.json({ error: "bad assets" }, 400)
  // A full library keeps no assets, however the agent counted its budget: two captures can each have been given what was left. Once
  // one page of a capture has kept none for that reason the rest keep none too, even if room is made meanwhile: the agent uploads each
  // file once per capture, and the files that page sent are removed below. Pages kept from an earlier capture don't count: a recapture
  // made to fetch what a full library left out starts with room.
  // A page captured with the saved sign-in keeps its assets like the rest of it; they are withheld wherever the page is (pages.signed_in).
  const full = page.assets?.length
    ? (await assetStorage(c.env.DB)).full || (await db.attemptHitAssetLimit(c.env.DB, id))
    : false
  const assets = full ? { list: [], status: "limit" as const }
    : page.assetsStatus ? { list: page.assets ?? [], status: page.assetsStatus } : undefined
  // A summary that doesn't check out is dropped, not refused: the page still has its full styles file.
  const stylesSummary = page.stylesKey && validStylesSummary(page.stylesSummary, prefix) ? page.stylesSummary : null
  const pageId = await db.addPage(c.env.DB, id, lease, { ...page, stylesSummary }, assets)
  if (pageId === db.KEPT_EARLIER_PAGE) return c.json({ kept: true })
  // Files the agent uploaded for assets that were not kept would sit unlisted and uncounted until the website goes: remove those no page uses.
  if (pageId && assets && !assets.list.length && page.assets?.length) c.executionCtx.waitUntil(dropUnlisted(c.env.DB, c.env.FILES, page.assets))
  return pageId ? c.json({ id: pageId }) : c.json({ error: "job is gone" }, 410)
})

agent.post("/jobs/:id/complete", async (c) => {
  const id = c.req.param("id")
  const lease = leaseFrom(c)
  const attempt = await db.leasedAttempt(c.env.DB, id, lease)
  if (!attempt) return c.json({ error: "job is gone" }, 410)
  const body = await c.req.json<JobComplete>()
  const prefix = `refs/${id}/${attempt}/`
  if (body.coverKey && !body.coverKey.startsWith(prefix)) return c.json({ error: "bad file key" }, 400)
  // Only an icon saved with this capture is kept. An older agent sends the site's icon URL instead, which Snip never loads.
  if (!body.favicon?.startsWith(prefix)) body.favicon = null
  if (!(await db.completeJob(c.env.DB, id, lease, body))) return c.json({ error: "job is gone" }, 410)
  await db.touchPresence(c.env.DB, "idle", null)
  return c.json({ ok: true })
})

agent.post("/jobs/:id/fail", async (c) => {
  const { error } = await c.req.json<{ error: string }>()
  if (!(await db.failJob(c.env.DB, c.req.param("id"), leaseFrom(c), error))) return c.json({ error: "job is gone" }, 410)
  await db.touchPresence(c.env.DB, "idle", null)
  return c.json({ ok: true })
})

// ---------- Key frames: worked out by the agent when it has no capture to do, for new and older recordings alike ----------

const KEY_FRAMES_JSON_MAX = 64_000
const KEY_FRAMES_SHEET_MAX = 2_000_000
/** Where a recording's key-frame sheet is stored: next to it, under the same capture prefix, so it is cleaned up with it. */
export const keyFramesSheetKey = (recordingKey: string) => recordingKey.replace(/\.[a-z0-9]+$/i, "") + "-keys.jpg"

function validKeyFrames(k: unknown): k is KeyFrames {
  if (!k || typeof k !== "object") return false
  const v = k as Record<string, unknown>
  const strings = (a: unknown, max: number, len: number) => Array.isArray(a) && a.length <= max && a.every((x) => typeof x === "string" && x.length <= len)
  return Number.isInteger(v.version) && (v.version as number) >= 1 && typeof v.summary === "string" && v.summary.length <= 4_000 &&
    strings(v.tags, 24, 24) && Array.isArray(v.frames) && v.frames.length <= 16
}

agent.get("/key-frames/pending", async (c) => {
  const version = Math.max(1, Math.floor(Number(c.req.query("version")) || 1))
  const limit = Math.min(20, Math.max(1, Math.floor(Number(c.req.query("limit")) || 5)))
  return c.json({ items: await db.keyFramesPending(c.env.DB, version, limit) })
})

agent.get("/animations/:id/recording", async (c) => {
  const a = await db.getAnimation(c.env.DB, c.req.param("id"))
  const object = a && (await c.env.FILES.get(a.gifKey))
  if (!a || !object) return c.json({ error: "recording not found" }, 404)
  return new Response(object.body, { headers: { "content-type": object.httpMetadata?.contentType ?? "application/octet-stream", "x-snip-recording-key": a.gifKey } })
})

agent.post("/animations/:id/key-frames", async (c) => {
  const text = await c.req.text()
  const body = (() => { try { return JSON.parse(text) as { recordingKey?: unknown; keyFrames?: unknown; sheet?: unknown } } catch { return null } })()
  if (!body || typeof body.recordingKey !== "string" || !validKeyFrames(body.keyFrames)) return c.json({ error: "bad key frames" }, 400)
  const keyFrames = body.keyFrames
  const sheet = typeof body.sheet === "string" ? Uint8Array.from(atob(body.sheet), (ch) => ch.charCodeAt(0)) : null
  const sheetInfo = keyFrames.sheet
  keyFrames.sheet = null
  if (JSON.stringify(keyFrames).length > KEY_FRAMES_JSON_MAX) return c.json({ error: "key frames too large" }, 413)
  if (sheet && (sheet.byteLength > KEY_FRAMES_SHEET_MAX || sheet[0] !== 0xff || sheet[1] !== 0xd8)) return c.json({ error: "bad sheet" }, 400)
  const recordingKey = body.recordingKey
  const current = await db.getAnimation(c.env.DB, c.req.param("id"))
  if (current?.gifKey !== recordingKey) return c.json({ error: "recording is gone" }, 404)
  if ((current.meta?.keyFrames?.version ?? 0) > keyFrames.version) return c.json({ error: "newer key frames are stored" }, 409)
  let key: string | null = null
  if (sheet && sheetInfo && num(sheetInfo.width) && num(sheetInfo.height) && num(sheetInfo.columns)) {
    key = keyFramesSheetKey(recordingKey)
    await c.env.FILES.put(key, sheet, { httpMetadata: { contentType: "image/jpeg" } })
    keyFrames.sheet = { key, width: sheetInfo.width, height: sheetInfo.height, columns: sheetInfo.columns }
  }
  if (await db.setKeyFrames(c.env.DB, c.req.param("id"), recordingKey, keyFrames)) return c.json({ ok: true, sheetKey: key })
  const after = await db.getAnimation(c.env.DB, c.req.param("id"))
  if (after?.gifKey === recordingKey && (after.meta?.keyFrames?.version ?? 0) > keyFrames.version) return c.json({ error: "newer key frames are stored" }, 409)
  // Deleted or recaptured meanwhile: its prefix may already be cleaned, so don't leave the sheet behind.
  if (key) await c.env.FILES.delete(key)
  return c.json({ error: "recording is gone" }, 404)
})

app.route("/agent", agent)
