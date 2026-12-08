import { Fragment, useEffect, useId, useState, type ReactElement, type ReactNode } from "react"
import { SearchField, type SearchScope } from "@/components/search-field"
import { Link } from "wouter"
import { motion, useReducedMotion } from "motion/react"
import { ArrowLeft, BookmarkIcon, CloudIcon, KeyRound, LogOutIcon, McpServerIcon, MonitorIcon, MoonIcon, SunIcon } from "@/components/icons"
import { BookmarkletDialog } from "@/components/bookmarklet-dialog"
import { api, type AssetStorage, type StorageUsage } from "@/lib/api"
import { AssetLimitDialog, AssetStorageRow } from "@/components/asset-storage"
import { GoogleAccountDialog, GoogleAccountItem } from "@/components/google-account"
import { useAddFlow } from "@/components/add-flow"
import { isLocalOrigin } from "@/lib/mcp"
import { useTheme } from "@/components/theme-provider"
import { Logo } from "@/components/brand"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn, formatBytes } from "@/lib/utils"
import { useGridSize, useHomeView, type GridSize, type HomeView } from "@/lib/prefs"
import { searchProblem, type ModelsState } from "@/lib/search-models"

// Balanced toolbar lanes keep search centered on the window, not between unequal controls.

// Raised white pills: a fine ring and a crisp drop instead of a border.
const pill = "flex h-10 items-center rounded-full bg-control/90 shadow-button backdrop-blur-md"


export function TopBar({
  login,
  query,
  onQuery,
  scope,
  back,
  actions,
  solid,
  floating,
}: {
  login: string
  query?: string
  onQuery?: (q: string) => void
  scope?: SearchScope
  /** Replaces the home link with a Back pill named for where it goes. */
  back?: { label: string; onBack: () => void }
  /** Pills before the account controls (Select, inside a site). */
  actions?: ReactNode
  /** Opaque background, for pages with their own sticky bar underneath so content can't show through. */
  solid?: boolean
  /** Over a canvas: laid on top of it, and only the pills take the pointer so the gaps between them still pan. */
  floating?: boolean
}) {
  return (
    <header
      className={cn(
        "snip-top-bar grid items-center gap-3 px-4 py-3 sm:px-6",
        floating ? "pointer-events-none absolute inset-x-0 top-0 z-50 *:pointer-events-auto" : "sticky top-0 z-30",
        solid && "bg-background",
      )}
    >
      {/* Boards live in the filter dock. On macOS this lane only reserves room for the traffic lights. */}
      <div className="snip-toolbar-leading flex min-w-0">
        {back ? (
          <button
            type="button"
            onClick={back.onBack}
            title={`Back to ${back.label}`}
            aria-label={`Back to ${back.label}`}
            className={cn(pill, "press min-w-0 gap-1.5 pr-4 pl-3 text-xs font-medium hover:bg-control-hover active:scale-[0.97]")}
          >
            <ArrowLeft className="size-4 shrink-0 text-ink-10" />
            <span className="truncate max-sm:sr-only">{back.label}</span>
          </button>
        ) : (
          <Link href="/" className={cn(pill, "snip-home-link press w-10 justify-center active:scale-[0.92]")} aria-label="Snip home">
            <Logo className="size-7" />
          </Link>
        )}
      </div>

      {onQuery ? (
        <SearchField query={query ?? ""} onQuery={onQuery} scope={scope} />
      ) : (
        <div />
      )}

      <div className="snip-toolbar-actions flex shrink-0 items-center gap-2 justify-self-end">
        {actions}
        <div className={cn(pill, "gap-1.5 p-1")}>
          <McpButton />
          <AccountMenu login={login} />
        </div>
      </div>
    </header>
  )
}

function McpButton() {
  const { connectMcp } = useAddFlow()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={connectMcp}
            aria-label="Connect MCP"
            className="press grid size-8 place-items-center rounded-full text-ink-11 hover:bg-ink-3 hover:text-foreground active:scale-[0.92]"
          />
        }
      >
        <McpServerIcon className="size-4" />
      </TooltipTrigger>
      <TooltipContent side="bottom">Connect your agent over MCP</TooltipContent>
    </Tooltip>
  )
}

