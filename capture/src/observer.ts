import type { PageUpload } from "../../web/shared/types"

export type SpanOutcome = "ok" | "skipped" | "partial" | "cancelled" | "error" | "timeout"

export type CaptureViewport = "job" | "desktop" | "mobile"

export type UploadPhase = `upload_${Exclude<UploadFamily, "other">}`

export type CapturePhase =
  | "setup"
  | "sitemap"
  | "page"
  | "desktop"
  | "desktop_load"
  | "desktop_load_goto"
  | "desktop_load_event"
  | "desktop_load_networkidle"
  | "desktop_load_dismiss"
  | "desktop_load_fonts"
  | "desktop_load_settle"
  | "desktop_meta"
  | "desktop_motion_load"
  | "desktop_scroll"
  | "desktop_scroll_encode"
  | "desktop_post_scroll_dismiss"
  | "desktop_full_shot"
  | "desktop_panel_check"
  | "desktop_sections"
  | "desktop_text"
  | "desktop_dom_assets"
  | "desktop_live"
  | "desktop_live_probe"
  | "desktop_live_record"
  | "desktop_patches"
  | "desktop_hero"
  | "desktop_thumb"
  | "desktop_other_scheme"
  | "desktop_styles"
  | "desktop_snapshot"
  | "desktop_snapshot_serialize"
  | "desktop_snapshot_css"
  | "desktop_snapshot_fonts"
  | "desktop_hovers"
  | "desktop_asset_settle"
  | "desktop_close"
  | "mobile"
  | "mobile_load"
  | "mobile_load_goto"
  | "mobile_load_event"
  | "mobile_load_networkidle"
  | "mobile_load_dismiss"
  | "mobile_load_fonts"
  | "mobile_load_settle"
  | "mobile_scroll"
  | "mobile_full_shot"
  | "mobile_sections"
  | "mobile_live"
  | "mobile_patches"
  | "mobile_hero"
  | "mobile_thumb"
  | "mobile_close"
  | "postprocess"
  | "postprocess_thumbs"
  | "postprocess_scroll_stills"
  | "postprocess_hover_stills"
  | "postprocess_sections"
  | "postprocess_other_scheme"
  | "postprocess_assets"
  | "upload"
  | UploadPhase
  | "add_page"
  | "teardown"
  | "final_drain"
  | "complete"

export type UploadFamily =
  | "scroll_recording"
  | "scroll_stills"
  | "hover_recording"
  | "hover_stills"
  | "desktop"
  | "desktop_thumb"
  | "mobile"
  | "mobile_thumb"
  | "snapshot"
  | "styles"
  | "style_parts"
  | "sections"
  | "section_thumbs"
  | "live_clips"
  | "other_scheme"
  | "assets"
  | "icon"
  | "other"

export type SpanCounterValue = number | boolean | string | null

export interface SpanInput {
  phase: CapturePhase
  dispatchId: number | null
  ord: number | null
  viewport: CaptureViewport
  /** Explicit parent span id. Pass null for a root span so concurrent spans never capture it. */
  parentId?: number | null
  counters?: Record<string, SpanCounterValue>
}

export interface SpanHandle {
  readonly id: number
  end(outcome?: SpanOutcome, counters?: Record<string, SpanCounterValue>): void
}

export interface ScreencastStats {
  attempts: number
  received: number
  kept: number
  maxMissStreak: number
  gaveUp: boolean
  perStep: boolean
}

export interface SnapshotStats {
  cssRequests: number
  cssFailed: number
  fontRequests: number
  fontInlined: number
  fontFailed: number
  fontBytes: number
  fontBudgetSkipped: number
}

