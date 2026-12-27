import { AsyncLocalStorage } from "node:async_hooks"
import { readFileSync } from "node:fs"
import sharp from "sharp"
import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, Download as PwDownload, Frame as PwFrame, Page as PwPage, Response as PwResponse } from "playwright"
import type { CrawlState, DesignTokens, Job, JobComplete, MotionEntry, PageSection, PageUpload, PageWarning } from "../../web/shared/types"
import { JobGoneError, SnipUnreachableError, uploadStyleParts, uploadText, type SnipApi } from "./api"
import { PAGE_STALL_MS, pageDeadline, within, withTimeout } from "./deadline"
import type { CapturedStyles } from "../../web/shared/style-parts"
import { imageSize, type ImageFrame, type ScrollFrame, type TimedFrame } from "./gif"
import {
  clipCssRectToShot,
  clipPatchSourceBox,
  createGeometryDiagnostics,
  cssBandToPixelRows,
  cssRectToPixelBox,
  isWithinWarmup,
  liveClipCssHeight,
  parseImageSize,
  recordGeometryEvent,
  screenshotSize,
  scrollCastSize,
  validateFrameBuffer,
  type FrameGeometryDiagnostics,
  type GeometryReason,
  type Size,
} from "./frame-geometry"
import type { CaptureBrowserPolicy } from "./browser"
import { createDocumentBodyBudget, createPopupGuard, PopupGuardError, type ContextPopupGuard, type PopupGuardHooks } from "./popup-guard"
import { allowPrivateUrls, assertPublicUrl, createCaptureNetwork, PrivateAddressError } from "./network-guard"
import { buildMotionProfile, mergeMotionProfiles, type MotionTech } from "./motion-profile"
import { buildStills, createSheetRenderer, cropBandsWithCanvas, sampleIndexes, type SheetRenderer } from "./sheet"
import { createShotPixelSource, type ShotDecodeDiagnostics } from "./pixel-source"
import { isPngBuffer } from "./frame-geometry"
import { encodeSectionImage, encodeTerminalImage, uploadTerminalImage, type EncodedTerminalImage } from "./image-output"
import { redirectChain } from "./redirects"
import { landingOf, type Landing } from "./landing"
import { pageText, TEXT_LIMITS, type TextBlock } from "./text"
import { encodeRecording, recordingWriter, resolveScrollQuantizer, type Recording } from "./video"
import { buildPageAssets, readDomAssets, uploadPageAssets, watchAssets, type AssetBudget, type AssetWatch, type BuiltAsset } from "./assets"
import { providerFor, readAccount, signedIn, type Provider, type StorageState } from "./accounts"
import { buildPageCoverage, classifyUploadKey, viewportForUploadFamily, type CaptureObserver, type CapturePhase, type ScreencastStats, type SnapshotStats, type SpanOutcome } from "./observer"

// Playwright's page.screenshot waits for document.fonts.ready bounded only by its 30 s timeout, so one unanswered web font fails
// the page. That wait is off here and done, capped, by screenshot() below. Playwright reads the variable at every screenshot, so
// setting it on import is early enough (page-deadline.browser.test.ts fails if an update stops honouring it).
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY ??= "1"

// In-page scripts live in plain .js files so the TS toolchain can't inject helpers into them.
const script = (name: string) => readFileSync(new URL(`./inpage/${name}.js`, import.meta.url), "utf8")
const STYLES_JS = script("styles")
const SNAPSHOT_JS = script("snapshot")
const HOVER_JS = script("hover-targets")
const META_JS = script("meta")
const DISMISS_JS = script("dismiss")
const TRANSITION_JS = script("transition-ms")
const SECTIONS_JS = script("sections")
const MOTION_JS = script("motion")
const TEXT_JS = script("text")
const MAX_SECTIONS = 24
// Live section clips: a section is recorded only if two stills taken LIVE_PROBE_MS apart differ.
const MAX_LIVE = 8
const LIVE_MS = 3000
const LIVE_PROBE_MS = 400
const LIVE_RECHECK_MS = 900 // further watching of a section that kept repainting but had not changed yet (see recordLiveSections)
const LIVE_BUSY_FRAMES = 4 // frames in the probe window that count as repainting: a one-off repaint (a transition ending) sends two or three
const LIVE_FRAME_MS = 33 // ~30 fps; the screencast is asked for every second frame of up to ~60
const LIVE_WARMUP_MS = 250 // bounded wait to drop unsettled leading frames of wrong geometry
const RESIZE_CDP_TIMEOUT_MS = 2_000
const LIVE_SETTLE_MS = 400 // longest wait for one-shot animations (scroll reveals) to finish before probing
const LIVE_MIN_CHANGED = 0.002 // share of a section's pixels that must change between probe frames (a caret is far less)
// A moving section up to this many viewports tall is recorded whole, in a viewport grown to fit it; taller ones get a
// viewport-high clip over a still remainder.
const LIVE_TALL = 1.5
const LIVE_QUIET_MS = 1000 // no frame for this long before the window ends: the motion stopped, so it doesn't loop
const LIVE_QUANTIZER = 40
const LIVE_CLIP_BYTES = 2_500_000
const LIVE_PAGE_BYTES = 8_000_000
const OTHER_SCHEME_CHANGED = 0.15 // share of the viewport that must change when the color scheme flips: the page has a theme for it
const IN_VIEW_CHANGED = 0.02 // share of a section that must differ in view from the full-page shot to patch it in
const IN_VIEW_EXTRA = 3 // further frames down a tall section that is patched
const LIVE_CRAWL_PAGES = 20 // pages of a crawl that get clips
// Pages without clips (later crawl pages, the mobile shot) still get in-view patches, from one still per section.
const DISMISS_POPUPS = process.env.DISMISS_POPUPS !== "false"
const run = <T>(page: PwPage, source: string, arg?: unknown) => page.evaluate(`(${source})(${JSON.stringify(arg ?? null)})`) as Promise<T>

const DESKTOP = { width: 1440, height: 900 }
const MOBILE = { width: 390, height: 844 }
const MOBILE_DPR = 1.5
const MAX_SHOT_PX = 16000 // Chromium texture limit for full-page screenshots
// Gallery thumbnails render 230-600 css px wide (950 device px at 2x on the large grid); the mobile one is a ~210 css px tall inset.
// The home gallery's copy of a 1440 px section crop is 640 wide, or 160 tall for a strip.
const THUMB = { desktop: { width: 960 }, mobile: { width: 320 }, section: { width: 640, height: 160 } }
const viewportThumb = async (page: PwPage, size: { width: number }, webp = false): Promise<EncodedTerminalImage> => {
  const shot = webp ? await screenshot(page, { type: "png" }) : await screenshot(page, { type: "jpeg", quality: 75 })
  return encodeTerminalImage(shot, { webp, kind: "thumb", resize: { ...size, fit: "outside", withoutEnlargement: true } })
}
/** A viewport-like thumbnail cut from the top of a full-page shot, for a page whose own viewport thumbnail was never taken. */
const shotThumb = (buf: Buffer, width: number, aspect: number, webp = false): Promise<EncodedTerminalImage> =>
  encodeTerminalImage(buf, { webp, kind: "thumb", resize: { width, height: Math.round(width * aspect), fit: "cover", position: "top" } })
/** A shot is flat when no channel strays more than this from one level, such as a page of background and film grain. Any text or picture on it strays far more. */
const FLAT_RANGE = 32
// Scroll recording: frames are captured at fixed scroll increments and played back at a fixed rate,
// so playback is smooth no matter how long each screenshot took.
const SCROLL_FPS = Math.min(50, Math.max(5, Number(process.env.SCROLL_FPS ?? 30)))
const SCROLL_STEP = Math.max(8, Number(process.env.SCROLL_STEP ?? 40)) // px per frame at 1440 wide
const MAX_SCROLL_FRAMES = Math.max(20, Number(process.env.SCROLL_MAX_FRAMES ?? 360))
const SCROLL_BUDGET_MS = 40_000
const SCROLL_SCALE = 2 // scroll recordings are half the viewport size
const FRAME_JPEG_QUALITY = 97 // scroll frames for video, see recordScroll
const FIRST_FRAME_MS = 700 // beat at the top before it starts moving
const LAST_FRAME_MS = 1200
const MAX_HOVERS = 6
const HOVER_FRAME_MS = 33
// Hover recording windows. Each phase records at least as long as the CSS transitions on the target and its
// children say it lasts, then keeps going while frames still change (JS-driven effects), up to the cap.
const HOVER_SETTLE_MS = 120 // pointer moved away before recording; resting effects have mostly finished
const HOVER_ENTER = { min: 300, max: 900 }
const HOVER_LEAVE = { min: 250, max: 600 }
const HOVER_QUIET_MS = 150 // no new frame for this long after the minimum: the effect has finished
const HOVER_CSS_PAD_MS = 150
const MAX_SAVED_QUEUE = 2000 // URLs kept when a crawl pauses
// Same text as STOPPED_EMPTY in web/shared/capture-errors.ts (not in RUNTIME_SHARED_FILES, so released apps do not
// ship that file).
const STOPPED_EMPTY = "Stopped before any pages were captured"
// Same texts as SIGN_IN_AGAIN, NO_GOOGLE_ACCOUNT and NOT_A_GOOGLE_PAGE in web/shared/capture-errors.ts.
const SIGN_IN_AGAIN = "Your saved Google sign-in has expired or was signed out"
const NO_GOOGLE_ACCOUNT = "This capture uses your Google account, but no Google account is saved in Snip"
const NOT_A_GOOGLE_PAGE = "Your Google account signs in to Google pages only, and this isn't one"
// Same text as BOT_CHECK in web/shared/capture-errors.ts.
const BOT_CHECK = "The site showed a robot check instead of the page"
// Same text as PARTIAL_KEPT in web/shared/capture-errors.ts.
const PARTIAL_KEPT = "Snip couldn't finish this page this time, and kept the copy it saved before"
const SIGN_OUT_PATH = /(^|\/)(log-?out|sign-?out|log-?off|sign-?off|logoff|servicelogout)(\/|$)/i
const FONT_BUDGET = 4_000_000
// Closing what a page opened (its tabs, the helper page) is waited on this long: a browser that no longer answers must not hold up the next page.
const TEARDOWN_MS = 10_000
/** Pages in a row cut off by Snip being unreachable that are captured again. One more ends the job: its lease and checkpoint resume it once Snip is back. */
const UNREACHABLE_RETRIES = 3
// Fonts a site starts loading late may never be answered (document.fonts.ready then never settles): they are waited on this long, not for ever.
const FONTS_WAIT_MS = 5_000

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Says a real step of the page's capture finished (see pageDeadline). Called when a call into the page returned or a response arrived, never because time passed. */
type Tick = () => void
const noTick: Tick = () => {}
/** Observer context passed down only when captureJob receives an observer. */
type ObsScope = { observer: CaptureObserver; dispatchId: number; ord: number; viewport: "desktop" | "mobile"; parentId?: number | null }
const outcomeOf = (error: unknown, fallback: SpanOutcome = "error"): SpanOutcome => {
  if (error instanceof JobGoneError) return "cancelled"
  if (error instanceof Error && (error.name === "AbortError" || /aborted/i.test(error.message))) return "cancelled"
  if (error instanceof Error && (error.name === "TimeoutError" || /timeout|timed out|deadline/i.test(error.message))) return "timeout"
  return fallback
}
const createSnapshotStats = (): SnapshotStats => ({ cssRequests: 0, cssFailed: 0, fontRequests: 0, fontInlined: 0, fontFailed: 0, fontBytes: 0, fontBudgetSkipped: 0 })
/** How long a page gets to load, its document and then everything on it. */
const LOAD_MS = 45_000
/** How long a frame gets to answer the banner check. */
const FRAME_ANSWER_MS = 3_000
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a)

const sameSite = (a: URL, b: URL) => a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "")
const SKIP_EXT = /\.(pdf|zip|png|jpe?g|gif|webp|svg|mp4|mov|webm|mp3|wav|dmg|exe|xml|json|txt|csv|ico|woff2?|ttf|rss)$/i

function normalize(href: string, root: URL): string | null {
  try {
    const u = new URL(href)
    if (u.protocol !== "http:" && u.protocol !== "https:") return null
    if (!sameSite(u, root)) return null
    if (SKIP_EXT.test(u.pathname)) return null
    u.hash = ""
    u.search = ""
    u.protocol = root.protocol
    u.hostname = root.hostname
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "")
    return u.href
  } catch {
    return null
  }
}

const LOW_VALUE = /^\/(log-?(in|out)|sign-?(in|up)|register|dashboard|account|cart|checkout|legal|careers|jobs|new|(terms|privacy|cookies?)[\w-]*)(\/|$)/i
// Only the top-level page itself: /customers is boosted, its case studies under /customers/x are not.
const HIGH_VALUE = /^\/(pricing|enterprise|products?|features|about|customers|solutions)\/?$/i

/**
 * A page's links in the order to capture them, so a crawl that hits max_pages has seen the pages worth
 * keeping: well-known pages first, login/legal/careers pages last (but still queued), then nav/header/footer
 * links before the rest and shallow paths before deep ones. Ties keep DOM order.
 */
export function rankLinks<L extends { href: string; nav: boolean }>(links: L[]): L[] {
  const score = ({ href, nav }: L) => {
    const path = new URL(href).pathname
    return tierOf(href) * 1000 + (nav ? 0 : 100) + Math.min(path.split("/").filter(Boolean).length, 99)
  }
  return links.map((l) => ({ l, s: score(l) })).sort((a, b) => a.s - b.s).map(({ l }) => l)
}

/** 0 for well-known pages, 2 for login/legal/careers pages, 1 otherwise. */
const tierOf = (href: string) => {
  const path = new URL(href).pathname
  return LOW_VALUE.test(path) ? 2 : HIGH_VALUE.test(path) ? 0 : 1
}

/**
 * The queue once the first page's links are known: those links, already ranked, go ahead of everything queued
 * so far (a sitemap's order says little about which pages matter) and the rest follows in its old order.
 * A link that is already queued moves up from its place. Visited URLs are never added. Low-value links stay
 * behind the other queued pages, or go last if they were not queued.
 */
export function promoteLinks(queue: string[], links: string[], visited: string[]): string[] {
  const fresh = [...new Set(links)].filter((u) => !visited.includes(u))
  const front = fresh.filter((u) => tierOf(u) < 2)
  const moved = new Set(front)
  const rest = queue.filter((u) => !moved.has(u))
  const queued = new Set(rest)
  return [...front, ...rest, ...fresh.filter((u) => tierOf(u) === 2 && !queued.has(u))]
}

/** The host a page ended up on if it redirected off the site, else null. */
export function leftSite(finalUrl: string, root: URL): string | null {
  try {
    const u = new URL(finalUrl)
    return /^https?:$/.test(u.protocol) && !sameSite(u, root) ? u.hostname : null
  } catch {
    return null
  }
}

/** Why a crawled link is not a page of the site (it errored, or redirected off it), or null. */
export function skipReason(finalUrl: string, status: number | null, root: URL): string | null {
  if (status !== null && status >= 400) return `returned ${status}`
  const host = leftSite(finalUrl, root)
  return host ? `left the site (${host})` : null
}

/** A starting page's HTTP error must fail the job, even when its sitemap lists other pages. */
class InitialPageHttpError extends Error {
  constructor(status: number) {
    super(`The site returned HTTP ${status} for the requested page.`)
  }
}

/** A robot check stood where the page asked for should be: nothing of it to save, and a crawl has no start to go on from. */
class BotCheckError extends Error {
  constructor() {
    super(BOT_CHECK)
  }
}

/** The address is a file to download, not a web page: there is nothing to capture, and trying again would not change that. */
class NotAPageError extends Error {
  constructor(file: string) {
    // web/shared/capture-errors.ts reads these texts.
    super(/\.pdf$/i.test(file) ? "This address opens a PDF file, not a web page" : "This address downloads a file instead of opening a web page")
  }
}

/** What a loaded page landed on instead of `url` (see landing.ts), from its address, title and visible text. */
async function landingFor(page: PwPage, url: string, finalUrl: string): Promise<Landing | null> {
  const seen = await page.evaluate(() => {
    const text = document.body?.innerText ?? ""
    const password = [...document.querySelectorAll('input[type="password"]')].some((el) => (el as HTMLElement).checkVisibility?.() ?? true)
    return { title: document.title || null, text: text.slice(0, 2000), textLength: text.length, password }
  })
  return landingOf({ requestedUrl: url, finalUrl, ...seen })
}

/**
 * The page this one duplicates, or null. `titles` holds every page captured in this run (a failed or skipped
 * URL is not in it) with its title. Redirecting to a different same-site URL in it always counts. A canonical
 * link counts only when the page it names also has the same title, because some sites declare one canonical on
 * every route.
 */
export function duplicateOf(
  url: string,
  finalUrl: string,
  canonical: string | null,
  title: string | null,
  root: URL,
  titles: Map<string, string | null>,
): string | null {
  // A URL some earlier page of this run already landed on (two links redirected to the same sign-in page) is that page.
  if (titles.has(url)) return url
  const redirect = normalize(finalUrl, root)
  if (redirect && redirect !== url && titles.has(redirect)) return redirect
  const target = canonical && normalize(canonical, root)
  if (target && target !== url && title !== null && titles.get(target) === title) return target
  return null
}

async function disposeResponse(res: { dispose(): Promise<void> }) {
  try {
    await res.dispose()
  } catch {
    // Best-effort cleanup so disposal errors never mask the request outcome.
  }
}

async function sitemapUrls(context: BrowserContext, root: URL): Promise<string[]> {
  try {
    const res = await context.request.get(new URL("/sitemap.xml", root).href, { timeout: 10_000 })
    try {
      if (!res.ok()) return []
      const xml = await res.text()
      return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]!).filter((u) => !u.endsWith(".xml")).slice(0, 500)
    } finally {
      await disposeResponse(res)
    }
  } catch {
    return []
  }
}

type CaptureNetwork = Awaited<ReturnType<typeof createCaptureNetwork>> | null

/** Pages whose web fonts did not settle within FONTS_WAIT_MS: asking again would only cost the cap again. */
const fontsHung = new WeakMap<PwPage, true>()

/** Waits for the page's web fonts for at most FONTS_WAIT_MS, and says whether they are ready. */
async function fontsReady(page: PwPage) {
  if (fontsHung.has(page)) return false
  let state: "ready" | "failed" | undefined
  await within(FONTS_WAIT_MS, page.evaluate(() => document.fonts?.ready).then(() => { state = "ready" }, () => { state = "failed" }))
  if (state === undefined) fontsHung.set(page, true) // a failed call (the page closed or navigated) is not a hung font
  return state === "ready"
}

/** Every capture screenshot goes through here, for the capped font wait (Playwright's own is off, see the top of this file). */
async function screenshot(page: PwPage, options?: Parameters<PwPage["screenshot"]>[0]) {
  await fontsReady(page)
  return page.screenshot(options)
}

/** Loads the page and returns the HTTP status of the document it landed on (null if there was no response), that response, and
 * the URL the load settled on before any banner was clicked. */
async function load(page: PwPage, url: string, network: CaptureNetwork, tick: Tick = noTick, loadMs = LOAD_MS, obs?: ObsScope): Promise<{ status: number | null; response: PwResponse | null; settledUrl: string }> {
  const loadSpan = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_load" : "desktop_load", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: obs.parentId ?? null }) : undefined
  let loadOutcome: SpanOutcome = "error"
  try {
    let response: PwResponse | null = null
    const started = Date.now()
    // An address that is a file (a PDF, an installer) starts a download instead of a page. It is not saved: the browser is told to drop it.
    // The navigation fails as soon as the download starts; the download itself, with the file's name, is reported a moment later.
    let downloaded!: (file: string) => void
    const download = new Promise<string>((resolve) => { downloaded = resolve })
    const onDownload = (d: PwDownload) => {
      d.cancel().catch(() => {})
      downloaded(d.suggestedFilename())
    }
    page.on("download", onDownload)
    const gotoSpan = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_load_goto" : "desktop_load_goto", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: loadSpan!.id }) : undefined
    let gotoOutcome: SpanOutcome = "error"
    try {
      response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: loadMs })
      gotoOutcome = "ok"
    } catch (error) {
      gotoOutcome = outcomeOf(error)
      network?.assertAllowed()
      if (/Download is starting/.test((error as Error).message)) {
        let file = new URL(url).pathname.split("/").pop() ?? ""
        await within(1000, download.then((name) => { file = name }))
        throw new NotAPageError(file)
      }
      throw error
    } finally {
      page.off("download", onDownload)
      if (gotoSpan) gotoSpan.end(gotoOutcome, { status: response?.status() ?? null })
    }
    network?.assertAllowed()
    tick()
    // The load event waits for every image, font and frame. One that never finishes (a frame stuck loading, a file never answered)
    // would otherwise fail the page: once the same budget is spent, the page is captured with what has loaded.
    const eventSpan = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_load_event" : "desktop_load_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: loadSpan!.id }) : undefined
    let loaded = false
    let eventOutcome: SpanOutcome = "error"
    try {
      loaded = await page.waitForLoadState("load", { timeout: Math.max(1, loadMs - (Date.now() - started)) }).then(
        () => true,
        (error: Error) => {
          if (error.name !== "TimeoutError") throw error
          return false
        },
      )
      eventOutcome = loaded ? "ok" : "timeout"
    } finally {
      if (eventSpan) eventSpan.end(eventOutcome)
    }
    if (loaded) tick()
    else log(`  the page never finished loading in ${loadMs / 1000} s; capturing what has loaded`)
    const idleSpan = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_load_networkidle" : "desktop_load_networkidle", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: loadSpan!.id }) : undefined
    let idleOutcome: SpanOutcome = "ok"
    try {
      await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => { idleOutcome = "timeout" }) // a page that never goes idle is normal: no tick for giving up on it
    } finally {
      if (idleSpan) idleSpan.end(idleOutcome)
    }
    // Where the load settled, before a banner click can navigate somewhere else.
    const settledUrl = page.url()
    const dismissSpan = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_load_dismiss" : "desktop_load_dismiss", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: loadSpan!.id }) : undefined
    let dismissOutcome: SpanOutcome = "error"
    try {
      await dismissBanners(page, tick)
      dismissOutcome = "ok"
    } finally {
      if (dismissSpan) dismissSpan.end(dismissOutcome)
    }
    const fontsSpan = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_load_fonts" : "desktop_load_fonts", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: loadSpan!.id }) : undefined
    let fontsOk = false
    let fontsOutcome: SpanOutcome = "error"
    try {
      fontsOk = await fontsReady(page)
      fontsOutcome = fontsOk ? "ok" : "timeout"
    } finally {
      if (fontsSpan) fontsSpan.end(fontsOutcome)
    }
    if (fontsOk) tick() // fonts that never settled are not a step that finished
    const settleSpan = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_load_settle" : "desktop_load_settle", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: loadSpan!.id }) : undefined
    let settleOutcome: SpanOutcome = "error"
    try {
      await sleep(600)
      settleOutcome = "ok"
    } finally {
      if (settleSpan) settleSpan.end(settleOutcome)
    }
    loadOutcome = "ok"
    return { status: response?.status() ?? null, response, settledUrl }
  } catch (error) {
    loadOutcome = outcomeOf(error)
    throw error
  } finally {
    if (loadSpan) loadSpan.end(loadOutcome)
  }
}

/** Close cookie banners and popups in the page and its frames. Banners often animate in late, so try twice. */
export async function dismissBanners(page: PwPage, tick: Tick = noTick) {
  if (!DISMISS_POPUPS) return
  let total = { clicked: 0, hidden: 0 }
  // A frame that never finished loading has no document to run in, and would never answer: it is asked once. The page itself
  // has its document by now, and a busy one is waited for.
  const silent = new Set<PwFrame>()
  for (let pass = 0; pass < 2; pass++) {
    for (const frame of page.frames()) {
      if (silent.has(frame)) continue
      let timer: ReturnType<typeof setTimeout> | undefined
      const r = await Promise.race([
        frame.evaluate(`(${DISMISS_JS})(null)`).catch(() => null) as Promise<{ clicked: number; hidden: number } | null>,
        ...(frame === page.mainFrame() ? [] : [new Promise<null>((resolve) => { timer = setTimeout(() => { silent.add(frame); resolve(null) }, FRAME_ANSWER_MS) })]),
      ])
      clearTimeout(timer)
      if (r) {
        total = { clicked: total.clicked + r.clicked, hidden: total.hidden + r.hidden }
        tick()
      }
    }
    await sleep(pass === 0 ? 700 : 300)
  }
  // Anything a click revealed (e.g. a second consent step) gets hidden rather than clicked again.
  await run(page, DISMISS_JS, { hideOnly: true }).then(() => tick(), () => {})
  if (total.clicked || total.hidden) log(`  closed popups: ${total.clicked} clicked, ${total.hidden} hidden`)
}

const scrollState = (page: PwPage) =>
  page.evaluate(() => ({ y: Math.round(window.scrollY), height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0) }))
