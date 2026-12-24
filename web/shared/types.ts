import type { StylesSummary } from "./style-parts"
// Types shared by the Worker, the web app and the capture agent.

export type CaptureMode = "single" | "crawl"
export type RefStatus = "queued" | "capturing" | "paused" | "ready" | "failed"
/** A pause or stop the user asked for while capturing. The agent acts on it before its next page. */
export type CaptureControl = "pause" | "stop"

/** Per-capture options. Capture protocol 3 requires agents to honor them. */
export interface CaptureOptions {
  /** Emulated prefers-color-scheme. Default light. */
  colorScheme?: "light" | "dark"
  /** Desktop viewport width in px. Default 1440. */
  desktopWidth?: number
  /** Use the owner's saved Google account ("Use my Google account"), which Snip.app keeps on the capturing Mac. Never set over MCP. */
  signedIn?: boolean
}

export const DESKTOP_WIDTHS = [1280, 1440, 1920] as const

/** The longest name a board, or a frame on a board, may have. */
export const MAX_NAME = 120

export interface DesignTokens {
  colors: { value: string; count: number }[]
  fonts: { family: string; count: number }[]
  fontSizes: { value: string; count: number }[]
  spacing: { value: string; count: number }[]
  radii: { value: string; count: number }[]
  shadows: { value: string; count: number }[]
  transitions: { value: string; count: number }[]
  keyframes: string[]
  cssVariables: Record<string, string>
  /** How the page moves, summarised for an agent. Absent for captures made before motion profiles existed. */
  motion?: MotionProfile
}

/**
 * How a stagger was inferred. stepMs is the median gap between the elements' start times (start + delay); evenGaps of
 * gaps fall within max(4 ms, 25%) of it. from "delays": the elements' own delays set the step, read exactly; "start
 * times": script started them in turn, and timers can fire late. Older captures have only stepMs and spanMs.
 */
export interface MotionStagger {
  stepMs: number
  spanMs: number
  evenGaps?: number
  gaps?: number
  gapRangeMs?: [number, number]
  from?: "delays" | "start times"
}

/** Where an animation was logged: while the page loaded (entrances), while it was scrolled, or on hover. */
export type MotionPhase = "load" | "scroll" | "hover"

/**
 * A page's motion in one place, built by the capture from the motion log, the page's CSS and what draws it. For a
 * reference it is merged across pages. Observed (read from the browser): tech, tokens, easing and duration values and
 * counts, entrance and hover entries. Inferred: each easing's `shape`, `tokenCandidate` (a custom property with the
 * same value, which the site may not have used there) and `staggers`. `pixelOnly` names motion Snip only has as video.
 */
export interface MotionProfile {
  version: 1
  /** Animation libraries and page features found (e.g. "three.js r175", "Lottie", "Astro view transitions"). */
  tech: {
    libraries: string[]
    /** Canvases on the page, with the context their script asked for (null when it was never seen). */
    canvases: { context: string | null; width: number; height: number; y: number }[]
    viewTransitions: boolean
    /** CSS scroll-driven animations (animation-timeline, view-timeline). */
    scrollDriven: boolean
  }
  /** :root custom properties that name motion (durations, easings, springs, staggers), as the author named them. */
  tokens: { name: string; value: string; kind: "duration" | "easing" | "other" }[]
  /**
   * Easing curves by use. `elements` counts elements whose CSS transitions use the curve; `ran` counts animations the
   * browser ran with it. `shape` classifies the curve; `tokenCandidate` is a custom property with the same value.
   */
  easings: { value: string; shape: string; tokenCandidate?: string; elements: number; ran: number }[]
  /** Durations by use, counted the same way. */
  durations: { ms: number; tokenCandidate?: string; elements: number; ran: number }[]
  /** Effects that seem to play on a run of elements one after another at an even step. */
  staggers: ({ phase: MotionPhase; target: string; property: string | null; count: number; durationMs: number; easing: string } & MotionStagger)[]
  /** Animations that ran while the page loaded: the entrance choreography. */
  entrance: MotionEntry[]
  /** What each recorded hover ran. */
  hovers: { label: string; target: string; property: string | null; durationMs: number; delayMs: number; easing: string }[]
  /** Motion that is only pixels to Snip (canvas, WebGL, script-written styles), so its timing is not in this profile. */
  pixelOnly: string[]
  /** How many items each list had before the capture capped it, where that is more than it kept. */
  totals?: Partial<Record<"tokens" | "easings" | "durations" | "staggers" | "entrance" | "hovers" | "canvases" | "pixelOnly", number>>
}

