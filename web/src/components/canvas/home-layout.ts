export const COLUMN = 240
export const GAP = 16
export const SITE_GAP = 72
const PITCH = COLUMN + GAP
export const PLAZA = { w: 528, h: 260 }
export type Plaza = { w: number; h: number }

export type Rect = { x: number; y: number; w: number; h: number }
/** A tile in world px. `index` points into the items passed to layoutHome; `key` is the item's. */
export type Placement = Rect & { key: string; index: number }
export type Slot = Rect & { site?: string }
export type HomeLayout = {
  tiles: Placement[]
  slots: Map<string, Slot>
}

export type HomeItem = { key: string; aspect: number; site?: string; parent?: string }

const touchesPlaza = (x: number, plaza: Plaza) =>
  plaza.w > 0 && plaza.h > 0 && Math.abs(x + COLUMN / 2) < plaza.w / 2 + COLUMN / 2 + GAP

/** The closest valid top edge in a column. */
function nearestTop(blocked: [number, number][], target: number): number {
  blocked.sort((a, b) => a[0] - b[0])
  let bottom = -Infinity
  let top = -Infinity
  for (const [lo, hi] of blocked) {
    if (lo >= bottom) {
      if (target < bottom) return bottom - target <= target - top ? bottom : top
      if (target <= lo) return target
      top = lo
    }
    bottom = Math.max(bottom, hi)
  }
  if (target >= bottom) return target
  return bottom - target <= target - top ? bottom : top
}

/** Room between two sites' discs, in world px. */
export const DISC_GAP = 120
type Disc = { x: number; y: number; r: number }

/** The radius a disc of these items needs when its columns are packed. */
const discRadius = (items: readonly HomeItem[]) =>
  Math.sqrt(items.reduce((area, item) => area + PITCH * (COLUMN / item.aspect + GAP), 0) / Math.PI) * 1.1 + COLUMN / 2

const rectDistance = (x: number, y: number, r: Rect) =>
  Math.hypot(Math.max(r.x - x, 0, x - r.x - r.w), Math.max(r.y - y, 0, y - r.y - r.h))

/** Rects (or discs, by their bounding squares) in buckets of a coarse grid, so a check visits only what is near. */
function grid<T>(bounds: (item: T) => Rect) {
  const CELL = 512
  const cells = new Map<string, T[]>()
  const span = (lo: number, hi: number) => [Math.floor(lo / CELL), Math.floor(hi / CELL)] as const
  const each = (r: Rect, fn: (key: string) => void) => {
    const [x0, x1] = span(r.x, r.x + r.w), [y0, y1] = span(r.y, r.y + r.h)
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) fn(`${cx},${cy}`)
  }
  return {
    add(item: T) {
      each(bounds(item), (key) => {
        const cell = cells.get(key)
        if (cell) cell.push(item)
        else cells.set(key, [item])
      })
    },
    some(area: Rect, test: (item: T) => boolean) {
      let hit = false
      each(area, (key) => { hit ||= !!cells.get(key)?.some(test) })
      return hit
    },
  }
}

type DiscField = {
  discs: ReturnType<typeof grid<Disc>>
  /** Every tile placed before the discs: saved and kept positions. */
  tiles: ReturnType<typeof grid<Slot>>
  /**
   * For each ring, the smallest radius the discs alone left no room for on it. Discs only accumulate, so a disc as large
   * never fits there again: the search skips the ring. This keeps a library of hundreds of one-page sites linear.
   */
  full: Map<number, number>
}

/**
 * The centre nearest the origin for a disc of radius r, clear of every other disc and of the tiles of other sites.
 * Candidates run out in rings, a little wider than tall like the screen.
 */
function placeDisc(r: number, field: DiscField, site: string | undefined): { x: number; y: number } {
  const reach = r + DISC_GAP, near = r + SITE_GAP
  for (let ring = 0; ; ring += 64) {
    if ((field.full.get(ring) ?? Infinity) <= r) continue
    const steps = ring ? Math.max(8, Math.round((2 * Math.PI * ring) / 96)) : 1
    let crowded = true
    for (let a = 0; a < steps; a++) {
      const angle = (a / steps) * 2 * Math.PI + ring * 0.01
      const x = Math.cos(angle) * ring * 1.25
      const y = Math.sin(angle) * ring * 0.85
      if (field.discs.some({ x: x - reach, y: y - reach, w: 2 * reach, h: 2 * reach }, (d) => Math.hypot(d.x - x, d.y - y) < d.r + reach)) continue
      crowded = false
      if (field.tiles.some({ x: x - near, y: y - near, w: 2 * near, h: 2 * near }, (t) => t.site !== site && rectDistance(x, y, t) < near)) continue
      return { x, y }
    }
    if (crowded) field.full.set(ring, Math.min(field.full.get(ring) ?? Infinity, r))
  }
}