const docHeight = async (page: PwPage) => (await scrollState(page)).height

/** A frame, crop, resize, or restoration violated the required pixel geometry contract. */
export class GeometryError extends Error {
  readonly reason: GeometryReason
  constructor(reason: GeometryReason, message: string) {
    super(message)
    this.name = "GeometryError"
    this.reason = reason
  }
}

type ScreencastFrameMeta = { scrollOffsetY: number; pageScaleFactor?: number; offsetTop?: number }
type ScreencastEntry = { y: number; data: Buffer; pageScaleFactor?: number; offsetTop?: number }

/**
 * Chromium's screencast, scaled to fit `width` x `height` on the GPU as frames are composited. Call scrolled()
 * after each scroll step; frameAt(y) is then the newest frame painted at scroll offset y, else the next one to
 * arrive, or null if none comes within `waitMs`. Invalid or wrong-sized frames count as misses and return null.
 * After 3 misses in a row it gives up: the screencast stops and frameAt returns null at once, so a browser that
 * never sends valid frames costs 3 waits, not one per frame.
 */
export async function screencast(
  cdp: CDPSession,
  width: number,
  height: number,
  waitMs = 250,
  format: "png" | "jpeg" = "png",
  stats?: ScreencastStats,
  diagnostics?: FrameGeometryDiagnostics,
) {
  const expected: Size = { width, height }
  type PendingRead = { y: number; settle: (entry: ScreencastEntry | null) => void }
  let latest: ScreencastEntry | null = null
  let pending: PendingRead | null = null
  let stopped = false
  let running = false
  let perStep = false
  let received = 0
  let attempts = 0
  let kept = 0
  let misses = 0 // in a row
  const onFrame = ({ data, metadata, sessionId }: { data: string; metadata: ScreencastFrameMeta; sessionId: number }) => {
    try {
      cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {})
      received++
      if (stats) stats.received = received
      const entry: ScreencastEntry = {
        y: metadata?.scrollOffsetY,
        data: Buffer.from(data, "base64"),
        ...(metadata?.pageScaleFactor !== undefined ? { pageScaleFactor: metadata.pageScaleFactor } : {}),
        ...(metadata?.offsetTop !== undefined ? { offsetTop: metadata.offsetTop } : {}),
      }
      latest = entry
      if (pending && Number.isFinite(entry.y) && Math.abs(pending.y - entry.y) < 1) {
        pending.settle(entry)
      }
    } catch {
      /* keep the CDP event loop alive even on malformed events */
    }
  }
  cdp.on("Page.screencastFrame", onFrame)
  const run = async (on: boolean) => {
    if (on === running) return
    running = on
    if (on) await cdp.send("Page.startScreencast", { format, quality: FRAME_JPEG_QUALITY, maxWidth: width, maxHeight: height })
    else await cdp.send("Page.stopScreencast").catch(() => {})
  }
  return {
    scrolled: async () => { if (!stopped && misses < 3) await run(true) },
    frameAt: async (y: number) => {
      if (pending) throw new Error("Overlapping screencast frameAt() read")
      if (stopped || misses >= 3) return null
      attempts++
      if (stats) stats.attempts = attempts
      const entry = latest && Number.isFinite(latest.y) && Math.abs(latest.y - y) < 1
        ? latest
        : await new Promise<ScreencastEntry | null>((resolve) => {
          let settled = false
          const settle = (value: ScreencastEntry | null) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            if (pending === read) pending = null
            resolve(value)
          }
          const timer = setTimeout(() => settle(null), waitMs)
          const read: PendingRead = { y, settle }
          pending = read
        })
      if (stopped) return null
      let valid: Buffer | null = null
      if (entry) {
        const check = validateFrameBuffer(entry.data, expected, {
          expectedScrollY: y,
          scrollOffsetY: entry.y,
          ...(entry.pageScaleFactor !== undefined ? { pageScaleFactor: entry.pageScaleFactor } : {}),
          ...(entry.offsetTop !== undefined ? { offsetTop: entry.offsetTop } : {}),
        })
        if (check.ok) valid = entry.data
        else if (diagnostics) {
          diagnostics.scrollInvalidMisses++
          diagnostics.invalidFrames++
          recordGeometryEvent(diagnostics, {
            phase: "scroll",
            expected: `${width}x${height}`,
            actual: check.actual ? `${check.actual.width}x${check.actual.height}` : "invalid",
            reason: check.reason,
          })
        }
      }
      misses = valid == null ? misses + 1 : 0
      if (valid != null) kept++
      // Left running, the screencast also captures every frame an animation paints between steps. Once those outnumber
      // kept frames 3 to 1, stop it after each step: a restart costs one extra capture, cheaper than a running animation.
      if (attempts >= 5 && received > kept * 3) perStep = true
      if (stats) {
        stats.kept = kept
        stats.perStep = perStep
        if (misses > stats.maxMissStreak) stats.maxMissStreak = misses
        if (misses >= 3) stats.gaveUp = true
      }
      if (perStep || misses >= 3) await run(false)
      return valid
    },
    stop: async () => {
      stopped = true
      pending?.settle(null)
      cdp.off("Page.screencastFrame", onFrame)
      await run(false)
    },
  }
}

export type ScrollMode =
  | { kind: "visit" }
  | { kind: "record"; format: Recording["ext"]; renderer: SheetRenderer; stillFormat?: "jpeg" | "png" }

/** Scroll through the page recording a video; also triggers lazy loading and scroll-reveal content. */
export async function recordScroll(
  page: PwPage,
  mode: ScrollMode,
  tick: Tick = noTick,
  obs?: ObsScope,
  diagnostics?: FrameGeometryDiagnostics,
  opts: { resizeRepair?: boolean } = {},
) {
  const recMode = mode.kind === "record" ? mode : null
  const record = recMode !== null
  const recordingFormat: Recording["ext"] = recMode?.format ?? "gif"
  const stillFormat = recMode?.stillFormat ?? "jpeg"
  const span = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_scroll" : "desktop_scroll", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: obs.parentId ?? null }) : undefined
  let spanOutcome: SpanOutcome = "error"
  const frames: ScrollFrame[] = []
  let pendingFrame: { bytes: Buffer; record: ScrollFrame } | null = null
  let fallbacks = 0
  let initialStep = 0
  let step = 0
  let noWebmSupport = false
  let recordingFailed = false
  let recordingError: string | undefined
  let actualFormat: Recording["ext"] = recordingFormat
  const castStats: ScreencastStats | undefined = obs && record ? { attempts: 0, received: 0, kept: 0, maxMissStreak: 0, gaveUp: false, perStep: false } : undefined
  let cdp: CDPSession | null = null
  let writer: Awaited<ReturnType<typeof recordingWriter>> | null = null
  try {
    const { width: vw, height: vh } = page.viewportSize()!
    const expectedFrame = scrollCastSize({ width: vw, height: vh }, SCROLL_SCALE)
    const expectedStill = screenshotSize({ width: vw, height: vh }, 1)
    let height = await docHeight(page)
    tick()
    const travel = Math.max(0, height - vh)
    // Small fixed steps for smooth motion; long pages take bigger steps to stay under the frame cap.
    step = record ? Math.max(SCROLL_STEP, Math.ceil(travel / (MAX_SCROLL_FRAMES - 1))) : 400
    initialStep = step
    const delay = Math.round(1000 / SCROLL_FPS)
    const frameCount = (h: number, y: number) => Math.min(MAX_SCROLL_FRAMES, frames.length + Math.ceil(Math.max(0, Math.min(h, 40_000) - vh - y) / step))
    // Frames come from the screencast, scaled on the GPU. A smaller captureScreenshot re-rasters the whole page every frame,
    // so it is only the fallback when no valid frame arrives in time. Sampled frames keep a full-size still (PNG for WebP, JPEG otherwise).
    cdp = record ? await page.context().newCDPSession(page) : null
    const shot = async (params: object) => {
      const { data } = await cdp!.send("Page.captureScreenshot", params as { format: "png" })
      return Buffer.from(data, "base64")
    }
    writer = recMode ? await recordingWriter(recMode.renderer, { format: recMode.format, quantizer: resolveScrollQuantizer() }) : null
    if (writer) {
      actualFormat = writer.format
      if (recordingFormat === "webm" && writer.format !== "webm") noWebmSupport = true
    }
    tick()
    // Video takes JPEG frames, cheaper than PNG to pass and encode; below quality 97 VP9 spends bits on JPEG noise.
    // A GIF's palette is built best from PNG.
    const format = writer?.format === "webm" ? "jpeg" : "png"
    let cast: Awaited<ReturnType<typeof screencast>> | null = null
    let recording: Recording | null = null
    const encode = async (pending: { bytes: Buffer; record: ScrollFrame } | null, ms: number) => {
      if (!pending) return
      const { bytes, record: rec } = pending
      rec.delay = ms
      if (!obs) {
        await writer!.add(bytes, ms)
        return
      }
      const encSpan = obs.observer.startSpan({ phase: "desktop_scroll_encode", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: span!.id })
      let encOutcome: SpanOutcome = "error"
      try {
        await writer!.add(bytes, ms)
        encOutcome = "ok"
      } catch (error) {
        encOutcome = outcomeOf(error)
        throw error
      } finally {
        encSpan.end(encOutcome)
      }
    }
    try {
      if (cdp && opts.resizeRepair) await syncContentsSize(page, vw, vh, { cdp, diagnostics })
      cast = cdp ? await screencast(cdp, expectedFrame.width, expectedFrame.height, 250, format, castStats, diagnostics) : null
      const started = performance.now()
      for (let y = 0, count = 1; ; y += step, count++) {
        await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" as ScrollBehavior }), y)
        await cast?.scrolled()
        const prev = pendingFrame
        pendingFrame = null
        await Promise.all([encode(prev, frames.length === 1 ? FIRST_FRAME_MS : delay), sleep(record ? 30 : 60)])
        const state = await scrollState(page)
        height = state.height // infinite/lazy pages can grow
        let frame: ScrollFrame | undefined
        if (record) {
          let frameBytes = await cast!.frameAt(state.y)
          if (!frameBytes) {
            fallbacks++
            const candidate = await shot({ format, quality: FRAME_JPEG_QUALITY, optimizeForSpeed: true, clip: { x: 0, y: state.y, width: vw, height: vh, scale: 1 / SCROLL_SCALE } })
            const check = validateFrameBuffer(candidate, expectedFrame)
            if (!check.ok) {
              if (diagnostics) {
                diagnostics.invalidFrames++
                recordGeometryEvent(diagnostics, {
                  phase: "scroll-fallback",
                  expected: `${expectedFrame.width}x${expectedFrame.height}`,
                  actual: check.actual ? `${check.actual.width}x${check.actual.height}` : "invalid",
                  reason: check.reason,
                })
              }
              throw new GeometryError("fallback-failed", `Scroll fallback frame had invalid geometry (${check.reason})`)
            }
            frameBytes = candidate
          }
          frame = { delay, scrollY: state.y, phase: "scroll" }
          frames.push(frame)
          pendingFrame = { bytes: frameBytes, record: frame }
        }
        const last = y >= Math.min(height, 40_000) - vh || (record && frames.length >= MAX_SCROLL_FRAMES)
        // The sample plan follows the page's current height; buildStills uses the nearest still if it grew later.
        if (frame && (last || sampleIndexes(frameCount(height, y)).includes(frames.length - 1))) {
          const stillBuf = await shot(
            stillFormat === "png"
              ? { format: "png", optimizeForSpeed: true }
              : { format: "jpeg", quality: 82, optimizeForSpeed: true },
          )
          const stillCheck = validateFrameBuffer(stillBuf, expectedStill)
          if (!stillCheck.ok) {
            if (diagnostics) {
              diagnostics.invalidFrames++
              recordGeometryEvent(diagnostics, {
                phase: "scroll-still",
                expected: `${expectedStill.width}x${expectedStill.height}`,
                actual: stillCheck.actual ? `${stillCheck.actual.width}x${stillCheck.actual.height}` : "invalid",
                reason: stillCheck.reason,
              })
            }
            throw new GeometryError("invalid-image", `Scroll still had invalid geometry (${stillCheck.reason})`)
          }
          frame.still = { image: stillBuf, width: stillCheck.size.width, height: stillCheck.size.height }
        }
        tick() // one scroll step done, frame and still included
        if (last) break
        const elapsed = performance.now() - started
        if (count >= 5 && (fallbacks >= 3 || elapsed >= SCROLL_BUDGET_MS / 2)) {
          const remaining = Math.max(1, Math.floor((SCROLL_BUDGET_MS - elapsed) * count / elapsed))
          step = Math.max(step, Math.ceil((Math.min(height, 40_000) - vh - y) / remaining))
        }
      }
      const lastPending = pendingFrame
      pendingFrame = null
      await encode(lastPending, LAST_FRAME_MS)
    } catch (e) {
      recordingFailed = true
      recordingError = (e as Error).message.split("\n")[0]
      pendingFrame = null
      log("  scroll recording failed:", recordingError)
    } finally {
      await cast?.stop().catch(() => {})
      await cdp?.detach().catch(() => {})
      cdp = null
    }
    if (fallbacks) log(`  scroll: ${fallbacks}/${frames.length} frames fell back to screenshots`)
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior }))
    tick()
    await sleep(400)
    if (!recordingFailed && frames.length > 1) {
      const finSpan = obs ? obs.observer.startSpan({ phase: "desktop_scroll_encode", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: span!.id }) : undefined
      let finOutcome: SpanOutcome = "error"
      try {
        recording = await writer!.finish()
        finOutcome = "ok"
        tick()
      } catch (e) {
        recordingFailed = true
        recordingError = (e as Error).message.split("\n")[0]
        log("  scroll recording failed:", recordingError)
      } finally {
        if (finSpan) finSpan.end(finOutcome, { finish: true })
      }
    } else if (writer) {
      await writer.abort().catch(() => {})
    }
    spanOutcome = "ok"
    return { frames, recording }
  } catch (error) {
    spanOutcome = outcomeOf(error)
    throw error
  } finally {
    await cdp?.detach().catch(() => {})
    await writer?.abort().catch(() => {})
    // The encoder's page would otherwise hold its memory through the rest of the page. Only a recording scroll
    // opened it: release/reset keeps this owner usable for later page stages, while mobile never touches a renderer.
    if (recMode) await recMode.renderer.release()
    if (obs) {
      obs.observer.onEvent?.({
        type: "scroll_stats",
        dispatchId: obs.dispatchId,
        ord: obs.ord,
        viewport: obs.viewport,
        requestedFormat: recordingFormat,
        format: actualFormat,
        noWebmSupport,
        frames: frames.length,
        fallbacks,
        attempts: castStats?.attempts ?? 0,
        received: castStats?.received ?? 0,
        kept: castStats?.kept ?? 0,
        maxMissStreak: castStats?.maxMissStreak ?? 0,
        gaveUp: castStats?.gaveUp ?? false,
        perStep: castStats?.perStep ?? false,
        initialStep,
        finalStep: step,
        stepAdapted: step !== initialStep,
        recordingFailed,
        ...(recordingError ? { recordingError } : {}),
      })
    }
    if (span) span.end(spanOutcome, { frames: frames.length, fallbacks, noWebmSupport, gaveUp: castStats?.gaveUp ?? false, stepAdapted: step !== initialStep })
  }
}

/** Try once more after a failure, unless the job is gone. */
async function retryOnce<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof JobGoneError) throw e
    return fn()
  }
}

/** For a file the capture can do without: runs `work`, and if it fails logs that `what` was skipped and gives null. A job that is gone still ends the capture. */
async function optional<T>(what: string, work: () => Promise<T>, obs?: ObsScope): Promise<T | null> {
  try {
    return await work()
  } catch (e) {
    if (e instanceof JobGoneError) throw e
    const reason = (e as Error).message.split("\n")[0] ?? String(e)
    log(`  ${what} not uploaded:`, reason)
    if (obs) obs.observer.onEvent?.({ type: "optional_loss", dispatchId: obs.dispatchId, ord: obs.ord, what, reason })
    return null
  }
}

const ICON_MAX_BYTES = 256 * 1024

// An SVG file opens with <svg>, after an XML declaration, comments and an svg DOCTYPE (with or without an internal subset, as
// Illustrator writes it). An HTML DOCTYPE is not one: a soft 404 page that holds inline SVG is not an icon. No part can run past
// its own end ("-->", "]"), so the match is linear in the bytes a site sends, never exponential. Case-sensitive, as XML is.
const SVG_START = /^[\s\uFEFF]*(?:<\?xml[^>]*>\s*)?(?:(?:<!--(?:(?!-->)[\s\S])*-->|<!DOCTYPE\s+svg\b[^>[]*(?:\[[^\]]*\])?\s*>)\s*)*<svg[\s/>]/

/** What a site's icon is, judged by its bytes (the site's Content-Type is not trusted). Null for anything that is not an image. */
export function iconType(b: Buffer): { ext: string; type: string } | null {
  const at = (...bytes: number[]) => bytes.every((x, i) => b[i] === x)
  if (at(0x89, 0x50, 0x4e, 0x47)) return { ext: "png", type: "image/png" }
  if (at(0, 0, 1, 0)) return { ext: "ico", type: "image/x-icon" }
  if (at(0x47, 0x49, 0x46, 0x38)) return { ext: "gif", type: "image/gif" }
  if (at(0xff, 0xd8, 0xff)) return { ext: "jpg", type: "image/jpeg" }
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return { ext: "webp", type: "image/webp" }
  if (SVG_START.test(b.toString("utf8", 0, 4096))) return { ext: "svg", type: "image/svg+xml" }
  return null
}

/**
 * Save the site's icon with the capture so Snip shows it from its own files, never by asking the site (or anyone else) again.
 * Null when the icon can't be fetched, is too big or isn't an image: the website then shows its first letter.
 * Never throws: it runs beside the first page and must not fail the capture. A job that went away fails the
 * capture's own next call.
 */
async function storeIcon(context: BrowserContext, api: SnipApi, url: string, prefix: string): Promise<string | null> {
  try {
    const res = await context.request.get(url, { timeout: 10_000 })
    let body: Buffer
    try {
      if (!res.ok() || Number(res.headers()["content-length"]) > ICON_MAX_BYTES) return null
      body = await res.body()
    } finally {
      await disposeResponse(res)
    }
    const icon = body.length <= ICON_MAX_BYTES ? iconType(body) : null
    return icon ? await api.upload(`${prefix}/icon.${icon.ext}`, body, icon.type) : null
  } catch {
    return null
  }
}

/** Map `items` with at most `n` calls running at once, keeping order. */
async function pool<T, R>(items: T[], n: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!, i)
    }
  }))
  return out
}

/** Animations the browser started since the last call (see inpage/motion.js). Logging failures only lose the log. */
const takeMotion = (page: PwPage) => run<MotionEntry[]>(page, MOTION_JS, { op: "take" }).catch(() => [])

/** Where the page breaks into its visual sections (see inpage/sections.js). The page must be scrolled to the top. */
const findSections = (page: PwPage) =>
  run<SectionCut[]>(page, SECTIONS_JS, { maxPx: MAX_SHOT_PX, max: MAX_SECTIONS }).catch((e) => {
    log("  sections skipped:", (e as Error).message.split("\n")[0])
    return []
  })

/** A clip uploaded for an earlier page of the same capture, reused for the same section on later pages. */
export type LiveReuse = { key: string; height: number; durationMs: number; still?: Buffer }

/**
 * One clip. Touching sections that move are recorded together, so several sections can share one clip.
 * Reused clips reference a clip already uploaded for an earlier page; new clips hold freshly recorded bytes,
 * optional `sig` for reuse on later pages, and the clip's first frame `still` (pasted into the full-page shot).
 */
type LiveClip = { y: number; height: number } & (
  | { kind: "new"; recording: Recording; durationMs: number; sig: string | null; still: Buffer }
  | { kind: "reused"; source: LiveReuse }
)

/** A section as sections.js finds it: `fp` fingerprints its text and media, and is not stored. */
type SectionCut = Omit<PageSection, "key"> & { fp?: string }

/**
 * What identifies the same section on another page of a site: shared chrome like a logo marquee or animated
 * footer. Kind, label and height alone would match two different pages' "Overview" heroes, so the content
 * fingerprint must match too. Generic labels ("Section 4") name nothing, so those are never reused.
 */
export const liveSignature = (s: SectionCut) => (!s.fp || /^Section \d+$/.test(s.label) ? null : `${s.kind}|${s.label}|${s.height}|${s.fp}`)

/** Share of pixels that differ in one band of two same-size frames, compared at quarter size. */
async function changedShare(a: Buffer, b: Buffer, band: { top: number; height: number }) {
  const sizeA = parseImageSize(a)
  const sizeB = parseImageSize(b)
  if (!sizeA.ok) throw new GeometryError(sizeA.reason, `Invalid frame A in changedShare (${sizeA.reason})`)
  if (!sizeB.ok) throw new GeometryError(sizeB.reason, `Invalid frame B in changedShare (${sizeB.reason})`)
  if (sizeA.size.width !== sizeB.size.width || sizeA.size.height !== sizeB.size.height) {
    throw new GeometryError("size-mismatch", `Mismatched frame sizes in changedShare (${sizeA.size.width}x${sizeA.size.height} vs ${sizeB.size.width}x${sizeB.size.height})`)
  }
  if (!Number.isInteger(band.top) || !Number.isInteger(band.height) || band.top < 0 || band.height <= 0 || band.top + band.height > sizeA.size.height) {
    throw new GeometryError("out-of-bounds", `Band ${band.top}+${band.height} exceeds ${sizeA.size.height}px image`)
  }
  const out = { width: Math.max(1, Math.round(sizeA.size.width / 4)), height: Math.max(1, Math.round(band.height / 4)) }
  return pixelShare(...(await Promise.all([bandPixels(a, band, out, sizeA.size), bandPixels(b, band, out, sizeB.size)])))
}

/** A full-width horizontal band of an image, scaled to `out` (RGB, 8 bit), for comparing bands of images of different sizes. */
const bandPixels = (img: Buffer, band: { top: number; height: number }, out: { width: number; height: number }, size: Size) => {
  if (!Number.isInteger(band.top) || !Number.isInteger(band.height) || band.top < 0 || band.height <= 0 || band.top + band.height > size.height) {
    throw new GeometryError("out-of-bounds", `Band ${band.top}+${band.height} exceeds ${size.height}px image`)
  }
  return sharp(img).extract({ left: 0, top: band.top, width: size.width, height: band.height }).resize({ ...out, fit: "fill" }).removeAlpha().raw().toBuffer()
}

/** Share of pixels that differ between two same-size RGB buffers. */
function pixelShare(x: Buffer, y: Buffer) {
  let changed = 0
  for (let i = 0; i < x.length; i += 3) {
    // 16 levels: well above JPEG noise at the screencast's quality, low enough for a slow drift caught over a short span.
    if (Math.abs(x[i]! - y[i]!) > 16 || Math.abs(x[i + 1]! - y[i + 1]!) > 16 || Math.abs(x[i + 2]! - y[i + 2]!) > 16) changed++
  }
  return changed / (x.length / 3)
}

/** Part of the page as it looked scrolled into view: `image` holds working PNG or JPEG bytes covering `height` CSS px from document y `y`, at page width (or `width` CSS px from `x`). */
export type InViewPatch = { y: number; height: number; image: Buffer; x?: number; width?: number }
/** The full-page shot to compare sections against, taken at `dpr` image px per CSS px (1 if left out), and the patches found. */
export type InView = { shot: Buffer; patches: InViewPatch[]; dpr?: number }

/**
 * Paste in-view patches into a full-page screenshot taken at `dpr` image px per CSS px (the desktop shot is at 1,
 * the mobile one at MOBILE_DPR). Crops overhanging patches in CSS space before DPR resampling so nothing is squashed.
 * Returns the shot unchanged when there are none.
 */
export async function patchInView(shot: Buffer, patches: InViewPatch[], dpr = 1): Promise<Buffer> {
  if (!patches.length) return shot
  const parsedShot = parseImageSize(shot)
  if (!parsedShot.ok) throw new GeometryError(parsedShot.reason, `Invalid base screenshot in patchInView (${parsedShot.reason})`)
  const shotSize = parsedShot.size
  const shotCssWidth = shotSize.width / dpr
  const shotCssHeight = shotSize.height / dpr
  const inputs: { input: Buffer; left: number; top: number }[] = []
  for (const p of patches) {
    const parsedPatch = parseImageSize(p.image)
    if (!parsedPatch.ok) throw new GeometryError(parsedPatch.reason, `Invalid patch image in patchInView (${parsedPatch.reason})`)
    const patchRect = { x: p.x ?? 0, y: p.y, width: p.width ?? shotCssWidth, height: p.height }
    const clipped = clipCssRectToShot(patchRect, shotCssWidth, shotCssHeight)
    if (!clipped) continue
    const dest = cssRectToPixelBox(clipped.dest, dpr, shotSize)
    if (!dest) throw new GeometryError("out-of-bounds", "Patch destination box falls outside base screenshot")
    const src = clipPatchSourceBox(
      parsedPatch.size,
      { width: patchRect.width, height: patchRect.height },
      clipped.srcOffsetX,
      clipped.srcOffsetY,
      { width: clipped.dest.width, height: clipped.dest.height },
    )
    if (!src) throw new GeometryError("out-of-bounds", "Patch source crop falls outside patch image")
    let pipeline = sharp(p.image)
    if (src.left !== 0 || src.top !== 0 || src.width !== parsedPatch.size.width || src.height !== parsedPatch.size.height) {
      pipeline = pipeline.extract(src)
    }
    const input = await pipeline.resize({ width: dest.width, height: dest.height, fit: "fill" }).toBuffer()
    inputs.push({ input, left: dest.left, top: dest.top })
  }
  if (!inputs.length) return shot
  const out = sharp(shot).composite(inputs)
  return isPngBuffer(shot) ? out.png({ compressionLevel: 1 }).toBuffer() : out.jpeg({ quality: 80 }).toBuffer()
}

