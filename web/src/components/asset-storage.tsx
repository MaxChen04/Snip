import { useEffect, useId, useState } from "react"
import { toast } from "sonner"
import { ChevronRightIcon } from "@/components/icons"
import { notify } from "@/components/notify"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { api, type AssetStorage } from "@/lib/api"
import { DEFAULT_ASSET_LIMIT_BYTES } from "../../shared/types"
import { cn, formatBytes } from "@/lib/utils"

const GB = 1024 ** 3
/** The limits on offer. 0 keeps no assets at all; nothing already kept is deleted by any of them. */
const PRESETS = [0, 1, 5, 10, 25, 50].map((n) => n * GB)
const limitLabel = (n: number) => (n === 0 ? "Keep none" : formatBytes(n))
/** The limit "Turn on assets" sets: the default, or the first preset with room past what assets already use. */
export const limitWithRoom = (usedBytes: number) => PRESETS.find((n) => n >= DEFAULT_ASSET_LIMIT_BYTES && n > usedBytes) ?? PRESETS.at(-1)!

export const FULL_TEXT = "Asset storage is full. New captures keep no assets until you raise the limit."

/** The account menu's Assets row: what assets use against the limit, and the way to change it. */
export function AssetStorageRow({ storage, onChange }: { storage: AssetStorage | null | "error"; onChange: () => void }) {
  if (storage === "error") return null
  return (
    <DropdownMenuItem onClick={onChange} aria-label={storage ? `Assets: ${formatBytes(storage.usedBytes)} of ${limitLabel(storage.limitBytes)}. Change the limit` : "Assets. Change the limit"} className="flex-col items-stretch gap-1">
      <span className="flex items-center justify-between gap-3">
        Assets
        <span className="flex items-center gap-1 text-ink-11 tabular-nums">
          {storage ? (storage.limitBytes === 0 ? "Keeping none" : `${formatBytes(storage.usedBytes)} of ${formatBytes(storage.limitBytes)}`) : "…"}
          <ChevronRightIcon className="size-3.5 text-ink-10" />
        </span>
      </span>
      {storage?.full && storage.limitBytes > 0 && <span className="text-2xs text-pretty text-(--red-11)">{FULL_TEXT}</span>}
    </DropdownMenuItem>
  )
}

/** Change the library's asset storage limit. Lowering it stops collection; it never deletes anything already kept. */
export function AssetLimitDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (open: boolean) => void; onSaved?: (s: AssetStorage) => void }) {
  const [storage, setStorage] = useState<AssetStorage | null>(null)
  const [choice, setChoice] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const labelId = useId()
  useEffect(() => {
    if (!open) return
    let live = true
    setChoice(null)
    // Not the last open's figures: nothing is chosen until this open's arrive.
    setStorage(null)
    api.assetStorage().then(
      (s) => live && setStorage(s),
      (e: Error) => live && toast.error(e.message),
    )
    return () => {
      live = false
    }
  }, [open])
  const current = storage?.limitBytes
  const value = choice ?? current
  // A limit set some other way (the MCP, an older app) stays on offer, so opening this never changes it by itself.
  const options = current === undefined || PRESETS.includes(current) ? PRESETS : [...PRESETS, current].sort((a, b) => a - b)
  const below = storage && value !== undefined && value > 0 && value < storage.usedBytes

  const save = async () => {
    if (value === undefined || value === current) return onOpenChange(false)
    setSaving(true)
    try {
      const next = await api.setAssetLimit(value)
      setStorage(next)
      onSaved?.(next)
      notify(value === 0 ? "New captures keep no assets" : `Asset limit set to ${formatBytes(value)}`)
      onOpenChange(false)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Asset storage</DialogTitle>
          <DialogDescription>Images, icons and videos kept from the pages you capture. When the limit is reached, new captures keep none. Nothing is ever deleted to make room.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-11">Used</span>
            <span className="text-ink-12 tabular-nums">{storage ? formatBytes(storage.usedBytes) : "…"}</span>
          </div>
          {storage && storage.limitBytes > 0 && (
            <div className="h-1 overflow-hidden rounded-full bg-ink-3" role="meter" aria-label="Asset storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, storage.usedBytes / storage.limitBytes) * 100)}>
              <div className={cn("h-full rounded-full bg-ink-11", storage.full && "bg-(--red-9)")} style={{ width: `${Math.max(Math.min(1, storage.usedBytes / storage.limitBytes) * 100, storage.usedBytes ? 1 : 0)}%` }} />
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <span id={labelId} className="text-xs text-ink-11">Limit</span>
          <div role="radiogroup" aria-labelledby={labelId} className="tactile-track grid grid-cols-3 gap-0.5 rounded-xl">
            {options.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={value === n}
                disabled={!storage}
                onClick={() => setChoice(n)}
                className={cn("press h-8 rounded-[10px] px-2.5 text-xs font-medium whitespace-nowrap text-ink-11 tabular-nums hover:text-foreground", value === n && "tactile-chosen text-foreground")}
              >
                {limitLabel(n)}
              </button>
            ))}
          </div>
          <p className="min-h-4 text-2xs text-pretty text-ink-10">
            {value === 0
              ? "New captures keep no assets. What's kept now stays."
              : below
                ? "That's less than assets use now. Nothing is deleted, but new captures keep none until there's room."
                : storage?.full && value === current
                  ? FULL_TEXT
                  : ""}
          </p>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button onClick={() => void save()} disabled={!storage || saving}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