/**
 * Pack each site into a disc of columns. A site whose tiles are already placed grows around them; a new site gets a
 * disc of its own, as near the middle as it fits, the largest first. Sections and recordings sit beside their page.
 * Subsequent feeds fill gaps near their own site (or parent), without shifting saved tiles.
 */
/** repacking: fixed holds only the tiles moved by hand in a library laid out in columns (see repackIntoDiscs). */
export function layoutHome(items: HomeItem[], plaza: Plaza = PLAZA, keep?: ReadonlyMap<string, Slot>, fixed?: ReadonlyMap<string, { x: number; y: number }>, repacking = false): HomeLayout {
  const slots = new Map<string, Slot>()
  const columns = new Map<number, Slot[]>()
  const centres = new Map<string | undefined, { x: number; y: number }>()
  const fresh = new Set<string | undefined>()
  const groups = new Map<string | undefined, HomeItem[]>()
  const byKey = new Map<string, HomeItem>()
  const children = new Map<string, HomeItem[]>()
  const put = (key: string, tile: Slot) => {
    slots.set(key, tile)
    const c = Math.round((tile.x + COLUMN / 2) / PITCH)
    const column = columns.get(c) ?? []
    column.push(tile)
    columns.set(c, column)
  }
  for (const item of items) {
    if (byKey.has(item.key)) continue
    byKey.set(item.key, item)
    if (item.parent) {
      const family = children.get(item.parent) ?? []
      family.push(item)
      children.set(item.parent, family)
    }
  }
  for (const item of byKey.values()) {
    const pos = fixed?.get(item.key)
    if (pos) put(item.key, { ...pos, site: item.site, w: COLUMN, h: COLUMN / item.aspect })
  }
  for (const [key, prior] of keep ?? []) {
    const item = byKey.get(key)
    if (!item || slots.has(key) || item.site !== prior.site || prior.h !== COLUMN / item.aspect) continue
    if (touchesPlaza(prior.x, plaza) && prior.y < plaza.h / 2 + GAP && prior.y + prior.h > -plaza.h / 2 - GAP) continue
    put(key, prior)
  }
  for (const item of byKey.values()) {
    if (slots.has(item.key)) continue
    const group = groups.get(item.site) ?? []
    group.push(item)
    groups.set(item.site, group)
  }

  const place = ({ key, aspect, site, parent }: HomeItem) => {
    if (slots.has(key)) return
    const previous = keep?.get(key)
    // In a site's new disc, a relative left where it was moved by hand does not pull the rest out of the disc.
    const near = (k: string) => !fresh.has(site) || !fixed?.has(k)
    const familyTile = children.get(parent ?? key)?.find((item) => item.site === site && slots.has(item.key) && near(item.key))
    const relative = (parent && near(parent) ? slots.get(parent) : undefined) ?? (familyTile ? slots.get(familyTile.key) : undefined)
    const h = COLUMN / aspect
    const anchor = previous && previous.site === site ? { ...previous, h }
      : relative && relative.site === site ? relative : undefined
    const centre = centres.get(site)
    const cx = anchor ? anchor.x + COLUMN / 2 : centre?.x ?? 0
    const cy = anchor ? anchor.y + anchor.h / 2 : centre?.y ?? 0
    const start = Math.round(cx / PITCH)
    let best = Infinity
    let bestX = 0
    let bestY = 0
    const tryColumn = (c: number) => {
      const dx = (c * PITCH - cx) ** 2
      if (dx > best) return false
      const x = c * PITCH - COLUMN / 2
      const target = cy - h / 2
      const reach = Math.sqrt(best - dx)
      const blocked: [number, number][] = []
      if (touchesPlaza(x, plaza)) blocked.push([-plaza.h / 2 - GAP - h, plaza.h / 2 + GAP])
      for (let other = c - 1; other <= c + 1; other++) {
        for (const tile of columns.get(other) ?? []) {
          const gap = tile.site === site ? GAP : SITE_GAP
          const lo = tile.y - gap - h
          const hi = tile.y + tile.h + gap
          if (lo < target + reach && hi > target - reach && Math.abs(tile.x - x) < COLUMN + gap) blocked.push([lo, hi])
        }
      }
      const y = nearestTop(blocked, target)
      const distance = dx + (y - target) ** 2
      if (distance < best) {
        best = distance
        bestX = x
        bestY = y
      }
      return true
    }
    tryColumn(start)
    for (let step = 1; ; step++) {
      const left = tryColumn(start - step)
      const right = tryColumn(start + step)
      if (!left && !right) break
    }
    put(key, { site, x: bestX, y: bestY, w: COLUMN, h })
  }
  const field: DiscField = { discs: grid<Disc>((d) => ({ x: d.x - d.r, y: d.y - d.r, w: 2 * d.r, h: 2 * d.r })), tiles: grid<Slot>((t) => t), full: new Map() }
  const placed = [...slots.values()]
  for (const tile of placed) field.tiles.add(tile)
  const order = [...groups].map(([site, group], first) => ({ site, group, first, r: discRadius(group) }))
  order.sort((a, b) => b.r - a.r || a.first - b.first)
  for (const { site, group, r } of order) {
    const own = placed.filter((t) => t.site === site)
    // A site grows around the tiles it has. In the repack those are its tiles moved by hand: they hold the site when they
    // are most of it, or enough of it, but a stray or two don't pull the rest out to wherever they were dragged.
    const total = own.length + group.length
    if (own.length && (!repacking || own.length * 2 > total || own.length >= Math.max(3, total / 4))) {
      const x = own.reduce((s, t) => s + t.x + t.w / 2, 0) / own.length
      const y = own.reduce((s, t) => s + t.y + t.h / 2, 0) / own.length
      centres.set(site, { x, y })
      continue
    }
    const centre = placeDisc(r, field, site)
    field.discs.add({ ...centre, r })
    centres.set(site, centre)
    fresh.add(site)
  }
  for (const group of groups.values()) {
    for (const item of group) {
      if (slots.has(item.key)) continue
      const family = item.parent ?? item.key
      const parent = byKey.get(family)
      if (parent && parent.site === item.site) place(parent)
      place(item)
      for (const child of children.get(family) ?? []) if (child.site === item.site) place(child)
    }
  }

  const seen = new Set<string>()
  const tiles = items.flatMap(({ key }, index): Placement[] => {
    if (seen.has(key)) return []
    seen.add(key)
    const { x, y, w, h } = slots.get(key)!
    return [{ key, index, x, y, w, h }]
  })
  return { tiles, slots }
}