export interface Reference {
  id: string
  url: string
  domain: string
  title: string | null
  description: string | null
  /** File key of the site's icon, saved with the capture. Null for websites captured before icons were saved. */
  favicon: string | null
  mode: CaptureMode
  maxPages: number
  status: RefStatus
  /** Set while capturing when a pause or stop is waiting for the current page to finish. */
  control: CaptureControl | null
  progress: string | null
  error: string | null
  coverKey: string | null
  /** Desktop viewport thumbnails (else mobile) of the first pages, for the folder view. Max 3. */
  previewKeys: string[]
  pageCount: number
  animationCount: number
  tokens: DesignTokens | null
  collectionIds: string[]
  /** The owner's note: why this was saved. */
  notes: string | null
  /** The name the site declares for itself (og:site_name), when the capture found one. */
  siteName?: string | null
  /**
   * What Snip calls the website (shared/labels.ts): the name it declares when that agrees with its address, else the part of its
   * first page's title that does, else its address. Absent from Workers older than labels.
   */
  name?: string | null
  /** The owner lets agents (MCP) and the .zip export read this website's pages captured while signed in. Default false. */
  shareSignedIn?: boolean
  options: CaptureOptions | null
  createdAt: string
  updatedAt: string
  /** Last claim, heartbeat or progress time while capturing. */
  claimedAt: string | null
  /**
   * The last heartbeat, once it is over 90 s old (the threshold where `AgentPresence.freshness` turns stale) and the next
   * agent asking for work will take this capture. Computed on read, so it only appears when the reference is read again.
   */
  quietSince: string | null
  /** Starts at 1; each Recapture adds one. An MCP task belongs to one run. */
  captureRun: number
  /** This run was cancelled; any pages it had are kept. */
  cancelled: boolean
  /**
   * The page the current (or last) run saves when it isn't the website's own capture: a page added to the saved site, or the page a
   * crawl of it started from. Null for the website's own capture. Absent from Workers before one website per site.
   */
  runUrl?: string | null
  /** Pages asked for while the website was busy, in the order they will be saved. */
  pending?: string[]
  /** This run was stopped (Stop or Cancel) before it finished; any pages it had are kept. False in summary rows, which don't read it. */
  stopped: boolean
  /** Pages kept from an earlier capture that this run has not saved again: a recapture replaces a page only once it saves it. 0 in summary rows. */
  keptPages: number
}

export interface Page {
  id: string
  referenceId: string
  url: string
  path: string
  title: string | null
  ord: number
  desktopKey: string | null
  desktopThumbKey: string | null
  desktopWidth: number | null
  desktopHeight: number | null
  mobileKey: string | null
  mobileThumbKey: string | null
  mobileWidth: number | null
  mobileHeight: number | null
  snapshotKey: string | null
  stylesKey: string | null
  /** Null in list responses (the pages feed), which leave tokens out; a page fetched with its website has them. */
  tokens: DesignTokens | null
  /** The desktop page cut into its visual sections, top to bottom. Empty for captures made before sections existed. */
  sections: PageSection[]
  /** The page in its other color scheme, when the site has a theme for it. Desktop only. */
  altScheme: AltScheme | null
  /** Whether sections were looked for at capture. False for older captures; true with no sections for a page that doesn't break into any. */
  sectionsCaptured: boolean
  /** What the capture agent noticed about this page. Empty when nothing, and for older captures. */
  warnings: PageWarning[]
  /** What kind of page it is ("pricing", "careers", "blog"...), read from its URL, title and first heading. Empty when none fits or not derived yet. */
  tags?: string[]
  /**
   * Where the capture ended up when it loaded `url`, without query or fragment. Null for pages captured before Snip recorded it.
   * `url` as recorded (see shared/redirects.ts recordedUrl: no query, fragment, credentials or path parameters) when nothing redirected.
   */
  finalUrl?: string | null
  /** The URLs the load left on its way to `finalUrl`, in order. Empty when it went straight there, and for older captures. */
  redirects?: Hop[]
  /** What the capture landed on instead of the page asked for. Null when it is that page, and for older captures. */
  landing?: PageLanding | null
  /** Captured with the owner's saved Google account, so it can show the owner's account. */
  signedIn?: boolean
  /** Collections this page was saved to on its own (not through its website). */
  collectionIds: string[]
  /** Whether this page's images, icons and videos were kept (see AssetsStatus). Null for pages captured before Snip kept them. */
  assetsStatus?: AssetsStatus | null
  /** How many assets were kept for it. */
  assetCount?: number
  /**
   * The capture run of its website (Reference.captureRun) that saved this page: a crawl's own pages have its run, the website's
   * older pages an earlier one. Null for pages saved before Snip recorded it; absent from Workers before one website per site.
   */
  savedRun?: number | null
  createdAt: string
}

