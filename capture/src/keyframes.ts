import type { AnimationFrame, KeyFrame, KeyFrameEvent, KeyFrameHover, KeyFrames, MotionBox, MotionEntry } from "../../web/shared/types"

// Key frames: a recording dissected into the few frames worth looking at, what moves in them and where, so a model can
// understand a long scroll video from one sheet and a paragraph. Pure pixel arithmetic on grayscale frames; the caller
// decodes the recording (keyframes-agent.ts). Scroll recordings are compared after following the scroll: what still
// differs moves on its own, what differs only because it stayed put is fixed on screen.

/** Bump when the analysis changes enough that stored key frames should be worked out again. */
export const KEY_FRAMES_VERSION = 1

export interface GrayFrames {
  width: number
  height: number
  /** One byte per pixel, row by row. */
  frames: Uint8Array[]
  /** When each frame shows, ms from the start of the recording. */
  ms: number[]
}

export interface Analysis {
  keyFrames: Omit<KeyFrames, "version" | "probe" | "sheet">
}

export interface AnalyzeOptions {
  /** CSS px per analysis px. */
  cssPerPx: number
  /** Recording px per analysis px, for the boxes drawn on the sheet. */
  recPerPx: number
  /** The sampled stills from the recording's metadata (phases and scroll offsets). */
  stills: AnimationFrame[]
  motion: MotionEntry[] | null
}

const DIFF = 28 // gray levels that count as a change, well above VP9's noise on flat colour
const SAME = 8 // gray levels within which a pixel counts as unchanged
const WINDOW = 3 // frames apart that scroll frames are compared: slow motion adds up, encoder flicker doesn't
const MAX_EVENTS = 8
const MAX_KEY_FRAMES = 9

type Box = MotionBox
const right = (b: Box) => b[0] + b[2]
const bottom = (b: Box) => b[1] + b[3]
const union = (a: Box, b: Box): Box => {
  const x = Math.min(a[0], b[0])
  const y = Math.min(a[1], b[1])
  return [x, y, Math.max(right(a), right(b)) - x, Math.max(bottom(a), bottom(b)) - y]
}
const overlap = (a: Box, b: Box, slack = 0) =>
  a[0] - slack < right(b) && b[0] - slack < right(a) && a[1] - slack < bottom(b) && b[1] - slack < bottom(a)
const area = (b: Box) => Math.max(0, b[2]) * Math.max(0, b[3])
const intersection = (a: Box, b: Box) => area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(right(a), right(b)) - Math.max(a[0], b[0]), Math.min(bottom(a), bottom(b)) - Math.max(a[1], b[1])])
const scale = (b: Box, k: number): Box => [Math.round(b[0] * k), Math.round(b[1] * k), Math.round(b[2] * k), Math.round(b[3] * k)]

/**
 * Connected regions of a pixel mask, found on a grid of `cell`-px cells so speckle drops out. A cell counts when a
 * quarter of its pixels are set; neighbouring cells one apart join. Returns boxes in pixels with their cell counts.
 */
export function regions(mask: Uint8Array, width: number, height: number, cell: number, minCells = 2) {
  const gw = Math.ceil(width / cell)
  const gh = Math.ceil(height / cell)
  const on = new Uint8Array(gw * gh)
  const need = Math.max(1, (cell * cell) >> 2)
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let n = 0
      for (let y = gy * cell; y < Math.min(height, (gy + 1) * cell); y++) {
        const row = y * width
        for (let x = gx * cell; x < Math.min(width, (gx + 1) * cell); x++) n += mask[row + x]!
      }
      if (n >= need) on[gy * gw + gx] = 1
    }
  }
  const seen = new Uint8Array(gw * gh)
  const out: { box: Box; cells: number }[] = []
  const stack: number[] = []
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || seen[start]) continue
    let x0 = gw, y0 = gh, x1 = 0, y1 = 0, cells = 0
    stack.push(start)
    seen[start] = 1
    while (stack.length) {
      const i = stack.pop()!
      const gx = i % gw
      const gy = (i - gx) / gw
      cells++
      x0 = Math.min(x0, gx); y0 = Math.min(y0, gy); x1 = Math.max(x1, gx); y1 = Math.max(y1, gy)
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = gx + dx
          const ny = gy + dy
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue
          const j = ny * gw + nx
          if (on[j] && !seen[j]) { seen[j] = 1; stack.push(j) }
        }
      }
    }
    if (cells < minCells) continue
    const box: Box = [x0 * cell, y0 * cell, Math.min(width, (x1 + 1) * cell) - x0 * cell, Math.min(height, (y1 + 1) * cell) - y0 * cell]
    out.push({ box, cells })
  }
  return out
}