/**
 * Which sections may look different scrolled into view, read from the page at the top: they hold an element an
 * IntersectionObserver watches (reveals; see OBSERVED_JS), one with a scroll- or view-driven animation, or one
 * that is hidden by opacity (a reveal's starting state). The rest are skipped by the patch-only pass.
 */
const likelyInView = (page: PwPage, cuts: Omit<PageSection, "key">[]) =>
  // No named function inside the callback: tsx wraps one in a __name() call the page does not have, and the evaluate throws.
  page.evaluate((bands) => {
    const els: Element[] = []
    const observed = (window as unknown as { __snipObserved?: Set<Element> }).__snipObserved
    observed?.forEach((el) => el.isConnected && els.push(el))
    for (const a of document.getAnimations()) {
      const target = (a.effect as KeyframeEffect | null)?.target
      if (target && a.timeline && !(a.timeline instanceof DocumentTimeline)) els.push(target)
    }
    for (const el of document.querySelectorAll("body *")) if (parseFloat(getComputedStyle(el).opacity) < 0.1) els.push(el)
    const hit = bands.map(() => false)
    for (const el of els) {
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) continue
      const top = r.top + scrollY
      const bottom = r.bottom + scrollY
      bands.forEach((b, i) => { if (top < b.y + b.height && bottom > b.y) hit[i] = true })
    }
    return hit
  }, cuts.map(({ y, height }) => ({ y, height }))).catch(() => cuts.map(() => true))

/**
 * Record the parts of the page that move on their own (canvas gradients, marquees, carousels) as short real-time clips.
 * Each section is probed after one-shot animations finish, comparing its own pixels so motion elsewhere or a caret doesn't
 * count; one that repaints without changing is watched once more, since a loop can hold still or start late. Touching
 * moving sections that fit the viewport share one clip, so a shared animation stays in step at their edge. A clip whose
 * motion stops early is dropped (it wouldn't loop); oversized clips are re-encoded smaller, then dropped if still over budget.
 * Fixed and sticky bars are hidden below the top, since the full-page shot shows them once. `seen` holds earlier pages'
 * clips by liveSignature, reused instead of recorded. Returns one entry per section (null where still or not recorded)
 * and leaves the page scrolled to the top with its bars restored.
 */
export type LiveMode =
  | { kind: "patch" }
  | { kind: "record"; renderer: SheetRenderer; seen: ReadonlyMap<string, LiveReuse> }

export type LiveSectionsOptions = {
  /** Apply CDP Browser.setContentsSize / bounded Emulation.setVisibleSize repair on desktop resize (full/custom/headed capture). */
  resizeRepair?: boolean
  diagnostics?: FrameGeometryDiagnostics
}

type ValidFrame = { buf: Buffer; size: Size; t: number }
type CastResult =
  | { ok: true; frames: ValidFrame[]; to: number; fallback: boolean; changedCount: number; lastChangedAt: number }
  | { ok: false }

const waitRafs = (page: PwPage) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))).catch(() => {})

/**
 * Align the compositor's content size in DIP with the requested CSS viewport via Browser.setContentsSize
 * when the window is in normal state (skips non-normal windows, waits 2 rAFs, bounded timeout).
 */
async function syncContentsSize(
  page: PwPage,
  width: number,
  height: number,
  opts: { cdp?: CDPSession; diagnostics?: FrameGeometryDiagnostics } = {},
): Promise<boolean> {
  if (opts.diagnostics) opts.diagnostics.contentSizeAttempts++
  const ownsCdp = !opts.cdp
  let cdp: CDPSession | null = opts.cdp ?? null
  try {
    cdp ??= await page.context().newCDPSession(page)
    const win = await withTimeout(
      RESIZE_CDP_TIMEOUT_MS,
      cdp.send("Browser.getWindowForTarget", {}),
      "Browser.getWindowForTarget",
    ) as { windowId?: number; bounds?: { windowState?: string } }
    if (typeof win.windowId !== "number") throw new Error("Missing windowId")
    const state = win.bounds?.windowState
    if (state !== undefined && state !== "normal") return false
    await withTimeout(
      RESIZE_CDP_TIMEOUT_MS,
      (cdp as unknown as { send: (method: string, params: object) => Promise<unknown> }).send("Browser.setContentsSize", { windowId: win.windowId, width, height }),
      "Browser.setContentsSize",
    )
    await waitRafs(page)
    return true
  } catch {
    if (opts.diagnostics) opts.diagnostics.contentSizeFallbacks++
    return false
  } finally {
    if (ownsCdp) await cdp?.detach().catch(() => {})
  }
}

/**
 * Record the parts of the page that move on their own (canvas gradients, marquees, carousels) as short real-time clips.
 * Each section is probed after one-shot animations finish, comparing its own pixels so motion elsewhere or a caret doesn't
 * count; one that repaints without changing is watched once more, since a loop can hold still or start late. Touching
 * moving sections that fit the viewport share one clip, so a shared animation stays in step at their edge. A clip whose
 * motion stops early is dropped (it wouldn't loop); oversized clips are re-encoded smaller, then dropped if still over budget.
 * Fixed and sticky bars are hidden below the top, since the full-page shot shows them once. In `record` mode, `mode.seen`
 * holds earlier pages' clips by liveSignature, reused instead of recorded. Returns one entry per section (null where
 * still or not recorded) and leaves the page scrolled to the top with its bars restored.
 */