/**
 * One URL a page load left on its way to the page it ended on, without query or fragment: by an HTTP redirect (`status` is its
 * 3xx code), or by script or a meta refresh once the document had loaded (`status` is null).
 */
export interface Hop {
  url: string
  status: number | null
}

/** "incomplete" means a large image region stayed blank in at least one viewport; "partial", that a late capture stage failed or ran out of time and the page was saved without it (PageUpload.partial); "panel", that the page scrolls inside a panel, so only its first screen was saved. */
export const PAGE_WARNINGS = ["blank", "truncated", "incomplete", "partial", "panel"] as const
export type PageWarning = (typeof PAGE_WARNINGS)[number]

/**
 * What a capture landed on when it was not the page asked for: a sign-in page, a bot check, a cookie or consent page, an error
 * page served with a success status, another site, or the same page under a locale prefix ("/pricing" opened as "/en-us/pricing").
 */
export const PAGE_LANDINGS = ["sign-in", "bot-wall", "consent-wall", "error", "other-site", "locale"] as const
export type PageLanding = (typeof PAGE_LANDINGS)[number]

/**
 * The desktop page in the color scheme it was not captured in (dark for a light capture), when flipping
 * prefers-color-scheme repainted it. Sections are cut at the same lines as the main capture.
 */
export interface AltScheme {
  scheme: "light" | "dark"
  desktopKey: string
  desktopThumbKey: string
  desktopWidth: number
  desktopHeight: number
  /** One per page section, in order; null where the section starts below this scheme's page. */
  sectionKeys: (string | null)[]
}

/** One visual section of a page (header, hero, a content block, footer), found from the DOM at capture time. */
export interface PageSection {
  kind: "header" | "hero" | "section" | "footer"
  /** The section's aria-label, first heading or id; otherwise its kind. */
  label: string
  /** Top edge and height in CSS px of the desktop full-page screenshot. The sections tile it top to bottom. */
  y: number
  height: number
  /** JPEG of just this section, at desktop width. */
  key: string
  /**
   * The crop at 640 px wide (or 160 px tall, for a strip), for the home gallery, which zooms too many sections to decode
   * full crops. Absent for older captures and crops too small to shrink; then `key` shows.
   */
  thumbKey?: string
  /**
   * A looping WebM of the section, recorded only when something in it moved. It covers `height` CSS px from its own `y`
   * (the section's when absent), with fixed bars hidden to line up with the screenshot; moving neighbours may share one clip.
   */
  live?: { key: string; y?: number; height: number; durationMs: number }
}

/**
 * One CSS transition, CSS animation or Web Animation the browser ran while a recording was made, as the browser
 * reported it: real duration, delay, easing and from/to keyframes. Motion that scripts write frame by frame
 * (GSAP, scroll libraries) never creates one, so it is not listed.
 */
export interface MotionEntry {
  type: "transition" | "animation" | "web-animation"
  /** Short CSS selector of the animated element, with ::before/::after where it was a pseudo-element. */
  target: string
  /** The transitioned property or the @keyframes name. */
  property: string | null
  durationMs: number
  delayMs: number
  easing: string
  iterations: number | "infinite"
  keyframes: Record<string, string | number>[]
  /** ms after the recording started (hover: after the pointer arrived). */
  startMs: number
  /** window.scrollY when it started. */
  scrollY: number
  /** How many elements ran this same effect (e.g. each letter of a heading); startMs and scrollY are the first one's. */
  count?: number
  /**
   * Set when those elements seem to start one after another at an even step (an inference; see MotionStagger).
   * delayMs is the first one's.
   */
  stagger?: MotionStagger
  /** Page CSS px [x, y, width, height] of the element (all of them, for a count) when the log was read. Absent before element positions were logged. */
  box?: MotionBox
  /** Set when the element is position fixed (its box is then in viewport px) or sticky. */
  position?: "fixed" | "sticky"
}

export type AnimationKind = "scroll" | "hover"

