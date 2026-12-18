import { cornerButton, cornerIsland, IslandDivider } from "@/components/canvas/bottom-bar"
import { useGridSize, useHomeView, type GridSize, type HomeView } from "@/lib/prefs"
import { cn } from "@/lib/utils"

const VIEWS: { value: HomeView; label: string; title: string }[] = [
  { value: "canvas", label: "Canvas", title: "Canvas · Drag around your saves and arrange them" },
  { value: "grid", label: "Grid", title: "Grid · Your saves newest first, in rows" },
]

const SIZES: { value: GridSize; label: string; n: number }[] = [
  { value: "s", label: "Small tiles", n: 3 },
  { value: "m", label: "Medium tiles", n: 2 },
  { value: "l", label: "Large tiles", n: 1 },
]

// On reads as pressed in, like the canvas tools beside it.
const pressable = cn(cornerButton, "aria-pressed:bg-ink-3 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-ink-6 aria-pressed:ring-inset dark:aria-pressed:bg-ink-5 dark:aria-pressed:ring-ink-7")

/** Bottom-left island: Canvas or Grid, and in Grid its tile size. The one place the view is chosen. */
export function ViewSwitch() {
  const [view, setView] = useHomeView()
  const [size, setSize] = useGridSize()
  return (
    <div role="group" aria-label="View" className={cornerIsland}>
      {VIEWS.map((v) => (
        <button key={v.value} type="button" aria-pressed={view === v.value} title={v.title} onClick={() => setView(v.value)} className={cn(pressable, "w-auto px-3 text-xs font-medium tracking-[-0.01em] pointer-coarse:w-auto")}>
          {v.label}
        </button>
      ))}
      {view === "grid" && (
        <>
          <IslandDivider />
          {SIZES.map((s) => (
            <button key={s.value} type="button" aria-label={s.label} aria-pressed={size === s.value} title={s.label} onClick={() => setSize(s.value)} className={pressable}>
              <span aria-hidden className="flex h-3 gap-[2px]">
                {Array.from({ length: s.n }, (_, i) => (
                  <span key={i} className="w-[3px] rounded-[1px] bg-current" />
                ))}
              </span>
            </button>
          ))}
        </>
      )}
    </div>
  )
}