/** How far the page scrolled between two frames, in analysis px: the shift that lines most rows up. */
export function scrollShift(a: Uint8Array, b: Uint8Array, width: number, height: number, maxShift: number) {
  let best = 0
  let bestErr = Infinity
  const rows: number[] = []
  for (let dy = 0; dy <= Math.min(maxShift, height - 8); dy++) {
    rows.length = 0
    for (let y = 0; y < height - dy; y += 2) {
      const ra = (y + dy) * width
      const rb = y * width
      let sum = 0
      for (let x = 0; x < width; x += 2) sum += Math.abs(a[ra + x]! - b[rb + x]!)
      rows.push(sum)
    }
    rows.sort((p, q) => p - q)
    const err = rows[rows.length >> 1]! / Math.ceil(width / 2)
    if (err < bestErr - 0.05) { bestErr = err; best = dy }
  }
  return best
}

const camel = (p: string) => p.trim().replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())

/** Motion words for one logged animation, from the properties it animated and the transform functions it used. */
export function entryTags(e: MotionEntry): string[] {
  const props = new Set([...(e.property ?? "").split(/,\s*/), ...e.keyframes.flatMap((k) => Object.keys(k))].map(camel).filter((p) => p && p !== "offset" && p !== "easing"))
  const values = e.keyframes.flatMap((k) => Object.values(k)).join(" ")
  const tags = new Set<string>()
  for (const p of props) {
    if (p === "opacity") tags.add("fade")
    else if (p === "translate") tags.add("slide")
    else if (p === "scale") tags.add("scale")
    else if (p === "rotate") tags.add("rotate")
    else if (p === "transform") {
      if (/translate/.test(values)) tags.add("slide")
      if (/scale/.test(values)) tags.add("scale")
      if (/rotate/.test(values)) tags.add("rotate")
      if (!/translate|scale|rotate/.test(values)) tags.add("slide")
    } else if (p === "clip-path" || p.startsWith("mask")) tags.add("reveal")
    else if (/(^|-)color$|^fill$|^stroke$|^box-shadow$|^background$/.test(p)) tags.add("color")
    else if (p === "filter" || p === "backdrop-filter") tags.add("blur")
  }
  return [...tags]
}