/** Whether an animation's recording is a video (WebM). Older captures stored GIFs under the same field. */
export const isVideoKey = (key: string) => key.toLowerCase().endsWith(".webm")

/**
 * A gzipped file has `.gz` before its extension (snapshot.gz.html), so copies and listings treat it as an ordinary object.
 * capture/src/api.ts imports gzipKey directly; desktop/provision/transfer.cjs keeps a CJS copy verified by gzip-files.test.ts.
 */
export const isGzipKey = (key: string) => /\.gz\.(html|json)$/.test(key)
export const gzipKey = (key: string) => key.replace(/\.(html|json)$/, ".gz.$1")
/** The name a gzipped file would have had uncompressed, for anything shown or saved under the file's own name. */
export const ungzipKey = (key: string) => key.replace(/\.gz\.(html|json)$/, ".$1")

export interface Animation {
  id: string
  referenceId: string
  pageId: string | null
  kind: AnimationKind
  label: string | null
  selector: string | null
  viewport: "desktop" | "mobile"
  /** The recording: a WebM video, or a GIF for captures made before recordings switched to video (see isVideoKey). */
  gifKey: string
  width: number
  height: number
  /** Still keyframe overview (JPEG). Null for captures made before contact sheets existed. */
  sheetKey: string | null
  meta: AnimationMeta | null
  /** Recorded on a page captured with the capture agent's saved sign-in. */
  signedIn?: boolean
  createdAt: string
}

/**
 * How an animation was recorded, kept separate by provenance:
 * playback timing is what the recording displays; capture offsets and scroll positions are only set where measured.
 */
export interface AnimationMeta {
  version: 1
  frameCount: number
  /** Total playback time. Scroll recordings use synthetic per-frame delays, so this is not the site's real timing. */
  playbackMs: number
  timing: "synthetic" | "measured"
  /** Uniformly sampled frames, stored as JPEGs and tiled into the contact sheet in this order. */
  frames: AnimationFrame[]
  sheet: { width: number; height: number; columns: number } | null
  /** Computed styles of the hovered element at rest (no :hover applied). Observed values, not the author's source CSS. */
  observedStyles: Record<string, string> | null
  /** Animations the browser ran during the recording. Absent for captures made before motion logging existed. */
  motion?: MotionEntry[]
  /** The recording dissected into key frames, worked out by the capture agent after the capture. Absent until then. */
  keyFrames?: KeyFrames
}

/** [x, y, width, height]. */
export type MotionBox = [number, number, number, number]

/**
 * Key frames of one recording: the frames worth looking at, what moves in them and where. Boxes are CSS px: page
 * coordinates for scroll events, viewport coordinates for fixed and pinned things, the element's own for hovers.
 * Frame indexes count every frame of the recording.
 */
export interface KeyFrames {
  version: number
  /** One paragraph for a model. */
  summary: string
  /** Motion words for search, e.g. fade, slide, sticky. */
  tags: string[]
  /** The recording as read: frame count and length. */
  probe: { width: number; height: number; frames: number; durationMs: number; bytes: number }
  frames: KeyFrame[]
  /** The key frames tiled in order, with what moves outlined in red. */
  sheet: { key: string; width: number; height: number; columns: number } | null
  /** Scroll: things that stay put on screen while the page scrolls (a sticky header). */
  fixed?: MotionBox[]
  /** Scroll: regions that change beyond plain scrolling, in order. */
  events?: KeyFrameEvent[]
  hover?: KeyFrameHover
  /** Set instead of the rest when the recording couldn't be read. */
  unavailable?: string
}

export interface KeyFrame {
  index: number
  ms: number
  role: string
  scrollY: number | null
  /** What moves in this frame, in the frame's own pixels. */
  boxes: MotionBox[]
}

export interface KeyFrameEvent {
  /** "pinned": a part of the page held on screen while the page scrolls past it, its contents changing. */
  kind: "animates" | "pinned"
  /** Scroll offsets (CSS px) over which it changes. */
  scrollY: [number, number]
  box: MotionBox
  frames: [number, number]
  peakFrame: number
  tags: string[]
  /** Indexes into the animation's motion log of the entries that ran there. */
  motion: number[]
  /** How motion entries were matched: by their logged element box, or only by scroll position (older captures). */
  matchedBy: "box" | "scroll" | null
}

