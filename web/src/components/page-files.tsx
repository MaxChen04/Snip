import { toast } from "sonner"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { CopyIcon, DownloadIcon, ExternalLinkIcon } from "@/components/icons"
import { notify } from "@/components/notify"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import { fileUrl } from "@/lib/api"
import { readPref, writePref } from "@/lib/prefs"

// What full screen adds to the item inspector: a resizable details panel, and the captured HTML and CSS.

// ---------- Resizable details panel ----------

const MIN_WIDTH = 260
/** The popup's panel width, so the panel keeps its size when the surface grows. */
const DEFAULT_WIDTH = 392
const WIDTH_KEY = "snip.inspector.panelWidth"

const maxWidth = () => Math.max(MIN_WIDTH, Math.min(960, Math.round(window.innerWidth * 0.6)))
const clampWidth = (w: number) => Math.round(Math.min(maxWidth(), Math.max(MIN_WIDTH, w)))

export function useSidebarWidth() {
  const [width, setWidth] = useState(() => clampWidth(Number(readPref(WIDTH_KEY, String(DEFAULT_WIDTH))) || DEFAULT_WIDTH))
  useEffect(() => {
    const onResize = () => setWidth((w) => clampWidth(w))
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [])
  const commit = useCallback((w: number) => {
    const next = clampWidth(w)
    setWidth(next)
    writePref(WIDTH_KEY, String(next))
  }, [])
  return [width, setWidth, commit] as const
}

export function ResizeHandle({ width, onDrag, onCommit }: { width: number; onDrag: (w: number) => void; onCommit: (w: number) => void }) {
  const drag = useRef<{ x: number; w: number; last: number; cursor: string; userSelect: string } | null>(null)
  const [active, setActive] = useState(false)

  useEffect(() => () => {
    if (!drag.current) return
    document.body.style.cursor = drag.current.cursor
    document.body.style.userSelect = drag.current.userSelect
    drag.current = null
  }, [])

  const end = (e: React.PointerEvent) => {
    const current = drag.current
    if (!current) return
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    onCommit(current.last)
    setActive(false)
    document.body.style.cursor = current.cursor
    document.body.style.userSelect = current.userSelect
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize details"
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={maxWidth()}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      className="group relative z-10 -mr-1.5 hidden w-3 shrink-0 cursor-col-resize touch-none outline-none lg:block"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, w: width, last: width, cursor: document.body.style.cursor, userSelect: document.body.style.userSelect }
        setActive(true)
        document.body.style.cursor = "col-resize"
        document.body.style.userSelect = "none"
      }}
      onPointerMove={(e) => {
        if (!drag.current) return
        // The panel sits on the right, so dragging left widens it.
        const next = clampWidth(drag.current.w + (drag.current.x - e.clientX))
        drag.current.last = next
        onDrag(next)
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onCommit(DEFAULT_WIDTH)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16
        if (e.key === "ArrowLeft") onCommit(width + step)
        else if (e.key === "ArrowRight") onCommit(width - step)
        else if (e.key === "Home") onCommit(MIN_WIDTH)
        else if (e.key === "End") onCommit(maxWidth())
        else return
        e.preventDefault()
      }}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-[width,background-color] group-hover:w-0.5 group-hover:bg-primary/60 group-focus-visible:w-0.5 group-focus-visible:bg-primary",
          active && "w-0.5 bg-primary",
        )}
      />
    </div>
  )
}

// ---------- Captured files ----------

function useFileText(key: string) {
  const [state, setState] = useState<{ text?: string; error?: string }>({})
  useEffect(() => {
    const controller = new AbortController()
    setState({})
    // Captures already use the browser's immutable HTTP cache. Keep the decoded
    // text only while its panel is mounted, and cancel unfinished reads on close.
    fetch(fileUrl(key)!, { credentials: "same-origin", signal: controller.signal }).then((r) => {
      if (!r.ok) throw new Error(r.status === 404 ? "File missing from storage" : `Could not load (HTTP ${r.status})`)
      return r.text()
    }).then(
      (text) => !controller.signal.aborted && setState({ text }),
      (e: Error) => !controller.signal.aborted && setState({ error: e.message }),
    )
    return () => controller.abort()
  }, [key])
  return state
}