export type CaptureEvent =
  | {
      type: "scroll_stats"
      dispatchId: number | null
      ord: number | null
      viewport: "desktop" | "mobile"
      requestedFormat: "webm" | "gif"
      format: "webm" | "gif"
      noWebmSupport: boolean
      frames: number
      fallbacks: number
      attempts: number
      received: number
      kept: number
      maxMissStreak: number
      gaveUp: boolean
      perStep: boolean
      initialStep: number
      finalStep: number
      stepAdapted: boolean
      recordingFailed: boolean
      recordingError?: string
    }
  | {
      type: "live_event"
      dispatchId: number | null
      ord: number | null
      viewport: "desktop" | "mobile"
      sectionIndex: number
      kind:
        | "no_webm"
        | "dropped_clip_budget"
        | "dropped_page_budget"
        | "dropped_quiet"
        | "dropped_short"
        | "reused"
        | "recorded"
        | "probe_skipped"
        | "clip_skipped"
      bytes?: number
      reason?: string
    }
  | {
      type: "optional_loss"
      dispatchId: number | null
      ord: number | null
      what: string
      reason: string
    }
  | {
      type: "page_error"
      dispatchId: number
      ord: number
      stage: string
      outcome: SpanOutcome
      reason: string
    }
  | {
      type: "upload_attempt"
      dispatchId: number | null
      ord: number | null
      family: UploadFamily
      requestedKey: string
      returnedKey: string | null
      attemptedBytes: number
      status: "ok" | "error" | "gone"
      attempt: number
      error?: string
    }
  | {
      type: "page_coverage"
      dispatchId: number
      ord: number
      url: string
      path: string
      status: "saved" | "kept" | "skipped" | "failed" | "interrupted"
      skipReason: string | null
      warnings: string[]
      finalUrl: string | null
      redirectCount: number
      landing: string | null
      desktopSize: [number, number] | null
      mobileSize: [number, number] | null
      sections: number
      sectionThumbs: number
      liveClips: number
      liveClipsAttempted?: number
      liveReused: number
      stills: number
      scrollFrames: number
      hoverCount: number
      assetsCount: number
      assetsStatus: string | null
      hasAltScheme: boolean
      altScheme: string | null
      fontRequests: number
      fontInlined: number
      fontFailed: number
      fontBytes: number
      fontBudgetSkipped: number
      cssRequests: number
      cssFailed: number
      hasStyles: boolean
      hasStyleParts: boolean
      hasSnapshot: boolean
      hasText: boolean
      inViewPatches: number
      mobileInViewPatches: number
      partial: boolean
    }

/**
 * Optional zero-overhead observation hook for captureJob.
 * The observer implementation owns the monotonic clock; capture code performs no clock reads,
 * allocations, or extra scheduling when no observer is provided.
 */
export interface CaptureObserver {
  startSpan(input: SpanInput): SpanHandle
  onEvent?(event: CaptureEvent): void
}

export function viewportForUploadFamily(family: UploadFamily): CaptureViewport {
  if (family === "icon") return "job"
  if (family === "mobile" || family === "mobile_thumb") return "mobile"
  return "desktop"
}

export interface PageCoverageInput {
  dispatchId: number
  ord: number
  url: string
  path: string
  status: "saved" | "kept" | "skipped" | "failed" | "interrupted"
  skipReason: string | null
  finalUrl: string | null
  redirectCount: number
  landing: string | null
  upload: PageUpload | null
  liveClipsAttempted: number
  reusedLiveKeys: ReadonlySet<string> | null
  stats: SnapshotStats
  inViewPatches: number
  mobileInViewPatches: number
}