export interface KeyFrameHover {
  /** Share of the element's pixels that differ from rest in the hover state. */
  changed: number
  regions: { box: MotionBox; change: "darker" | "lighter" | "recoloured" }[]
  /** When the hover state (90% of its change) first shows, ms into the recording. The pointer arrives just after the rest frame. */
  settledMs: number | null
  returnsToRest: boolean
  /** Something larger changes while the pointer leaves (a menu closing). */
  leaveTransient: MotionBox[] | null
  /** Indexes into the motion log of the entries the hover ran. */
  motion: number[]
}

export interface AnimationFrame {
  key: string
  width: number
  height: number
  /** Index in the recording's full frame sequence. */
  sourceIndex: number
  /** When this frame appears during playback. */
  playbackMs: number
  /** Measured ms since the recording started (hover only). */
  captureOffsetMs: number | null
  /** Recorded window.scrollY (scroll only). */
  scrollY: number | null
  phase: "rest" | "enter" | "hold" | "leave" | "scroll"
}

export interface Collection {
  id: string
  name: string
  description: string | null
  /** Websites saved whole. */
  referenceCount: number
  /** Pages saved individually. They point at the same stored files as the page in its website. */
  pageCount: number
  /** Uploaded images on this board. */
  imageCount: number
  /** Covers of the most recently added websites, pages and images, newest first (max 3). */
  coverKeys: string[]
  createdAt: string
}

/** What saving a page answers: its site's one website, the capture run that saves the page, and the page's address. */
export interface SavedPage {
  reference: Reference
  run: number
  url: string
}

/** A run of a saved website that isn't its own capture: a page added to the site, or a crawl from one of its pages. */
export interface SiteRun {
  url: string
  mode: CaptureMode
  maxPages: number
  options: CaptureOptions | null
  /** The capture run number it starts as, on a run still waiting its turn. */
  run?: number
}

export const CLAIM_RECORDING_FORMATS = ["gif", "webm"] as const
export type ClaimRecordingFormat = (typeof CLAIM_RECORDING_FORMATS)[number]

export const CLAIM_FEATURES = [
  "sections",
  "live",
  "schemes",
  "icon",
  "gzip",
  "sectionThumbs",
  "text",
  "style-parts",
  "assets",
  "incomplete",
  "partial",
  "panel",
  "webp",
] as const
export type ClaimFeature = (typeof CLAIM_FEATURES)[number]

export interface ClaimCapabilities {
  recordingFormats: ClaimRecordingFormat[]
  features: ClaimFeature[]
  assetBudget: number
}

/** Shared claim capability defaults used by /agent/jobs/claim and capture benchmarks. */
export function defaultClaimCapabilities(overrides: Partial<ClaimCapabilities> = {}): ClaimCapabilities {
  return {
    recordingFormats: overrides.recordingFormats ? [...overrides.recordingFormats] : [...CLAIM_RECORDING_FORMATS],
    features: overrides.features ? [...overrides.features] : [...CLAIM_FEATURES],
    assetBudget: overrides.assetBudget ?? DEFAULT_ASSET_LIMIT_BYTES,
  }
}

export interface Job {
  id: string
  url: string
  mode: CaptureMode
  maxPages: number
  /** The file namespace and page numbering of this capture. A stalled capture that is claimed again keeps it. */
  attempt: string
  /** Who holds this job: issued on every claim and sent with every call for it. Once another claim replaces it, the old holder's calls are refused. */
  lease: string
  /** Where a paused crawl left off. Pages already captured are kept; continue from here. */
  resume: CrawlState | null
  options: CaptureOptions | null
  /** Formats the serving Worker can display. Older Workers omit this and require GIF. Not persisted. */
  recordingFormats?: ClaimRecordingFormat[]
  /**
   * What the serving Worker stores beyond the basics: page sections, live clips of them, "icon" (it keeps a site icon saved with the capture), "gzip" (it reads text files
   * uploaded under a gzipKey), "sectionThumbs" (it keeps a section's thumbKey), "text" (page text for search), and "style-parts" (split styles files and summaries), "assets" (it keeps a page's images, icons and
   * videos, see PageAssetUpload), "incomplete" and "panel" (it shows those page warnings), "partial" (it accepts PageUpload.partial and its warning, and never lets one replace a saved page), and "webp" (page image outputs may be stored as .webp with image/webp). Older Workers omit this. Not persisted.
   */
  features?: ClaimFeature[]
  /** With "assets": bytes the library may still store for assets. At or below 0, the agent stores none and marks its pages "limit". Not persisted. */
  assetBudget?: number
}

