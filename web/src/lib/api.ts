import type {
  AgentPresence,
  Animation,
  AssetRole,
  AssetStorage,
  AssetsStatus,
  BoardCanvas,
  BoardGroup,
  BoardItem,
  BoardItemKind,
  BoardItemPlacement,
  CaptureMode,
  CaptureOptions,
  Collection,
  LibraryPosition,
  LibraryPositionKind,
  LibraryPositionsSnapshot,
  LibraryTypeCounts,
  Page,
  PageAsset,
  Paged,
  Reference,
  RefSummary,
  SavedImage,
  SavedPage,
  SectionItem,
  StorageUsage,
} from "../../shared/types"

export type {
  AgentPresence,
  Animation,
  AssetRole,
  AssetStorage,
  AssetsStatus,
  BoardCanvas,
  BoardGroup,
  BoardItem,
  BoardItemKind,
  BoardItemPlacement,
  CaptureMode,
  CaptureOptions,
  Collection,
  LibraryPosition,
  LibraryPositionKind,
  LibraryPositionsSnapshot,
  LibraryTypeCounts,
  Page,
  PageAsset,
  Paged,
  Reference,
  RefSummary,
  SavedImage,
  SavedPage,
  SectionItem,
  StorageUsage,
}
export type PageWithRef = Page & { reference: RefSummary }
/** A website's asset, each file once, with how many of its pages used it. */
export type SiteAsset = PageAsset & { pages: number }
/** Pages of a website by whether their assets were kept; "none" counts pages captured before Snip kept them. */
export type AssetStatusCounts = Partial<Record<AssetsStatus | "none", number>>
export type AnimationWithRef = Animation & { reference: RefSummary }

export class UnauthorizedError extends Error {}
/** Fired on window when any request is answered 401: the session is over. App reacts to it. */
export const SIGNED_OUT = "snip:signed-out"
function signedOut() {
  window.dispatchEvent(new Event(SIGNED_OUT))
  return new UnauthorizedError("Not signed in")
}
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}
export class NotFoundError extends Error {}

/** A note save refused because another writer saved a newer note meanwhile; `notes` is that note. */
export class NoteConflictError extends Error {
  constructor(readonly notes: string | null) {
    super("This note changed since you opened it")
  }
}

/** The URL is already in the library. */
export class DuplicateError extends Error {
  constructor(readonly existing: Reference, readonly page: Page | null = null) {
    super("This URL is already saved")
  }
}

export interface FetchJsonOptions {
  /** Fallback prefix when the server returns no JSON `error` string (default `"Request failed"`). */
  errorLabel?: string
  /** Set `content-type: application/json` automatically unless `init.body` is `FormData` (default `true`). */
  jsonContentType?: boolean
  /** Map 404/409 responses into domain errors (`NotFoundError`, `DuplicateError`, `NoteConflictError`); default `true`. */
  domainErrors?: boolean
}

export async function fetchJson<T>(path: string, init?: RequestInit, options?: FetchJsonOptions): Promise<T> {
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData
  const setJsonHeader = (options?.jsonContentType ?? true) && !isFormData
  const res = await fetch(
    path,
    setJsonHeader
      ? { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } }
      : init,
  )
  if (res.status === 401) throw signedOut()
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; existing?: Reference; page?: Page | null; notes?: string | null }
    if (options?.domainErrors ?? true) {
      if (res.status === 409 && body.existing) throw new DuplicateError(body.existing, body.page ?? null)
      if (res.status === 409 && "notes" in body) throw new NoteConflictError(body.notes ?? null)
    }
    const message = body.error ?? `${options?.errorLabel ?? "Request failed"} (${res.status})`
    if ((options?.domainErrors ?? true) && res.status === 404) throw new NotFoundError(message)
    throw new ApiError(res.status, message)
  }
  return res.json() as Promise<T>
}

const request = <T,>(path: string, init?: RequestInit) => fetchJson<T>(path, init)