export async function recordLiveSections(
  page: PwPage,
  cuts: SectionCut[],
  mode: LiveMode,
  inView?: InView,
  tick: Tick = noTick,
  obs?: ObsScope,
  opts: LiveSectionsOptions = {},
): Promise<(LiveClip | null)[]> {
  const out: (LiveClip | null)[] = cuts.map(() => null)
  const recMode = mode.kind === "record" ? mode : null
  const live = recMode !== null
  // Without clips, in-view patches still come from one still per section: no probe, no screencast.
  const patchOnly = !live && !!inView
  if (!cuts.length || (!live && !patchOnly)) return out
  const span = obs ? obs.observer.startSpan({ phase: obs.viewport === "mobile" ? "mobile_live" : "desktop_live", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: obs.parentId ?? null }) : undefined
  let spanOutcome: SpanOutcome = "error"
  const { width: vw, height: vh } = page.viewportSize()!
  const dpr = inView?.dpr ?? (await page.evaluate(() => devicePixelRatio || 1).catch(() => 1))
  const expectedStill = screenshotSize({ width: vw, height: vh }, dpr)
  const resizeRepair = opts.resizeRepair ?? false
  const diag = opts.diagnostics ?? createGeometryDiagnostics()
  // Dedicated session for window/visible-size mutations only; every screencast gets its own fresh session.
  const sizingCdpState: { session: CDPSession | null } = { session: null }
  const getSizingCdp = async () => (sizingCdpState.session ??= await page.context().newCDPSession(page))
  const fallbackLatch = new Set<string>()
  let visibleSizeTriedFor = new Set<number>()
  /**
   * Hide the page's bars while it is scrolled away from the top, since the full-page shot shows them once, in the first
   * viewport. A bar is a fixed or currently stuck sticky element under half the viewport tall, in its top or bottom
   * quarter; a fixed wrapper with no height stands for its children. Bars are clipped, not made invisible, because their
   * children can set visibility again. Call it once the page has settled at its scroll position. Returns where the hidden
   * bars are in the viewport.
   */
  const bars = (hide: "none" | "all") => page.evaluate((hide) => {
    const hidden: { x: number; y: number; width: number; height: number }[] = []
    document.querySelectorAll<HTMLElement>("[data-snip-live-hidden]").forEach((el) => {
      const [clipPath, transition] = JSON.parse(el.dataset.snipLiveHidden!) as string[]
      el.style.clipPath = clipPath!
      el.style.transition = transition!
      delete el.dataset.snipLiveHidden
    })
    if (hide === "none") return hidden
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const cs = getComputedStyle(el)
      if (cs.position !== "fixed" && cs.position !== "sticky") continue
      if (cs.position === "sticky") {
        // Stuck means off the place the flow gives it. Measured against that place, not against `top`: a transform moves both alike.
        const at = el.getBoundingClientRect().top
        const inline = el.style.position
        el.style.position = "static"
        const flow = el.getBoundingClientRect().top
        el.style.position = inline
        if (Math.abs(at - flow) < 2) continue
      }
      const todo: Element[] = [el]
      while (todo.length) {
        const bar = todo.pop() as HTMLElement
        const r = bar.getBoundingClientRect()
        if (r.height < 1) todo.push(...bar.children)
        if (r.width < 1 || r.height < 1 || r.height > innerHeight / 2 || bar.dataset.snipLiveHidden !== undefined) continue
        if (r.top < innerHeight / 4 || r.bottom > (innerHeight * 3) / 4) {
          bar.dataset.snipLiveHidden = JSON.stringify([bar.style.clipPath, bar.style.transition])
          bar.style.clipPath = "inset(100%)"
          bar.style.transition = "none"
          hidden.push({ x: r.left, y: r.top, width: r.width, height: r.height })
        }
      }
    }
    return hidden
  }, hide)
  /**
   * Scroll so document y `y` is as near the top as the page allows, and let animations it set off finish.
   * Returns where y landed in the viewport and the actual scrollY.
   */
  const showAtPos = async (y: number) => {
    await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" as ScrollBehavior }), y)
    // Reveal observers fire on the next frames, and the animations they start begin a frame or two later.
    await waitRafs(page)
    await sleep(60)
    // Wait out what the running one-shot animations on screen have left, never longer than the cap. Waiting for
    // them to finish never ends on sites whose scripts keep starting short animations; ones off screen don't show.
    const left = await page.evaluate(() => Math.max(0, ...document.getAnimations().map((a) => {
      const t = a.effect?.getComputedTiming()
      if (a.playState !== "running" || !t || !Number.isFinite(t.endTime)) return 0
      const r = (a.effect as KeyframeEffect).target?.getBoundingClientRect()
      if (r && (r.bottom <= 0 || r.top >= innerHeight || r.width * r.height === 0)) return 0
      return Number(t.endTime) - Number(t.localTime ?? 0)
    }))).catch(() => 0)
    await sleep(Math.min(LIVE_SETTLE_MS, left))
    const scroll = await page.evaluate(() => Math.round(window.scrollY))
    // At the top nothing is hidden: that is what a visitor first sees, and what the full-page shot shows there.
    await bars(scroll > 0 ? "all" : "none")
    tick()
    return { top: y - scroll, scrollY: scroll }
  }
  const showAt = async (y: number) => (await showAtPos(y)).top

  /**
   * Run one isolated screencast window on a fresh CDP session. Validates every retained frame against exact
   * CSS viewport size `vw x view` and settled scroll metadata; drops leading wrong-sized frames only within
   * LIVE_WARMUP_MS.
   */
  const runScreencast = async (
    ms: number,
    everyNthFrame: number,
    view: number,
    expectedScrollY: number,
    phase: string,
  ): Promise<CastResult> => {
    const expected: Size = { width: vw, height: view }
    const frames: ValidFrame[] = []
    let failed = false
    let started = false
    let stopped = false
    let stopSignal: (() => void) | null = null
    const castStart = Date.now()
    let windowStart = castStart
    let droppedHere = 0
    const cdp = await page.context().newCDPSession(page)
    const onFrame = ({ data, metadata, sessionId }: { data: string; metadata?: ScreencastFrameMeta; sessionId: number }) => {
      try {
        cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {})
        if (stopped || failed) return
        const t = Date.now()
        const buf = Buffer.from(data, "base64")
        const check = validateFrameBuffer(buf, expected, {
          expectedScrollY,
          ...(metadata?.scrollOffsetY !== undefined ? { scrollOffsetY: metadata.scrollOffsetY } : {}),
          ...(metadata?.pageScaleFactor !== undefined ? { pageScaleFactor: metadata.pageScaleFactor } : {}),
          ...(metadata?.offsetTop !== undefined ? { offsetTop: metadata.offsetTop } : {}),
        })
        if (!check.ok) {
          if (frames.length === 0 && isWithinWarmup(t, castStart, LIVE_WARMUP_MS)) {
            droppedHere++
            diag.warmupDropped++
            return
          }
          diag.invalidFrames++
          failed = true
          recordGeometryEvent(diag, {
            phase,
            expected: `${expected.width}x${expected.height}`,
            actual: check.actual ? `${check.actual.width}x${check.actual.height}` : "invalid",
            reason: check.reason,
          })
          stopSignal?.()
          return
        }
        if (frames.length === 0) windowStart = t
        if (!frames.length || t - frames.at(-1)!.t >= LIVE_FRAME_MS) {
          frames.push({ buf, size: check.size, t })
        }
      } catch {
        if (!stopped && !failed) {
          diag.invalidFrames++
          failed = true
          stopSignal?.()
        }
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      cdp.on("Page.screencastFrame", onFrame)
      await withTimeout(
        RESIZE_CDP_TIMEOUT_MS,
        cdp.send("Page.startScreencast", { format: "jpeg", quality: FRAME_JPEG_QUALITY, maxWidth: vw, maxHeight: view, everyNthFrame }),
        "Page.startScreencast",
      )
      started = true
      tick()
      await new Promise<void>((resolve) => {
        stopSignal = () => {
          clearTimeout(timer)
          resolve()
        }
        const poll = () => {
          if (failed) return resolve()
          const now = Date.now()
          const base = frames.length === 0 && droppedHere > 0 ? Math.min(castStart + LIVE_WARMUP_MS, now) : windowStart
          const remaining = base + ms - now
          if (remaining <= 0) return resolve()
          timer = setTimeout(poll, Math.min(remaining, 50))
        }
        timer = setTimeout(poll, Math.min(ms, 50))
      })
    } finally {
      stopped = true
      clearTimeout(timer)
      stopSignal = null
      cdp.off("Page.screencastFrame", onFrame)
      if (started) await cdp.send("Page.stopScreencast").catch(() => {})
      await cdp.detach().catch(() => {})
    }
    if (failed) return { ok: false }
    const to = Date.now()
    if (frames.length) tick() // the window brought valid frames: the page is painting, not just waited on
    return { ok: true, frames, to, fallback: false, changedCount: frames.length, lastChangedAt: frames.at(-1)?.t ?? castStart }
  }

  /**
   * Whole-window fallback when a screencast persistently fails geometry validation: serial viewport JPEG screenshots
   * at CSS scale, verified for size and scroll stability before and after every shot. Counts distinct byte changes
   * rather than timer completions for busy/last-motion semantics.
   */
  const captureWindowFallback = async (
    ms: number,
    view: number,
    expectedScrollY: number,
    phase: string,
  ): Promise<CastResult> => {
    diag.windowFallbacks++
    const expected: Size = { width: vw, height: view }
    const frames: ValidFrame[] = []
    let changedCount = 0
    let lastChangedAt = 0
    const from = Date.now()
    let lastShotStart = 0
    while (Date.now() - from < ms) {
      const wait = lastShotStart + LIVE_FRAME_MS - Date.now()
      if (wait > 0) await sleep(wait)
      if (Date.now() - from >= ms && frames.length >= 2) break
      lastShotStart = Date.now()
      const yBefore = await page.evaluate(() => Math.round(window.scrollY))
      if (Math.abs(yBefore - expectedScrollY) >= 1) {
        recordGeometryEvent(diag, { phase: `${phase}-fallback`, expected: `y=${expectedScrollY}`, actual: `y=${yBefore}`, reason: "scroll-mismatch" })
        return { ok: false }
      }
      const buf = await screenshot(page, { type: "jpeg", quality: FRAME_JPEG_QUALITY, scale: "css" })
      const yAfter = await page.evaluate(() => Math.round(window.scrollY))
      const check = validateFrameBuffer(buf, expected, { expectedScrollY, scrollOffsetY: yAfter })
      if (!check.ok) {
        diag.invalidFrames++
        recordGeometryEvent(diag, {
          phase: `${phase}-fallback`,
          expected: `${expected.width}x${expected.height}`,
          actual: check.actual ? `${check.actual.width}x${check.actual.height}` : "invalid",
          reason: check.reason,
        })
        return { ok: false }
      }
      diag.fallbackFrames++
      const t = Date.now()
      const prev = frames.at(-1)
      if (!prev || !prev.buf.equals(buf)) {
        changedCount++
        lastChangedAt = t
      }
      frames.push({ buf, size: check.size, t })
    }
    const to = Date.now()
    if (frames.length) tick()
    return { ok: true, frames, to, fallback: true, changedCount, lastChangedAt }
  }

  const holdResize = (on: boolean) => page.evaluate((on) => new Promise<void>((done) => {
    if (on) (window as unknown as { __snipHoldResize: boolean }).__snipHoldResize = true
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!on) (window as unknown as { __snipHoldResize: boolean }).__snipHoldResize = false
      done()
    }))
  }), on).catch(() => {})
  /**
   * The vertical extent [top, bottom], in document px, of each element that takes room in the page's flow, by its
   * place in `body *`. Taken from offsets, which ignore transforms: the section being recorded is always moving.
   * Fixed and sticky elements and what they hold follow the viewport, not the layout, so they are left out.
   */
  type Layout = { count: number; at: Record<number, [number, number]> }
  const layout = () => page.evaluate((): Layout => {
    const all = Array.from(document.body.querySelectorAll("*"))
    const at: Layout["at"] = {}
    let pinned: Element | null = null
    for (const [i, el] of all.entries()) {
      if (pinned?.contains(el)) continue
      const { position } = getComputedStyle(el)
      pinned = position === "fixed" || position === "sticky" ? el : null
      if (pinned || !(el instanceof HTMLElement) || !el.offsetParent || !el.offsetWidth || !el.offsetHeight) continue
      let top = 0 // offsetTop is from the offset parent: add up the few positioned ancestors
      for (let up: Element | null = el; up instanceof HTMLElement; up = up.offsetParent) top += up.offsetTop
      at[i] = [top, top + el.offsetHeight]
    }
    return { count: all.length, at }
  })
  const measure = () => Promise.all([docHeight(page), layout()]).then((both) => { tick(); return both }).catch((e) => {
    log("  page layout not measured:", (e as Error).message.split("\n")[0])
    return null
  })
  const cssViewport = () => page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const applyContentsSize = async (height: number): Promise<boolean> => {
    let cdp: CDPSession
    try {
      cdp = await getSizingCdp()
    } catch {
      diag.contentSizeAttempts++
      diag.contentSizeFallbacks++
      return false
    }
    return syncContentsSize(page, vw, height, { cdp, diagnostics: diag })
  }
  const applyVisibleSizeOnce = async (height: number): Promise<boolean> => {
    if (visibleSizeTriedFor.has(height)) return false
    visibleSizeTriedFor.add(height)
    diag.visibleSizeAttempts++
    try {
      const cdp = await getSizingCdp()
      await withTimeout(
        RESIZE_CDP_TIMEOUT_MS,
        cdp.send("Emulation.setVisibleSize", { width: vw, height }),
        "Emulation.setVisibleSize",
      )
      await waitRafs(page)
      return true
    } catch {
      diag.visibleSizeFallbacks++
      return false
    }
  }
  const slack = 2 // px the layout may move when the viewport grows (rounding) and still count as where it was
  /** Whether everything touching document rows `keep` in `after` sits where it did in `before`, give or take `slack`. */
  const placed = (before: Layout, after: Layout, keep: { y: number; height: number }) => {
    const touches = (r?: [number, number]) => !!r && r[0] < keep.y + keep.height && r[1] > keep.y
    return before.count === after.count && Object.keys({ ...before.at, ...after.at }).every((i) => {
      const [then, now] = [before.at[+i], after.at[+i]]
      return (!touches(then) && !touches(now)) || (!!then && !!now && Math.abs(then[0] - now[0]) <= slack && Math.abs(then[1] - now[1]) <= slack)
    })
  }
  const applyViewportSize = async (height: number) => {
    await page.setViewportSize({ width: vw, height })
    tick()
    await waitRafs(page)
    if (resizeRepair) {
      await applyContentsSize(height)
      const css = await cssViewport().catch(() => null)
      if (!css || css.width !== vw || css.height !== height) {
        await applyVisibleSizeOnce(height)
      }
    }
  }
  const restoreViewport = async () => {
    let holdCleared = false
    const clearHold = async () => {
      if (holdCleared) return
      holdCleared = true
      await holdResize(false)
    }
    try {
      await applyViewportSize(vh)
      await clearHold()
      const css = await cssViewport().catch(() => null)
      if (!css || css.width !== vw || css.height !== vh) {
        diag.restoreFailures++
        recordGeometryEvent(diag, {
          phase: "restore",
          expected: `${vw}x${vh}`,
          actual: css ? `${css.width}x${css.height}` : "unknown",
          reason: "restore-failed",
        })
        throw new GeometryError("restore-failed", `Viewport restore failed: expected ${vw}x${vh}, got ${css ? `${css.width}x${css.height}` : "unknown"}`)
      }
    } catch (e) {
      if (e instanceof GeometryError && e.reason === "restore-failed") throw e
      diag.restoreFailures++
      recordGeometryEvent(diag, {
        phase: "restore",
        expected: `${vw}x${vh}`,
        actual: "unknown",
        reason: "restore-failed",
      })
      throw new GeometryError("restore-failed", `Viewport restore failed: ${(e as Error).message}`)
    } finally {
      await clearHold()
      visibleSizeTriedFor = new Set<number>()
    }
  }
  /**
   * Run `fn` inside a viewport sized to `keep` when `keep.height` fits within `vh * LIVE_TALL`. Pages size things by
   * the viewport, so the grown height is only kept if the total height stays and nothing touching rows `keep` moved or
   * resized; otherwise the viewport is restored before offering the ordinary viewport. Any restore failure propagates hard.
   */
  const withSectionViewport = async <T>(
    keep: { y: number; height: number },
    fn: (vp: { height: number; baseline: [number, Layout] | null; keep: { y: number; height: number } }) => Promise<T>,
  ): Promise<T> => {
    const target = Math.ceil(keep.height)
    if (!(keep.height > vh && keep.height <= vh * LIVE_TALL)) {
      return fn({ height: vh, baseline: null, keep })
    }
    const before = await measure()
    if (!before) return fn({ height: vh, baseline: null, keep })
    let dirty = true
    let grown = false
    try {
      await holdResize(true)
      await applyViewportSize(target)
      const css = await cssViewport().catch(() => null)
      if (!css || css.width !== vw || css.height !== target) {
        recordGeometryEvent(diag, {
          phase: "grow",
          expected: `${vw}x${target}`,
          actual: css ? `${css.width}x${css.height}` : "unknown",
          reason: "resize-mismatch",
        })
      } else {
        const after = await measure()
        if (after && Math.abs(after[0] - before[0]) <= slack && placed(before[1], after[1], keep)) {
          grown = true
        } else {
          recordGeometryEvent(diag, {
            phase: "grow",
            expected: `${vw}x${target}`,
            actual: `${css.width}x${css.height}`,
            reason: "layout-shift",
          })
        }
      }
      if (!grown) {
        dirty = false
        await restoreViewport()
        return await fn({ height: vh, baseline: null, keep })
      }
      return await fn({ height: target, baseline: before, keep })
    } finally {
      if (dirty) {
        dirty = false
        await restoreViewport()
      }
    }
  }

  /**
   * Acquire a valid window of frames for `ms` at `view` and `expectedScrollY`. Applies at most one bounded
   * Emulation.setVisibleSize repair + fresh screencast retry, then falls back to serial viewport screenshots
   * unless post-repair layout revalidation failed.
   */
  const acquireWindow = async (
    ms: number,
    everyNthFrame: number,
    view: number,
    y: number,
    expectedScrollY: number,
    phase: string,
    opts?: { baseline?: [number, Layout] | null; keep?: { y: number; height: number } },
  ): Promise<{ result: CastResult; top: number; scrollY: number }> => {
    const latchKey = `${vw}x${view}`
    let curTop = y - expectedScrollY
    let curScrollY = expectedScrollY
    if (fallbackLatch.has(latchKey)) {
      return { result: await captureWindowFallback(ms, view, curScrollY, phase), top: curTop, scrollY: curScrollY }
    }
    let result = await runScreencast(ms, everyNthFrame, view, curScrollY, phase)
    if (result.ok) return { result, top: curTop, scrollY: curScrollY }

    // One bounded repair/re-acquisition using Emulation.setVisibleSize on full/custom/headed capture.
    if (resizeRepair && (await applyVisibleSizeOnce(view))) {
      const css = await cssViewport().catch(() => null)
      const cssOk = !!css && css.width === vw && css.height === view
      let layoutOk = true
      if (opts?.baseline && opts?.keep) {
        const after = await measure()
        layoutOk = !!after && Math.abs(after[0] - opts.baseline[0]) <= slack && placed(opts.baseline[1], after[1], opts.keep)
      }
      if (!layoutOk) {
        recordGeometryEvent(diag, {
          phase: `${phase}-repair`,
          expected: `${vw}x${view}`,
          actual: css ? `${css.width}x${css.height}` : "unknown",
          reason: "layout-shift",
        })
        return { result: { ok: false }, top: curTop, scrollY: curScrollY }
      }
      if (cssOk) {
        const pos = await showAtPos(y)
        curTop = pos.top
        curScrollY = pos.scrollY
        result = await runScreencast(ms, everyNthFrame, view, curScrollY, `${phase}-repaired`)
        if (result.ok) return { result, top: curTop, scrollY: curScrollY }
      }
    }

    fallbackLatch.add(latchKey)
    const fallback = await captureWindowFallback(ms, view, curScrollY, phase)
    return { result: fallback, top: curTop, scrollY: curScrollY }
  }

  // A viewport still at the page's DPR: CDP's own captureScreenshot is at DPR 1 under mobile emulation.
  const still = async () => {
    const buf = await screenshot(page, { type: "jpeg", quality: 90 })
    const check = validateFrameBuffer(buf, expectedStill)
    if (!check.ok) {
      diag.invalidFrames++
      recordGeometryEvent(diag, {
        phase: "still",
        expected: `${expectedStill.width}x${expectedStill.height}`,
        actual: check.actual ? `${check.actual.width}x${check.actual.height}` : "invalid",
        reason: check.reason,
      })
      throw new GeometryError(check.reason, `Viewport still had invalid geometry (${check.reason})`)
    }
    return { buf, size: check.size }
  }
  // Where the page's bars sit in the first viewport, and the patches cut from frames with them hidden (scrolled away from the top).
  let pinned: { x: number; y: number; width: number; height: number }[] = []
  const barless: InViewPatch[] = []
  /** Keep a patch cut from a frame taken at scroll position `scroll`. */
  const addPatch = (patch: InViewPatch, scroll: number) => {
    inView!.patches.push(patch)
    if (scroll > 0) barless.push(patch)
  }

  /**
   * The section as it looks scrolled into view, against the full-page shot. Content whose state follows the scroll
   * position or visibility (reveals that reset, scroll-driven overlays, carousels) shows its "not reached yet" state
   * in a shot taken from the top. If over IN_VIEW_CHANGED of the band differs, the in-view frame is kept as a patch,
   * plus further frames down the section where it is taller than the viewport.
   */
  const collectInView = async (s: Omit<PageSection, "key">, top: number, height: number, k: number, frame: Buffer) => {
    const shot = inView!.shot
    const d = inView!.dpr ?? 1
    const parsedShot = parseImageSize(shot)
    if (!parsedShot.ok) throw new GeometryError(parsedShot.reason, `Invalid shot in collectInView (${parsedShot.reason})`)
    const parsedFrame = parseImageSize(frame)
    if (!parsedFrame.ok) throw new GeometryError(parsedFrame.reason, `Invalid frame in collectInView (${parsedFrame.reason})`)
    const shotH = Math.floor(parsedShot.size.height / d) // in CSS px
    if (s.y + height > shotH) return
    const frameRows = cssBandToPixelRows(top, height, k, parsedFrame.size)
    const shotRows = cssBandToPixelRows(s.y, height, d, parsedShot.size)
    if (!frameRows || !shotRows) throw new GeometryError("out-of-bounds", "collectInView band falls outside frame or shot")
    const out = { width: 360, height: Math.max(1, Math.round((height * 360) / vw)) }
    const seen = await bandPixels(frame, frameRows, out, parsedFrame.size)
    const shown = await bandPixels(shot, shotRows, out, parsedShot.size)
    if (pixelShare(seen, shown) < IN_VIEW_CHANGED) return
    const piece = async (img: Buffer, imgSize: Size, imgK: number, at: number, viewTop: number, h: number) => {
      const box = cssRectToPixelBox({ x: 0, y: viewTop, width: imgSize.width / imgK, height: h }, imgK, imgSize)
      if (!box) throw new GeometryError("out-of-bounds", `collectInView piece crop exceeds ${imgSize.width}x${imgSize.height}`)
      addPatch({ y: at, height: h, image: await sharp(img).extract(box).jpeg({ quality: 90 }).toBuffer() }, at - viewTop)
    }
    await piece(frame, parsedFrame.size, k, s.y, top, height)
    // The rest of a tall section, a viewport at a time, up to the shot's bottom.
    for (let off = height, extra = 0; off < s.height && extra < IN_VIEW_EXTRA; extra++) {
      const at = s.y + off
      const viewTop = await showAt(at)
      const h = Math.min(s.height - off, vh - viewTop, shotH - at)
      if (viewTop < 0 || h < 40) break
      const extraStill = await still()
      await piece(extraStill.buf, extraStill.size, extraStill.size.width / vw, at, viewTop, h)
      off += h
    }
  }
  try {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => {}) // no caret
    if (resizeRepair) await applyContentsSize(vh)
    if (inView) {
      pinned = await bars("all").catch(() => [])
      await bars("none").catch(() => {})
      tick()
    }

    // ---- Which sections move ----
    const probeSpan = obs && obs.viewport === "desktop" ? obs.observer.startSpan({ phase: "desktop_live_probe", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: span!.id }) : undefined
    let probeOutcome: SpanOutcome = "error"
    const moving = cuts.map(() => false)
    try {
    const likely = patchOnly ? await likelyInView(page, cuts) : []
    tick()
    for (const [i, s] of cuts.entries()) {
      if (patchOnly) {
        if (!likely[i]) continue
        try {
          const top = await showAt(s.y)
          const height = Math.min(s.height, vh - top)
          if (top < 0 || height < 40) continue
          const frame = await still()
          tick()
          await collectInView(s, top, height, frame.size.width / vw, frame.buf)
        } catch (e) {
          log(`  in-view check of "${s.label}" skipped:`, (e as Error).message.split("\n")[0])
          if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "probe_skipped", reason: (e as Error).message.split("\n")[0] })
        }
        continue
      }
      if (!recMode) continue
      const sig = liveSignature(s)
      if (sig && recMode.seen.has(sig)) {
        moving[i] = true // recorded on an earlier page
        continue
      }
      try {
        const pos = await showAtPos(s.y)
        const top = pos.top
        const height = Math.min(s.height, vh - top)
        if (top < 0 || height < 40) continue
        const probe = await acquireWindow(LIVE_PROBE_MS, 1, vh, s.y, pos.scrollY, "probe")
        if (!probe.result.ok || !probe.result.frames.length) continue
        const probeFrames = probe.result.frames
        const k = probeFrames[0]!.size.width / vw
        const band = cssBandToPixelRows(probe.top, height, k, probeFrames[0]!.size)
        if (!band) throw new GeometryError("out-of-bounds", "Probe band falls outside frame")
        // A still page sends one frame. Two or more are compared, since a busy machine can slow the screencast to a trickle.
        const changes = async (fs: ValidFrame[]) => {
          return (await changedShare(fs[0]!.buf, fs[fs.length - 1]!.buf, band)) >= LIVE_MIN_CHANGED
            || (fs.length > 2 && (await changedShare(fs[0]!.buf, fs[fs.length >> 1]!.buf, band)) >= LIVE_MIN_CHANGED)
        }
        if (probeFrames.length >= 2) {
          moving[i] = await changes(probeFrames)
          // Frames kept coming (distinct changes in fallback mode) but the section hasn't changed: its motion may hold still
          // or start a beat after it scrolls in. Watch on AT THE SAME OFFSET before scrolling for collectInView extras.
          if (!moving[i] && probe.result.changedCount >= LIVE_BUSY_FRAMES) {
            const recheck = await acquireWindow(LIVE_RECHECK_MS, 1, vh, s.y, probe.scrollY, "recheck")
            if (recheck.result.ok && recheck.result.frames.length) {
              moving[i] = await changes([...probeFrames, ...recheck.result.frames])
            }
          }
        }
        // Defer collectInView until after probe + recheck so extra scrolling never mixes scroll offsets.
        if (inView) await collectInView(s, probe.top, height, k, probeFrames.at(-1)!.buf)
        tick()
      } catch (e) {
        log(`  live probe of "${s.label}" skipped:`, (e as Error).message.split("\n")[0])
        if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "probe_skipped", reason: (e as Error).message.split("\n")[0] })
      }
    }
    probeOutcome = "ok"
    } catch (error) {
      probeOutcome = outcomeOf(error)
      throw error
    } finally {
      if (probeSpan) probeSpan.end(probeOutcome, { sections: cuts.length, patchOnly })
    }

    // ---- Record each run of touching, moving sections that fits in one viewport ----
    const recSpan = obs && live ? obs.observer.startSpan({ phase: "desktop_live_record", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: span!.id }) : undefined
    let recOutcome: SpanOutcome = "error"
    let made = 0
    let pageBytes = 0
    try {
    for (let i = 0; recMode && i < cuts.length && made < MAX_LIVE; i++) {
      if (!moving[i]) continue
      let j = i
      while (j + 1 < cuts.length && moving[j + 1] && cuts[j + 1]!.y === cuts[j]!.y + cuts[j]!.height && cuts[j + 1]!.y + cuts[j + 1]!.height - cuts[i]!.y <= vh) j++
      const y = cuts[i]!.y
      const sig = i === j ? liveSignature(cuts[i]!) : null
      try {
        const reuse = sig ? recMode.seen.get(sig) : undefined
        if (reuse) {
          const height = Math.min(reuse.height, cuts[i]!.height)
          out[i] = { kind: "reused", source: reuse, y, height }
          if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "reused" })
          if (inView && reuse.still) {
            // The viewer shows a reused clip from its top, cut to this section's height: cut the still the same way.
            const parsedReuse = parseImageSize(reuse.still)
            if (!parsedReuse.ok) throw new GeometryError(parsedReuse.reason, `Invalid reused still (${parsedReuse.reason})`)
            const image = height < reuse.height
              ? await sharp(reuse.still).extract({ left: 0, top: 0, width: parsedReuse.size.width, height: Math.max(1, Math.round((parsedReuse.size.height * height) / reuse.height)) }).jpeg({ quality: 90 }).toBuffer()
              : reuse.still
            addPatch({ y, height, image }, y)
          }
          continue
        }
        const band = cuts[j]!.y + cuts[j]!.height - y
        const stop = await withSectionViewport({ y, height: band }, async ({ height: view, baseline, keep }) => {
          const pos = await showAtPos(y)
          const clipHeight0 = liveClipCssHeight(band, view, pos.top)
          if (clipHeight0 === null) {
            if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "dropped_short" })
            return false
          }
          const acquired = await acquireWindow(LIVE_MS, 2, view, y, pos.scrollY, "live", baseline ? { baseline, keep } : undefined)
          if (!acquired.result.ok) {
            if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "dropped_short" })
            return false
          }
          const { frames, to, fallback, lastChangedAt } = acquired.result
          if (frames.length < 2 || to - lastChangedAt > LIVE_QUIET_MS) {
            if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: frames.length < 2 ? "dropped_short" : "dropped_quiet" })
            return false // still, or the motion stopped: it wouldn't loop
          }
          const top = acquired.top
          const initialClipHeight = liveClipCssHeight(band, view, top)
          if (initialClipHeight === null) {
            if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "dropped_short" })
            return false
          }
          const k = frames[0]!.size.width / vw
          const initialCrop = cssRectToPixelBox({ x: 0, y: top, width: vw, height: initialClipHeight }, k, frames[0]!.size)
          if (!initialCrop) {
            diag.invalidFrames++
            recordGeometryEvent(diag, {
              phase: "live-crop",
              expected: `${vw}x${initialClipHeight}`,
              actual: `${frames[0]!.size.width}x${frames[0]!.size.height}`,
              reason: "out-of-bounds",
            })
            return false
          }
          if (fallback) {
            // Fallback polls on a timer: require genuine in-band pixel motion, not just changed bytes elsewhere.
            const bandRows = { top: initialCrop.top, height: initialCrop.height }
            const moved = (await changedShare(frames[0]!.buf, frames.at(-1)!.buf, bandRows)) >= LIVE_MIN_CHANGED
              || (frames.length > 2 && (await changedShare(frames[0]!.buf, frames[frames.length >> 1]!.buf, bandRows)) >= LIVE_MIN_CHANGED)
            if (!moved) {
              if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "dropped_quiet" })
              return false
            }
          }
          let clipHeight = initialClipHeight
          let crop = initialCrop
          const durationMs = Math.round(Math.min(LIVE_MS, frames.at(-1)!.t - frames[0]!.t + LIVE_FRAME_MS))
          // The clip loops, so it can start anywhere: start it on its fullest frame, which becomes the screenshot.
          // A frame's byte size stands for how much is on screen; one the page rested on (no new frame for a while)
          // counts for more than one passed through. Even indexes only, so the half-rate encode keeps it first.
          const score = (n: number) => frames[n]!.buf.length * Math.min(500, Math.max(100, (frames[n + 1]?.t ?? frames[0]!.t + durationMs) - frames[n]!.t))
          let start = 0
          for (let n = 2; n < frames.length; n += 2) if (score(n) > score(start)) start = n
          frames.push(...frames.splice(0, start).map((f) => ({ ...f, t: f.t + durationMs })))
          const encode = async (quantizer: number, step: number, targetCrop: { left: number; top: number; width: number; height: number }) => {
            const writer = await recordingWriter(recMode.renderer, { format: "webm", quantizer })
            if (writer.format !== "webm") {
              await writer.abort()
              return null // no VP9 here: a GIF of a whole section would be far too big
            }
            try {
              const kept = frames.filter((_, n) => n % step === 0)
              const writerCrop = { x: targetCrop.left, y: targetCrop.top, width: targetCrop.width, height: targetCrop.height }
              for (let f = 0; f < kept.length; f++) {
                const next = kept[f + 1]?.t ?? kept[0]!.t + durationMs
                await writer.add(kept[f]!.buf, next - kept[f]!.t, writerCrop)
                tick()
              }
              const clip = await writer.finish()
              tick()
              return clip
            } catch (error) {
              await writer.abort().catch(() => {})
              throw error
            }
          }
          let recording = await encode(LIVE_QUANTIZER, 1, crop)
          if (!recording) {
            if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "no_webm" })
            return true
          }
          if (recording.bytes.length > LIVE_CLIP_BYTES) recording = (await encode(52, 2, crop)) ?? recording // half the frames, coarser
          if (recording.bytes.length > LIVE_CLIP_BYTES && clipHeight > vh) {
            // A whole tall section is over budget: keep its first viewport rather than nothing.
            const retryHeight = liveClipCssHeight(vh, view, top)
            const retryCrop = retryHeight !== null ? cssRectToPixelBox({ x: 0, y: top, width: vw, height: retryHeight }, k, frames[0]!.size) : null
            if (retryHeight !== null && retryCrop) {
              let retried = await encode(LIVE_QUANTIZER, 1, retryCrop)
              if (retried && retried.bytes.length > LIVE_CLIP_BYTES) retried = (await encode(52, 2, retryCrop)) ?? retried
              if (retried && retried.bytes.length <= LIVE_CLIP_BYTES) {
                clipHeight = retryHeight
                crop = retryCrop
                recording = retried
              }
            }
          }
          if (recording.bytes.length > LIVE_CLIP_BYTES || pageBytes + recording.bytes.length > LIVE_PAGE_BYTES) {
            log(`  live clip of "${cuts[i]!.label}" dropped: ${recording.bytes.length} bytes is over budget`)
            if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: recording.bytes.length > LIVE_CLIP_BYTES ? "dropped_clip_budget" : "dropped_page_budget", bytes: recording.bytes.length })
            return false
          }
          // Build and validate the clip's first-frame still BEFORE charging pageBytes or committing metadata.
          const stillBuf = await sharp(frames[0]!.buf).extract(crop).jpeg({ quality: 90 }).toBuffer()
          const stillCheck = validateFrameBuffer(stillBuf, { width: crop.width, height: crop.height })
          if (!stillCheck.ok) throw new GeometryError(stillCheck.reason, `Invalid live clip still (${stillCheck.reason})`)
          pageBytes += recording.bytes.length
          if (inView) addPatch({ y, height: clipHeight, image: stillBuf }, y - top)
          recordGeometryEvent(diag, {
            phase: fallback ? "live-accepted-fallback" : "live-accepted",
            expected: `${vw}x${view}`,
            actual: `${frames[0]!.size.width}x${frames[0]!.size.height}`,
            reason: "ok",
            crop: `${crop.left},${crop.top},${crop.width}x${crop.height}`,
          })
          const clip: LiveClip = { kind: "new", recording, y, height: clipHeight, durationMs, sig, still: stillBuf }
          for (let n = i; n <= j; n++) out[n] = clip
          made++
          if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "recorded", bytes: recording.bytes.length })
          tick()
          return false
        })
        if (stop) break
      } catch (e) {
        if (e instanceof JobGoneError) throw e
        if (e instanceof GeometryError && e.reason === "restore-failed") throw e
        log(`  live clip of "${cuts[i]!.label}" skipped:`, (e as Error).message.split("\n")[0])
        if (obs) obs.observer.onEvent?.({ type: "live_event", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, sectionIndex: i, kind: "clip_skipped", reason: (e as Error).message.split("\n")[0] })
      } finally {
        i = j
      }
    }
    recOutcome = "ok"
    } catch (error) {
      recOutcome = outcomeOf(error)
      throw error
    } finally {
      if (recSpan) recSpan.end(recOutcome, { recorded: made, bytes: pageBytes })
    }
    // A bar shows once, where the full-page shot has it in the first viewport. A frame taken further down has it hidden, so
    // where one was pasted over a bar (a short header section, then a hero that starts below it), the shot's own pixels come back.
    if (inView) {
      const d = inView.dpr ?? 1
      const parsedShot = parseImageSize(inView.shot)
      if (!parsedShot.ok) throw new GeometryError(parsedShot.reason, `Invalid shot for pinned bars (${parsedShot.reason})`)
      const size = parsedShot.size
      for (const bar of pinned) {
        for (const p of barless) {
          const [x0, x1, y0, y1] = [Math.max(0, bar.x), Math.min(vw, bar.x + bar.width), Math.max(bar.y, p.y), Math.min(bar.y + bar.height, p.y + p.height)]
          if (x1 <= x0 || y1 <= y0) continue
          const box = cssRectToPixelBox({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, d, size)
          if (!box) continue
          const barPipe = sharp(inView.shot).extract(box)
          const barPatch = isPngBuffer(inView.shot) ? await barPipe.png({ compressionLevel: 1 }).toBuffer() : await barPipe.jpeg({ quality: 90 }).toBuffer()
          inView.patches.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0, image: barPatch })
        }
      }
    }
    spanOutcome = "ok"
  } catch (error) {
    spanOutcome = outcomeOf(error)
    throw error
  } finally {
    await sizingCdpState.session?.detach().catch(() => {})
    await bars("none").catch(() => {})
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior })).catch(() => {})
    await sleep(300)
    if (span) span.end(spanOutcome, { sections: cuts.length, patches: inView?.patches.length ?? 0 })
  }
  return out
}

/**
 * Whether the page has a theme for the other color scheme, found by flipping prefers-color-scheme on the loaded
 * page (no reload) and comparing the viewport. Sites that follow the system theme repaint at once; others barely
 * change (their own motion only). If it does, returns that scheme's full-page shot and thumbnail. Always leaves
 * the page back in its own scheme, scrolled where it was (the top).
 */
export async function captureOtherScheme(page: PwPage, base: "light" | "dark", tick: Tick = noTick, webp = false) {
  const scheme = base === "dark" ? ("light" as const) : ("dark" as const)
  let mutated = false
  let result: { scheme: "light" | "dark"; shot: Awaited<ReturnType<typeof fullPageShot>>; thumb: EncodedTerminalImage } | null = null
  try {
    const before = await screenshot(page, { type: "jpeg", quality: 70 })
    tick()
    await page.emulateMedia({ colorScheme: scheme })
    mutated = true
    tick()
    await sleep(400)
    const after = await screenshot(page, { type: "jpeg", quality: 70 })
    tick()
    if ((await changedShare(before, after, { top: 0, height: imageSize(before).height })) >= OTHER_SCHEME_CHANGED) {
      const shot = await fullPageShot(page, 1, tick, webp)
      const thumb = await viewportThumb(page, THUMB.desktop, webp)
      tick()
      result = { scheme, shot, thumb }
    }
  } catch (e) {
    log(`  ${scheme} scheme skipped:`, (e as Error).message.split("\n")[0])
    result = null
  } finally {
    if (mutated) {
      await page.emulateMedia({ colorScheme: base })
      tick()
      await sleep(300)
    }
  }
  return result
}

/**
 * Installed in every capture page before its own scripts: remembers the elements IntersectionObservers watch, which
 * likelyInView reads. The Set is never exposed as an enumerable global the page could trip over.
 */
const OBSERVED_JS = `(() => {
  const IO = window.IntersectionObserver
  if (!IO) return
  const seen = new Set()
  Object.defineProperty(window, "__snipObserved", { value: seen })
  const observe = IO.prototype.observe
  IO.prototype.observe = function (el) { if (el instanceof Element) seen.add(el); return observe.call(this, el) }
})()`

/**
 * Installed in every capture page before its own scripts. A full-page screenshot fires a resize event on window
 * and visualViewport although the viewport doesn't change; sites that rebuild on resize (mistral.ai's physics
 * section re-creates its chips hidden) then lose content for the rest of the capture. fullPageShot sets the flag
 * so the page never sees that event.
 */
const HOLD_RESIZE_JS = `(() => {
  const hold = (e) => { if (window.__snipHoldResize) e.stopImmediatePropagation() }
  window.addEventListener("resize", hold, true)
  window.visualViewport?.addEventListener("resize", hold, true)
})()`

/** Whether a screenshot is flat: one color, give or take noise. See FLAT_RANGE. */
export async function isFlat(shot: Buffer) {
  return (await sharp(shot).stats()).channels.every((c) => c.max - c.min <= FLAT_RANGE)
}

function heroRegion(page: PwPage) {
  return page.evaluate(() => {
    if (scrollY !== 0) return
    for (const y of [0.3, 0.5, 0.7]) {
      for (const el of document.elementsFromPoint(innerWidth / 2, innerHeight * y)) {
        if (el === document.body || el === document.documentElement) continue
        const r = el.getBoundingClientRect()
        if (r.width < innerWidth * 0.6 || r.height < innerHeight * 0.25 || r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) continue
        const slides = '[data-autoplay], [aria-roledescription="carousel"], [class*="carousel" i], [class*="slider" i]'
        const carousel = el.children.length > 1 && (el.matches(slides) || el.parentElement?.matches(slides))
        if (!carousel && !el.matches("img[src], img[srcset]") && !getComputedStyle(el).backgroundImage.includes("url(")) continue
        return { x: r.left, y: r.top, width: r.width, height: r.height }
      }
    }
  })
}

/** `region` (CSS px) in an image at `dpr` image px per CSS px, both edges rounded and clamped to the image (see bandRows). */
const pixelBox = (region: { x: number; y: number; width: number; height: number }, dpr: number, image: { width: number; height: number }) => {
  const left = Math.min(image.width - 1, Math.max(0, Math.round(region.x * dpr)))
  const top = Math.min(image.height - 1, Math.max(0, Math.round(region.y * dpr)))
  return {
    left,
    top,
    width: Math.max(1, Math.min(image.width, Math.round((region.x + region.width) * dpr)) - left),
    height: Math.max(1, Math.min(image.height, Math.round((region.y + region.height) * dpr)) - top),
  }
}

/**
 * Whether the large image or carousel in the first viewport stayed blank. The final shot can catch it before it paints:
 * the viewport is shot again twice, and the first one with the region painted is pasted over the shot's. A page whose
 * own script never fills it (Nintendo's carousel, now and then) stays blank, and is flagged "incomplete".
 */
/**
 * Whether the page keeps its content in a panel that scrolls instead of in the document: the document is no taller than the
 * window, and a pane covering most of it holds at least half its height again below what shows. The full-page shot of such
 * a page is its first screen. A code block, carousel or sidebar that scrolls on a page that scrolls itself doesn't count.
 */