/** Crawl position, saved with each page and when a capture pauses. */
export interface CrawlState {
  version: 1
  /** URLs still to visit, in order. */
  queue: string[]
  /** URLs already visited (captured, skipped or failed), so they are not queued again. A page's ord and file prefix are its place here. */
  visited: string[]
  /** Pages saved so far. */
  captured: number
  failures: number
  navLinksQueued: boolean
  /** Hover effects already recorded, as selector|label. */
  hoverSeen: string[]
  /** `favicon` is the site's icon URL until the icon has been saved, then the saved file's key. */
  meta: { title: string | null; description: string | null; favicon: string | null } | null
  /** Tokens merged from the pages captured so far. */
  tokens: DesignTokens | null
}

export interface PageUpload {
  url: string
  path: string
  title: string | null
  ord: number
  desktopKey: string | null
  desktopThumbKey: string | null
  desktopWidth: number | null
  desktopHeight: number | null
  mobileKey: string | null
  mobileThumbKey: string | null
  mobileWidth: number | null
  mobileHeight: number | null
  snapshotKey: string | null
  stylesKey: string | null
  /** Where the split styles file (styles-parts.gzm) keeps each part. Sent only to a Worker with "style-parts"; older agents send none. */
  stylesSummary?: StylesSummary | null
  tokens: DesignTokens | null
  /** Where the crawl stands once this page is saved, so a capture whose agent dies carries on from here. Older agents send none. */
  state?: CrawlState
  /** Older agents send none. */
  sections?: PageSection[]
  altScheme?: AltScheme
  /** Each code at most once. Older agents send none. */
  warnings?: PageWarning[]
  /**
   * The page's late stages failed or ran out of time after its screenshots, so some of what a page has is missing. Sent only to a
   * Worker with "partial", which keeps an earlier saved page at the same path instead and answers { kept: true }.
   */
  partial?: true
  /** Where the page ended up, without query or fragment. Older agents send none. */
  finalUrl?: string
  /** The hops on the way to finalUrl, at most 20. Sent only when there were some. */
  redirects?: Hop[]
  /** What it landed on instead of the page asked for. Sent only when it is not that page; older agents send none. */
  landing?: PageLanding
  /**
   * The page's visible text, for search: the whole page, and each section's share of it (same order as sections).
   * Sent when the Worker advertises "text"; older agents send none.
   */
  text?: {
    body: string
    sections?: string[]
    /** The page's h1-h3 headings in order. Agents before page tags send none, and the Worker reads them from the snapshot. */
    headings?: string[]
    /** The name the site declares (og:site_name, else application-name). */
    siteName?: string | null
    /** The name in the page's JSON-LD Organization or WebSite. Agents before site labels send none. */
    orgName?: string | null
    /** The page's meta description, for search's summary line. */
    description?: string | null
  }
  /** The page's images, icons, videos and animations, sent to a Worker with "assets". Older agents send none. */
  assets?: PageAssetUpload[]
  /** Why assets is what it is; sent with assets. */
  assetsStatus?: AssetsStatus
  animations: {
    kind: AnimationKind
    label: string | null
    selector: string | null
    viewport: "desktop" | "mobile"
    /** .webm when both Worker and agent support video; otherwise .gif */
    gifKey: string
    width: number
    height: number
    sheetKey?: string | null
    meta?: AnimationMeta | null
  }[]
}

/** What an asset is on its page, from deterministic rules (capture/src/assets.ts). Photo, illustration and screenshot are all "image". */
export const ASSET_ROLES = ["logo", "icon", "image", "background", "animation", "video"] as const
export type AssetRole = (typeof ASSET_ROLES)[number]
/** How the page used it: an <img>, a CSS image, inline SVG, a <video>, an embed (Lottie, Rive), a meta or icon link, or only loaded it. */
export const ASSET_SOURCES = ["img", "css", "svg", "video", "embed", "meta", "network"] as const
export type AssetSource = (typeof ASSET_SOURCES)[number]
/**
 * Whether a page's assets were kept: "collected" (all the capture found within the caps) or "limit" (the library's asset storage was
 * full). A page captured with the saved sign-in keeps its assets, withheld from agents and exports with the page (pages.signed_in).
 */
