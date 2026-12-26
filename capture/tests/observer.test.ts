import { test } from "node:test"
import assert from "node:assert/strict"
import type { PageUpload } from "../../web/shared/types"
import { buildPageCoverage, classifyUploadKey, viewportForUploadFamily, type CapturePhase, type UploadFamily, type UploadPhase } from "../src/observer"

const ALL_UPLOAD_FAMILIES: Record<UploadFamily, true> = {
  scroll_recording: true,
  scroll_stills: true,
  hover_recording: true,
  hover_stills: true,
  desktop: true,
  desktop_thumb: true,
  mobile: true,
  mobile_thumb: true,
  snapshot: true,
  styles: true,
  style_parts: true,
  sections: true,
  section_thumbs: true,
  live_clips: true,
  other_scheme: true,
  assets: true,
  icon: true,
  other: true,
}

const phaseFor = (family: UploadFamily): CapturePhase => (family === "other" ? "upload" : `upload_${family}`)

test("UploadPhase covers every non-other UploadFamily and maps upload viewports accurately", () => {
  const families = Object.keys(ALL_UPLOAD_FAMILIES) as UploadFamily[]
  for (const family of families) {
    const phase = phaseFor(family)
    if (family === "other") {
      assert.equal(phase, "upload")
    } else {
      const typed: UploadPhase = `upload_${family}`
      assert.equal(phase, typed)
    }
  }
  assert.equal(viewportForUploadFamily(classifyUploadKey("refs/j/a/p0/mobile.webp")), "mobile")
  assert.equal(viewportForUploadFamily(classifyUploadKey("refs/j/a/p0/mobile-thumb.jpg")), "mobile")
  assert.equal(viewportForUploadFamily(classifyUploadKey("refs/j/a/icon.svg")), "job")
  assert.equal(viewportForUploadFamily(classifyUploadKey("refs/j/a/p0/desktop.webp")), "desktop")
  assert.equal(viewportForUploadFamily(classifyUploadKey("refs/j/a/p0/desktop-thumb.jpg")), "desktop")
  assert.equal(viewportForUploadFamily(classifyUploadKey("refs/j/a/p0/section-0.jpg")), "desktop")
  assert.equal(viewportForUploadFamily("other"), "desktop")
})

test("buildPageCoverage derives stored counts from the chosen PageUpload without inflating failed clips", () => {
  const upload: PageUpload = {
    url: "https://example.com/",
    path: "/",
    title: "Home",
    ord: 0,
    desktopKey: "refs/j/a/p0/desktop.webp",
    desktopThumbKey: "refs/j/a/p0/desktop-thumb.webp",
    desktopWidth: 1440,
    desktopHeight: 2400,
    mobileKey: "refs/j/a/p0/mobile.webp",
    mobileThumbKey: "refs/j/a/p0/mobile-thumb.webp",
    mobileWidth: 780,
    mobileHeight: 2000,
    snapshotKey: "refs/j/a/p0/snapshot.gz.html",
    stylesKey: "refs/j/a/p0/styles.gz.json",
    tokens: null,
    warnings: ["partial"],
    partial: true,
    sections: [
      { label: "Hero", y: 0, height: 800, key: "refs/j/a/p0/section-0.jpg", thumbKey: "refs/j/a/p0/section-0-thumb.jpg", live: { key: "refs/j/a/p0/reused.webm", y: 0, height: 800, durationMs: 1000 } },
      // Shares the same stored clip as section 0.
      { label: "Hero 2", y: 800, height: 800, key: "refs/j/a/p0/section-1.jpg", live: { key: "refs/j/a/p0/reused.webm", y: 0, height: 800, durationMs: 1000 } },
      // Section whose live clip failed to upload.
      { label: "Cards", y: 1600, height: 800, key: "refs/j/a/p0/section-2.jpg" },
    ],
    animations: [],
  }

  const coverage = buildPageCoverage({
    dispatchId: 0,
    ord: 0,
    url: upload.url,
    path: upload.path,
    status: "saved",
    skipReason: null,
    finalUrl: upload.url,
    redirectCount: 0,
    landing: null,
    upload,
    liveClipsAttempted: 3,
    reusedLiveKeys: new Set(["refs/j/a/p0/reused.webm", "refs/j/a/p0/dropped-reused.webm"]),
    stats: { cssRequests: 2, cssFailed: 0, fontRequests: 1, fontInlined: 1, fontFailed: 0, fontBytes: 1000, fontBudgetSkipped: 0 },
    inViewPatches: 1,
    mobileInViewPatches: 2,
  })

  assert.deepEqual(coverage.desktopSize, [1440, 2400])
  assert.deepEqual(coverage.mobileSize, [780, 2000])
  assert.equal(coverage.sections, 3)
  assert.equal(coverage.sectionThumbs, 1)
  assert.equal(coverage.liveClips, 1, "only unique live clips attached to uploaded sections count as stored")
  assert.equal(coverage.liveClipsAttempted, 3, "attempted live clips are tracked separately")
  assert.equal(coverage.liveReused, 1, "dropped reused clip is not counted as stored")
  assert.deepEqual(coverage.warnings, ["partial"])
  assert.equal(coverage.partial, true)
  assert.equal(coverage.hasSnapshot, true)
  assert.equal(coverage.hasStyles, true)
  assert.equal(coverage.hasStyleParts, false)
  assert.equal(coverage.hasText, false)
  assert.equal(coverage.inViewPatches, 1)
  assert.equal(coverage.mobileInViewPatches, 2)

  // When section upload or cropping failed, upload.sections is empty so stored liveClips is 0.
  const noSections = buildPageCoverage({
    dispatchId: 0,
    ord: 0,
    url: upload.url,
    path: upload.path,
    status: "saved",
    skipReason: null,
    finalUrl: upload.url,
    redirectCount: 0,
    landing: null,
    upload: { ...upload, sections: [] },
    liveClipsAttempted: 2,
    reusedLiveKeys: new Set(["refs/j/a/p0/reused.webm"]),
    stats: { cssRequests: 0, cssFailed: 0, fontRequests: 0, fontInlined: 0, fontFailed: 0, fontBytes: 0, fontBudgetSkipped: 0 },
    inViewPatches: 0,
    mobileInViewPatches: 0,
  })
  assert.equal(noSections.sections, 0)
  assert.equal(noSections.liveClips, 0)
  assert.equal(noSections.liveReused, 0)
  assert.equal(noSections.liveClipsAttempted, 2)
})