async function scrollsInPanel(page: PwPage) {
  return page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement
    if (doc.scrollHeight > innerHeight + 2) return false
    for (const el of document.querySelectorAll("body, body *")) {
      if (el.scrollHeight < el.clientHeight * 1.5) continue
      const r = el.getBoundingClientRect()
      if (r.width < innerWidth * 0.5 || r.height < innerHeight * 0.5 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue
      if (!/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY) || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      // A dialog left open over the page scrolls on its own; it isn't where the page keeps its content.
      if (el.closest("dialog, [role=dialog], [aria-modal=true]")) continue
      return true
    }
    return false
  })
}

export async function checkHero(page: PwPage, shot: { buf: Buffer }, dpr: number) {
  const region = await heroRegion(page)
  if (!region) return false
  const box = pixelBox(region, dpr, imageSize(shot.buf))
  const interior = { left: box.left + Math.round(box.width * 0.1), top: box.top + Math.round(box.height * 0.1), width: Math.max(1, Math.floor(box.width * 0.8)), height: Math.max(1, Math.floor(box.height * 0.8)) }
  const flat = async (buf: Buffer) => isFlat(await sharp(buf).extract(interior).png().toBuffer())
  if (!(await flat(shot.buf))) return false
  const lossless = isPngBuffer(shot.buf)
  for (const delay of [350, 900]) {
    await page.waitForTimeout(delay)
    const frame = await screenshot(page, lossless ? { type: "png" } : { type: "jpeg", quality: 90 })
    if (await flat(frame)) continue
    const next = await heroRegion(page)
    if (!next || next.x !== region.x || next.y !== region.y || next.width !== region.width || next.height !== region.height) continue
    const input = await sharp(frame).extract(pixelBox(region, dpr, imageSize(frame))).resize({ width: box.width, height: box.height, fit: "fill" }).toBuffer()
    const composited = sharp(shot.buf).composite([{ input, left: box.left, top: box.top }])
    shot.buf = lossless ? await composited.png({ compressionLevel: 1 }).toBuffer() : await composited.jpeg({ quality: 80 }).toBuffer()
    return false
  }
  return true
}

/**
 * The top `height` CSS px of a page taller than the shot keeps, asked of Chromium on a CDP session of its own. Playwright's full-page
 * screenshot sends the same Page.captureScreenshot on its own session, but on a page of very long text (a 160,000 px RFC as
 * text/plain) Chromium never answers it there, while a fresh session gets the shot in seconds; why is not known (Playwright's
 * emulation state on its session is the likely difference). tall-text.browser.test.ts fails if an update changes that. At DPR 1
 * only: mobile shots keep Playwright's path, which scales to the page's DPR. Gives up like Playwright's screenshot does, after 30 s.
 */
async function shotPastCap(page: PwPage, width: number, height: number, lossless = false) {
  await fontsReady(page)
  const cdp = await page.context().newCDPSession(page)
  try {
    let timer: ReturnType<typeof setTimeout> | undefined
    const clip = { x: 0, y: 0, width, height, scale: 1 }
    const params = lossless
      ? { format: "png" as const, captureBeyondViewport: true, clip }
      : { format: "jpeg" as const, quality: 80, captureBeyondViewport: true, clip }
    const { data } = await Promise.race([
      cdp.send("Page.captureScreenshot", params),
      new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error("page.screenshot: Timeout 30000ms exceeded.")), 30_000) }),
    ]).finally(() => clearTimeout(timer))
    return Buffer.from(data, "base64")
  } finally {
    await cdp.detach().catch(() => {})
  }
}

async function withContentVisibilityVisible<T>(page: PwPage, fn: () => Promise<T>): Promise<T> {
  const saved = await page.evaluateHandle(() => {
    const win = window as unknown as { __snipHoldResize: boolean }
    const changed: { el: HTMLElement; value: string; priority: string }[] = []
    win.__snipHoldResize = true
    try {
      for (const el of document.querySelectorAll<HTMLElement>("body *")) {
        if (getComputedStyle(el).getPropertyValue("content-visibility") !== "auto") continue
        changed.push({
          el,
          value: el.style.getPropertyValue("content-visibility"),
          priority: el.style.getPropertyPriority("content-visibility"),
        })
        el.style.setProperty("content-visibility", "visible", "important")
      }
      return changed
    } catch (error) {
      for (const { el, value, priority } of changed) {
        el.style.removeProperty("content-visibility")
        if (value) el.style.setProperty("content-visibility", value, priority)
      }
      win.__snipHoldResize = false
      throw error
    }
  }).catch(() => null)
  try {
    return await fn()
  } finally {
    if (saved) {
      try {
        // Late resize events from restoring the viewport are held too: wait two frames before letting them through.
        await page.evaluate(
          (changed) => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
            ;(window as unknown as { __snipHoldResize: boolean }).__snipHoldResize = false
            for (const { el, value, priority } of changed) {
              el.style.removeProperty("content-visibility")
              if (value) el.style.setProperty("content-visibility", value, priority)
            }
            done()
          }))),
          saved,
        ).catch(() => {})
      } finally {
        await saved.dispose().catch(() => {})
      }
    }
  }
}

async function fullPageShot(page: PwPage, dpr: number, tick: Tick = noTick, lossless = false) {
  const height = await docHeight(page)
  tick()
  const width = page.viewportSize()!.width
  const clipH = Math.min(height, Math.floor(MAX_SHOT_PX / dpr))
  // content-visibility: auto parts of the page outside the viewport aren't painted in a full-page capture (blank
  // sections on vercel.com); show them for the shot. Only `auto`: `hidden` is content the site keeps unpainted on
  // purpose (inactive panels). contain-intrinsic-size keeps their measured size, so the layout doesn't move. The
  // flag and inline styles are undone afterwards, so the HTML snapshot never sees them.
  return withContentVisibilityVisible(page, async () => {
    const buf = height > clipH && dpr === 1
      ? await shotPastCap(page, width, clipH, lossless)
      : await screenshot(page, lossless
          ? { type: "png", fullPage: true, clip: { x: 0, y: 0, width, height: clipH } }
          : { type: "jpeg", quality: 80, fullPage: true, clip: { x: 0, y: 0, width, height: clipH } })
    tick()
    return { buf, width: Math.round(width * dpr), height: Math.round(clipH * dpr), truncated: height > clipH }
  })
}

type HoverSample = { png: Buffer; at: number; phase: TimedFrame["phase"] }

/**
 * Convert phase-grouped hover samples into playback frames, finalizing delays once at phase boundaries so the
 * first changed leave frame cannot overwrite the 700 ms hold at the end of enter/hold.
 */
export function finalizeHoverFrames(
  preLeave: HoverSample[],
  leave: HoverSample[],
  t0: number,
  enterHoldMs = 700,
  endHoldMs = 900,
): ImageFrame[] {
  const out: ImageFrame[] = []
  const pushPhase = (samples: HoverSample[], tailDelay: number) => {
    for (let i = 0; i < samples.length; i++) {
      const cur = samples[i]!
      const next = samples[i + 1]
      out.push({ image: cur.png, delay: next ? next.at - cur.at : tailDelay, offsetMs: cur.at - t0, phase: cur.phase })
    }
  }
  pushPhase(preLeave, enterHoldMs)
  pushPhase(leave, endHoldMs)
  if (out.length) out[out.length - 1]!.delay = endHoldMs
  return out
}

async function recordHovers(page: PwPage, renderer: SheetRenderer, seen: Set<string>, recordingFormat: Recording["ext"], tick: Tick = noTick) {
  const found = await run<{ i: number; label: string; selector: string }[]>(page, HOVER_JS, { max: MAX_HOVERS * 2 })
  tick()
  // Shared chrome (nav links, footer buttons) repeats on every page: record each effect once per site.
  const targets = found.filter((t) => !seen.has(`${t.selector}|${t.label}`)).slice(0, MAX_HOVERS)
  const out: { recording: Recording; label: string; selector: string; frames: ImageFrame[]; observedStyles: Record<string, string> | null; motion: MotionEntry[] }[] = []
  if (!targets.length) return out
  const cdp = await page.context().newCDPSession(page)
  try {
  for (const t of targets) {
    try {
      const el = page.locator(`[data-rs-hover="${t.i}"]`).first()
      await el.scrollIntoViewIfNeeded({ timeout: 2000 })
      tick()
      await page.mouse.move(2, 2)
      tick()
      await sleep(HOVER_SETTLE_MS)
      const box = await el.boundingBox()
      if (!box) continue
      const vp = page.viewportSize()!
      const pad = 24
      const clip = {
        x: Math.max(0, box.x - pad),
        y: Math.max(0, box.y - pad),
        width: Math.min(vp.width, box.width + pad * 2),
        height: Math.min(vp.height, box.height + pad * 2),
      }
      clip.width = Math.min(clip.width, vp.width - clip.x)
      clip.height = Math.min(clip.height, vp.height - clip.y)
      if (clip.width < 20 || clip.height < 20) continue

      // Resting computed styles of the target: observed values only, not the site's source CSS or its :hover rule.
      const observedStyles = await el
        .evaluate((node) => {
          const cs = getComputedStyle(node)
          const props = ["transition", "transition-property", "transition-duration", "transition-timing-function", "transition-delay",
            "animation", "transform", "opacity", "color", "background-color", "border-color", "box-shadow", "filter"]
          const o: Record<string, string> = {}
          for (const p of props) {
            const v = cs.getPropertyValue(p)
            if (v && v !== "none" && v !== "all 0s ease 0s" && v !== "0s") o[p] = v
          }
          return o
        })
        .catch(() => null)
      // Leaving runs the resting state's transitions; entering runs the :hover state's, read once hovered.
      const cssTiming = () => run<number>(page, TRANSITION_JS, `[data-rs-hover="${t.i}"]`)
      const restMs = await cssTiming().catch(() => HOVER_LEAVE.max)

      // Raw CDP skips page.screenshot's per-shot work in every frame (caret hiding, font wait). It takes the
      // clip in document coordinates; whole-pixel sizes match what page.screenshot produced.
      const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))
      const shotClip = { x: clip.x + scroll.x, y: clip.y + scroll.y, width: Math.floor(clip.width + 1e-3), height: Math.floor(clip.height + 1e-3), scale: 1 }
      const preLeave: HoverSample[] = []
      const leaveFrames: HoverSample[] = []
      let lastPng: Buffer | null = null
      const t0 = Date.now()
      let last = t0
      let started = 0
      const grab = async (target: HoverSample[], phase: TimedFrame["phase"]) => {
        // Hold the ~30 fps page.screenshot managed: faster shots would only add frames and CPU.
        const wait = started + HOVER_FRAME_MS - Date.now()
        if (wait > 0) await sleep(wait)
        started = Date.now()
        const { data } = await cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true, clip: shotClip } as { format: "png" })
        tick()
        const png = Buffer.from(data, "base64")
        const now = Date.now()
        // An unchanged shot just keeps the previous frame on screen longer, so the recording and stills skip repeats.
        if (lastPng?.equals(png)) return
        target.push({ png, at: now, phase })
        lastPng = png
        last = now
      }
      /** Record one phase: at least the CSS duration, then until frames stop changing, never past the cap. */
      // The timing can arrive while recording: until it does, the phase runs to its cap.
      const recordPhase = async (
        target: HoverSample[],
        { min, max }: { min: number; max: number },
        timing: Promise<number>,
        phaseFor: (elapsed: number, least: number) => TimedFrame["phase"],
      ) => {
        const from = Date.now()
        let least = max
        // No timing at all means the effect is instant or driven by script (which may start late): keep the full window.
        void timing.then((ms) => { least = ms > 0 ? Math.min(max, Math.max(min, ms + HOVER_CSS_PAD_MS)) : max }, () => {})
        let phase = phaseFor(0, least)
        for (let elapsed = 0; elapsed < max; elapsed = Date.now() - from) {
          if (elapsed >= least && Date.now() - Math.max(last, from) >= HOVER_QUIET_MS) break
          await grab(target, phase)
          phase = phaseFor(Date.now() - from, least)
        }
      }
      await grab(preLeave, "rest")
      await takeMotion(page) // the resting state's; the clock restarts as the pointer arrives
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
      tick()
      const hoverMs = cssTiming()
      await recordPhase(preLeave, HOVER_ENTER, hoverMs, (elapsed, least) => (elapsed > least / 2 ? "hold" : "enter"))
      await page.mouse.move(2, 2, { steps: 4 })
      tick()
      await recordPhase(leaveFrames, HOVER_LEAVE, Promise.resolve(restMs), () => "leave")
      const frames = finalizeHoverFrames(preLeave, leaveFrames, t0)
      const motion = await takeMotion(page)

      // Skip effects that changed nothing visible (repeats were merged, so that leaves one frame).
      if (frames.length < 2) continue
      const scale = clip.width > 700 ? 2 : 1
      const recording = await encodeRecording(renderer, frames, { scale, format: recordingFormat })
      tick()
      seen.add(`${t.selector}|${t.label}`)
      out.push({ recording, label: t.label, selector: t.selector, frames, observedStyles, motion })
    } catch (e) {
      if (e instanceof JobGoneError) throw e
      log("  hover capture skipped:", (e as Error).message.split("\n")[0])
    }
  }
  } finally {
    await cdp.detach().catch(() => {})
  }
  return out
}

/** Fetch linked CSS, absolutize url()s and inline small web fonts. */
async function buildSnapshot(page: PwPage, context: BrowserContext, sidecar: BrowserContext, tick: Tick = noTick, obs?: ObsScope, stats?: SnapshotStats) {
  const snapSpan = obs ? obs.observer.startSpan({ phase: "desktop_snapshot", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: obs.parentId ?? null }) : undefined
  let snapOutcome: SpanOutcome = "error"
  try {
    const serSpan = obs ? obs.observer.startSpan({ phase: "desktop_snapshot_serialize", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: snapSpan!.id }) : undefined
    let serOutcome: SpanOutcome = "error"
    let snap: { html: string; sheets: { href: string; inline: string | null }[]; token: string }
    try {
      snap = await run<{ html: string; sheets: { href: string; inline: string | null }[]; token: string }>(page, SNAPSHOT_JS)
      serOutcome = "ok"
    } finally {
      if (serSpan) serSpan.end(serOutcome)
    }
    tick()
    let fontBytes = 0
    const fontCache = new Map<string, string>()

    const absolutize = (css: string, base: string) =>
      css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u: string) => {
        if (/^(data:|#|about:)/i.test(u.trim())) return m
        try {
          return `url("${new URL(u.trim(), base).href}")`
        } catch {
          return m
        }
      })

    const inlineFonts = async (css: string) => {
      const blocks = css.match(/@font-face\s*{[^}]*}/g) ?? []
      for (const block of blocks) {
        if (page.isClosed()) throw new Error("Snapshot page closed")
        let next = block
        const hasWoff2 = /format\(\s*['"]?woff2/.test(block) || /\.woff2/.test(block)
        const urls = [...block.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!)
        for (const u of urls) {
          if (page.isClosed()) throw new Error("Snapshot page closed")
          if (u.startsWith("data:")) continue
          if (hasWoff2 && !/woff2/i.test(u)) continue
          let data = fontCache.get(u)
          if (!data) {
            const remaining = FONT_BUDGET - fontBytes
            if (remaining <= 0) {
              if (stats) stats.fontBudgetSkipped++
              continue
            }
            const fontSpan = obs ? obs.observer.startSpan({ phase: "desktop_snapshot_fonts", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: snapSpan!.id }) : undefined
            let fontOutcome: SpanOutcome = "error"
            if (stats) stats.fontRequests++
            try {
              const res = await sidecar.request.get(u, { timeout: 10_000 })
              try {
                tick() // answered; a request that times out is not progress, or a page of slow-dying requests would never run out
                if (res.ok()) {
                  const declared = Number(res.headers()["content-length"])
                  if (Number.isFinite(declared) && declared > remaining) {
                    if (stats) stats.fontBudgetSkipped++
                    fontOutcome = "skipped"
                  } else {
                    const body = await res.body()
                    if (body.length > remaining) {
                      if (stats) stats.fontBudgetSkipped++
                      fontOutcome = "skipped"
                    } else {
                      fontBytes += body.length
                      if (stats) {
                        stats.fontInlined++
                        stats.fontBytes += body.length
                      }
                      const mime = /woff2/i.test(u) ? "font/woff2" : /woff/i.test(u) ? "font/woff" : /otf/i.test(u) ? "font/otf" : "font/ttf"
                      data = `data:${mime};base64,${body.toString("base64")}`
                      fontCache.set(u, data)
                      fontOutcome = "ok"
                    }
                  }
                } else {
                  if (stats) stats.fontFailed++
                  fontOutcome = "error"
                }
              } finally {
                await disposeResponse(res)
              }
            } catch {
              if (stats) stats.fontFailed++
              fontOutcome = "error"
              /* leave remote */
            } finally {
              if (fontSpan) fontSpan.end(fontOutcome)
            }
          }
          if (data) next = next.split(`url("${u}")`).join(`url("${data}")`)
        }
        css = css.replace(block, next)
      }
      return css
    }

    let html = snap.html
    for (let i = 0; i < snap.sheets.length; i++) {
      if (page.isClosed()) throw new Error("Snapshot page closed")
      const s = snap.sheets[i]!
      let css = s.inline
      if (css == null) {
        const cssSpan = obs ? obs.observer.startSpan({ phase: "desktop_snapshot_css", dispatchId: obs.dispatchId, ord: obs.ord, viewport: obs.viewport, parentId: snapSpan!.id }) : undefined
        let cssOutcome: SpanOutcome = "error"
        if (stats) stats.cssRequests++
        try {
          const res = await context.request.get(s.href, { timeout: 15_000 })
          try {
            tick()
            if (res.ok()) {
              css = await res.text()
              cssOutcome = "ok"
            } else {
              if (stats) stats.cssFailed++
              css = `/* failed to fetch ${s.href} */`
            }
          } finally {
            await disposeResponse(res)
          }
        } catch {
          if (stats) stats.cssFailed++
          css = `/* failed to fetch ${s.href} */`
        } finally {
          if (cssSpan) cssSpan.end(cssOutcome)
        }
      }
      css = await inlineFonts(absolutize(css, s.href))
      html = html.replace(`${snap.token}${i}__`, () => css!.replace(/<\/style/gi, "<\\/style"))
    }
    // Inline <style> blocks resolve against <base href>, but fonts still need inlining for CORS.
    // Process sequentially in document order so font caching and budget admission stay atomic.
    const styleRe = /<style([^>]*)>([\s\S]*?)<\/style>/g
    let out = ""
    let cursor = 0
    for (const match of html.matchAll(styleRe)) {
      const index = match.index!
      const [full, attrs = "", body = ""] = match
      out += html.slice(cursor, index)
      out += /@font-face/.test(body) && !/data-rs-href/.test(attrs)
        ? `<style${attrs}>${await inlineFonts(absolutize(body, page.url()))}</style>`
        : full
      cursor = index + full.length
    }
    html = out + html.slice(cursor)
    snapOutcome = "ok"
    return html
  } catch (error) {
    snapOutcome = outcomeOf(error)
    throw error
  } finally {
    if (snapSpan) snapSpan.end(snapOutcome, stats ? { ...stats } : undefined)
  }
}

function mergeTokens(list: DesignTokens[]): DesignTokens | null {
  if (!list.length) return null
  const merge = (pick: (t: DesignTokens) => { value: string; count: number }[], n: number) => {
    const m = new Map<string, number>()
    for (const t of list) for (const v of pick(t)) m.set(v.value, (m.get(v.value) ?? 0) + v.count)
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([value, count]) => ({ value, count }))
  }
  const byNum = (a: { value: string }, b: { value: string }) => parseFloat(a.value) - parseFloat(b.value)
  const fonts = merge((t) => t.fonts.map((f) => ({ value: f.family, count: f.count })), 10).map((f) => ({ family: f.value, count: f.count }))
  return {
    colors: merge((t) => t.colors, 48),
    fonts,
    fontSizes: merge((t) => t.fontSizes, 24).sort(byNum),
    spacing: merge((t) => t.spacing, 24).sort(byNum),
    radii: merge((t) => t.radii, 16),
    shadows: merge((t) => t.shadows, 12),
    transitions: merge((t) => t.transitions, 24),
    keyframes: [...new Set(list.flatMap((t) => t.keyframes))],
    cssVariables: Object.assign({}, ...list.map((t) => t.cssVariables)),
    motion: mergeMotionProfiles(list.flatMap((t) => (t.motion ? [t.motion] : []))),
  }
}

/** A capture made with the saved sign-in found it expired or rejected: it stops rather than save the sign-in page. */
export class SignInAgainError extends Error {
  constructor() {
    super(SIGN_IN_AGAIN)
  }
}

/**
 * The saved sign-in a capture asked for ("Use my Google account"): the provider that covers the page and its saved cookies
 * and localStorage, read from the accounts folder Snip.app gives the agent (SNIP_ACCOUNTS_DIR). Nothing else loads it.
 */
export function savedSignIn(url: string, dir = process.env.SNIP_ACCOUNTS_DIR, now = Date.now()): { provider: Provider; state: StorageState } {
  const provider = providerFor(url)
  if (!provider) throw new Error(NOT_A_GOOGLE_PAGE)
  const saved = readAccount(dir, provider)
  if (!saved) throw new Error(NO_GOOGLE_ACCOUNT)
  if (!signedIn(saved.state.cookies, provider, now)) throw new SignInAgainError()
  return { provider, state: saved.state }
}

/**
 * How often a running capture asks whether it was cancelled (one Worker request and D1 read each). The user sees a Cancel at
 * once either way; this is how soon the agent lets go of the browser for the next capture.
 */
export const LEASE_CHECK_MS = 2000

export type CaptureJobOptions = {
  pageStallMs?: number
  leaseCheckMs?: number
  liveCrawlPages?: number
  loadMs?: number
  observer?: CaptureObserver
  browserPolicy?: CaptureBrowserPolicy
  /** Override whether site contexts enforce the CDP popup sandbox guard (defaults to browserPolicy.guardRequired). */
  popupGuard?: boolean
  geometryDiagnostics?: FrameGeometryDiagnostics
  decodeDiagnostics?: ShotDecodeDiagnostics
  popupGuardHooks?: PopupGuardHooks
}

/**
 * `signal` asks the crawl to wind down at its next page boundary; `progress` tells the runtime the capture is still moving.
 * A page that finishes no step for `pageStallMs` (see PAGE_STALL_MS) is given up on like any page that fails.
 */