const copyText = (text: string, what: string) => {
  navigator.clipboard?.writeText(text).then(
    () => notify(`Copied ${what}`),
    () => toast.error("Copy failed"),
  )
}

const formatSize = (chars: number) => (chars < 1024 ? `${chars} B` : chars < 1024 * 1024 ? `${(chars / 1024).toFixed(0)} KB` : `${(chars / 1024 / 1024).toFixed(1)} MB`)

function PanelState({ error }: { error?: string }) {
  return (
    <div className="grid flex-1 place-items-center p-6 text-xs text-muted-foreground">
      {error ? error : <Spinner />}
    </div>
  )
}

function Toolbar({ children }: { children: React.ReactNode }) {
  return <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-5 pt-4 pb-2">{children}</div>
}

const codeBox = "min-h-0 flex-1 overflow-auto border-t border-border bg-fill-1 px-4 py-3 font-mono text-[11px] leading-relaxed"

// ---------- HTML ----------

const HTML_STEP = 150_000

/** Long data: URIs (inlined fonts and images) make snapshots unreadable; shorten them for display only. */
const shortenDataUris = (html: string) => html.replace(/data:([\w/+.-]+)?[;,][^"')\s]{80,}/g, (m, type: string | undefined) => `data:${type ?? ""}…(${formatSize(m.length)})`)

export function HtmlPanel({ fileKey }: { fileKey: string }) {
  const { text, error } = useFileText(fileKey)
  const [wrap, setWrap] = useState(true)
  const [limit, setLimit] = useState(HTML_STEP)
  const display = useMemo(() => (text ? shortenDataUris(text) : ""), [text])
  const shown = display.slice(0, limit)

  return (
    <>
      <Toolbar>
        <span className="mr-auto text-2xs text-muted-foreground">{text ? `Snapshot · ${formatSize(text.length)}` : "Snapshot"}</span>
        <Button variant="ghost" size="xs" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          {wrap ? "No wrap" : "Wrap"}
        </Button>
        <Button variant="outline" size="xs" disabled={!text} onClick={() => text && copyText(text, "HTML")}>
          <CopyIcon data-icon="inline-start" /> Copy
        </Button>
        <Button variant="outline" size="xs" render={<a href={fileUrl(fileKey)} target="_blank" rel="noreferrer" />} nativeButton={false}>
          <ExternalLinkIcon data-icon="inline-start" /> Open
        </Button>
      </Toolbar>
      {text === undefined ? (
        <PanelState error={error} />
      ) : (
        <div className={codeBox}>
          <pre className={cn(wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre")}>
            <HighlightedHtml html={shown} />
          </pre>
          {display.length > limit && (
            <Button variant="outline" size="xs" className="mt-3" onClick={() => setLimit((l) => l + HTML_STEP)}>
              Show more ({formatSize(display.length - limit)} left)
            </Button>
          )}
        </div>
      )}
    </>
  )
}

function HighlightedHtml({ html }: { html: string }) {
  const parts = useMemo(() => html.split(/(<[^>]*>)/g), [html])
  return (
    <>
      {parts.map((part, i) => {
        if (!part.startsWith("<")) return part
        const m = /^<(\/?)([\w:-]+)([\s\S]*)$/.exec(part)
        if (!m) return <span key={i} className="text-muted-foreground">{part}</span>
        return (
          <span key={i} className="text-muted-foreground">
            {"<"}
            {m[1]}
            <span className="text-primary">{m[2]}</span>
            {m[3]}
          </span>
        )
      })}
    </>
  )
}

// ---------- CSS ----------

type StyleMap = Record<string, string>
type StyleElement = { sel?: string; tag?: string; text?: string; rect?: { w: number; h: number }; styles?: StyleMap; before?: StyleMap; after?: StyleMap }
type Styles = {
  truncated?: boolean
  elements?: StyleElement[]
  keyframes?: { name: string; css: string }[]
  hoverRules?: string[]
  fontFaces?: string[]
  cssVariables?: StyleMap
}
type CssSection = "elements" | "variables" | "keyframes" | "hover" | "fonts"

type Rule = { selector: string; decls: [string, string][]; note?: string }

const ELEMENT_STEP = 120

// Captured page text is useful on screen, but may contain CSS comment terminators.
// Keep those annotations out of copied CSS so they cannot alter the rule.
const ruleText = (r: Rule) => `${r.selector} {\n${r.decls.map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}`

/**
 * Rule text from the stylesheet is one line; break it into one declaration per line.
 * Quoted strings (data: URLs, font names) are never reformatted.
 * With `shorten`, long data: URLs are elided for display only.
 */
function prettyRule(css: string, shorten = false) {
  let out = ""
  let depth = 0
  const pad = () => "  ".repeat(depth)
  for (const [i, part] of css.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g).entries()) {
    if (i % 2) {
      out += shorten && part.length > 200 && /^["']data:/.test(part) ? `${part.slice(0, 40)}…${part[0]}` : part
      continue
    }
    for (const ch of part) {
      if (ch === "{") {
        depth++
        out = out.trimEnd() + " {\n" + pad()
      } else if (ch === ";") out = out.trimEnd() + ";\n" + pad()
      else if (ch === "}") {
        depth = Math.max(0, depth - 1)
        out = out.trimEnd() + "\n" + pad() + "}\n" + pad()
      } else if (/\s/.test(ch) && /\s$/.test(out)) continue
      else out += ch
    }
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim()
}

type RawBlock = { display: string; copy: string }
// Copy the captured rule verbatim; display formatting must never change its meaning.
const rawBlock = (css: string): RawBlock => ({ display: prettyRule(css, true), copy: css })

function elementRules(e: StyleElement): Rule[] {
  const sel = e.sel || e.tag || "element"
  const out: Rule[] = []
  const decls = Object.entries(e.styles ?? {})
  const note = [e.text ? `"${e.text.slice(0, 60)}${e.text.length > 60 ? "…" : ""}"` : null, e.rect ? `${e.rect.w}×${e.rect.h}` : null].filter(Boolean).join(" · ")
  if (decls.length || e.before || e.after) out.push({ selector: sel, decls, note: note || undefined })
  if (e.before) out.push({ selector: `${sel}::before`, decls: Object.entries(e.before) })
  if (e.after) out.push({ selector: `${sel}::after`, decls: Object.entries(e.after) })
  return out
}

export function CssPanel({ fileKey }: { fileKey: string }) {
  const { text, error: loadError } = useFileText(fileKey)
  const parsed = useMemo(() => {
    if (text === undefined) return null
    try {
      return { styles: JSON.parse(text) as Styles }
    } catch {
      return { error: "The styles file could not be parsed." }
    }
  }, [text])
  const s = parsed?.styles
  const [section, setSection] = useState<CssSection>("elements")
  const [filter, setFilter] = useState("")
  const [limit, setLimit] = useState(ELEMENT_STEP)
  useEffect(() => setLimit(ELEMENT_STEP), [filter, section, fileKey])

  const counts: Record<CssSection, number> = {
    elements: s?.elements?.length ?? 0,
    variables: Object.keys(s?.cssVariables ?? {}).length,
    keyframes: s?.keyframes?.length ?? 0,
    hover: s?.hoverRules?.length ?? 0,
    fonts: s?.fontFaces?.length ?? 0,
  }

  const q = filter.trim().toLowerCase()
  const elementRuleList = useMemo(() => {
    if (!s?.elements || section !== "elements") return []
    return s.elements
      .filter((e) => !q || e.sel?.toLowerCase().includes(q) || e.text?.toLowerCase().includes(q))
      .flatMap(elementRules)
  }, [s, section, q])

  const blocks = useMemo(() => {
    if (!s || section === "elements") return []
    const match = (x: string) => !q || x.toLowerCase().includes(q)
    if (section === "variables") {
      const decls = Object.entries(s.cssVariables ?? {}).filter(([k, v]) => match(k) || match(v))
      if (!decls.length) return []
      const text = ruleText({ selector: ":root", decls })
      return [{ display: text, copy: text }]
    }
    if (section === "keyframes") return (s.keyframes ?? []).filter((k) => match(k.css)).map((k) => rawBlock(k.css))
    if (section === "hover") return (s.hoverRules ?? []).filter(match).map(rawBlock)
    return (s.fontFaces ?? []).filter(match).map(rawBlock)
  }, [s, section, q])

  const total = section === "elements" ? elementRuleList.length : blocks.length
  const allText = () => (section === "elements" ? elementRuleList.map(ruleText) : blocks.map((b) => b.copy)).join("\n\n")

  return (
    <>
      <Toolbar>
        <NativeSelect size="sm" value={section} onChange={(e) => setSection(e.target.value as CssSection)} aria-label="CSS section" className="min-w-0">
          <NativeSelectOption value="elements">Elements ({counts.elements})</NativeSelectOption>
          <NativeSelectOption value="variables">Variables ({counts.variables})</NativeSelectOption>
          <NativeSelectOption value="keyframes">Keyframes ({counts.keyframes})</NativeSelectOption>
          <NativeSelectOption value="hover">Hover rules ({counts.hover})</NativeSelectOption>
          <NativeSelectOption value="fonts">Font faces ({counts.fonts})</NativeSelectOption>
        </NativeSelect>
        <span className="mr-auto" />
        <Button variant="outline" size="xs" disabled={!total} onClick={() => copyText(allText(), q ? `${total} matching rules` : "CSS")}>
          <CopyIcon data-icon="inline-start" /> Copy
        </Button>
        <Button variant="outline" size="xs" render={<a href={`${fileUrl(fileKey)}?download=1`} />} nativeButton={false} title="Download the raw computed styles JSON">
          <DownloadIcon data-icon="inline-start" /> JSON
        </Button>
      </Toolbar>
      <div className="shrink-0 px-5 pb-2">
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={section === "elements" ? "Filter by selector or text, e.g. nav, button" : "Filter"}
          className="h-7 text-xs"
          aria-label="Filter CSS"
        />
      </div>
      {!parsed || parsed.error ? (
        <PanelState error={parsed?.error ?? loadError} />
      ) : (
        <div className={codeBox}>
          <p className="mb-3 font-sans text-2xs text-muted-foreground">
            Computed styles from the desktop render, minus browser defaults. These are observed values, not the site's source CSS.
            {section === "elements" && s?.truncated && " Element capture hit its limit, so later elements are missing."}
          </p>
          {!total && <p className="font-sans text-xs text-muted-foreground">{q ? "No matches." : "Nothing captured here."}</p>}
          {section === "elements" ? (
            <>
              {elementRuleList.slice(0, limit).map((r, i) => (
                <RuleView key={i} rule={r} />
              ))}
              {total > limit && (
                <Button variant="outline" size="xs" className="font-sans" onClick={() => setLimit((l) => l + ELEMENT_STEP)}>
                  Show more ({total - limit} left)
                </Button>
              )}
            </>
          ) : (
            blocks.map((b, i) => <RawRule key={i} block={b} />)
          )}
        </div>
      )}
    </>
  )
}

function RuleView({ rule }: { rule: Rule }) {
  return (
    <pre className="group/rule relative mb-3 break-all whitespace-pre-wrap">
      <CopyRuleButton text={ruleText(rule)} />
      {rule.note && <span className="text-muted-foreground/70">{`/* ${rule.note} */\n`}</span>}
      <span className="text-primary">{rule.selector}</span>
      {" {\n"}
      {rule.decls.map(([k, v]) => (
        <span key={k}>
          {"  "}
          <span className="text-muted-foreground">{k}</span>: {v};{"\n"}
        </span>
      ))}
      {"}"}
    </pre>
  )
}

function RawRule({ block }: { block: RawBlock }) {
  return (
    <pre className="group/rule relative mb-3 break-all whitespace-pre-wrap">
      <CopyRuleButton text={block.copy} />
      {block.display}
    </pre>
  )
}

function CopyRuleButton({ text }: { text: string }) {
  return (
    <button
      aria-label="Copy rule"
      title="Copy rule"
      onClick={() => copyText(text, "rule")}
      className="absolute top-0 right-0 grid size-6 place-items-center rounded-md bg-background text-muted-foreground opacity-0 ring-1 ring-border transition-opacity group-hover/rule:opacity-100 hover:text-foreground focus-visible:opacity-100 [&_svg]:size-3"
    >
      <CopyIcon />
    </button>
  )
}
