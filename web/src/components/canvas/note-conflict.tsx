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