/** A sampled spring's linear() runs to hundreds of characters: name it by its stop count instead. */
export const shortEasing = (easing: string) =>
  easing.length <= 48 ? easing : /^linear\(/.test(easing) ? `linear(${easing.split(",").length} stops)` : `${easing.slice(0, 45)}…`

/** "opacity 0→1 500ms ease-out" for the entry's first animated property. */
export function entryText(e: MotionEntry) {
  const props = [...new Set(e.keyframes.flatMap((k) => Object.keys(k)).filter((p) => p !== "offset" && p !== "easing"))]
  const p = props[0]
  const first = p ? e.keyframes.find((k) => p in k)?.[p] : undefined
  const last = p ? [...e.keyframes].reverse().find((k) => p in k)?.[p] : undefined
  const change = p && first !== undefined && last !== undefined && first !== last ? `${camel(p)} ${first}→${last}` : (e.property ?? e.type)
  return `${change} ${e.durationMs}ms ${shortEasing(e.easing)}`.slice(0, 160)
}

const mean = (frame: Uint8Array, width: number, b: Box) => {
  let sum = 0
  let n = 0
  for (let y = b[1]; y < bottom(b); y++) for (let x = b[0]; x < right(b); x++) { sum += frame[y * width + x]!; n++ }
  return n ? sum / n : 0
}

/**
 * The page's scroll offset at each frame, in CSS px. The recorder scrolls a fixed step per frame and the stills note
 * the real offset at a few frames; when they agree with the step, the step is trusted (a pinned section that fills
 * the screen shows no movement, yet the page scrolls). Otherwise what the pixels moved is stretched to fit the stills.
 */
export function pageOffsets(seen: number[], stills: AnimationFrame[], n: number): number[] {
  const anchors = stills
    .filter((s) => s.scrollY != null && s.sourceIndex >= 0 && s.sourceIndex < n)
    .map((s) => ({ i: s.sourceIndex, y: s.scrollY! }))
    .sort((a, b) => a.i - b.i)
  if (anchors.length < 2) return seen
  const ratios = anchors.filter((a) => a.i > 0).map((a) => a.y / a.i).sort((a, b) => a - b)
  const step = ratios[ratios.length >> 1]!
  const last = anchors.at(-1)!
  if (step > 0 && anchors.every((a) => Math.abs(Math.min(a.i * step, last.y) - a.y) <= step * 1.5)) {
    return Array.from({ length: n }, (_, i) => Math.round(Math.min(i * step, last.y)))
  }
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const k = anchors.findIndex((a) => a.i > i)
    const lo = k <= 0 ? anchors[Math.max(0, k === -1 ? anchors.length - 1 : 0)]! : anchors[k - 1]!
    const hi = k === -1 || k === 0 ? null : anchors[k]!
    if (!hi) { out.push(Math.max(0, lo.y + seen[i]! - seen[lo.i]!)); continue }
    const span = seen[hi.i]! - seen[lo.i]!
    out.push(Math.round(span > 0 ? lo.y + ((seen[i]! - seen[lo.i]!) * (hi.y - lo.y)) / span : lo.y + ((i - lo.i) * (hi.y - lo.y)) / (hi.i - lo.i)))
  }
  return out
}
interface Track { first: number; last: number; box: Box; energy: number; peak: number; peakCells: number; screen: Map<number, Box> }