function StorageMeter({ usage }: { usage: StorageUsage | null | "error" }) {
  if (usage === "error") return null
  // Local mode has no quota: the bytes are files in the library folder. Only a hosted Snip
  // counts against R2's free tier.
  if (isLocalOrigin()) {
    return (
      <div className="flex items-center justify-between px-2 py-1.5 text-xs" title="Screenshots, recordings, HTML snapshots and styles, stored in this Mac's Snip library.">
        Storage
        <span className="text-ink-11 tabular-nums">{usage ? `${usage.partial ? "over " : ""}${formatBytes(usage.bytes)} on disk` : "…"}</span>
      </div>
    )
  }
  const share = usage ? Math.min(1, usage.bytes / usage.freeBytes) : 0
  return (
    <div className="flex flex-col gap-1.5 px-2 py-1.5 text-xs" title="Cloudflare R2's free tier includes 10 GB. Storage beyond it is billed.">
      <div className="flex items-center justify-between">
        Storage
        <span className="text-ink-11 tabular-nums">
          {usage ? `${usage.partial ? "over " : ""}${formatBytes(usage.bytes)} of ${formatBytes(usage.freeBytes)} free tier` : "…"}
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-ink-3" role="meter" aria-label="Storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
        <div className={cn("h-full rounded-full bg-ink-11 transition-[width]", share > 0.8 && "bg-(--red-9)")} style={{ width: `${Math.max(share * 100, usage?.bytes ? 1 : 0)}%` }} />
      </div>
    </div>
  )
}

/** One line while search can't use its models (the service stopped, search can't reach it, a download failed); nothing otherwise. */
function SearchProblem() {
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    const bridge = window.snipModels
    if (!bridge) return
    let live = true
    let current: ModelsState | null = null
    const update = (next: ModelsState) => {
      if (!live) return
      // Progress comes from the model service, which can't say whether search reaches it: keep the last answer.
      current = next.search || !current?.search ? next : { ...next, search: current.search }
      setProblem(searchProblem(current))
    }
    void bridge.state().then(update).catch(() => {})
    const stop = bridge.onProgress(update)
    return () => {
      live = false
      stop()
    }
  }, [])
  if (!problem) return null
  return (
    <p role="status" className="max-w-64 px-2 pt-0.5 pb-1.5 text-xs leading-[1.45] text-(--red-11)">
      {problem}
    </p>
  )
}

function AccountMenu({ login }: { login: string }) {
  const { theme, setTheme } = useTheme()
  const [grid, setGrid] = useGridSize()
  const [view, setView] = useHomeView()
  const [usage, setUsage] = useState<StorageUsage | null | "error">(null)
  const [assets, setAssets] = useState<AssetStorage | null | "error">(null)
  const [bookmarklet, setBookmarklet] = useState(false)
  const [assetLimit, setAssetLimit] = useState(false)
  const [google, setGoogle] = useState(false)
  return (
    <>
    <BookmarkletDialog open={bookmarklet} onOpenChange={setBookmarklet} />
    <GoogleAccountDialog open={google} onOpenChange={setGoogle} />
    <AssetLimitDialog open={assetLimit} onOpenChange={setAssetLimit} onSaved={setAssets} />
    <DropdownMenu
      onOpenChange={(open) => {
        if (!open) return
        api.storage().then(setUsage, () => setUsage("error"))
        api.assetStorage().then(setAssets, () => setAssets("error"))
      }}
    >
      <DropdownMenuTrigger
        render={
          <button
            aria-label="Account"
            className="press grid size-8 place-items-center rounded-full bg-ink-3 text-2xs font-medium text-ink-11 uppercase hover:bg-ink-4 active:scale-[0.92] aria-expanded:bg-ink-4"
          />
        }
      >
        {login.slice(0, 1)}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>@{login}</DropdownMenuLabel>
          <SearchProblem />
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <div className="flex items-center justify-between px-2 py-1.5 text-xs">
          Theme
          <Segmented
            value={theme}
            onChange={setTheme}
            options={[
              { value: "light", label: <SunIcon className="size-3.5" />, title: "Light" },
              { value: "dark", label: <MoonIcon className="size-3.5" />, title: "Dark" },
              { value: "system", label: <MonitorIcon className="size-3.5" />, title: "System" },
            ]}
          />
        </div>
        <div className="flex items-center justify-between px-2 py-1.5 text-xs">
          Gallery
          <Segmented<HomeView>
            value={view}
            onChange={setView}
            options={[
              { value: "canvas", label: "Canvas", title: "Infinite canvas you can drag around" },
              { value: "grid", label: "Grid", title: "Scrolling grid" },
            ]}
          />
        </div>
        <div className="flex items-center justify-between px-2 py-1.5 text-xs">
          Grid size
          <Segmented<GridSize>
            value={grid}
            onChange={setGrid}
            options={[
              { value: "s", label: <GridGlyph n={3} />, title: "Small" },
              { value: "m", label: <GridGlyph n={2} />, title: "Medium" },
              { value: "l", label: <GridGlyph n={1} />, title: "Large" },
            ]}
          />
        </div>
        <DropdownMenuSeparator />
        <StorageMeter usage={usage} />
        <AssetStorageRow storage={assets} onChange={() => setAssetLimit(true)} />
        <DropdownMenuSeparator />
        <GoogleAccountItem onOpen={() => setGoogle(true)} />
        {/* The Mac app only: main opens its Cloud library window for this address, in local and cloud mode alike. */}
        {/Electron/.test(navigator.userAgent) && (
          <DropdownMenuItem render={<a href="snip://cloud-library/index.html" />}>
            <CloudIcon /> Cloud library…
          </DropdownMenuItem>
        )}
        <DropdownMenuItem render={<a href="/passkeys" />}>
          <KeyRound /> Passkeys and devices
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setBookmarklet(true)}>
          <BookmarkIcon /> Browser bookmarklet
        </DropdownMenuItem>
        <DropdownMenuItem render={<a href="/auth/logout" />}>
          <LogOutIcon /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    </>
  )
}

