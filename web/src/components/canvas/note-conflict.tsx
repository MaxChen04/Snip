import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { api, NoteConflictError } from "@/lib/api"

/**
 * The person's text that a newer note (another writer's) replaced in a note field, kept beside it to use or discard.
 * Matches the field's Retry: plain underlined text buttons.
 */
export function NoteConflict({ mine, onUse, onDiscard }: { mine: string; onUse: () => void; onDiscard: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-md bg-ink-2 p-3 text-2xs text-ink-10">
      <p>This note changed elsewhere while you typed, so it shows the newer note. Your text:</p>
      <p className="max-h-24 overflow-auto text-xs leading-snug whitespace-pre-wrap text-ink-12">{mine || "(empty)"}</p>
      <span className="flex gap-3">
        <button type="button" onClick={onUse} className="press underline underline-offset-2 hover:text-ink-12">
          Use mine
        </button>
        <button type="button" onClick={onDiscard} className="press underline underline-offset-2 hover:text-ink-12">
          Discard mine
        </button>
      </span>
    </div>
  )
}

/** Two texts a person wrote, both kept: the earlier one first. */
export const keepBoth = (before: string | null, latest: string) => (before === null || before === latest || !before ? latest : latest ? `${before}\n\n${latest}` : before)

/**
 * The person's text when its field is gone (closed mid-save): a toast that stays until they act, with Use mine saving
 * it over the newer note, and asking again if that changed too.
 */
export function keepMineInToast(referenceId: string, mine: string, base: string | null, onSaved?: (notes: string | null) => void) {
  toast("Your note wasn't saved: it changed elsewhere", {
    id: `note-${referenceId}`,
    duration: Infinity,
    description: <p className="max-h-32 overflow-auto whitespace-pre-wrap">{mine}</p>,
    action: {
      label: "Use mine",
      onClick: () =>
        void api.setNotes(referenceId, mine, base ?? "").then(
          () => onSaved?.(mine || null),
          (e: Error) => (e instanceof NoteConflictError ? keepMineInToast(referenceId, mine, e.notes, onSaved) : toast.error(e.message)),
        ),
    },
    cancel: { label: "Discard", onClick: () => {} },
  })
}

export type NoteSaveStatus = "idle" | "saving" | "saved" | "failed"

export interface UseNoteEditorOptions {
  referenceId: string
  /** Latest stored note from the reference record. */
  notes: string | null | undefined
  /** Called when the known note changes (optimistic update, server confirmation, revert, or conflict update). */
  onChange: (notes: string | null) => void
  /** Called after the server confirms a save or after a conflict updates the stored note. */
  onCommit?: (notes: string | null) => void
  /** Optimistically apply the edit via `onChange` before the request resolves (inspector). Default `false`. */
  optimistic?: boolean
  /** Auto-save after typing pauses for this many ms (`0` disables debounced autosave). */
  debounceMs?: number
  /** Save unsaved edits when the editor unmounts (inspector). Default `false` (scope saves on blur only). */
  saveOnUnmount?: boolean
  /** Custom handler for non-conflict save errors (scope shows a toast; inspector renders inline `status === "failed"`). */
  onSaveError?: (error: Error, mounted: boolean) => void
}

/**
 * Shared base-revision note-editor state machine: tracks the last-read base revision, saves with optimistic-lock
 * `notesBase`, surfaces `NoteConflictError` inline (or in a persistent toast if closed mid-save), and keeps each
 * surface's distinct timing (blur-only vs debounced + save-on-close, optimistic vs confirmed).
 */