export const ASSETS_STATUSES = ["collected", "limit"] as const
export type AssetsStatus = (typeof ASSETS_STATUSES)[number]
/** At most this many bytes per asset file, per page, and assets per page (also enforced by the Worker). */
export const ASSET_LIMITS = { fileBytes: 4 * 1024 * 1024, pageBytes: 8 * 1024 * 1024, thumbBytes: 256 * 1024, perPage: 400 } as const
/** The library's asset storage limit until the owner changes it. */
export const DEFAULT_ASSET_LIMIT_BYTES = 5 * 1024 ** 3

/** One asset as the agent sends it with its page. Files are under the capture's prefix, at assets/<sha256>.<ext>. */
export interface PageAssetUpload {
  /** SHA-256 (hex) of the stored file. Null for a video, which is kept as its URL and poster only. */
  sha256: string | null
  key: string | null
  /** A small raster preview (WebP or PNG) when the file is large, vector, or not something a browser shows as an image. */
  thumbKey: string | null
  mime: string
  bytes: number
  thumbBytes: number
  width: number | null
  height: number | null
  role: AssetRole
  source: AssetSource
  /** Where the site served it (http or https only). */
  url: string | null
  alt: string | null
  /** Index into the page's sections, or null. */
  section: number | null
  /** [x, y, width, height] of its largest visible use, CSS px of the desktop page; null when it was never shown. */
  rect: [number, number, number, number] | null
  visible: boolean
  /** Elements on the page that used it. */
  uses: number
}

/** A kept asset, as the app and MCP read it. */
export interface PageAsset extends Omit<PageAssetUpload, "bytes" | "thumbBytes"> {
  id: string
  pageId: string
  referenceId: string
  bytes: number
}

/** The library's asset storage: what assets use, and the owner's limit. */
export interface AssetStorage {
  usedBytes: number
  limitBytes: number
  /** True once used reaches the limit: new captures keep no assets until it is raised or space is freed. */
  full: boolean
}

export interface JobComplete {
  title: string | null
  description: string | null
  /** File key of the saved icon when the Worker advertises "icon"; otherwise the site's icon URL, which the Worker does not keep. */
  favicon: string | null
  coverKey: string | null
  tokens: DesignTokens | null
}

export interface CaptureStatus {
  state: RefStatus
  progress: string | null
  error: string | null
  /** Last heartbeat or progress report (or the claim). Null unless capturing. */
  lastProgressAt: string | null
  worker: {
    lastSeenAt: string | null
    secondsSinceSeen: number | null
    /** recent: contacted the server in the last 90s. stale: seen before but not lately. never: no contact recorded. */
    freshness: "recent" | "stale" | "never"
    activity: "idle" | "busy" | null
    currentJobId: string | null
    /** The last agent the Worker turned away for its capture protocol while it would still count as alive (see AgentPresence), or null. */
    refused: AgentPresence["refused"]
  }
  pollAfterSeconds: number | null
  advice: string
}

/** The capture agent's last check-in, for the gallery's offline banner. */
export interface AgentPresence {
  lastSeenAt: string | null
  freshness: "recent" | "stale" | "never"
  activity: "idle" | "busy" | null
  /**
   * The last agent the Worker turned away for its capture protocol (426), while it would still count as alive: it is not offline, it is the wrong version.
   * `outdated` is the half to update: "app" when the agent is behind the Worker, "cloud" when it is ahead. `protocol` is null for an agent too old to send one.
   * Null when there is none, and absent from a Worker before 1.5.0.
   */
  refused: { at: string; protocol: number | null; outdated: "app" | "cloud" } | null
}

export interface StorageUsage {
  bytes: number
  objects: number
  /** True when the count stopped early; bytes is then a lower bound. */
  partial: boolean
  /** R2 free-tier storage. */
  freeBytes: number
}

export interface Paged<T> {
  items: T[]
  nextCursor: string | null
}

// ---------- Canvas: uploaded images, sections, boards ----------

/** The source a page or section came from, embedded so a tile can label itself. */
export interface RefSummary {
  id: string
  title: string | null
  /** What Snip calls the website. Null until it has been labelled; show the domain then. */
  name?: string | null
  domain: string
  favicon: string | null
}

/** An image the owner uploaded as moodboard material (not captured from a website). */
export interface SavedImage {
  id: string
  /** The file name it was uploaded with, without extension. */
  title: string | null
  /** Full-size original, stored at uploads/<id>/original.<ext>. */
  key: string
  /** At most 800 px wide, made in the browser at upload: uploads/<id>/thumb.webp, or thumb.jpg where the browser can't encode WebP. */
  thumbKey: string
  width: number
  height: number
  mime: string
  /** Up to 6 hex colours ("#a1b2c3") pulled from the image in the browser at upload, most prominent first. */
  palette: string[]
  /** Boards (collections) it is on. */
  collectionIds: string[]
  /** Where it came from when it was saved from a page's assets; null for an upload. */
  source?: ImageSource | null
  createdAt: string
}