/** Seeded tiles always sit on the column grid, so a tile off it was moved by hand. A drag that ends flush against a tile on the grid lands on it too. */
export const onColumnGrid = (x: number) => Math.abs((x + COLUMN / 2) / PITCH - Math.round((x + COLUMN / 2) / PITCH)) < 1e-9

/** The one-time repack of a library laid out in columns: tiles moved by hand stay exactly where they are, and every other tile is packed into its site's disc around them. */
export function repackIntoDiscs(items: HomeItem[], plaza: Plaza, stored: ReadonlyMap<string, { x: number; y: number }>): HomeLayout {
  return layoutHome(items, plaza, undefined, new Map([...stored].filter(([, p]) => !onColumnGrid(p.x))), true)
}

/** The tiles that intersect a world rect, newest first. */
export function visibleTiles(layout: HomeLayout, r: Rect): Placement[] {
  return layout.tiles.filter((t) => t.x < r.x + r.w && t.x + t.w > r.x && t.y < r.y + r.h && t.y + t.h > r.y)
}

/** The most tiles a render mounts that were not mounted before (see stageTiles). */
export const MOUNT_PER_FRAME = 100

/**
 * One step of a zoom can bring hundreds of tiles into view: one notch of a mouse wheel took the real library from 135
 * mounted tiles to 318, then 406, then 866. Mounting a tile (React's render and commit, then style, layout and paint)
 * costs the main thread about 0.13 ms in a build and 0.23 ms in development, so the last 549 of those were one 59 ms
 * frame in a build. So of the `wanted` tiles this returns every one that is mounted already and at most `limit` new
 * ones, nearest the middle of the rect first, in the order of `wanted`; `later` says some were held back for the next
 * frame. Tiles that left `wanted` are simply gone.
 */
export function stageTiles(wanted: Placement[], mounted: ReadonlySet<string>, r: Rect, limit = MOUNT_PER_FRAME): { tiles: Placement[]; later: boolean } {
  const fresh = wanted.filter((t) => !mounted.has(t.key))
  if (fresh.length <= limit) return { tiles: wanted, later: false }
  const cx = r.x + r.w / 2
  const cy = r.y + r.h / 2
  const away = (t: Placement) => Math.hypot(t.x + t.w / 2 - cx, t.y + t.h / 2 - cy)
  const admitted = new Set(fresh.sort((a, b) => away(a) - away(b)).slice(0, limit))
  return { tiles: wanted.filter((t) => mounted.has(t.key) || admitted.has(t)), later: true }
}
