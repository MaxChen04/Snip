import { fileUrl, type PageWithRef } from "@/lib/api"
import { PAGE_SCREENS, pageScreens } from "@/components/canvas/types"

// The part of a long page the home canvas shows: its first PAGE_SCREENS screens. A capture's thumbnail holds only the
// first screen, so this is cut from the full capture once per file, decoded off the main thread, and kept in the
// browser's cache. The DOM tile and the far view draw the same copy; until it is ready they show the thumbnail.

const CACHE = "snip-page-screens-v1"
/** As wide as a capture's thumbnail, which covers the largest the lens draws a page. */
const WIDTH = 960
/** Copies cut at once: each decodes a whole capture, up to 16,000 px tall. */
const CUTTING = 2
const NOTICE_MS = 250
/** Copies kept in memory past the pages on the canvas: one feed's worth (CAP in canvas-home). */
const KEEP = 400

/** Copies shown, and copies cut since the last notice (shown with it, so every view switches together). */
const shown = new Map<string, string>()
const fresh = new Map<string, string>()
const failed = new Set<string>()
const queued = new Set<string>()
const queue: PageWithRef[] = []
const listeners = new Set<() => void>()
let cutting = 0
let version = 0
let notice: ReturnType<typeof setTimeout> | undefined

/** The copy of a page's first screens the home canvas shows, once it is ready; undefined for a page of one screen. */
export function pageScreensSrc(page: PageWithRef): string | undefined {
  const key = page.desktopKey
  if (!key || pageScreens(page) <= 1) return undefined
  const hit = shown.get(key)
  if (hit || fresh.has(key) || failed.has(key) || queued.has(key)) return hit
  queued.add(key)
  queue.push(page)
  pump()
  return undefined
}

/**
 * For useSyncExternalStore: bumps when copies become ready, at most every NOTICE_MS, so a first load re-renders the
 * canvas a few times rather than once a page.
 */
export const subscribePageScreens = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const pageScreensVersion = () => version

/** Once more than KEEP copies are held, frees those of files no longer on the canvas; they come back from the cache. */
export function keepPageScreens(keys: ReadonlySet<string>) {
  if (shown.size <= KEEP) return
  for (const [key, src] of shown) {
    if (keys.has(key)) continue
    URL.revokeObjectURL(src)
    shown.delete(key)
  }
}

function pump() {
  while (cutting < CUTTING && queue.length) {
    const page = queue.shift()!
    const key = page.desktopKey!
    cutting++
    cut(fileUrl(key)!)
      .then((blob) => {
        fresh.set(key, URL.createObjectURL(blob))
        notice ??= setTimeout(() => {
          notice = undefined
          for (const [k, src] of fresh) shown.set(k, src)
          fresh.clear()
          version++
          for (const listener of listeners) listener()
        }, NOTICE_MS)
      }, () => failed.add(key))
      .finally(() => {
        queued.delete(key)
        cutting--
        pump()
      })
  }
}

const sizeOf = (src: string) =>
  new Promise<{ w: number; h: number }>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = reject
    img.src = src
  })

async function cut(url: string): Promise<Blob> {
  const cache = typeof caches === "undefined" ? null : await caches.open(CACHE).catch(() => null)
  const hit = await cache?.match(url).catch(() => undefined)
  if (hit) return hit.blob()
  const res = await fetch(url)
  if (!res.ok) throw new Error(String(res.status))
  const file = await res.blob()
  const local = URL.createObjectURL(file)
  const size = await sizeOf(local).finally(() => URL.revokeObjectURL(local))
  const h = Math.min(size.h, Math.round((size.w * PAGE_SCREENS * 10) / 16))
  const w = Math.min(WIDTH, size.w)
  const bitmap = await createImageBitmap(file, 0, 0, size.w, h, { resizeWidth: w, resizeHeight: Math.max(1, Math.round((w * h) / size.w)), resizeQuality: "high" })
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0)
  bitmap.close()
  const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 })
  await cache?.put(url, new Response(jpeg, { headers: { "content-type": "image/jpeg" } })).catch(() => undefined)
  return jpeg
}