export async function captureJob(browser: Browser, api: SnipApi, job: Job, signal = new AbortController().signal, progress = () => {}, { pageStallMs = PAGE_STALL_MS, leaseCheckMs = LEASE_CHECK_MS, liveCrawlPages = LIVE_CRAWL_PAGES, loadMs = LOAD_MS, observer, browserPolicy, popupGuard, geometryDiagnostics, decodeDiagnostics, popupGuardHooks }: CaptureJobOptions = {}) {
  await assertPublicUrl(job.url)
  const options = job.options ?? {}
  const colorScheme = options.colorScheme === "dark" ? "dark" : "light"
  const account = options.signedIn ? savedSignIn(job.url) : null
  const storageState = account?.state
  const network = allowPrivateUrls() ? null : await createCaptureNetwork()
  const guardEnabled = popupGuard ?? browserPolicy?.guardRequired ?? false
  const resizeRepair = browserPolicy?.guardRequired ?? false
  const contexts: BrowserContext[] = []
  const siteContexts: BrowserContext[] = []
  let desktopGuard: ContextPopupGuard | null = null
  let mobileGuard: ContextPopupGuard | null = null
  let firstGuardError: PopupGuardError | null = null
  let sidecarNetwork: CaptureNetwork = null
  const cancelled = new AbortController()
  const guardAbort = new AbortController()
  const polling = new AbortController()
  let checking = false
  let closing: Promise<unknown> | undefined
  const renderers = new Set<SheetRenderer>()
  const createOwner = () => {
    const owner = createSheetRenderer(browser, { signal: cancelled.signal, teardownMs: TEARDOWN_MS })
    renderers.add(owner)
    return owner
  }
  const disposeOwner = async (owner: SheetRenderer | null | undefined) => {
    if (!owner) return
    renderers.delete(owner)
    await owner.dispose()
  }
  const disposeAllRenderers = () => {
    const active = [...renderers]
    renderers.clear()
    return Promise.allSettled(active.map((owner) => owner.dispose()))
  }
  const onGuardFatal = (error: PopupGuardError) => {
    if (!firstGuardError) firstGuardError = error
    if (!guardAbort.signal.aborted) guardAbort.abort(error)
    popupGuardHooks?.onFatal?.(error)
    closing = Promise.allSettled([closing, ...siteContexts.map((context) => context.close().catch(() => {}))])
  }
  const assertGuardHealthy = () => {
    if (firstGuardError) throw firstGuardError
  }
  const uploadCtx = observer ? new AsyncLocalStorage<{ dispatchId: number | null; ord: number | null; parentId: number | null }>() : null
  const keyAttempts = observer ? new Map<string, number>() : null
  // A hung navigation cannot reach a page boundary. Check the lease independently
  // without renewing it or counting a control response as capture progress.
  const timer = setInterval(async () => {
    if (checking) return
    checking = true
    try {
      await api.control(job.id, AbortSignal.any([polling.signal, AbortSignal.timeout(5000)]))
    } catch (error) {
      if (error instanceof JobGoneError && !polling.signal.aborted) {
        cancelled.abort(error)
        clearInterval(timer)
        // Each renderer owner is separate from the site's contexts and can itself be stuck
        // opening or encoding. Disposing all owners ends their pending calls and fences future opens.
        closing = Promise.allSettled([disposeAllRenderers(), ...contexts.map((context) => context.close())])
        await closing
      }
      // A transient control outage is not cancellation. Retry on the next tick.
    } finally { checking = false }
  }, leaseCheckMs)
  const newContext = async (options: BrowserContextOptions) => {
    cancelled.signal.throwIfAborted()
    const context = await browser.newContext(options)
    contexts.push(context)
    cancelled.signal.throwIfAborted()
    return context
  }
  try {
    const setupSpan = observer ? observer.startSpan({ phase: "setup", dispatchId: null, ord: null, viewport: "job", parentId: null }) : undefined
    let setupOutcome: SpanOutcome = "error"
    let desktop: BrowserContext
    let mobile: BrowserContext
    let sidecar: BrowserContext
    try {
      const common: BrowserContextOptions = { colorScheme, storageState, locale: "en-US", proxy: network?.proxy, serviceWorkers: "block" as const }
      desktop = await newContext({ ...common, viewport: { ...DESKTOP, width: options.desktopWidth ?? DESKTOP.width }, deviceScaleFactor: 1 })
      mobile = await newContext({ ...common, viewport: MOBILE, deviceScaleFactor: MOBILE_DPR, isMobile: true, hasTouch: true, userAgent: MOBILE_UA })
      siteContexts.push(desktop, mobile)
      await Promise.all(siteContexts.flatMap((context) => [context.addInitScript(HOLD_RESIZE_JS), context.addInitScript(OBSERVED_JS)]))
      // Motion is logged on desktop only, from before the page's scripts run, so entrance animations are seen.
      await desktop.addInitScript(`(${MOTION_JS})({ "op": "install" })`)
      if (guardEnabled) {
        const bodyBudget = popupGuardHooks?.bodyBudget ?? createDocumentBodyBudget()
        // Exclude the outer graceful-stop signal so an in-flight page can finish loading before crawl hand-back.
        const guardSignal = popupGuardHooks?.signal
          ? AbortSignal.any([cancelled.signal, guardAbort.signal, popupGuardHooks.signal])
          : AbortSignal.any([cancelled.signal, guardAbort.signal])
        const hooks: PopupGuardHooks = { ...popupGuardHooks, bodyBudget, signal: guardSignal, onFatal: onGuardFatal }
        desktopGuard = createPopupGuard(desktop, hooks)
        mobileGuard = createPopupGuard(mobile, hooks)
      }
      // The sitemap, icon and fonts are fetched through a proxy of their own: a private address there loses that file.
      // On the pages' proxy only a page itself at a private address fails the job; a script or image there is left out.
      sidecar = desktop
      if (network) {
        sidecarNetwork = await createCaptureNetwork()
        sidecar = await newContext({ ...common, proxy: sidecarNetwork.proxy })
      }
      setupOutcome = "ok"
    } catch (error) {
      setupOutcome = outcomeOf(error)
      throw error
    } finally {
      if (setupSpan) setupSpan.end(setupOutcome)
    }
    const apiSignal = AbortSignal.any([cancelled.signal, guardAbort.signal])
    const jobSignal = AbortSignal.any([signal, cancelled.signal, guardAbort.signal])
    // Every upload and page save counts as progress, at its start and again when it ends, so a slow connection is not taken for a hung step.
    const reporting: SnipApi = Object.create(api, {
      upload: {
        value: observer
          ? async (key: string, body: Buffer | string, type: string) => {
              cancelled.signal.throwIfAborted()
              assertGuardHealthy()
              const family = classifyUploadKey(key)
              const ctx = family === "icon" ? undefined : uploadCtx!.getStore()
              const dispatchId = ctx?.dispatchId ?? null
              const ord = ctx?.ord ?? null
              const parentId = ctx?.parentId ?? null
              const attemptedBytes = Buffer.byteLength(body)
              const attempt = (keyAttempts!.get(key) ?? 0) + 1
              keyAttempts!.set(key, attempt)
              const phase: CapturePhase = family === "other" ? "upload" : `upload_${family}`
              const span = observer.startSpan({ phase, dispatchId, ord, viewport: viewportForUploadFamily(family), parentId })
              let status: "ok" | "error" | "gone" = "error"
              let returnedKey: string | null = null
              let errText: string | undefined
              progress()
              try {
                returnedKey = await api.upload(key, body, type, apiSignal)
                status = "ok"
                return returnedKey
              } catch (error) {
                status = error instanceof JobGoneError ? "gone" : "error"
                errText = (error as Error)?.message?.split("\n")[0] ?? String(error)
                throw error
              } finally {
                progress()
                observer.onEvent?.({
                  type: "upload_attempt",
                  dispatchId,
                  ord,
                  family: returnedKey ? classifyUploadKey(returnedKey) : family,
                  requestedKey: key,
                  returnedKey,
                  attemptedBytes,
                  status,
                  attempt,
                  ...(errText ? { error: errText } : {}),
                })
                span.end(status === "ok" ? "ok" : status === "gone" ? "cancelled" : "error", { attemptedBytes, attempt })
              }
            }
          : (key: string, body: Buffer | string, type: string) => {
              cancelled.signal.throwIfAborted()
              assertGuardHealthy()
              progress()
              return api.upload(key, body, type, apiSignal).finally(progress)
            },
      },
      addPage: {
        value: observer
          ? async (id: string, page: PageUpload) => {
              cancelled.signal.throwIfAborted()
              assertGuardHealthy()
              const ctx = uploadCtx!.getStore()
              const span = observer.startSpan({ phase: "add_page", dispatchId: ctx?.dispatchId ?? null, ord: page.ord, viewport: "desktop", parentId: ctx?.parentId ?? null })
              let outcome: SpanOutcome = "error"
              progress()
              try {
                const res = await api.addPage(id, page, apiSignal)
                outcome = res?.kept ? "partial" : "ok"
                return res
              } catch (error) {
                outcome = outcomeOf(error)
                throw error
              } finally {
                progress()
                span.end(outcome)
              }
            }
          : (id: string, page: PageUpload) => {
              cancelled.signal.throwIfAborted()
              assertGuardHealthy()
              progress()
              return api.addPage(id, page, apiSignal).finally(progress)
            },
      },
      progress: { value: (id: string, message: string) => api.progress(id, message, apiSignal) },
      control: { value: (id: string) => api.control(id, apiSignal) },
      pause: { value: (id: string, state: CrawlState, release = false) => {
        cancelled.signal.throwIfAborted()
        assertGuardHealthy()
        return api.pause(id, state, release, apiSignal)
      } },
      complete: { value: (id: string, result: JobComplete) => {
        cancelled.signal.throwIfAborted()
        assertGuardHealthy()
        clearInterval(timer)
        polling.abort()
        return api.complete(id, result, apiSignal)
      } },
    })
    await capturePages(browser, reporting, job, desktop, mobile, sidecar, network, jobSignal, progress, pageStallMs, liveCrawlPages, loadMs, account?.provider ?? null, createOwner, disposeOwner, observer, uploadCtx, {
      desktop: desktopGuard,
      mobile: mobileGuard,
      assertHealthy: assertGuardHealthy,
      fatal: () => firstGuardError,
      resizeRepair,
      diagnostics: geometryDiagnostics,
      decodeDiagnostics,
    })
    cancelled.signal.throwIfAborted()
    assertGuardHealthy()
  } catch (error) {
    cancelled.signal.throwIfAborted()
    if (firstGuardError) throw firstGuardError
    throw error
  } finally {
    clearInterval(timer)
    polling.abort()
    const tdSpan = observer ? observer.startSpan({ phase: "teardown", dispatchId: null, ord: null, viewport: "job", parentId: null }) : undefined
    try {
      await Promise.allSettled([desktopGuard?.close(), mobileGuard?.close()])
      await Promise.allSettled([closing, disposeAllRenderers(), ...contexts.map(context => context.close())])
      await Promise.all([network?.close(), sidecarNetwork?.close()])
    } finally {
      if (tdSpan) tdSpan.end("ok")
    }
  }
}

type GuardState = {
  desktop: ContextPopupGuard | null
  mobile: ContextPopupGuard | null
  assertHealthy: () => void
  fatal: () => PopupGuardError | null
  resizeRepair: boolean
  diagnostics?: FrameGeometryDiagnostics
  decodeDiagnostics?: ShotDecodeDiagnostics
}