export function useNoteEditor({
  referenceId,
  notes,
  onChange,
  onCommit,
  optimistic = false,
  debounceMs = 0,
  saveOnUnmount = false,
  onSaveError,
}: UseNoteEditorOptions) {
  const initial = notes ?? ""
  const [value, setValue] = useState(initial)
  const [status, setStatus] = useState<NoteSaveStatus>("idle")
  /** The person's text that a newer note replaced in the field, until they use or discard it. */
  const [mine, setMine] = useState<string | null>(null)

  const prevRefId = useRef(referenceId)
  const base = useRef(initial)
  const draft = useRef(value)
  const mineRef = useRef(mine)
  mineRef.current = mine
  const saving = useRef(false)
  const mounted = useRef(true)
  const timer = useRef<number | undefined>(undefined)

  const callbacks = useRef({ onChange, onCommit, onSaveError })
  callbacks.current = { onChange, onCommit, onSaveError }

  // Reset if reused across different references without remounting.
  useEffect(() => {
    if (prevRefId.current === referenceId) return
    prevRefId.current = referenceId
    window.clearTimeout(timer.current)
    const next = notes ?? ""
    base.current = next
    draft.current = next
    setValue(next)
    setMine(null)
    setStatus("idle")
  }, [referenceId, notes])

  // A newer note read from the library replaces the field only while nothing typed here is unsaved and no save is in flight.
  useEffect(() => {
    const stored = notes ?? ""
    if (saving.current || stored === base.current) return
    const dirty = optimistic ? draft.current.trim() !== base.current : draft.current !== base.current
    if (dirty) return
    base.current = stored
    draft.current = stored
    setValue(stored)
  }, [notes, optimistic])

  const toastSaved = useCallback((savedNotes: string | null) => {
    callbacks.current.onChange(savedNotes)
    callbacks.current.onCommit?.(savedNotes)
  }, [])

  const save = useCallback(async () => {
    window.clearTimeout(timer.current)
    const next = draft.current.trim()
    const before = base.current
    if (next === before) return

    if (optimistic) {
      base.current = next
      callbacks.current.onChange(next || null)
    }
    if (mounted.current) setStatus("saving")
    saving.current = true
    try {
      await api.setNotes(referenceId, next, before)
      base.current = next
      if (!optimistic) {
        draft.current = next
        if (mounted.current) setValue(next)
        callbacks.current.onChange(next || null)
      }
      callbacks.current.onCommit?.(next || null)
      if (mounted.current) setStatus("saved")
    } catch (e) {
      if (e instanceof NoteConflictError) {
        // Everything typed so far, including what came after this save left, is the person's text.
        const kept = keepBoth(mineRef.current, draft.current.trim())
        base.current = e.notes ?? ""
        draft.current = base.current
        callbacks.current.onChange(e.notes)
        callbacks.current.onCommit?.(e.notes)
        if (mounted.current) {
          setValue(base.current)
          setMine(kept)
          setStatus("idle")
        } else {
          keepMineInToast(referenceId, kept, e.notes, toastSaved)
        }
        return
      }
      if (optimistic) {
        base.current = before
        callbacks.current.onChange(before || null)
      }
      if (mounted.current) setStatus("failed")
      if (callbacks.current.onSaveError) {
        callbacks.current.onSaveError(e as Error, mounted.current)
      } else if (!mounted.current) {
        toast.error("Couldn't save your note")
      }
    } finally {
      saving.current = false
    }
  }, [referenceId, optimistic, toastSaved])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(timer.current)
      // Closing with the person's text still beside a newer note keeps it where they can still use it.
      if (mineRef.current !== null) keepMineInToast(referenceId, mineRef.current, base.current, toastSaved)
      if (saveOnUnmount) void save()
    }
  }, [referenceId, saveOnUnmount, save, toastSaved])

  const setDraft = useCallback(
    (next: string) => {
      draft.current = next
      setValue(next)
      setStatus("idle")
      if (debounceMs > 0) {
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => void save(), debounceMs)
      }
    },
    [debounceMs, save],
  )

  const reset = useCallback(
    (next = notes ?? "") => {
      window.clearTimeout(timer.current)
      draft.current = next
      setValue(next)
      setStatus("idle")
    },
    [notes],
  )

  const useMine = useCallback(() => {
    if (mineRef.current === null) return
    const text = mineRef.current
    draft.current = text
    setValue(text)
    setMine(null)
    void save()
  }, [save])

  const discardMine = useCallback(() => setMine(null), [])

  return { value, status, mine, setValue: setDraft, save, reset, useMine, discardMine }
}