export type Sort = "newest" | "oldest" | "name"
export interface Filters {
  q?: string
  collection?: string
  /** One website's material: its pages, sections and recordings (images belong to none). */
  reference?: string
  /** Pages only: the page at this path. */
  path?: string
  sort?: Sort
  status?: Reference["status"]
}

const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v))
  return p.toString()
}

export type SessionMethod = "owner" | "passkey" | "github" | "local"
export type Me = { login: string; ownerId: string; method: SessionMethod }

export type PasskeyDevice = { id: string; label: string | null; createdAt: string; lastUsedAt: string | null }
export type DeletePageResult = { ok: true; referenceId: string; deletedReference: boolean; remainingPages?: number }

export const api = {
  me: () => request<Me>("/api/me"),
  passkeys: () => request<{ devices: PasskeyDevice[] }>("/api/passkeys"),
  removePasskey: (id: string) => request<{ ok: true }>(`/api/passkeys/${id}`, { method: "DELETE" }),
  /** Signs out every browser and the desktop app. MCP tokens are a separate credential and stay valid. */
  signOutAll: () => request<{ ok: true; epoch: number }>("/api/sign-out-all", { method: "POST", body: "{}" }),
  references: (f: Filters, cursor?: string | null, limit = 24) =>
    request<Paged<Reference>>(`/api/references?${qs({ ...f, cursor, limit })}`),
  pages: (f: Filters, cursor?: string | null, limit = 30, init?: RequestInit) => request<Paged<PageWithRef>>(`/api/pages?${qs({ ...f, cursor, limit })}`, init),
  animations: (f: Filters, cursor?: string | null, limit = 30) =>
    request<Paged<AnimationWithRef>>(`/api/animations?${qs({ ...f, cursor, limit })}`),
  /** Sections of captured pages, newest page first, each page's sections top to bottom. */
  sections: (f: Filters, cursor?: string | null, limit = 60) => request<Paged<SectionItem>>(`/api/sections?${qs({ ...f, cursor, limit })}`),
  /** Uploaded images, newest first. q matches the title; collection narrows to a board. */
  images: (f: Filters, cursor?: string | null, limit = 60) => request<Paged<SavedImage>>(`/api/images?${qs({ ...f, cursor, limit })}`),
  /** Counts per kind for the filter dock, for the whole library or one board, matching q. */
  counts: (f: Pick<Filters, "q" | "collection" | "reference"> = {}) => request<LibraryTypeCounts>(`/api/counts?${qs({ ...f })}`),
  libraryPositions: () => request<LibraryPositionsSnapshot>("/api/library-positions"),
  seedLibraryPositions: (version: number, positions: LibraryPosition[]) => request<LibraryPositionsSnapshot>("/api/library-positions/seed", { method: "POST", body: JSON.stringify({ version, positions }) }),
  moveLibraryPositions: (version: number, positions: LibraryPosition[], remove?: Pick<LibraryPosition, "kind" | "id">[]) => request<LibraryPositionsSnapshot>("/api/library-positions", { method: "PUT", body: JSON.stringify({ version, positions, ...(remove?.length ? { remove } : {}) }) }),
  repackLibraryPositions: (version: number, positions: LibraryPosition[], keep: Pick<LibraryPosition, "kind" | "id">[]) => request<LibraryPositionsSnapshot>("/api/library-positions/repack", { method: "POST", body: JSON.stringify({ version, positions, keep }) }),
  /**
   * Upload one image (multipart). The browser makes the thumbnail and palette; see lib/images.ts.
   * With collectionId it is also put on that board.
   */
  uploadImage: async (body: { file: Blob; fileName: string; thumb: Blob; width: number; height: number; palette: string[]; collectionId?: string; assetId?: string }) => {
    const form = new FormData()
    form.set("file", body.file, body.fileName)
    // WebP, or JPEG where the browser can't encode WebP.
    form.set("thumb", body.thumb, body.thumb.type === "image/jpeg" ? "thumb.jpg" : "thumb.webp")
    form.set("width", String(body.width))
    form.set("height", String(body.height))
    form.set("palette", JSON.stringify(body.palette))
    if (body.collectionId) form.set("collectionId", body.collectionId)
    // Saved from a page's assets: the image keeps a link back to the page and section it came from.
    if (body.assetId) form.set("assetId", body.assetId)
    // FormData skips the JSON content-type header so the browser sets the multipart boundary.
    return fetchJson<SavedImage>("/api/images", { method: "POST", body: form }, { errorLabel: "Upload failed", domainErrors: false })
  },
  deleteImage: (id: string) => request<{ ok: true }>(`/api/images/${id}`, { method: "DELETE" }),
  /** Put images on a board or take them off. */
  setImageMembership: (cid: string, imageIds: string[], member: boolean) =>
    request<{ ok: true; changed: number }>(`/api/collections/${cid}/images`, { method: "POST", body: JSON.stringify({ imageIds, member }) }),
  /** A board's members, notes and groups with their canvas positions. */
  board: (id: string) => request<BoardCanvas>(`/api/boards/${id}`),
  /** Save positions (and optionally width and group) for up to 200 items at once. */
  placeBoardItems: (id: string, items: BoardItemPlacement[]) =>
    request<{ ok: true }>(`/api/boards/${id}/items`, { method: "PUT", body: JSON.stringify({ items }) }),
  /** `z` is the stacking order (a whole number); omitted, the note goes on top. `id` brings a deleted note back as itself. */
  addBoardNote: (id: string, note: { id?: string; text: string; x: number; y: number; z?: number; w?: number | null; groupId?: string | null }) =>
    request<BoardItem>(`/api/boards/${id}/notes`, { method: "POST", body: JSON.stringify(note) }),
  updateBoardNote: (id: string, noteId: string, text: string) =>
    request<{ ok: true }>(`/api/boards/${id}/notes/${noteId}`, { method: "PATCH", body: JSON.stringify({ text }) }),
  deleteBoardNote: (id: string, noteId: string) => request<{ ok: true }>(`/api/boards/${id}/notes/${noteId}`, { method: "DELETE" }),
  /** Frame items in a titled group. The items' groupId is set to the new group. */
  createBoardGroup: (id: string, group: Omit<BoardGroup, "id"> & { items: { kind: BoardItemKind; id: string }[] }) =>
    request<BoardGroup>(`/api/boards/${id}/groups`, { method: "POST", body: JSON.stringify(group) }),
  updateBoardGroup: (id: string, groupId: string, patch: Partial<Omit<BoardGroup, "id">>) =>
    request<{ ok: true }>(`/api/boards/${id}/groups/${groupId}`, { method: "PATCH", body: JSON.stringify(patch) }),
  /** Remove the frame. Its items stay where they are, ungrouped. */
  deleteBoardGroup: (id: string, groupId: string) => request<{ ok: true }>(`/api/boards/${id}/groups/${groupId}`, { method: "DELETE" }),
  reference: (id: string) => request<{ reference: Reference; pages: Page[]; animations: Animation[] }>(`/api/references/${id}`),
  addReference: async (body: {
    url: string
    mode: CaptureMode
    maxPages?: number
    collectionIds?: string[]
    notes?: string
    options?: CaptureOptions | null
    /** Capture again even if the URL is already saved. Otherwise a DuplicateError carries the saved one. */
    allowDuplicate?: boolean
  }) => {
    const { run, pageUrl, ...reference } = await request<Reference & { run: number; pageUrl: string }>("/api/references", { method: "POST", body: JSON.stringify(body) })
    window.snipDesktop?.checkQueue()
    return { reference, run, url: pageUrl } satisfies SavedPage
  },
  recapture: async (id: string) => {
    const result = await request<{ ok: true }>(`/api/references/${id}/recapture`, { method: "POST" })
    window.snipDesktop?.checkQueue()
    return result
  },
  /** Pause, resume or stop a capture, which let the page being captured finish first, or cancel the capture run on screen now. */
  captureControl: async (r: Pick<Reference, "id" | "captureRun">, action: "pause" | "resume" | "stop" | "cancel") => {
    const result = await request<Reference | null>(`/api/references/${r.id}/${action}`, { method: "POST", ...(action === "cancel" ? { body: JSON.stringify({ run: r.captureRun }) } : {}) })
    if (action === "resume") window.snipDesktop?.checkQueue()
    return result
  },
  /** A fingerprint of what the app shows of the library; it moves when any writer changes it. */
  libraryRevision: () => request<{ revision: string }>("/api/library/revision", { signal: AbortSignal.timeout(5000) }),
  /** Saves over `base`, the note as the editor last read it; a newer note saved meanwhile throws NoteConflictError. */
  setNotes: (id: string, notes: string, base: string) => request<{ ok: true }>(`/api/references/${id}`, { method: "PATCH", body: JSON.stringify({ notes, notesBase: base }) }),
  setShareSignedIn: (id: string, shareSignedIn: boolean) => request<{ ok: true }>(`/api/references/${id}`, { method: "PATCH", body: JSON.stringify({ shareSignedIn }) }),
  agent: () => request<AgentPresence>("/api/agent"),
  storage: () => request<StorageUsage>("/api/storage"),
  /** A page's assets in page order, or one section's (its index in page.sections). */
  pageAssets: (id: string, section?: number) =>
    request<{ status: AssetsStatus | null; items: PageAsset[] }>(`/api/pages/${id}/assets${section === undefined ? "" : `?${qs({ section })}`}`),
  /** A website's assets, each file once, 100 at a time; roles narrows to those roles. */
  referenceAssets: (id: string, opts: { roles?: AssetRole[]; offset?: number } = {}) =>
    request<{ items: SiteAsset[]; total: number; nextOffset: number | null; statuses: AssetStatusCounts; roles: Partial<Record<AssetRole, number>> }>(
      `/api/references/${id}/assets?${qs({ role: opts.roles?.join(","), offset: opts.offset || undefined })}`,
    ),
  assetStorage: () => request<AssetStorage>("/api/assets/storage"),
  /** The library's limit for asset storage; 0 keeps none. Lowering it never deletes what is stored. */
  setAssetLimit: (limitBytes: number) => request<AssetStorage>("/api/assets/storage", { method: "PUT", body: JSON.stringify({ limitBytes }) }),
  deleteReference: (id: string) => request<{ ok: true }>(`/api/references/${id}`, { method: "DELETE" }),
  deletePage: (id: string) => request<DeletePageResult>(`/api/pages/${id}`, { method: "DELETE" }),
  setMembership: (id: string, cid: string, member: boolean) =>
    request<{ ok: true }>(`/api/references/${id}/collections/${cid}`, { method: member ? "PUT" : "DELETE" }),
  /** Save pages to a collection (or take them out). They keep their files and stay in their website. */
  setPageMembership: (cid: string, pageIds: string[], member: boolean) =>
    request<{ ok: true; changed: number }>(`/api/collections/${cid}/pages`, { method: "POST", body: JSON.stringify({ pageIds, member }) }),
  collections: () => request<Collection[]>("/api/collections"),
  createCollection: (name: string, description?: string) =>
    request<{ id: string }>("/api/collections", { method: "POST", body: JSON.stringify({ name, description }) }),
  renameCollection: (id: string, name: string) =>
    request<{ ok: true }>(`/api/collections/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  deleteCollection: (id: string) => request<{ ok: true }>(`/api/collections/${id}`, { method: "DELETE" }),
}

export const fileUrl = (key: string | null | undefined) => (key ? `/files/${key}` : undefined)