async function capturePages(browser: Browser, api: SnipApi, job: Job, desktop: BrowserContext, mobile: BrowserContext, sidecar: BrowserContext, network: CaptureNetwork, signal: AbortSignal, progress: () => void, pageStallMs: number, liveCrawlPages: number, loadMs: number, account: Provider | null, createOwner: () => SheetRenderer, disposeOwner: (owner: SheetRenderer | null | undefined) => Promise<void>, observer?: CaptureObserver, uploadCtx: AsyncLocalStorage<{ dispatchId: number | null; ord: number | null; parentId: number | null }> | null = null, guardState?: GuardState) {
  const root = new URL(job.url)
  const prefix = `refs/${job.id}/${job.attempt}`
  // Protocol 3 predates video. Missing capabilities mean the Worker still renders recordings as GIF images.
  const recordingFormat = Array.isArray(job.recordingFormats) && job.recordingFormats.includes("webm") ? "webm" : "gif"

  const resume = job.resume
  const start = normalize(root.href, root) ?? root.href
  const queue: string[] = resume ? [...resume.queue] : [start]
  const visited: string[] = resume ? [...resume.visited] : []
  const seen = new Set([...visited, ...queue])
  const titles = new Map<string, string | null>() // every page captured in this run, for duplicateOf; empty after a resume
  if (job.mode === "crawl" && !resume) {
    const smSpan = observer ? observer.startSpan({ phase: "sitemap", dispatchId: null, ord: null, viewport: "job", parentId: null }) : undefined
    let urls: string[] = []
    try {
      urls = (await sitemapUrls(sidecar, root)).flatMap((u) => normalize(u, root) ?? [])
    } finally {
      if (smSpan) smSpan.end("ok", { urls: urls.length })
    }
    for (const { href } of rankLinks(urls.map((href) => ({ href, nav: false })))) {
      if (!seen.has(href)) {
        seen.add(href)
        queue.push(href)
      }
    }
  }

  // A resumed crawl picks up its counts and findings; its pages are already saved.
  const allTokens: DesignTokens[] = resume?.tokens ? [resume.tokens] : []
  let meta: CrawlState["meta"] = resume?.meta ?? null
  let accountChecked = false // a page of this run has been checked against the saved sign-in (see capture())
  let namedByWall = false // `meta` came from a page that was not the site (a sign-in page...): the first real page names the site
  let coverKey: string | null = null
  let iconTask: Promise<void> | undefined
  let captured = resume?.captured ?? 0
  let failures = resume?.failures ?? 0
  let navLinksQueued = resume?.navLinksQueued ?? false
  const hoverSeen = new Set<string>(resume?.hoverSeen)
  // Live clips of pages stored in this run, by liveSignature. Not kept across a pause: a resumed crawl is a new
  // capture attempt, and its pages may only point at files under their own attempt's prefix.
  const liveSeen = new Map<string, LiveReuse>()
  // Sections and clips are only sent to a Worker that stores them; an older one would accept the files and drop them.
  const features = new Set<string>(job.features ?? [])
  const useWebp = features.has("webp")
  // Assets go to a Worker that keeps them, never from a capture made with the saved sign-in, and only while the library's limit has room.
  // Files stored by earlier pages of this run cost nothing again; a resumed run is a new attempt, with a prefix of its own.
  const assetBudget: AssetBudget = { uploaded: new Set(), remaining: job.assetBudget ?? 0 }
  // A capture with the saved sign-in keeps its assets like the rest of its pages; the Worker marks them signed in (SNIP-32).
  const collectAssets = features.has("assets")
  if (resume) log(`[${job.id}] resuming after ${captured} page(s)`)

  const checkpoint = (): CrawlState => ({
    version: 1,
    queue: queue.slice(0, MAX_SAVED_QUEUE),
    visited,
    captured,
    failures,
    navLinksQueued,
    hoverSeen: [...hoverSeen],
    meta,
    tokens: mergeTokens(allTokens),
  })
  /** A stop of this worker or a lost browser ends the page in flight; the site did not fail it. */
  const interrupted = () => signal.aborted || !browser.isConnected()
  /** Between pages: honour a pause or stop the user asked for, or a stop of this worker. A pause hands back where the crawl is. */
  const windDown = async (): Promise<"stop" | "paused" | "handed back" | null> => {
    try {
      // A stopping worker hands the crawl back, to be resumed by the next claim. An older Worker refuses unless the user asked
      // for a pause: then it stops with the pages it has, after at least one, so a job claimed just before the stop is not failed as empty.
      if (interrupted()) return (await api.pause(job.id, checkpoint(), true)) ? "handed back" : captured ? "stop" : null
      for (let checks = 0; checks < 5; checks++) {
        const control = await api.control(job.id)
        if (control !== "pause") return control
        if (await api.pause(job.id, checkpoint())) return "paused"
        // The pause was cancelled or replaced by a stop meanwhile: check again.
      }
    } catch (e) {
      if (e instanceof JobGoneError) throw e
      // A missed check only delays the pause or stop until the next page.
      log("  control check failed:", (e as Error).message.split("\n")[0])
    }
    return null
  }

  let stopped = false
  // Why the starting page failed. A crawl that captured nothing reports it, as a single capture would, rather than a bare "no pages".
  let startError: unknown
  let unreachable = 0
  let nextDispatchId = 0
  while (queue.length && captured < job.maxPages) {
    guardState?.assertHealthy()
    progress()
    const next = await windDown()
    progress() // a Worker call that answered, however slowly
    if (next === "paused" || next === "handed back") {
      log(`[${job.id}] ${next} after ${captured} page(s)`)
      return
    }
    if (next === "stop") {
      stopped = true
      log(`[${job.id}] stopped after ${captured} page(s)`)
      break
    }
    if (!browser.isConnected()) throw new Error("The capture browser closed")
    const url = queue.shift()!
    // A page's ord and file prefix are its place in `visited`: every attempt takes its own, and a pause saves `visited`, so a resumed crawl carries on from it.
    const ord = visited.push(url) - 1
    const path = new URL(url).pathname || "/"
    const dispatchId = nextDispatchId++
    const desktopObs: ObsScope | undefined = observer ? { observer, dispatchId, ord, viewport: "desktop" } : undefined
    const mobileObs: ObsScope | undefined = observer ? { observer, dispatchId, ord, viewport: "mobile" } : undefined
    const pageSpan = observer ? observer.startSpan({ phase: "page", dispatchId, ord, viewport: "job", parentId: null }) : undefined
    let pageOutcome: SpanOutcome = "error"
    let pageStatus: "saved" | "kept" | "skipped" | "failed" | "interrupted" = "failed"
    const isKeptPage = () => pageStatus === "kept"
    const pageObs = observer
      ? {
          stats: createSnapshotStats(),
          skipReason: null as string | null,
          finalUrl: null as string | null,
          redirectCount: 0,
          landing: null as string | null,
          upload: null as PageUpload | null,
          liveClipsAttempted: 0,
          reusedLiveKeys: null as Set<string> | null,
          inViewPatches: 0,
          mobileInViewPatches: 0,
        }
      : null
    // A crawl's total is its queue. A site with no sitemap has none until the first page's links are read, so that page is
    // reported without one rather than as "1 of 1".
    const total = job.mode !== "crawl" ? 1 : !navLinksQueued && !queue.length && job.maxPages > 1 ? null : Math.min(job.maxPages, captured + 1 + queue.length)
    await api.progress(job.id, total === null ? `Capturing page ${captured + 1}: ${path}` : `Capturing ${captured + 1}/${total}: ${path}`)
    progress()
    log(`[${job.id}] ${url}`)
    const p = `${prefix}/p${ord}`
    // Each viewport gets a fresh page that closes once captured. The mobile page loads and screenshots while
    // the desktop page records, so at most two of the site's renderers are alive at once.
    // The contexts live for the whole job and keep cookies (dismissed banners stay dismissed).
    // The page's one deadline (see PAGE_STALL_MS) covers everything the site can slow down, up to the screenshots, recordings and
    // snapshot being in hand. It runs out when a step stalls or the page reaches its ceiling. Each finished
    // step is a tick, and also tells the runtime the capture is moving. The uploads are not part of it: they depend on the
    // connection to the Worker, and every one reports progress.
    const deadline = pageDeadline(pageStallMs)
    const tick = () => { if (deadline.tick()) progress() }
    type OwnedPage = {
      readonly page: PwPage
      close(): Promise<void>
    }
    type Shot = Readonly<Awaited<ReturnType<typeof fullPageShot>>>
    type MobileResult =
      | { readonly kind: "absent" }
      | { readonly kind: "shot"; readonly shot: Shot }
      | { readonly kind: "complete"; readonly shot: Shot; readonly thumb: EncodedTerminalImage; readonly patches: number; readonly incomplete: boolean }
    type PageStyles = Readonly<{ tokens: Readonly<DesignTokens> } & CapturedStyles>
    type SavedStages = Readonly<{
      desktopShot: Shot
      mobile: MobileResult
      sectionCuts?: SectionCut[]
      text?: ReturnType<typeof pageText>
      domAssets?: Awaited<ReturnType<typeof readDomAssets>> | null
      liveClips?: (LiveClip | null)[]
      inView?: InView
      incomplete?: boolean
      desktopThumb?: EncodedTerminalImage
      other?: Awaited<ReturnType<typeof captureOtherScheme>>
      styles?: PageStyles
      html?: string
      hovers?: Awaited<ReturnType<typeof recordHovers>>
      empty?: boolean
    }>
    type Details = Readonly<{
      desktopShot: Shot
      mobile: MobileResult
      sectionCuts: SectionCut[]
      text: ReturnType<typeof pageText> | undefined
      domAssets: Awaited<ReturnType<typeof readDomAssets>> | null
      liveClips: (LiveClip | null)[]
      inView: InView
      incomplete: boolean
      desktopThumb: EncodedTerminalImage
      other: Awaited<ReturnType<typeof captureOtherScheme>>
      styles: PageStyles
      html: string
      hovers: Awaited<ReturnType<typeof recordHovers>>
      empty: boolean
    }>
    type SaveInput =
      | { readonly kind: "complete"; readonly data: Details }
      | { readonly kind: "partial"; readonly data: SavedStages }
    const pageScope = (() => {
      type Entry = OwnedPage & { attachRelease(release: () => Promise<void>): Promise<void> }
      const entries = new Set<Entry>()
      let ended = false
      let endError: Error | null = null
      let closing: Promise<void> | null = null
      const closedError = () => guardState?.fatal() ?? (deadline.expired ? deadline.error : endError ?? new Error("Page scope closed"))
      const makeEntry = (page: PwPage, initialRelease: (() => Promise<void>) | null): Entry => {
        let releaseFn = initialRelease
        let pageClose: Promise<void> | null = null
        let guardRelease: Promise<void> | null = null
        const closePageOnly = () => (pageClose ??= page.close({ runBeforeUnload: false }).catch(() => {}))
        const runRelease = () => {
          if (guardRelease) return guardRelease
          if (!releaseFn) return Promise.resolve()
          const fn = releaseFn
          releaseFn = null
          return (guardRelease = fn().catch(() => {}))
        }
        const close = async () => {
          await closePageOnly()
          await runRelease()
        }
        const attachRelease = async (release: () => Promise<void>) => {
          if (!guardRelease) releaseFn = release
          if (ended || pageClose) await close()
        }
        return { page, close, attachRelease }
      }
      const register = (page: PwPage, release: (() => Promise<void>) | null = null): Entry | null => {
        const entry = makeEntry(page, release)
        if (ended || deadline.expired) return null
        entries.add(entry)
        network?.watch(page)
        return entry
      }
      const open = async (context: BrowserContext): Promise<OwnedPage> => {
        if (ended || deadline.expired) throw closedError()
        const guard = context === desktop ? guardState?.desktop : context === mobile ? guardState?.mobile : null
        if (guard) {
          let registered: Entry | null = null
          const created = await guard.createOwnedPage({
            onRegistered: (page) => {
              registered = register(page)
              if (!registered) void page.close({ runBeforeUnload: false }).catch(() => {})
            },
            shouldAbort: () => {
              const fatal = guardState?.fatal()
              if (fatal) return fatal
              if (deadline.expired) return deadline.error
              if (ended) return closedError()
              return null
            },
          })
          if (!registered) {
            await created.page.close({ runBeforeUnload: false }).catch(() => {})
            await created.release().catch(() => {})
            throw closedError()
          }
          const entry: Entry = registered
          await entry.attachRelease(created.release)
          if (ended || deadline.expired) {
            await entry.close()
            throw closedError()
          }
          tick()
          return entry
        }
        const page = await context.newPage()
        const entry = register(page)
        if (!entry) {
          await page.close({ runBeforeUnload: false }).catch(() => {})
          throw closedError()
        }
        tick()
        return entry
      }
      const closeAll = (reason?: Error) => {
        if (!ended) {
          ended = true
          endError = reason ?? (deadline.expired ? deadline.error : null)
        }
        return (closing ??= Promise.allSettled([...entries].map((entry) => entry.close())).then(() => {}))
      }
      return {
        get ended() { return ended },
        open,
        closeAll,
      }
    })()
    const pageRenderer = createOwner()
    let uploadRenderer: SheetRenderer | null = null
    const pageAssetWatch: { current: AssetWatch | null } = { current: null }
    let mobileTask: Promise<MobileResult> | undefined
    let mobileResult: MobileResult = { kind: "absent" }
    const publishMobile = (next: MobileResult) => {
      if (deadline.expired || pageScope.ended) return
      mobileResult = next
    }
    const resolveMobile = (outcome: MobileResult): MobileResult =>
      outcome.kind !== "absent" ? outcome : (account ? { kind: "absent" } : mobileResult)
    const prepare = async () => {
      // ---- Desktop ----
      const desktopSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "desktop", dispatchId, ord, viewport: "desktop", parentId: pageSpan!.id }) : undefined
      const dObs: ObsScope | undefined = desktopObs && desktopSpan ? { ...desktopObs, parentId: desktopSpan.id } : undefined
      let desktopOutcome: SpanOutcome = "error"
      let ownedDesktop: OwnedPage
      let dPage: PwPage
      let assetWatch: ReturnType<typeof watchAssets> | null = null
      let failedLoads = 0
      let status: number | null
      let response: PwResponse | null
      let settledUrl: string
      let chain: Awaited<ReturnType<typeof redirectChain>> | null
      let landing: Landing | null
      let pageMeta: { canonical: string | null; title: string | null; description: string | null; favicon: string | null; links: { href: string; nav: boolean }[]; siteName?: string | null; orgName?: string | null; headings?: string[] }
      let loadMotion: MotionEntry[]
      let scroll: Awaited<ReturnType<typeof recordScroll>>
      let scrollMotion: MotionEntry[]
      let initialDesktopShot: Shot
      let inPanel: boolean
      let pageMobileTask: Promise<MobileResult>
      try {
        guardState?.assertHealthy()
        ownedDesktop = await pageScope.open(desktop)
        dPage = ownedDesktop.page
        assetWatch = collectAssets && assetBudget.remaining > 0 ? watchAssets(dPage) : null
        pageAssetWatch.current = assetWatch
        // Files the page itself (not an embed) could not load: with a flat shot they say the page came out blank for lack of them.
        dPage.on("requestfailed", (r) => { if (!r.isNavigationRequest() && r.failure()?.errorText !== "net::ERR_ABORTED" && r.frame() === dPage.mainFrame()) failedLoads++ })
        dPage.on("response", (r) => { if (r.status() >= 400 && !r.request().isNavigationRequest() && r.frame() === dPage.mainFrame()) failedLoads++ })
        ;({ status, response, settledUrl } = await load(dPage, url, network, tick, loadMs, dObs))
        guardState?.assertHealthy()
        // An error document is not a successful capture of the requested site. Child links can be skipped, but the
        // starting page fails the whole job instead of silently saving an error page or completing from sitemap links.
        if (status !== null && status >= 400 && (job.mode === "single" || url === start)) throw new InitialPageHttpError(status)
        // These checks run before extraction, screenshots or recordings. A skipped URL stays in `visited`, so it is
        // not queued again or counted as captured. Successful redirects from the starting page remain supported.
        const skip = job.mode === "crawl" && url !== start ? skipReason(dPage.url(), status, root) : null
        if (skip) {
          pageOutcome = "skipped"
          pageStatus = "skipped"
          if (pageObs) pageObs.skipReason = skip
          desktopOutcome = "skipped"
          desktopSpan?.end(desktopOutcome)
          log(`  - ${path} ${skip}, skipped`)
          return
        }
        // Where the page ended up (and how), as the load settled: later steps scroll and click, and a page can navigate itself again.
        chain = await redirectChain(response, settledUrl).catch(() => null)
        if (chain && pageObs) {
          pageObs.finalUrl = chain.finalUrl
          pageObs.redirectCount = chain.redirects.length
        }
        // What it landed on, when that isn't the page asked for: a sign-in page, a bot check, another site...
        landing = chain ? await landingFor(dPage, url, chain.finalUrl).catch(() => null) : null
        if (pageObs) pageObs.landing = landing
        // A robot check where the page asked for should be has nothing of it to save. Snip doesn't try to pass it; a later try may not meet it.
        if (landing === "bot-wall" && (job.mode === "single" || url === start)) throw new BotCheckError()
        if (account) {
          const first = !accountChecked
          accountChecked = true
          // The site took the sign-in cookie back: every page after this would be signed out too, so the capture stops with
          // "Sign in again". A sign-in page on the first page of this run (the start, or the first after a resume) does the same;
          // a later one can be a page that asks to confirm the password, so only that page is left out.
          if (!signedIn(await desktop.cookies(), account)) throw new SignInAgainError()
          if (landing === "sign-in") {
            if (job.mode === "single" || url === start || first) throw new SignInAgainError()
            pageOutcome = "skipped"
            pageStatus = "skipped"
            if (pageObs) pageObs.skipReason = "asked to sign in"
            desktopOutcome = "skipped"
            desktopSpan?.end(desktopOutcome)
            log(`  - ${path} asked to sign in, skipped`)
            return
          }
          // A Google address that sends the browser to another site (a redirect link) is not captured signed in.
          if (providerFor(chain?.finalUrl ?? dPage.url()) !== account) {
            if (job.mode === "single" || url === start) throw new Error(NOT_A_GOOGLE_PAGE)
            pageOutcome = "skipped"
            pageStatus = "skipped"
            if (pageObs) pageObs.skipReason = `left ${account.name}`
            desktopOutcome = "skipped"
            desktopSpan?.end(desktopOutcome)
            log(`  - ${path} left ${account.name}, skipped`)
            return
          }
        }
        const metaSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_meta", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
        try {
          pageMeta = await run<{ canonical: string | null; title: string | null; description: string | null; favicon: string | null; links: { href: string; nav: boolean }[]; siteName?: string | null; orgName?: string | null; headings?: string[] }>(dPage, META_JS)
        } finally {
          if (metaSpan) metaSpan.end("ok")
        }
        tick()
        const duplicate = duplicateOf(url, dPage.url(), pageMeta.canonical, pageMeta.title, root, titles)
        if (duplicate) {
          pageOutcome = "skipped"
          pageStatus = "skipped"
          if (pageObs) pageObs.skipReason = duplicate === url ? "duplicate landing" : `duplicates ${duplicate}`
          desktopOutcome = "skipped"
          desktopSpan?.end(desktopOutcome)
          log(duplicate === url ? `  - ${path} is where an earlier page landed, skipped` : `  - ${path} duplicates ${duplicate}, skipped`)
          return
        }
        // The website is named from its first real page: a sign-in page, bot check, consent page, error page or another site
        // names nothing and gives it no icon.
        const placeholder = landing !== null && landing !== "locale"
        if (!meta) {
          meta = placeholder ? { ...pageMeta, title: null, description: null, favicon: null } : pageMeta
          namedByWall = placeholder
        } else if (namedByWall && !placeholder) {
          meta = { ...meta, title: pageMeta.title, description: pageMeta.description, favicon: meta.favicon ?? pageMeta.favicon }
          namedByWall = false
        }
        // The icon is saved beside the first page's own work, never ahead of it. Its key replaces the URL in `meta` when it
        // lands: a pause checkpoint carries whichever it has by then, and completion waits for it (its fetch gives up after 10 s).
        // A resumed crawl whose checkpoint already holds the key (not a URL) keeps it; one that only has the URL tries once.
        if (features.has("icon") && !iconTask && meta.favicon && !meta.favicon.startsWith("refs/")) {
          const saveIcon = () => storeIcon(sidecar, api, meta!.favicon!, prefix).then((key) => { if (key && meta) meta = { ...meta, favicon: key } })
          iconTask = uploadCtx ? uploadCtx.run({ dispatchId: null, ord: null, parentId: null }, saveIcon) : saveIcon()
        }

        if (job.mode === "crawl") {
          // A signed-in crawl never follows a sign-out link: visiting it would end the saved sign-in.
          const links = rankLinks(pageMeta.links).flatMap((l) => normalize(l.href, root) ?? []).filter((href) => !account || !SIGN_OUT_PATH.test(new URL(href).pathname))
          if (!navLinksQueued) {
            queue.splice(0, queue.length, ...promoteLinks(queue, links, visited))
            navLinksQueued = true
          } else queue.push(...new Set(links.filter((n) => !seen.has(n))))
          for (const n of links) seen.add(n)
        }

        // ---- Mobile, alongside the desktop recordings ----
        pageMobileTask = (async (): Promise<MobileResult> => {
          const mSpan = mobileObs ? mobileObs.observer.startSpan({ phase: "mobile", dispatchId, ord, viewport: "mobile", parentId: pageSpan!.id }) : undefined
          const mObs: ObsScope | undefined = mobileObs && mSpan ? { ...mobileObs, parentId: mSpan.id } : undefined
          let mOutcome: SpanOutcome = "error"
          let ownedMobile: OwnedPage | undefined
          try {
            guardState?.assertHealthy()
            ownedMobile = await pageScope.open(mobile)
            const mPage = ownedMobile.page
            await load(mPage, url, network, tick, loadMs, mObs)
            guardState?.assertHealthy()
            // The mobile page loads on its own: one that came out signed out is left out rather than saved beside a signed-in desktop shot.
            if (account && (providerFor(mPage.url()) !== account || !signedIn(await mobile.cookies(), account) || (await landingFor(mPage, url, mPage.url()).catch(() => null)) === "sign-in")) {
              log("  mobile page was signed out, skipped")
              mOutcome = "skipped"
              return { kind: "absent" }
            }
            await recordScroll(mPage, { kind: "visit" }, tick, mObs, guardState?.diagnostics)
            const mShotSpan = mObs ? mObs.observer.startSpan({ phase: "mobile_full_shot", dispatchId, ord, viewport: "mobile", parentId: mObs.parentId }) : undefined
            let mShotOutcome: SpanOutcome = "error"
            let currentShot: Shot
            try {
              currentShot = Object.freeze({ ...(await fullPageShot(mPage, MOBILE_DPR, tick, useWebp)) })
              mShotOutcome = "ok"
            } catch (error) {
              mShotOutcome = outcomeOf(error)
              throw error
            } finally {
              if (mShotSpan) mShotSpan.end(mShotOutcome)
            }
            publishMobile(Object.freeze({ kind: "shot", shot: currentShot }))
            // Sections that look different in view are patched into the shot; mobile sections are not stored.
            const mSecSpan = mObs ? mObs.observer.startSpan({ phase: "mobile_sections", dispatchId, ord, viewport: "mobile", parentId: mObs.parentId }) : undefined
            let cuts: SectionCut[]
            try {
              cuts = features.has("sections") ? await findSections(mPage) : []
            } finally {
              if (mSecSpan) mSecSpan.end("ok")
            }
            tick()
            const inView: InView = { shot: currentShot.buf, patches: [], dpr: MOBILE_DPR }
            await recordLiveSections(mPage, cuts, { kind: "patch" }, inView, tick, mObs, { resizeRepair: false, diagnostics: guardState?.diagnostics })
            if (inView.patches.length) {
              const mPatchSpan = mObs ? mObs.observer.startSpan({ phase: "mobile_patches", dispatchId, ord, viewport: "mobile", parentId: mObs.parentId }) : undefined
              let patchedBuf: Buffer
              try {
                patchedBuf = await patchInView(currentShot.buf, inView.patches, MOBILE_DPR).catch((e) => {
                  log("  mobile in-view patches skipped:", (e as Error).message.split("\n")[0])
                  return currentShot.buf
                })
              } finally {
                if (mPatchSpan) mPatchSpan.end("ok", { patches: inView.patches.length })
              }
              if (patchedBuf !== currentShot.buf) {
                currentShot = Object.freeze({ ...currentShot, buf: patchedBuf })
                publishMobile(Object.freeze({ kind: "shot", shot: currentShot }))
              }
              tick()
            }
            const mHeroSpan = mObs ? mObs.observer.startSpan({ phase: "mobile_hero", dispatchId, ord, viewport: "mobile", parentId: mObs.parentId }) : undefined
            let incomplete = false
            try {
              const hero = { buf: currentShot.buf }
              incomplete = await checkHero(mPage, hero, MOBILE_DPR).catch((e) => {
                log("  hero check skipped:", (e as Error).message.split("\n")[0])
                return false
              })
              if (hero.buf !== currentShot.buf) {
                currentShot = Object.freeze({ ...currentShot, buf: hero.buf })
                publishMobile(Object.freeze({ kind: "shot", shot: currentShot }))
              }
            } finally {
              if (mHeroSpan) mHeroSpan.end("ok", { incomplete })
            }
            const mThumbSpan = mObs ? mObs.observer.startSpan({ phase: "mobile_thumb", dispatchId, ord, viewport: "mobile", parentId: mObs.parentId }) : undefined
            let thumb: EncodedTerminalImage
            try {
              thumb = await viewportThumb(mPage, THUMB.mobile, useWebp)
            } finally {
              if (mThumbSpan) mThumbSpan.end("ok")
            }
            tick()
            guardState?.assertHealthy()
            mOutcome = "ok"
            const completed: MobileResult = Object.freeze({ kind: "complete", shot: currentShot, thumb, patches: inView.patches.length, incomplete })
            publishMobile(completed)
            return completed
          } catch (e) {
            mOutcome = outcomeOf(e)
            if (e instanceof PopupGuardError || guardState?.fatal()) throw guardState?.fatal() ?? e
            log("  mobile capture failed:", (e as Error).message.split("\n")[0])
            return { kind: "absent" }
          } finally {
            // Free its renderer now, also after a failure, rather than when the desktop page is done.
            const mCloseSpan = mObs ? mObs.observer.startSpan({ phase: "mobile_close", dispatchId, ord, viewport: "mobile", parentId: mObs.parentId }) : undefined
            try {
              await ownedMobile?.close()
            } finally {
              if (mCloseSpan) mCloseSpan.end("ok")
            }
            if (mSpan) mSpan.end(mOutcome)
          }
        })()
        mobileTask = pageMobileTask
        void pageMobileTask.catch(() => {})

        if (guardState?.resizeRepair) {
          const vp = dPage.viewportSize()
          if (vp) await syncContentsSize(dPage, vp.width, vp.height, { diagnostics: guardState.diagnostics })
        }
        const motSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_motion_load", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
        try {
          await run(dPage, MOTION_JS, { op: "install" }).then(() => tick(), () => {})
          loadMotion = await takeMotion(dPage) // what played while loading: its entrance
        } finally {
          if (motSpan) motSpan.end("ok")
        }
        tick()
        scroll = await recordScroll(
          dPage,
          { kind: "record", format: recordingFormat, renderer: pageRenderer, stillFormat: useWebp ? "png" : "jpeg" },
          tick,
          dObs,
          guardState?.diagnostics,
          { resizeRepair: guardState?.resizeRepair ?? false },
        )
        guardState?.assertHealthy()
        scrollMotion = await takeMotion(dPage)
        tick()
        const postDismissSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_post_scroll_dismiss", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
        try {
          await dismissBanners(dPage, tick) // popups that only appear after scrolling
        } finally {
          if (postDismissSpan) postDismissSpan.end("ok")
        }
        const shotSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_full_shot", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
        let shotOutcome: SpanOutcome = "error"
        try {
          initialDesktopShot = Object.freeze({ ...(await fullPageShot(dPage, 1, tick, useWebp)) })
          shotOutcome = "ok"
        } catch (error) {
          shotOutcome = outcomeOf(error)
          throw error
        } finally {
          if (shotSpan) shotSpan.end(shotOutcome)
        }
        guardState?.assertHealthy()
        const panelSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_panel_check", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
        try {
          inPanel = features.has("panel") && await scrollsInPanel(dPage).catch(() => false)
        } finally {
          if (panelSpan) panelSpan.end("ok")
        }
        desktopOutcome = "ok"
      } catch (error) {
        desktopOutcome = outcomeOf(error)
        throw error
      } finally {
        if (desktopSpan && desktopOutcome !== "skipped" && desktopOutcome !== "ok") desktopSpan.end(desktopOutcome)
      }
      const seenHovers = new Set(hoverSeen)
      // What the late stages finished, published as immutable replacements so cut-off work cannot mutate a saved page.
      let currentDesktopShot: Shot = initialDesktopShot
      let stages: SavedStages = Object.freeze({ desktopShot: initialDesktopShot, mobile: mobileResult })
      const publishStages = (patch: Partial<Omit<SavedStages, "mobile">>) => {
        if (deadline.expired || pageScope.ended) return
        stages = Object.freeze({ ...stages, ...patch })
      }
      const snapshotStages = (): SavedStages => Object.freeze({ ...stages, mobile: mobileResult })
      const enrich = async (): Promise<Details> => {
        let enrichOutcome: SpanOutcome = "error"
        try {
          const secSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_sections", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          let sectionCuts: SectionCut[]
          try {
            sectionCuts = features.has("sections") ? (await findSections(dPage)).filter((s) => s.y < currentDesktopShot.height) : []
          } finally {
            if (secSpan) secSpan.end("ok")
          }
          tick()
          // Searchable text, read while the page is at the top like the section cuts it is matched to. Losing it loses only search.
          const textSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_text", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          let text: ReturnType<typeof pageText> | undefined
          try {
            text = features.has("text")
              ? await run<TextBlock[]>(dPage, TEXT_JS, { max: TEXT_LIMITS.blocks }).then((blocks) => pageText(blocks, sectionCuts), (e) => {
                log("  page text skipped:", (e as Error).message.split("\n")[0])
                return undefined
              })
              : undefined
          } finally {
            if (textSpan) textSpan.end(text || !features.has("text") ? "ok" : "error")
          }
          const sectionCutsSnapshot = [...sectionCuts]
          publishStages({ sectionCuts: sectionCutsSnapshot, text })
          // Every element that shows an image, icon or video, at the top like the shot its boxes are matched to. Losing it loses only the assets.
          const domAssetSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_dom_assets", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          let domAssets: Awaited<ReturnType<typeof readDomAssets>> | null = null
          try {
            domAssets = assetWatch
              ? await readDomAssets(dPage, sectionCuts).then((found) => (tick(), found), (e) => {
                log("  assets skipped:", (e as Error).message.split("\n")[0])
                return null
              })
              : null
          } finally {
            if (domAssetSpan) domAssetSpan.end(domAssets || !assetWatch ? "ok" : "error")
          }
          publishStages({ domAssets })
          // In a crawl, only the first pages get clips: later pages mostly repeat the same chrome, at the same cost.
          const liveOn = features.has("live") && (job.mode !== "crawl" || captured < liveCrawlPages)
          const inView: InView = { shot: currentDesktopShot.buf, patches: [] }
          const liveMode: LiveMode = liveOn && recordingFormat === "webm"
            ? { kind: "record", renderer: pageRenderer, seen: liveSeen }
            : { kind: "patch" }
          const liveClips = await recordLiveSections(dPage, sectionCuts, liveMode, inView, tick, dObs, { resizeRepair: guardState?.resizeRepair ?? false, diagnostics: guardState?.diagnostics })
          guardState?.assertHealthy()
          // Sections that look different scrolled into view replace their band in the full-page shot, before it is cut.
          if (inView.patches.length) {
            const patchSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_patches", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
            let patched: Buffer
            try {
              patched = await patchInView(currentDesktopShot.buf, inView.patches).catch((e) => {
                log("  in-view patches skipped:", (e as Error).message.split("\n")[0])
                return currentDesktopShot.buf
              })
            } finally {
              if (patchSpan) patchSpan.end("ok", { patches: inView.patches.length })
            }
            if (patched !== currentDesktopShot.buf && !deadline.expired && !pageScope.ended) {
              currentDesktopShot = Object.freeze({ ...currentDesktopShot, buf: patched })
            }
            tick()
          }
          const inViewSnapshot: InView = Object.freeze({ shot: inView.shot, patches: [...inView.patches] })
          const liveClipsSnapshot = [...liveClips]
          publishStages({ desktopShot: currentDesktopShot, liveClips: liveClipsSnapshot, inView: inViewSnapshot })
          const hero = { buf: currentDesktopShot.buf }
          const heroSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_hero", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          let incomplete = false
          try {
            incomplete = await checkHero(dPage, hero, 1).catch((e) => {
              log("  hero check skipped:", (e as Error).message.split("\n")[0])
              return false
            })
          } finally {
            if (heroSpan) heroSpan.end("ok", { incomplete })
          }
          if (hero.buf !== currentDesktopShot.buf && !deadline.expired && !pageScope.ended) {
            currentDesktopShot = Object.freeze({ ...currentDesktopShot, buf: hero.buf })
          }
          publishStages({ desktopShot: currentDesktopShot, incomplete })
          const thumbSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_thumb", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          let desktopThumb: EncodedTerminalImage
          try {
            desktopThumb = await viewportThumb(dPage, THUMB.desktop, useWebp)
          } finally {
            if (thumbSpan) thumbSpan.end("ok")
          }
          tick()
          const schemeSpan = dObs && features.has("schemes") ? dObs.observer.startSpan({ phase: "desktop_other_scheme", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          let other: Awaited<ReturnType<typeof captureOtherScheme>> = null
          try {
            other = features.has("schemes") ? await captureOtherScheme(dPage, job.options?.colorScheme === "dark" ? "dark" : "light", tick, useWebp) : null
          } finally {
            if (schemeSpan) schemeSpan.end("ok", { found: !!other })
          }
          publishStages({ desktopThumb, other })
          const stylesSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_styles", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          let baseStyles: PageStyles
          try {
            const rawStyles = await run<{ tokens: DesignTokens } & CapturedStyles>(dPage, STYLES_JS, { maxElements: 3000 })
            baseStyles = Object.freeze({ ...rawStyles, tokens: Object.freeze({ ...rawStyles.tokens }) })
          } finally {
            if (stylesSpan) stylesSpan.end("ok")
          }
          tick()
          publishStages({ styles: baseStyles })
          const html = await buildSnapshot(dPage, desktop, sidecar, tick, dObs, pageObs?.stats)
          publishStages({ html })
          const hoverSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_hovers", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          let hovers: Awaited<ReturnType<typeof recordHovers>>
          try {
            hovers = await recordHovers(dPage, pageRenderer, seenHovers, recordingFormat, tick)
          } finally {
            if (hoverSpan) hoverSpan.end("ok")
          }
          publishStages({ hovers })
          const empty = await dPage.evaluate(() => !document.body?.innerText.trim() && !document.querySelector("img, picture, video, canvas, svg, iframe, object, embed")).catch(() => false)
          tick()
          const tech = await run<MotionTech | []>(dPage, MOTION_JS, { op: "tech" }).catch(() => null)
          const motion = buildMotionProfile(baseStyles.tokens, [
            { phase: "load", entries: loadMotion },
            { phase: "scroll", entries: scrollMotion },
            ...hovers.map((h) => ({ phase: "hover" as const, entries: h.motion, label: h.label })),
          ], tech && !Array.isArray(tech) ? tech : null)
          const styles: PageStyles = Object.freeze({ ...baseStyles, tokens: Object.freeze({ ...baseStyles.tokens, motion }) })
          publishStages({ styles })
          // Bodies are read from the browser while the page is open; a few seconds at most for the last ones.
          if (assetWatch) {
            const settleSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_asset_settle", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
            try {
              await assetWatch.finish(3000)
            } finally {
              if (settleSpan) settleSpan.end("ok")
            }
          }
          const closeSpan = dObs ? dObs.observer.startSpan({ phase: "desktop_close", dispatchId, ord, viewport: "desktop", parentId: dObs.parentId }) : undefined
          try {
            await ownedDesktop.close()
          } finally {
            if (closeSpan) closeSpan.end("ok")
          }
          tick()
          enrichOutcome = "ok"
          const mobile = resolveMobile(await pageMobileTask)
          guardState?.assertHealthy()
          return Object.freeze({
            desktopShot: currentDesktopShot,
            mobile,
            sectionCuts: sectionCutsSnapshot,
            text,
            domAssets,
            liveClips: liveClipsSnapshot,
            inView: inViewSnapshot,
            incomplete,
            desktopThumb,
            other,
            styles,
            html,
            hovers,
            empty,
          })
        } catch (error) {
          enrichOutcome = outcomeOf(error)
          throw error
        } finally {
          if (desktopSpan) desktopSpan.end(enrichOutcome)
        }
      }
      const upload = async (input: SaveInput, uploadOwner: SheetRenderer = pageRenderer) => {
        const upSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "upload", dispatchId, ord, viewport: "desktop", parentId: pageSpan!.id }) : undefined
        let upOutcome: SpanOutcome = "error"
        const runUpload = async () => {
          const isComplete = input.kind === "complete"
          const { desktopShot, mobile, sectionCuts = [], text, domAssets, liveClips = [], inView, incomplete, desktopThumb: capturedDesktopThumb, other, styles, html, hovers = [], empty } = input.data
          const mobileShot = mobile.kind === "absent" ? null : mobile.shot
          let mobileThumb: EncodedTerminalImage | null = mobile.kind === "complete" ? mobile.thumb : null
          const mobileIncomplete = mobile.kind === "complete" ? mobile.incomplete : false
          const mobilePatches = mobile.kind === "complete" ? mobile.patches : 0
          if (!mobileThumb && mobileShot) {
            const ppSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "postprocess_thumbs", dispatchId, ord, viewport: "mobile", parentId: upSpan!.id }) : undefined
            try {
              mobileThumb = await shotThumb(mobileShot.buf, THUMB.mobile.width, MOBILE.height / MOBILE.width, useWebp)
            } finally {
              if (ppSpan) ppSpan.end("ok")
            }
          }
          let desktopThumb = capturedDesktopThumb
          if (!desktopThumb) {
            const ppSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "postprocess_thumbs", dispatchId, ord, viewport: "desktop", parentId: upSpan!.id }) : undefined
            try {
              desktopThumb = await shotThumb(desktopShot.buf, THUMB.desktop.width, DESKTOP.height / desktopShot.width, useWebp)
            } finally {
              if (ppSpan) ppSpan.end("ok")
            }
          }
          if (input.data.hovers) for (const selector of seenHovers) hoverSeen.add(selector)
          // ---- Upload ----
          const animations: PageUpload["animations"] = []
          const stills = async (key: string, frames: readonly ImageFrame[] | readonly ScrollFrame[], timing: "synthetic" | "measured", observed: Record<string, string> | null, motion: MotionEntry[]) => {
            const stPhase: CapturePhase = timing === "synthetic" ? "postprocess_scroll_stills" : "postprocess_hover_stills"
            const stSpan = desktopObs ? desktopObs.observer.startSpan({ phase: stPhase, dispatchId, ord, viewport: "desktop", parentId: upSpan!.id }) : undefined
            let stOutcome: SpanOutcome = "error"
            try {
              const s = uploadCtx && stSpan
                ? await uploadCtx.run({ dispatchId, ord, parentId: stSpan.id }, () => buildStills(uploadOwner, api, key, frames, timing, observed, { webp: useWebp }))
                : await buildStills(uploadOwner, api, key, frames, timing, observed, { webp: useWebp })
              stOutcome = "ok"
              return { ...s, meta: s.meta && { ...s.meta, motion } }
            } catch (e) {
              const reason = (e as Error).message.split("\n")[0] ?? String(e)
              log("  contact sheet skipped:", reason)
              if (desktopObs) desktopObs.observer.onEvent?.({ type: "optional_loss", dispatchId, ord, what: `contact sheet ${key}`, reason })
              return { sheetKey: null, meta: null }
            } finally {
              if (stSpan) stSpan.end(stOutcome)
            }
          }
          if (scroll.recording) {
            const rec = scroll.recording
            animations.push({
              ...(await stills(`${p}/scroll`, scroll.frames, "synthetic", null, scrollMotion)),
              kind: "scroll",
              label: path === "/" ? "Home" : path,
              selector: null,
              viewport: "desktop",
              gifKey: await api.upload(`${p}/scroll.${rec.ext}`, rec.bytes, rec.contentType),
              width: rec.width,
              height: rec.height,
            })
          }
          for (let i = 0; i < hovers.length; i++) {
            const h = hovers[i]!
            animations.push({
              ...(await stills(`${p}/hover-${i}`, h.frames, "measured", h.observedStyles, h.motion)),
              kind: "hover",
              label: h.label,
              selector: h.selector,
              viewport: "desktop",
              gifKey: await api.upload(`${p}/hover-${i}.${h.recording.ext}`, h.recording.bytes, h.recording.contentType),
              width: h.recording.width,
              height: h.recording.height,
            })
          }

          // Derive base-scheme asset previews and section crops from one lazy, explicitly released final-shot
          // pixel source, then drop the raw buffer before any network waits or alternate-scheme decoding.
          const decodeDiagnostics = guardState?.decodeDiagnostics
          type EncodedSection = { full: EncodedTerminalImage; thumb: EncodedTerminalImage | null }
          let builtAssets: BuiltAsset[] | null = null
          let desktopSections: EncodedSection[] | null = null
          const frozenAssets = assetWatch ? await assetWatch.finish(0) : null
          const needsBaseAssets = features.has("assets") && !!frozenAssets && !!domAssets
          const needsBaseSections = features.has("sections")
          if (needsBaseAssets || needsBaseSections) {
            const desktopPixels = createShotPixelSource(desktopShot.buf, {
              scheme: "base",
              diagnostics: decodeDiagnostics,
              fallbackCropBands: (buf, bands) => cropBandsWithCanvas(uploadOwner, buf, bands),
            })
            try {
              if (needsBaseAssets) {
                const ppAssetSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "postprocess_assets", dispatchId, ord, viewport: "desktop", parentId: upSpan!.id }) : undefined
                let ppAssetOutcome: SpanOutcome = "error"
                try {
                  builtAssets = await buildPageAssets(frozenAssets!, domAssets!, desktopPixels, tick)
                  ppAssetOutcome = "ok"
                } catch (e) {
                  ppAssetOutcome = outcomeOf(e)
                  if (e instanceof JobGoneError) throw e
                  const reason = (e as Error).message.split("\n")[0] ?? String(e)
                  log("  assets not saved:", reason)
                  if (desktopObs) desktopObs.observer.onEvent?.({ type: "optional_loss", dispatchId, ord, what: "assets", reason })
                  builtAssets = null
                } finally {
                  if (ppAssetSpan) ppAssetSpan.end(ppAssetOutcome)
                }
              }
              if (needsBaseSections) {
                const cropSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "postprocess_sections", dispatchId, ord, viewport: "desktop", parentId: upSpan!.id }) : undefined
                let cropOutcome: SpanOutcome = "error"
                try {
                  const thumbRule = features.has("sectionThumbs") ? THUMB.section : undefined
                  desktopSections = await desktopPixels.encodeBands(
                    sectionCuts,
                    (slice) => encodeSectionImage(slice, { webp: useWebp, thumb: thumbRule }),
                    async (buffers) => {
                      const out: EncodedSection[] = []
                      for (const buf of buffers) out.push(await encodeSectionImage(buf, { webp: useWebp, thumb: thumbRule }))
                      return out
                    },
                  )
                  cropOutcome = "ok"
                } catch (e) {
                  cropOutcome = outcomeOf(e)
                  if (e instanceof JobGoneError) throw e
                  const reason = (e as Error).message.split("\n")[0] ?? String(e)
                  log("  sections skipped:", reason)
                  if (desktopObs) desktopObs.observer.onEvent?.({ type: "optional_loss", dispatchId, ord, what: "sections", reason })
                  desktopSections = null
                } finally {
                  if (cropSpan) cropSpan.end(cropOutcome, { sections: sectionCuts.length })
                }
              }
            } finally {
              desktopPixels.release()
            }
          }

          // Cut from the full-page screenshot, which is clipped at MAX_SHOT_PX like the sections. A failed crop or section
          // upload loses the sections; a failed clip upload loses only that clip. Each upload is retried once.
          const newClips = new Map<string, LiveReuse>() // offered to later pages only once this page is stored
          const uploadSections = async (): Promise<PageSection[] | undefined> => {
            if (!features.has("sections")) return undefined
            const sections = desktopSections
            desktopSections = null
            if (!sections) return []
            const upSecSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "upload_sections", dispatchId, ord, viewport: "desktop", parentId: upSpan!.id }) : undefined
            let upSecOutcome: SpanOutcome = "error"
            try {
              // Sections recorded together share one clip, uploaded once; a clip from an earlier page is reused as is.
              const clipKeys = new Map<LiveClip, Promise<string | null>>()
              const clipKey = (clip: LiveClip, i: number) => {
                if (clip.kind === "reused") return Promise.resolve(clip.source.key)
                if (!clipKeys.has(clip)) {
                  const rec = clip.recording
                  clipKeys.set(clip, optional(`live clip of "${sectionCuts[i]!.label}"`, () => retryOnce(() => api.upload(`${p}/section-${i}-live.webm`, rec.bytes, rec.contentType)), desktopObs).then((key) => {
                    if (key && clip.sig) newClips.set(clip.sig, { key, height: clip.height, durationMs: clip.durationMs, still: clip.still })
                    return key
                  }))
                }
                return clipKeys.get(clip)!
              }
              const uploadSectionPool = () => pool(sectionCuts, 4, async (s, i) => {
                const clip = liveClips[i]
                const key = clip ? await clipKey(clip, i) : null
                const live = clip && key
                  ? { key, y: clip.y, height: clip.height, durationMs: clip.kind === "reused" ? clip.source.durationMs : clip.durationMs }
                  : null
                const entry = sections[i]!
                const thumbKey = entry.thumb
                  ? await optional(`thumbnail of "${s.label}"`, () => retryOnce(() => uploadTerminalImage(api, `${p}/section-${i}-thumb`, entry.thumb!)), desktopObs)
                  : null
                const { fp: _fp, ...section } = s as SectionCut
                return { ...section, key: await retryOnce(() => uploadTerminalImage(api, `${p}/section-${i}`, entry.full)), ...(thumbKey ? { thumbKey } : {}), ...(live ? { live } : {}) }
              })
              const uploaded = uploadCtx && upSecSpan
                ? await uploadCtx.run({ dispatchId, ord, parentId: upSecSpan.id }, uploadSectionPool)
                : await uploadSectionPool()
              upSecOutcome = "ok"
              return uploaded
            } catch (e) {
              upSecOutcome = outcomeOf(e)
              if (e instanceof JobGoneError) throw e
              const reason = (e as Error).message.split("\n")[0] ?? String(e)
              log("  sections skipped:", reason)
              if (desktopObs) desktopObs.observer.onEvent?.({ type: "optional_loss", dispatchId, ord, what: "sections", reason })
              return []
            } finally {
              if (upSecSpan) upSecSpan.end(upSecOutcome, { sections: sectionCuts.length })
            }
          }
          // The other color scheme: its full-page shot, thumbnail and section crops cut at the same lines.
          const uploadOtherScheme = async (): Promise<PageUpload["altScheme"]> => {
            if (!other) return undefined
            try {
              // Sections that start below this scheme's (possibly shorter) page have no crop.
              const inside = sectionCuts.filter((s) => s.y < other.shot.height)
              const cropSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "postprocess_other_scheme", dispatchId, ord, viewport: "desktop", parentId: upSpan!.id }) : undefined
              let cropOutcome: SpanOutcome = "error"
              let cropped: EncodedTerminalImage[]
              let altOut: EncodedTerminalImage
              const altPixels = createShotPixelSource(other.shot.buf, {
                scheme: "alt",
                diagnostics: decodeDiagnostics,
                fallbackCropBands: (buf, bands) => cropBandsWithCanvas(uploadOwner, buf, bands),
              })
              try {
                try {
                  cropped = await altPixels.encodeBands(
                    inside,
                    (slice) => encodeTerminalImage(slice, { webp: useWebp, kind: "full" }),
                    async (buffers) => {
                      const out: EncodedTerminalImage[] = []
                      for (const buf of buffers) out.push(await encodeTerminalImage(buf, { webp: useWebp, kind: "full" }))
                      return out
                    },
                  )
                } finally {
                  altPixels.release()
                }
                altOut = await encodeTerminalImage(other.shot.buf, { webp: useWebp, kind: "full" })
                cropOutcome = "ok"
              } catch (e) {
                cropOutcome = outcomeOf(e)
                throw e
              } finally {
                if (cropSpan) cropSpan.end(cropOutcome, { sections: inside.length })
              }
              const crop = new Map(inside.map((s, n) => [s, cropped[n]!]))
              const upAltSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "upload_other_scheme", dispatchId, ord, viewport: "desktop", parentId: upSpan!.id }) : undefined
              let upAltOutcome: SpanOutcome = "error"
              const uploadAlt = async () => ({
                scheme: other.scheme,
                desktopKey: await retryOnce(() => uploadTerminalImage(api, `${p}/desktop-${other.scheme}`, altOut)),
                desktopThumbKey: await retryOnce(() => uploadTerminalImage(api, `${p}/desktop-${other.scheme}-thumb`, other.thumb)),
                desktopWidth: altOut.width,
                desktopHeight: altOut.height,
                sectionKeys: await pool(sectionCuts, 4, async (s, i) => {
                  const img = crop.get(s)
                  return img ? retryOnce(() => uploadTerminalImage(api, `${p}/section-${i}-${other.scheme}`, img)) : null
                }),
              })
              try {
                const uploaded = uploadCtx && upAltSpan
                  ? await uploadCtx.run({ dispatchId, ord, parentId: upAltSpan.id }, uploadAlt)
                  : await uploadAlt()
                upAltOutcome = "ok"
                return uploaded
              } catch (e) {
                upAltOutcome = outcomeOf(e)
                throw e
              } finally {
                if (upAltSpan) upAltSpan.end(upAltOutcome)
              }
            } catch (e) {
              if (e instanceof JobGoneError) throw e
              const reason = (e as Error).message.split("\n")[0] ?? String(e)
              log(`  ${other.scheme} scheme not uploaded:`, reason)
              if (desktopObs) desktopObs.observer.onEvent?.({ type: "optional_loss", dispatchId, ord, what: `${other.scheme} scheme`, reason })
              return undefined
            }
          }
          // Blank: nothing on the page but one flat color, and either files it needed failed to load or the page holds no text or picture.
          // A real minimal page has text, which no flat shot has. Truncated: the page is taller than the shot.
          const warnings: PageWarning[] = []
          if ((failedLoads > 0 || empty) && await isFlat(desktopShot.buf)) warnings.push("blank")
          if (desktopShot.truncated) warnings.push("truncated")
          if (inPanel) warnings.push("panel")
          if (!isComplete) warnings.push("partial")
          if (features.has("incomplete") && (incomplete || mobileIncomplete) && !warnings.includes("blank")) warnings.push("incomplete")
          const stylesKey = styles ? await uploadText(api, `${p}/styles.json`, JSON.stringify(styles), "application/json", features.has("gzip")) : null
          const collectPageAssets = async (): Promise<Pick<PageUpload, "assets" | "assetsStatus">> => {
            if (!features.has("assets")) return {}
            if (assetBudget.remaining <= 0 && !assetWatch) return { assets: [], assetsStatus: "limit" }
            if (!builtAssets) return {}
            const upAssetSpan = desktopObs ? desktopObs.observer.startSpan({ phase: "upload_assets", dispatchId, ord, viewport: "desktop", parentId: upSpan!.id }) : undefined
            let upAssetOutcome: SpanOutcome = "error"
            try {
              const built = builtAssets
              builtAssets = null
              const { assets, status } = uploadCtx && upAssetSpan
                ? await uploadCtx.run({ dispatchId, ord, parentId: upAssetSpan.id }, () => uploadPageAssets(api, `${prefix}/`, built, assetBudget, tick, signal))
                : await uploadPageAssets(api, `${prefix}/`, built, assetBudget, tick, signal)
              upAssetOutcome = "ok"
              return { assets, assetsStatus: status }
            } catch (e) {
              upAssetOutcome = outcomeOf(e)
              if (e instanceof JobGoneError) throw e
              const reason = (e as Error).message.split("\n")[0] ?? String(e)
              log("  assets not saved:", reason)
              if (desktopObs) desktopObs.observer.onEvent?.({ type: "optional_loss", dispatchId, ord, what: "assets", reason })
              return {}
            } finally {
              if (upAssetSpan) upAssetSpan.end(upAssetOutcome)
            }
          }
          const pageAssets = await collectPageAssets()
          const desktopOut = await encodeTerminalImage(desktopShot.buf, { webp: useWebp, kind: "full" })
          const mobileOut = mobileShot ? await encodeTerminalImage(mobileShot.buf, { webp: useWebp, kind: "full" }) : null
          const upload: PageUpload = {
            url,
            path,
            title: pageMeta.title,
            ord,
            desktopKey: await uploadTerminalImage(api, `${p}/desktop`, desktopOut),
            desktopThumbKey: await uploadTerminalImage(api, `${p}/desktop-thumb`, desktopThumb),
            desktopWidth: desktopOut.width,
            desktopHeight: desktopOut.height,
            mobileKey: mobileOut ? await uploadTerminalImage(api, `${p}/mobile`, mobileOut) : null,
            mobileThumbKey: mobileThumb ? await uploadTerminalImage(api, `${p}/mobile-thumb`, mobileThumb) : null,
            mobileWidth: mobileOut?.width ?? null,
            mobileHeight: mobileOut?.height ?? null,
            snapshotKey: html == null ? null : await uploadText(api, `${p}/snapshot.html`, html, "text/html; charset=utf-8", features.has("gzip")),
            stylesKey,
            stylesSummary: styles && stylesKey && features.has("style-parts") ? await uploadStyleParts(api, stylesKey, styles) : undefined,
            tokens: styles?.tokens ?? null,
            sections: await uploadSections(),
            altScheme: await uploadOtherScheme(),
            ...(warnings.length ? { warnings } : {}),
            ...(isComplete ? {} : { partial: true as const }),
            ...(chain ? { finalUrl: chain.finalUrl, ...(chain.redirects.length ? { redirects: chain.redirects } : {}) } : {}),
            ...(landing ? { landing } : {}),
            ...(text ? { text: { ...text, headings: pageMeta.headings ?? [], siteName: landing && landing !== "locale" ? null : pageMeta.siteName ?? null, orgName: landing && landing !== "locale" ? null : pageMeta.orgName ?? null, description: pageMeta.description ?? null } } : {}),
            ...pageAssets,
            animations,
            // Saved with the page, so a crawl whose agent dies is resumed from its last saved page.
            state: { ...checkpoint(), captured: captured + 1, tokens: styles ? mergeTokens([...allTokens, styles.tokens]) : mergeTokens(allTokens) },
          }
          if (pageObs) {
            const uniqueLive = new Set(liveClips.filter(Boolean))
            const reusedKeys = new Set<string>()
            for (const clip of uniqueLive) {
              if (clip?.kind === "reused") reusedKeys.add(clip.source.key)
            }
            pageObs.upload = upload
            pageObs.liveClipsAttempted = uniqueLive.size
            pageObs.reusedLiveKeys = reusedKeys.size ? reusedKeys : null
            pageObs.inViewPatches = inView?.patches.length ?? 0
            pageObs.mobileInViewPatches = mobilePatches
          }
          network?.assertAllowed()
          guardState?.assertHealthy()
          if (!isComplete) signal.throwIfAborted()
          if ((await api.addPage(job.id, upload))?.kept) {
            pageStatus = "kept"
            pageOutcome = "partial"
            throw new Error(PARTIAL_KEPT)
          }
          for (const [sig, clip] of newClips) liveSeen.set(sig, clip)
          coverKey ??= upload.desktopThumbKey
          if (styles) allTokens.push(styles.tokens)
          captured++
          unreachable = 0
          titles.set(url, pageMeta.title)
          const landed = chain ? normalize(chain.finalUrl, root) : null
          if (landed && landed !== url && !titles.has(landed)) titles.set(landed, pageMeta.title)
          pageStatus = "saved"
          pageOutcome = isComplete ? "ok" : "partial"
          upOutcome = isComplete ? "ok" : "partial"
          log(`  ✓ ${path} (${animations.length} recordings, ${upload.sections?.length ?? 0} sections, ${new Set(liveClips.filter(Boolean)).size} live clips${other ? `, ${other.scheme} scheme` : ""}${inView?.patches.length ? `, ${inView.patches.length} in-view patches` : ""}${mobilePatches ? `, ${mobilePatches} mobile in-view patches` : ""}${pageAssets.assets ? `, ${pageAssets.assets.length} assets${pageAssets.assetsStatus === "limit" ? " (asset storage full)" : ""}` : ""}${warnings.length ? `, ${warnings.join(" and ")}` : ""})`)
        }
        try {
          if (uploadCtx && upSpan) {
            await uploadCtx.run({ dispatchId, ord, parentId: upSpan.id }, runUpload)
          } else {
            await runUpload()
          }
        } catch (error) {
          upOutcome = pageStatus === "kept" ? "partial" : outcomeOf(error)
          throw error
        } finally {
          if (upSpan) upSpan.end(upOutcome)
        }
      }
      return { enrich, upload, assetWatch, snapshotStages }
    }
    try {
      const page = await Promise.race([deadline.expiry, prepare()])
      if (!page) continue
      let details: Details | null = null
      let saveInput: SaveInput
      try {
        details = await Promise.race([deadline.expiry, page.enrich()])
        deadline.finish()
        saveInput = { kind: "complete", data: details }
      } catch (e) {
        // Expired just as the page finished: everything is in hand, so it is saved whole.
        if (details) {
          deadline.clear()
          saveInput = { kind: "complete", data: details }
        } else {
          if (!features.has("partial") || account || interrupted() || e instanceof JobGoneError || e instanceof PrivateAddressError || e instanceof PopupGuardError || Boolean(guardState?.fatal()) || e instanceof SignInAgainError || e instanceof SnipUnreachableError) throw e
          // Taken now: work that was cut off may still be running, and nothing it finishes later is saved.
          let partialStages = page.snapshotStages()
          if (observer) observer.onEvent?.({ type: "page_error", dispatchId, ord, stage: "enrich", outcome: outcomeOf(e, "partial"), reason: String(e).split("\n")[0] ?? String(e) })
          // A stage that failed on its own leaves the mobile page running: it is waited for, within what the deadline still allows.
          if (!deadline.expired && mobileTask) {
            const settledMobile = await Promise.race([deadline.expiry, mobileTask]).catch((me) => {
              if (me instanceof PopupGuardError || guardState?.fatal()) throw guardState?.fatal() ?? me
              return null
            })
            const mobile = settledMobile ? resolveMobile(settledMobile) : page.snapshotStages().mobile
            partialStages = Object.freeze({ ...partialStages, mobile })
          }
          deadline.clear()
          await page.assetWatch?.finish(0)
          await within(TEARDOWN_MS, Promise.allSettled([pageScope.closeAll(e instanceof Error ? e : undefined), disposeOwner(pageRenderer)]))
          log(`  ! ${path} saving what was captured as a partial page: ${String(e).split("\n")[0]}`)
          saveInput = { kind: "partial", data: partialStages }
        }
      }
      network?.assertAllowed()
      guardState?.assertHealthy()
      if (saveInput.kind === "partial") signal.throwIfAborted()
      // Partial uploads get a fresh owner, never the cancelled/disposed enrichment helper.
      const uploadOwner = saveInput.kind === "complete" ? pageRenderer : (uploadRenderer = createOwner())
      await page.upload(saveInput, uploadOwner)
    } catch (e) {
      network?.assertAllowed()
      if (e instanceof JobGoneError || e instanceof PrivateAddressError) {
        pageOutcome = e instanceof JobGoneError ? "cancelled" : "error"
        pageStatus = e instanceof JobGoneError ? "interrupted" : "failed"
        throw e
      }
      if (e instanceof PopupGuardError || guardState?.fatal()) {
        pageOutcome = "error"
        pageStatus = "failed"
        throw guardState?.fatal() ?? e
      }
      if (interrupted()) {
        // Cut off by a stop or a lost browser: not a failure. The page goes back to the front of the queue for the resume. Its ord
        // stays taken in `visited`, as the cut-off attempt may have saved files, or the page itself.
        pageOutcome = "cancelled"
        pageStatus = "interrupted"
        log(`  - ${path} interrupted, left for the resume`)
        queue.unshift(url)
        continue
      }
      // Snip, not the site, failed: the page is captured again like an interrupted one, a few times in a row at most.
      if (e instanceof SnipUnreachableError) {
        pageOutcome = "error"
        pageStatus = "interrupted"
        if (++unreachable > UNREACHABLE_RETRIES) throw e
        log(`  - ${path} not saved (${e.message.split("\n")[0]}), trying it again`)
        queue.unshift(url)
        continue
      }
      if (!isKeptPage()) {
        pageOutcome = outcomeOf(e)
        pageStatus = "failed"
      }
      if (observer && !isKeptPage()) {
        observer.onEvent?.({ type: "page_error", dispatchId, ord, stage: "page", outcome: pageOutcome, reason: (e as Error).message.split("\n")[0] ?? String(e) })
      }
      if (e instanceof InitialPageHttpError || e instanceof SignInAgainError || e instanceof BotCheckError || (e instanceof NotAPageError && url === start) || (account && (e as Error).message === NOT_A_GOOGLE_PAGE)) throw e
      failures++
      if (url === start) startError = e
      log(`  ✗ ${url}: ${(e as Error).message.split("\n")[0]}`)
      if (captured === 0 && job.mode === "single") throw e
      if (failures > Math.max(5, job.maxPages)) throw e
    } finally {
      void pageAssetWatch.current?.finish(0)
      const closeScope = pageScope.closeAll()
      deadline.clear()
      // Closing a page ends every call still waiting on it, an unresponsive one included. Nothing here waits on that for long: the next page must not.
      const tdSpan = observer ? observer.startSpan({ phase: "teardown", dispatchId, ord, viewport: "job", parentId: pageSpan!.id }) : undefined
      try {
        await within(TEARDOWN_MS, Promise.allSettled([closeScope, disposeOwner(uploadRenderer), disposeOwner(pageRenderer)]))
        // A desktop failure closes the mobile page above, which ends its task.
        await within(TEARDOWN_MS, mobileTask)
      } finally {
        if (tdSpan) tdSpan.end("ok")
      }
      if (observer && pageObs) {
        observer.onEvent?.(buildPageCoverage({
          dispatchId,
          ord,
          url,
          path,
          status: pageStatus,
          skipReason: pageObs.skipReason,
          finalUrl: pageObs.finalUrl,
          redirectCount: pageObs.redirectCount,
          landing: pageObs.landing,
          upload: pageObs.upload,
          liveClipsAttempted: pageObs.liveClipsAttempted,
          reusedLiveKeys: pageObs.reusedLiveKeys,
          stats: pageObs.stats,
          inViewPatches: pageObs.inViewPatches,
          mobileInViewPatches: pageObs.mobileInViewPatches,
        }))
      }
      if (pageSpan) pageSpan.end(pageOutcome)
    }
  }

  network?.assertAllowed()
  guardState?.assertHealthy()
  if (!captured) throw stopped ? new Error(STOPPED_EMPTY) : startError ?? new Error("No pages could be captured")
  const drainSpan = observer ? observer.startSpan({ phase: "final_drain", dispatchId: null, ord: null, viewport: "job", parentId: null }) : undefined
  let drainOutcome: SpanOutcome = "error"
  try {
    await iconTask
    drainOutcome = "ok"
  } catch (error) {
    drainOutcome = outcomeOf(error)
    throw error
  } finally {
    if (drainSpan) drainSpan.end(drainOutcome)
  }
  const completeSpan = observer ? observer.startSpan({ phase: "complete", dispatchId: null, ord: null, viewport: "job", parentId: null }) : undefined
  let completeOutcome: SpanOutcome = "error"
  try {
    await api.complete(job.id, {
      title: meta?.title ?? null,
      description: meta?.description ?? null,
      // The saved icon's key, or the site's icon URL when it isn't saved (the Worker keeps only a key; an older one keeps the URL).
      favicon: meta?.favicon ?? null,
      // A resumed crawl already has its cover from its first page; null keeps it.
      coverKey: resume?.captured ? null : coverKey,
      tokens: mergeTokens(allTokens),
    })
    completeOutcome = "ok"
  } catch (error) {
    completeOutcome = outcomeOf(error)
    throw error
  } finally {
    if (completeSpan) completeSpan.end(completeOutcome)
  }
  const skipped = network?.skipped() ?? []
  log(`[${job.id}] done: ${captured} page(s)${skipped.length ? `, without what it asked of ${skipped.join(", ")} (a private address, or blocked by this network)` : ""}`)
}

/** For tests only. */
export const fullPageShotForTest = (page: PwPage) => fullPageShot(page, 1)
export const HOLD_RESIZE_FOR_TEST = HOLD_RESIZE_JS
export const OBSERVED_FOR_TEST = OBSERVED_JS
export const likelyInViewForTest = likelyInView
export const fullPageShotAtForTest = fullPageShot
export const loadForTest = load
export const screenshotForTest = screenshot
export const sitemapUrlsForTest = sitemapUrls
export const storeIconForTest = storeIcon
export const buildSnapshotForTest = buildSnapshot
export const recordHoversForTest = recordHovers
export const FONT_BUDGET_FOR_TEST = FONT_BUDGET
