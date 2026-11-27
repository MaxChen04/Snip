import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { api, type LibraryPosition, type LibraryPositionsSnapshot } from "@/lib/api"
import type { Point } from "./gallery-placement"

/**
 * One Cmd-Z step. created: positions the step gave saves that had none (the repack's), taken away again by its undo.
 * Each position says whether the user placed it, so an undo puts that back too (see LibraryPosition.placed).
 */
type LayoutMove = { before: LibraryPosition[]; after: LibraryPosition[]; created?: LibraryPosition[] }
type Write = { positions: LibraryPosition[]; remove: LibraryPosition[] }
const keyOf = (p: Pick<LibraryPosition, "kind" | "id">) => `${p.kind}:${p.id}`
const flagged = (p: LibraryPosition): LibraryPosition => ({ ...p, placed: !!p.placed })

export function tilePosition(key: string, point: Point): LibraryPosition {
  const i = key.indexOf(":")
  return { kind: key.slice(0, i) as LibraryPosition["kind"], id: key.slice(i + 1), x: point.x, y: point.y }
}

export function useGalleryPositions(enabled: boolean) {
  const [snapshot, setSnapshot] = useState<LibraryPositionsSnapshot | null>(null)
  const [failed, setFailed] = useState(false)
  const [optimistic, setOptimistic] = useState<Write[]>([])
  const saved = useRef<LibraryPositionsSnapshot | null>(null)
  const busy = useRef(false)
  const queue = useRef<Write[]>([])
  const undo = useRef<LayoutMove[]>([])
  const redo = useRef<LayoutMove[]>([])

  const accept = useCallback((next: LibraryPositionsSnapshot) => {
    saved.current = next
    setSnapshot(next)
  }, [])

  const refresh = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      const next = await api.libraryPositions()
      if (saved.current && next.version !== saved.current.version) {
        undo.current = []
        redo.current = []
      }
      accept(next)
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      busy.current = false
    }
  }, [accept])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [enabled, refresh])

  const seed = useCallback(async (positions: LibraryPosition[]) => {
    if (!snapshot || saved.current !== snapshot || busy.current || failed || positions.length === 0) return
    busy.current = true
    try {
      accept(await api.seedLibraryPositions(snapshot.version, positions))
    } catch (error) {
      if ((error as { status?: number }).status !== 409) setFailed(true)
      else {
        busy.current = false
        void refresh()
        return
      }
    }
    busy.current = false
  }, [accept, failed, refresh, snapshot])

  // The one-time repack (into site discs, migration 0022, and for taller page tiles, 0023); `keep` are the tiles the user
  // moved, which keep their place. What it moved is one step for Cmd-Z, like any move.
  const repack = useCallback(async (positions: LibraryPosition[], keep: LibraryPosition[]) => {
    if (!snapshot?.repack || saved.current !== snapshot || busy.current || failed) return
    busy.current = true
    try {
      const next = await api.repackLibraryPositions(snapshot.version, positions, keep.map(({ kind, id }) => ({ kind, id })))
      const old = new Map(snapshot.positions.map((p) => [keyOf(p), p]))
      const after = next.positions.filter((p) => {
        const o = old.get(keyOf(p))
        return o && (o.x !== p.x || o.y !== p.y || !!o.placed !== !!p.placed)
      }).map(flagged)
      const created = next.positions.filter((p) => !old.has(keyOf(p))).map(flagged)
      if (after.length || created.length) {
        undo.current.push({ before: after.map((p) => flagged(old.get(keyOf(p))!)), after, created })
        redo.current = []
      }
      accept(next)
    } catch (error) {
      if ((error as { status?: number }).status !== 409) setFailed(true)
      else {
        busy.current = false
        void refresh()
        return
      }
    }
    busy.current = false
  }, [accept, failed, refresh, snapshot])

  const send = (positions: LibraryPosition[], remove: LibraryPosition[] = []) => {
    queue.current.push({ positions, remove })
    setOptimistic([...queue.current])
    if (busy.current) return
    busy.current = true
    void (async () => {
      try {
        while (queue.current.length) {
          const write = queue.current[0]!
          accept(await api.moveLibraryPositions(saved.current!.version, write.positions, write.remove))
          queue.current.shift()
          setOptimistic([...queue.current])
        }
      } catch (error) {
        queue.current = []
        undo.current = []
        redo.current = []
        setOptimistic([])
        toast.error((error as { status?: number }).status === 409
          ? "The layout changed in another window. Your last moves weren’t saved."
          : "Couldn’t save the layout. Your last moves weren’t saved.")
        busy.current = false
        void refresh()
        return
      }
      busy.current = false
    })()
  }

  // A move places its tiles; its undo puts back whether they were placed before.
  const move = (before: LibraryPosition[], after: LibraryPosition[]) => {
    if (!saved.current || failed || (busy.current && !queue.current.length)) return false
    // Undo puts back the saved row, not where the canvas showed it (settleKept may have nudged it), so it settles the same way.
    undo.current.push({ before: before.map((p) => ({ ...p, ...positions.get(keyOf(p)), placed: !!positions.get(keyOf(p))?.placed })), after: after.map((p) => ({ ...p, placed: true })) })
    redo.current = []
    send(after.map((p) => ({ ...p, placed: true })))
    return true
  }

  const step = (forward: boolean) => {
    if (!saved.current || failed || (busy.current && !queue.current.length)) return false
    const [from, to] = forward ? [redo, undo] : [undo, redo]
    const action = from.current.pop()
    if (!action) return false
    to.current.push(action)
    if (forward) send([...action.after, ...(action.created ?? [])])
    else send(action.before, action.created)
    return true
  }

  const positions = useMemo(() => {
    const fixed = new Map<string, LibraryPosition>()
    for (const p of snapshot?.positions ?? []) fixed.set(keyOf(p), p)
    for (const write of optimistic) {
      for (const p of write.remove) fixed.delete(keyOf(p))
      for (const p of write.positions) fixed.set(keyOf(p), p)
    }
    return fixed
  }, [snapshot, optimistic])
  return { loaded: snapshot !== null, positions, failed, seed, move, step, refresh, repackDue: snapshot?.repack, discs: snapshot?.discs, repack }
}