export function analyzeScroll(g: GrayFrames, o: AnalyzeOptions): Analysis {
  const { width: W, height: H, frames } = g
  const n = frames.length
  const step = 40 / o.cssPerPx
  const maxShift = Math.ceil(step * 2) + 4
  const shift = [0]
  for (let i = 1; i < n; i++) shift.push(scrollShift(frames[i - 1]!, frames[i]!, W, H, maxShift))
  const y: number[] = []
  shift.reduce((sum, d, i) => (y[i] = sum + d), 0)
  // y follows what the pixels did; at, the page's real scroll offset (in analysis px), which a pinned section hides.
  const at = pageOffsets(y.map((v) => v * o.cssPerPx), o.stills, n).map((v) => v / o.cssPerPx)

  // Fixed on screen: changes when the page is followed, unchanged when it isn't.
  const fixedCount = new Uint16Array(W * H)
  let moving = 0
  for (let i = 1; i < n; i++) {
    const d = shift[i]!
    if (!d) continue
    moving++
    const a = frames[i - 1]!
    const b = frames[i]!
    for (let r = 0; r < H - d; r++) {
      const ra = (r + d) * W
      const rb = r * W
      for (let x = 0; x < W; x++) {
        if (Math.abs(a[ra + x]! - b[rb + x]!) > DIFF && Math.abs(a[rb + x]! - b[rb + x]!) <= SAME) fixedCount[rb + x]!++
      }
    }
  }
  const fixedMask = new Uint8Array(W * H)
  for (let p = 0; p < fixedMask.length; p++) fixedMask[p] = moving && fixedCount[p]! > moving * 0.3 ? 1 : 0
  const cell = 4
  const fixed = regions(fixedMask, W, H, cell, 4).map((r) => r.box)

  const tracks: Track[] = []
  const mask = new Uint8Array(W * H)
  for (let i = 1; i < n; i++) {
    const j = Math.max(0, i - WINDOW)
    const d = y[i]! - y[j]!
    if (d >= H) continue
    mask.fill(0)
    const b = frames[i]!
    // Rows the window's frame never showed at this offset are compared with the previous frame instead.
    const d1 = shift[i]!
    for (let r = 0; r < H - d1; r++) {
      const near = r >= H - d
      const a = near ? frames[i - 1]! : frames[j]!
      const dd = near ? d1 : d
      const ra = (r + dd) * W
      const rb = r * W
      for (let x = 0; x < W; x++) {
        const p = rb + x
        if (fixedMask[p] || Math.abs(a[ra + x]! - b[p]!) <= DIFF) continue
        if (dd && Math.abs(a[p]! - b[p]!) <= SAME) continue
        mask[p] = 1
      }
    }
    for (const { box, cells } of regions(mask, W, H, cell)) {
      if (fixed.some((f) => intersection(f, box) > area(box) * 0.6)) continue
      const doc: Box = [box[0], box[1] + at[i]!, box[2], box[3]]
      const t = tracks.find((t) => i - t.last <= WINDOW && overlap(t.box, doc, 6))
      if (t) {
        t.box = union(t.box, doc)
        t.last = i
        t.energy += cells
        t.screen.set(i, t.screen.has(i) ? union(t.screen.get(i)!, box) : box)
        if (cells > t.peakCells) { t.peakCells = cells; t.peak = i }
      } else tracks.push({ first: i, last: i, box: doc, energy: cells, peak: i, peakCells: cells, screen: new Map([[i, box]]) })
    }
  }

  const css = o.cssPerPx
  const viewportCss = H * css
  const kept = tracks
    .filter((t) => t.energy >= 8 && (t.last > t.first || t.peakCells >= 6))
    .sort((a, b) => b.energy - a.energy)
    .slice(0, MAX_EVENTS)
    .sort((a, b) => a.first - b.first)
  const motion = o.motion ?? []
  const boxed = motion.some((e) => e.box)
  const events: KeyFrameEvent[] = kept.map((t) => {
    const screens = [...t.screen.values()]
    const centres = screens.map((b) => b[1] + b[3] / 2)
    const scrolled = at[t.last]! - at[t.first]!
    // Pinned when it keeps its place on screen rather than in the page while the page scrolls.
    const docCentres = [...t.screen.entries()].map(([i, b]) => b[1] + b[3] / 2 + at[i]!)
    const spread = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) }
    const held = spread(centres) < spread(docCentres) * 0.5
    const pinned = t.last - t.first >= 4 && scrolled >= H * 0.3 && held
    const screenBox = screens.reduce(union)
    const sy: [number, number] = [Math.round(at[t.first]! * css), Math.round(at[t.last]! * css)]
    const box = scale(pinned ? screenBox : t.box, css)
    let matched: { i: number; score: number }[] = []
    motion.forEach((e, i) => {
      if (e.scrollY < sy[0] - viewportCss || e.scrollY > sy[1] + viewportCss) return
      if (boxed) {
        if (!e.box) return
        const target = e.position === "fixed" ? scale(screenBox, css) : scale(t.box, css)
        if (!overlap(e.box, target, 40)) return
        matched.push({ i, score: intersection(e.box, target) + 1 })
      } else matched.push({ i, score: -Math.abs(e.scrollY - sy[0]) })
    })
    matched = matched.sort((a, b) => b.score - a.score).slice(0, boxed ? 4 : 3)
    const tags = new Set(matched.flatMap((m) => entryTags(motion[m.i]!)))
    if (pinned) tags.add("pinned")
    if (!matched.length && o.motion) tags.add("pixel-only")
    return {
      kind: pinned ? "pinned" : "animates",
      scrollY: sy,
      box,
      frames: [t.first, t.last],
      peakFrame: t.peak,
      tags: [...tags],
      motion: matched.map((m) => m.i).sort((a, b) => a - b),
      matchedBy: matched.length ? (boxed ? "box" : "scroll") : null,
    }
  })

  // Key frames: the start and end, each event at its peak (strongest first), then the frame before each began.
  const roles = new Map<number, string>([[0, "start"]])
  if (n > 1) roles.set(n - 1, "end")
  const byEnergy = events.map((e, k) => ({ e, k, energy: kept[k]!.energy })).sort((a, b) => b.energy - a.energy)
  for (const { e, k } of byEnergy) {
    if (roles.size >= MAX_KEY_FRAMES) break
    roles.set(e.peakFrame, `${e.kind === "pinned" ? "pinned" : "event"} ${k + 1} at its peak`)
  }
  for (const { e, k } of byEnergy) {
    if (roles.size >= MAX_KEY_FRAMES) break
    const before = Math.max(0, e.frames[0] - WINDOW)
    if (!roles.has(before)) roles.set(before, `before event ${k + 1}`)
  }
  const indexes = [...roles.keys()].sort((a, b) => a - b)
  const keyFrames: KeyFrame[] = indexes.map((i) => ({
    index: i,
    ms: Math.round(g.ms[i] ?? 0),
    role: roles.get(i)!,
    scrollY: Math.round(at[i]! * css),
    boxes: kept.flatMap((t) => {
      const b = t.screen.get(i)
      return b && i >= t.first && i <= t.last ? [scale(b, o.recPerPx)] : []
    }),
  }))

  const fixedCss = fixed.map((b) => scale(b, css))
  const tags = new Set(events.flatMap((e) => e.tags))
  if (fixedCss.length) tags.add("sticky")
  const pageCss = Math.round((at[n - 1]! + H) * css)
  const describe = (e: KeyFrameEvent) => {
    const where = e.kind === "pinned"
      ? `a part of the screen at y ${e.box[1]}–${bottom(e.box)} stays pinned while the page scrolls ${e.scrollY[0]}–${e.scrollY[1]} and its contents change`
      : `page y ${e.box[1]}–${bottom(e.box)}, x ${e.box[0]}–${right(e.box)} changes while scrollY is ${e.scrollY[0]}–${e.scrollY[1]}`
    const what = e.motion.length ? ` (${entryText(motion[e.motion[0]!]!)})` : o.motion ? " (not in the motion log: script, canvas or video)" : ""
    return where + what
  }
  let summary = `Scroll recording through ${pageCss} CSS px of page in ${n - 1} steps.`
  if (fixedCss.length) summary += ` ${fixedCss.length} part${fixedCss.length > 1 ? "s stay" : " stays"} fixed on screen while scrolling (e.g. y ${fixedCss[0]![1]}–${bottom(fixedCss[0]!)}, x ${fixedCss[0]![0]}–${right(fixedCss[0]!)}).`
  summary += events.length
    ? ` ${events.length} region${events.length > 1 ? "s change" : " changes"} beyond plain scrolling: ${events.slice(0, 3).map(describe).join("; ")}${events.length > 3 ? "; more under events" : ""}.`
    : " Nothing changes beyond plain scrolling."
  return { keyFrames: { summary: summary.slice(0, 2_000), tags: [...tags], frames: keyFrames, fixed: fixedCss, events } }
}