export function buildPageCoverage(input: PageCoverageInput): Extract<CaptureEvent, { type: "page_coverage" }> {
  const { upload } = input
  const storedLiveKeys = new Set<string>()
  for (const section of upload?.sections ?? []) {
    if (section.live?.key) storedLiveKeys.add(section.live.key)
  }
  let liveReused = 0
  if (storedLiveKeys.size && input.reusedLiveKeys) {
    for (const key of storedLiveKeys) {
      if (input.reusedLiveKeys.has(key)) liveReused++
    }
  }
  return {
    type: "page_coverage",
    dispatchId: input.dispatchId,
    ord: input.ord,
    url: input.url,
    path: input.path,
    status: input.status,
    skipReason: input.skipReason,
    warnings: upload?.warnings ? [...upload.warnings] : [],
    finalUrl: input.finalUrl,
    redirectCount: input.redirectCount,
    landing: input.landing,
    desktopSize: upload && upload.desktopWidth != null && upload.desktopHeight != null ? [upload.desktopWidth, upload.desktopHeight] : null,
    mobileSize: upload && upload.mobileWidth != null && upload.mobileHeight != null ? [upload.mobileWidth, upload.mobileHeight] : null,
    sections: upload?.sections?.length ?? 0,
    sectionThumbs: upload?.sections?.filter((s) => !!s.thumbKey).length ?? 0,
    liveClips: storedLiveKeys.size,
    liveClipsAttempted: input.liveClipsAttempted,
    liveReused,
    stills: upload ? upload.animations.reduce((n, a) => n + (a.meta?.frames.length ?? 0), 0) : 0,
    scrollFrames: upload ? upload.animations.filter((a) => a.kind === "scroll").reduce((n, a) => n + (a.meta?.frameCount ?? 0), 0) : 0,
    hoverCount: upload ? upload.animations.filter((a) => a.kind === "hover").length : 0,
    assetsCount: upload?.assets?.length ?? 0,
    assetsStatus: upload?.assetsStatus ?? null,
    hasAltScheme: !!upload?.altScheme,
    altScheme: upload?.altScheme?.scheme ?? null,
    fontRequests: input.stats.fontRequests,
    fontInlined: input.stats.fontInlined,
    fontFailed: input.stats.fontFailed,
    fontBytes: input.stats.fontBytes,
    fontBudgetSkipped: input.stats.fontBudgetSkipped,
    cssRequests: input.stats.cssRequests,
    cssFailed: input.stats.cssFailed,
    hasStyles: !!upload?.stylesKey,
    hasStyleParts: !!upload?.stylesSummary,
    hasSnapshot: !!upload?.snapshotKey,
    hasText: !!upload?.text,
    inViewPatches: input.inViewPatches,
    mobileInViewPatches: input.mobileInViewPatches,
    partial: !!upload?.partial,
  }
}

export function classifyUploadKey(key: string): UploadFamily {
  const file = key.split("/").pop() ?? key
  if (/^icon\./i.test(file)) return "icon"
  if (key.includes("/assets/")) return "assets"
  if (/^scroll\.(webm|gif)$/i.test(file)) return "scroll_recording"
  if (/^scroll-(f\d+|sheet)\.(jpg|webp)$/i.test(file)) return "scroll_stills"
  if (/^hover-\d+\.(webm|gif)$/i.test(file)) return "hover_recording"
  if (/^hover-\d+-(f\d+|sheet)\.(jpg|webp)$/i.test(file)) return "hover_stills"
  if (/^desktop\.(jpg|webp)$/i.test(file)) return "desktop"
  if (/^desktop-thumb\.(jpg|webp)$/i.test(file)) return "desktop_thumb"
  if (/^mobile\.(jpg|webp)$/i.test(file)) return "mobile"
  if (/^mobile-thumb\.(jpg|webp)$/i.test(file)) return "mobile_thumb"
  if (/^desktop-(light|dark)(-thumb)?\.(jpg|webp)$/i.test(file) || /^section-\d+-(light|dark)\.(jpg|webp)$/i.test(file)) return "other_scheme"
  if (/^section-\d+-live\.(webm|gif)$/i.test(file)) return "live_clips"
  if (/^section-\d+-thumb\.(jpg|webp)$/i.test(file)) return "section_thumbs"
  if (/^section-\d+\.(jpg|webp)$/i.test(file)) return "sections"
  if (/^snapshot(\.gz)?\.html$/i.test(file)) return "snapshot"
  if (/^styles(\.gz)?\.json$/i.test(file)) return "styles"
  if (/^styles-parts\.gzm$/i.test(file)) return "style_parts"
  return "other"
}