/** The page, and the section of it, an image saved from a page's assets came from. */
export interface ImageSource {
  assetId: string
  pageId: string
  referenceId: string
  section: number | null
  /** Where the site served it, when it came over http(s). */
  url: string | null
}

/** One section of a captured page, listed on its own for the canvas Sections filter. */
export interface SectionItem {
  /** `${pageId}:${index}`, stable while the page row lives. */
  id: string
  pageId: string
  referenceId: string
  /** Position in the page's sections array. */
  index: number
  kind: PageSection["kind"]
  label: string
  /** JPEG of just this section (PageSection.key). */
  key: string
  /** Its smaller copy for the home gallery (PageSection.thumbKey); null where the capture stored none. */
  thumbKey: string | null
  /** Size in desktop CSS px: the page's desktop width by the section's height. */
  width: number
  height: number
  path: string
  url: string
  reference: RefSummary
  createdAt: string
}

/** How many of each kind of material match a filter (the canvas filter dock). */
export interface LibraryTypeCounts {
  websites: number
  pages: number
  sections: number
  animations: number
  images: number
}

export type BoardItemKind = "reference" | "page" | "image" | "note"

/**
 * Something on a board's canvas. References, pages and images are the board's members (collection membership);
 * notes exist only on the board. x/y are null until the item is first placed, and the client lays those out.
 */
export interface BoardItem {
  kind: BoardItemKind
  /** Reference id, page id (the current row), image id or note id. */
  id: string
  /** Top-left corner in canvas px. */
  x: number | null
  y: number | null
  /** Stacking order on the board: higher is on top, and items arrive bottom to top. null until the item is placed (those arrive last). */
  z: number | null
  /** Display width in canvas px; null means the kind's default. Height follows the item's aspect ratio. */
  w: number | null
  groupId: string | null
  /** How it looks on this board; absent is the plain default. */
  style?: BoardItemStyle
  /** Notes only. */
  text?: string
  reference?: Reference
  page?: Page & { reference: RefSummary }
  image?: SavedImage
}

/**
 * An item's look on a board (the layer menu). Every key is optional; absent means the default: rot 0 (degrees,
 * -180..180), op 1 (0..1), round 6 (corner radius px, 0..40), blur 0 (px, 0..20), every flag false.
 */
export interface BoardItemStyle {
  rot?: number
  flip?: boolean
  op?: number
  round?: number
  blur?: number
  crop?: boolean
  mask?: boolean
  outline?: boolean
  hidden?: boolean
  locked?: boolean
}

/** A titled frame that groups items on a board. Moving it moves the items whose groupId points at it. */
export interface BoardGroup {
  id: string
  name: string
  x: number
  y: number
  w: number
  h: number
}

export interface BoardCanvas {
  collection: Collection
  items: BoardItem[]
  groups: BoardGroup[]
}

/** A position write for one board item (PUT /api/boards/:id/items). */
export interface BoardItemPlacement {
  kind: BoardItemKind
  id: string
  x: number
  y: number
  /** Stacking order, a whole number; higher is on top. Omitted: keep the stored one (on top for a first placement). */
  z?: number
  /** Omitted: keep the stored width. null: back to the default. */
  w?: number | null
  /** Omitted: keep the stored group. null: out of any group. */
  groupId?: string | null
  /** Omitted: keep the stored style. null: back to the plain look. */
  style?: BoardItemStyle | null
}

export type LibraryPositionKind = "page" | "section" | "animation" | "image" | "website"
/** placed: the user put the tile there (a move); a repack keeps it. */
export type LibraryPosition = { kind: LibraryPositionKind; id: string; x: number; y: number; placed?: boolean }
/**
 * `repack`: this library's saved tiles are due one repack, "discs" while they are still in columns (migration 0022),
 * "tall" when only page tiles grew (0023). `discs`, with "tall": the positions the disc repack started from, so the app
 * can tell the tiles moved by hand since then (see placedByHand).
 */
export type LibraryPositionsSnapshot = { version: number; positions: LibraryPosition[]; repack?: "discs" | "tall"; discs?: LibraryPosition[] }