function GridGlyph({ n }: { n: number }) {
  return (
    <span className="flex h-3 gap-[2px]">
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="w-[3px] rounded-[1px] bg-current" />
      ))}
    </span>
  )
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: T
  onChange: (v: T) => void
  options: {
    value: T
    label: React.ReactNode
    title?: string
    /** Greyed out and inert, but still focusable, so whatever `wrap` adds (a popover saying why) is reachable. */
    disabled?: boolean
    description?: string
    /** Wraps the option's button, for a trigger that renders it. */
    wrap?: (button: ReactElement) => ReactElement
  }[]
  className?: string
}) {
  const id = useId()
  // Reduced motion: the pill snaps to the chosen option instead of sliding.
  const reduce = useReducedMotion()
  return (
    <div className={cn("tactile-track flex items-center", className)} role="radiogroup">
      {options.map((o) => {
        const button = (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            aria-disabled={o.disabled || undefined}
            aria-description={o.description}
            title={o.title}
            onClick={() => !o.disabled && onChange(o.value)}
            onKeyDown={(e) => {
              if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
              const direction = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0
              if (!direction) return
              e.preventDefault()
              const radios = [...(e.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])]
              const start = radios.indexOf(e.currentTarget)
              for (let i = 1; i < options.length; i++) {
                const next = (start + i * direction + options.length) % options.length
                if (options[next].disabled) continue
                radios[next]?.focus()
                onChange(options[next].value)
                break
              }
            }}
            className={cn(
              "press relative grid h-6 min-w-7 place-items-center rounded-full px-2 text-xs font-medium text-ink-11 hover:text-foreground",
              value === o.value && "text-foreground",
              o.disabled && "cursor-default text-ink-9 hover:text-ink-9",
            )}
          >
            {/* The chosen option sits on a white pill that springs across. */}
            {value === o.value && (
              <motion.span
                layoutId={`seg-${id}`}
                transition={reduce ? { duration: 0 } : { type: "spring", bounce: 0.12, duration: 0.4 }}
                className="tactile-chosen absolute inset-0 rounded-full"
                aria-hidden
              />
            )}
            <span className="relative">{o.label}</span>
          </button>
        )
        return o.wrap ? <Fragment key={o.value}>{o.wrap(button)}</Fragment> : button
      })}
    </div>
  )
}

/** Circular icon button with a caption underneath (Cosmos collection actions). */
export function ActionCircle({ icon, label, onClick, href }: { icon: React.ReactNode; label: string; onClick?: () => void; href?: string }) {
  const inner = (
    <>
      <span className="tactile press grid size-9 place-items-center rounded-full group-active:scale-[0.94] [&_svg]:size-4 [&_svg]:text-ink-11">{icon}</span>
      <span className="text-2xs text-ink-11">{label}</span>
    </>
  )
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className="group flex flex-col items-center gap-1.5">
      {inner}
    </a>
  ) : (
    <button onClick={onClick} className="group flex flex-col items-center gap-1.5">
      {inner}
    </button>
  )
}