export function analyzeHover(g: GrayFrames, o: AnalyzeOptions): Analysis {
  const { width: W, height: H, frames } = g
  const n = frames.length
  const ms = g.ms.map(Math.round)
  const rest = frames[0]!
  const change = (f: Uint8Array) => {
    let sum = 0
    for (let p = 0; p < f.length; p++) sum += Math.abs(f[p]! - rest[p]!)
    return sum / f.length
  }
  const d = frames.map(change)
  // The pointer leaves after the hold: the recording pauses there, so the longest gap between frames, after the last
  // hold still where the stills say so, is where leaving starts.
  const holdMs = Math.max(-1, ...o.stills.filter((s) => s.phase === "hold" || s.phase === "enter").map((s) => s.playbackMs))
  let leave0 = n
  let gap = 0
  for (let i = 2; i < n; i++) {
    const g2 = ms[i]! - ms[i - 1]!
    if (ms[i - 1]! >= holdMs - 1 && g2 > gap) { gap = g2; leave0 = i }
  }
  if (gap < 150) leave0 = n
  const hold = Math.max(1, leave0 - 1)
  const level = d[hold] ?? 0
  const roles = new Map<number, string>([[0, "rest"]])
  const firstAt = (from: number, to: number, ok: (v: number) => boolean) => { for (let i = from; i < to; i++) if (ok(d[i]!)) return i; return -1 }
  const entering = level > 0.5 ? firstAt(1, leave0, (v) => v >= 0.5 * level) : -1
  const settle = level > 0.5 ? firstAt(1, leave0, (v) => v >= 0.9 * level) : -1
  if (entering > 0) roles.set(entering, "entering")
  if (settle > 0) roles.set(settle, "hover state reached")
  if (n > 1) roles.set(hold, roles.has(hold) ? roles.get(hold)! : "hover state")
  let transient = -1
  if (leave0 < n) {
    for (let i = leave0; i < n; i++) if (d[i]! > Math.max(1.5 * level, 2) && (transient < 0 || d[i]! > d[transient]!)) transient = i
    if (transient >= 0) roles.set(transient, "while leaving")
    const out = firstAt(leave0, n, (v) => v <= 0.5 * level)
    if (out >= 0 && !roles.has(out)) roles.set(out, "leaving")
    if (!roles.has(n - 1)) roles.set(n - 1, "end")
  }
  const cell = Math.max(2, Math.round(W / 48))
  const maskOf = (f: Uint8Array) => {
    const m = new Uint8Array(W * H)
    let changed = 0
    for (let p = 0; p < m.length; p++) if (Math.abs(f[p]! - rest[p]!) > 24) { m[p] = 1; changed++ }
    return { m, changed }
  }
  const held = maskOf(frames[hold]!)
  const found = regions(held.m, W, H, cell, 1).sort((a, b) => area(b.box) - area(a.box)).slice(0, 4)
  const regionList = found.map(({ box }) => {
    const delta = mean(frames[hold]!, W, box) - mean(rest, W, box)
    return { box: scale(box, o.cssPerPx), change: (delta < -6 ? "darker" : delta > 6 ? "lighter" : "recoloured") as "darker" | "lighter" | "recoloured" }
  })
  const leaveBoxes = transient >= 0 ? regions(maskOf(frames[transient]!).m, W, H, cell, 1).map((r) => r.box) : []
  const peak = Math.max(...d)
  const motion = o.motion ?? []
  const hover: KeyFrameHover = {
    changed: Math.round((held.changed / (W * H)) * 1000) / 1000,
    regions: regionList,
    settledMs: settle > 0 ? ms[settle]! - ms[0]! : null,
    returnsToRest: (d[n - 1] ?? 0) <= 0.15 * Math.max(peak, 1),
    leaveTransient: leaveBoxes.length ? leaveBoxes.slice(0, 3).map((b) => scale(b, o.cssPerPx)) : null,
    motion: motion.slice(0, 6).map((_, i) => i),
  }
  const indexes = [...roles.keys()].sort((a, b) => a - b).slice(0, MAX_KEY_FRAMES)
  const keyFrames: KeyFrame[] = indexes.map((i) => ({
    index: i,
    ms: ms[i]!,
    role: roles.get(i)!,
    scrollY: null,
    boxes: i === hold ? found.map((r) => scale(r.box, o.recPerPx)) : i === transient ? leaveBoxes.map((b) => scale(b, o.recPerPx)) : [],
  }))
  const tags = new Set(motion.slice(0, 6).flatMap(entryTags))
  if (!motion.length && regionList.some((r) => r.change !== "recoloured")) tags.add("color")
  const pct = Math.round(hover.changed * 100)
  const elW = Math.round(W * o.cssPerPx)
  const elH = Math.round(H * o.cssPerPx)
  let summary = level <= 0.5 && transient < 0
    ? `Hover on a ${elW}×${elH} element: no visible change while hovered.`
    : `Hover on a ${elW}×${elH} element: ${pct}% of it changes (${regionList.map((r) => r.change).join(", ") || "barely"})`
  if (hover.settledMs != null) summary += `; the hover state shows by the ${hover.settledMs} ms frame`
  if (transient >= 0) summary += "; something larger changes while the pointer leaves"
  if (level > 0.5 || transient >= 0) summary += hover.returnsToRest ? ", and it returns to rest." : ", and it does not return to rest."
  if (motion.length) summary += ` Logged: ${motion.slice(0, 3).map(entryText).join("; ")}.`
  return { keyFrames: { summary: summary.slice(0, 2_000), tags: [...tags], frames: keyFrames, hover } }
}
