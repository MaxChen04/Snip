import { Fragment, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { ArrowRight, CheckIcon } from "@/components/icons"
import { cn } from "@/lib/utils"
import { display, SiteLink, spring } from "@/components/site/site-chrome"
import type { Block, Paper, Rich, Run, TermLine } from "./types"

// Renders the docs content model (types.ts). Desktop follows the Snip Docs designs; below 768 px tables and
// two-column rows stack, terminals scroll sideways and figures shrink.

export const paperVar: Record<Paper, string> = {
  sky: "var(--dev-sky)",
  butter: "var(--dev-butter)",
  leaf: "var(--dev-leaf)",
  sheet: "var(--mascot-sheet)",
  bluewash: "var(--dev-bluewash)",
  card: "#ffffff",
  paper: "var(--dev-paper)",
}
/** Pixel-box face colour for a paper. */
export const face = (p: Paper = "card") => ({ "--pb-face": paperVar[p] }) as CSSProperties

const mono = "font-(family-name:--gallery-mono)"
const codeFont = "font-(family-name:--play-mono)"
export const kicker = cn(mono, "text-xs font-medium tracking-[1.4px] uppercase")
const inlineCode = cn(codeFont, "rounded-[5px] bg-(--ink-3) px-[5px] py-px text-[0.86em] text-(--dev-pencil) [overflow-wrap:anywhere]")

export function RichText({ text }: { text: Rich }) {
  if (typeof text === "string") return <>{text}</>
  return (
    <>
      {text.map((run, i) => (
        <RunView key={i} run={run} />
      ))}
    </>
  )
}

function RunView({ run }: { run: Run }) {
  if (typeof run === "string") return <>{run}</>
  if ("b" in run) return <strong className="font-semibold text-(--dev-pencil)">{run.b}</strong>
  if ("code" in run) return <code className={inlineCode}>{run.code}</code>
  if ("a" in run)
    return (
      <SiteLink href={run.href} className="site-link font-medium text-(--dev-blue) underline decoration-(--dev-blue)/30 underline-offset-4 transition-colors hover:decoration-(--dev-blue)">
        {run.a}
      </SiteLink>
    )
  return (
    <kbd className="mx-0.5 -mt-0.5 inline-flex size-6 items-center justify-center rounded-md border border-(--dev-fiber) bg-(--ink-3) align-middle text-[15px] leading-none">
      +
    </kbd>
  )
}

/** Copies text, then shows a check for a moment. */
function CopyButton({ text, label = "Copy", tone = "night" }: { text: string; label?: string; tone?: "night" | "plain" }) {
  const [done, setDone] = useState(false)
  const copy = () => {
    navigator.clipboard?.writeText(text).then(
      () => {
        setDone(true)
        setTimeout(() => setDone(false), 1600)
      },
      () => {},
    )
  }
  return (
    <motion.button
      type="button"
      onClick={copy}
      whileTap={{ scale: 0.9 }}
      transition={spring}
      aria-label={done ? "Copied" : `${label} to clipboard`}
      className={cn(
        "pixel-clip-4 relative flex h-7 min-w-[58px] shrink-0 items-center justify-center gap-1 overflow-hidden px-2.5 text-xs font-medium transition-colors",
        mono,
        tone === "night" ? "bg-(--night-line) text-(--night-text) hover:bg-[#3a3a40]" : "text-(--night-muted) hover:text-(--night-text)",
      )}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {done ? (
          <motion.span key="done" initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -12, opacity: 0 }} transition={spring} className="flex items-center gap-1 text-(--play-mint)">
            <CheckIcon className="size-3.5" />
            Copied
          </motion.span>
        ) : (
          <motion.span key="copy" initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -12, opacity: 0 }} transition={spring}>
            {label}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  )
}

function WindowLights() {
  return (
    <span className="flex items-center gap-1.5" aria-hidden="true">
      <span className="size-[9px] rounded-full bg-(--video-red)" />
      <span className="size-[9px] rounded-full bg-(--video-yellow)" />
      <span className="size-[9px] rounded-full bg-(--play-mint)" />
    </span>
  )
}

function TermLineView({ line }: { line: TermLine }) {
  const row = "flex items-start gap-2"
  const text = cn(codeFont, "text-[13px] leading-[1.65] whitespace-pre-wrap [overflow-wrap:anywhere]")
  if ("gap" in line) return <span className="block h-2" />
  if ("cmd" in line)
    return (
      <span className={row}>
        <span className={cn(text, "w-2.5 shrink-0 text-(--play-mint)")}>$</span>
        <span className={cn(text, "text-(--night-text)")}>{line.cmd}</span>
      </span>
    )
  if ("ok" in line || "fail" in line || "warn" in line) {
    const [mark, color, value] = "ok" in line ? ["✓", "text-(--play-mint)", line.ok] : "fail" in line ? ["✗", "text-(--video-red)", line.fail] : ["!", "text-(--video-yellow)", line.warn]
    return (
      <span className={row}>
        <span className={cn(text, "w-2.5 shrink-0 font-medium", color)}>{mark}</span>
        <span className={cn(text, "text-(--night-muted)")}>{value}</span>
      </span>
    )
  }
  if ("success" in line) return <span className={cn(text, "mt-1 font-medium text-(--play-mint)")}>{line.success}</span>
  if ("summary" in line) return <span className={cn(text, "font-medium text-(--night-text)")}>{line.summary}</span>
  return <span className={cn(text, "text-(--night-muted)")}>{line.out}</span>
}

function Terminal({ title = "Terminal", lines }: { title?: string; lines: TermLine[] }) {
  const commands = lines.filter((l): l is { cmd: string } => "cmd" in l).map((l) => l.cmd)
  const copyText = commands.length ? commands.join("\n") : lines.map((l) => ("out" in l ? l.out : "")).join("\n").trim()
  return (
    <div className="pixel-clip-12 flex w-full flex-col bg-(--dev-pencil)">
      <div className="grid h-11 grid-cols-[1fr_auto_1fr] items-center border-b border-(--night-line) px-4 sm:px-5">
        <WindowLights />
        <span className={cn(mono, "text-xs text-(--night-muted)")}>{title}</span>
        <span className="justify-self-end">
          <CopyButton text={copyText} />
        </span>
      </div>
      <div className="flex flex-col gap-1.5 overflow-x-auto px-4 pt-4 pb-5 sm:px-5">
        {lines.map((line, i) => (
          <TermLineView key={i} line={line} />
        ))}
      </div>
    </div>
  )
}

function Command({ text }: { text: string }) {
  return (
    <div className="pixel-clip-4 flex min-h-10 w-full items-center gap-2.5 bg-(--dev-pencil) py-1.5 pr-1.5 pl-3.5">
      <span className={cn(codeFont, "text-sm text-(--play-mint)")}>$</span>
      <span className={cn(codeFont, "flex-1 text-sm text-(--night-text) [overflow-wrap:anywhere]")}>{text}</span>
      <CopyButton text={text} tone="plain" />
    </div>
  )
}

const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"

function Actions({ items, start = "A" }: { items: Rich[]; start?: string }) {
  const first = letters.indexOf(start)
  return (
    <ol className="flex w-full flex-col gap-3">
      {items.map((item, i) => (
        <li key={i} className="flex items-start gap-3">
          <span aria-hidden="true" className={cn("pixel-clip-4 mt-px grid size-6 shrink-0 place-items-center bg-(--ink-3) text-xs font-medium text-(--dev-pencil)", mono)}>
            {letters[first + i]}
          </span>
          <span className="flex-1 text-base leading-[1.6] text-(--dev-pencil)">
            <RichText text={item} />
          </span>
        </li>
      ))}
    </ol>
  )
}

function Result({ text }: { text: Rich }) {
  return (
    <div className="pixel-clip-8 flex w-full flex-col gap-1 bg-(--dev-leaf) px-4 py-3 sm:flex-row sm:items-start sm:gap-3">
      <span className={cn(kicker, "shrink-0 pt-[3px] text-(--dev-pencil)")}>Result</span>
      <span className="flex-1 text-[15px] leading-[1.6] text-(--dev-pencil)">
        <RichText text={text} />
      </span>
    </div>
  )
}

function Conditions({ rows }: { rows: [Rich, Rich][] }) {
  return (
    <div className="mt-1 flex w-full flex-col">
      {rows.map(([when, then], i) => (
        <div key={i} className="grid gap-1 border-t border-(--dev-fiber) py-3 md:grid-cols-[236px_minmax(0,1fr)] md:gap-x-6">
          <span className="text-[15px] leading-[1.55] font-semibold text-(--dev-pencil)">
            <RichText text={when} />
          </span>
          <span className="text-[15px] leading-[1.55] text-(--play-ink-soft)">
            <RichText text={then} />
          </span>
        </div>
      ))}
    </div>
  )
}

const calloutStyle = {
  note: { paper: "sky" as Paper, label: "Note", color: "text-(--dev-blue)", art: "/site/notebook.webp", artClass: "h-12 w-14" },
  tip: { paper: "leaf" as Paper, label: "Tip", color: "text-(--green-11)", art: "/site/notebook.webp", artClass: "h-12 w-14" },
  caution: { paper: "butter" as Paper, label: "Caution", color: "text-(--note-ink)", art: "/site/docs/caution-cone.webp", artClass: "size-14" },
}

function Callout({ kind, text, label, art }: { kind: "note" | "caution" | "tip"; text: Rich; label?: string; art?: string }) {
  const s = calloutStyle[kind]
  return (
    <motion.aside
      initial={{ opacity: 0, y: 10 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -10% 0px" }}
      transition={spring}
      style={face(s.paper)}
      className="pixel-box mt-2 flex w-full items-start gap-3 pt-4 pr-6 pb-6 pl-4 sm:items-center sm:gap-4 sm:pr-8"
    >
      <img src={art ?? s.art} alt="" loading="lazy" className={cn("shrink-0 object-contain max-sm:size-11", s.artClass)} />
      <div className="flex flex-1 flex-col gap-1">
        <span className={cn(kicker, s.color)}>{label ?? s.label}</span>
        <span className="text-[15px] leading-[1.55] font-medium text-(--dev-pencil)">
          <RichText text={text} />
        </span>
      </div>
    </motion.aside>
  )
}

function Table({ block }: { block: Extract<Block, { t: "table" }> }) {
  const { head, rows, cols, code = [], strong = [], chips = [], sticker } = block
  const cell = (c: Rich, i: number) => {
    if (code.includes(i) && typeof c === "string")
      return <span className={cn(codeFont, "w-fit max-w-full rounded-md bg-(--ink-3) px-2 py-1 text-[13px] leading-normal text-(--dev-pencil) [overflow-wrap:anywhere]")}>{c}</span>
    if (chips.includes(i) && typeof c === "string")
      return <span className="pixel-clip-4 w-fit bg-(--dev-leaf) px-2 py-1 text-[13px] leading-none font-medium text-(--dev-pencil)">{c}</span>
    return (
      <span className={cn("text-[15px] leading-[1.55]", strong.includes(i) ? "font-semibold text-(--dev-pencil)" : i === 0 ? "text-(--dev-pencil)" : "text-(--play-ink-soft)")}>
        <RichText text={c} />
      </span>
    )
  }
  return (
    <div className="pixel-box is-card relative mt-4 w-full p-2">
      {sticker && <img src={sticker} alt="" aria-hidden="true" loading="lazy" className="absolute -top-11 right-7 h-[90px] w-[78px] rotate-6 object-contain max-sm:-top-9 max-sm:right-4 max-sm:h-[68px] max-sm:w-[60px]" />}
      <div className="flex flex-col px-4 pt-5 pb-4 sm:px-6" style={{ "--cols": cols } as CSSProperties}>
        {head.length > 0 && (
          <div className="hidden gap-x-6 pb-3 md:grid md:grid-cols-(--cols)">
            {head.map((h) => (
              <span key={h} className={cn(kicker, "text-(--play-ink-soft)")}>
                {h}
              </span>
            ))}
          </div>
        )}
        {rows.map((row, r) => (
          <div key={r} className={cn("grid items-start gap-1.5 py-4 md:grid-cols-(--cols) md:gap-x-6", (r > 0 || head.length > 0) && "border-t border-(--dev-fiber)", r === 0 && head.length > 0 && "max-md:border-t-0 max-md:pt-1")}>
            {row.map((c, i) => (
              <div key={i} className="flex min-w-0 flex-col gap-1">
                {/* Phones show each column's label above its value. */}
                {head[i] && i > 0 && <span className={cn(kicker, "text-[11px] text-(--play-ink-soft) md:hidden")}>{head[i]}</span>}
                {cell(c, i)}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function Cards({ block }: { block: Extract<Block, { t: "cards" }> }) {
  return (
    <div className={cn("mt-2 grid w-full grid-cols-1 gap-4", block.cols === 3 ? "md:grid-cols-3" : "sm:grid-cols-2")}>
      {block.items.map((card, i) => (
        <motion.div key={i} whileHover={{ y: -3 }} transition={spring} style={face(card.paper)} className="pixel-box flex flex-col gap-2.5 pt-5 pr-6 pb-7 pl-5 sm:pr-8 sm:pl-6">
          {card.art && <img src={card.art} alt="" loading="lazy" className="h-16 w-fit object-contain" />}
          {card.label && <span className={cn(kicker, "text-(--play-ink-soft)")}>{card.label}</span>}
          {card.title && <span className={cn(display, "text-xl leading-[1.15] tracking-[-0.5px]")}>{card.title}</span>}
          {card.text && (
            <span className="text-[15px] leading-[1.6] text-(--dev-pencil)">
              <RichText text={card.text} />
            </span>
          )}
          {card.command && <Command text={card.command} />}
        </motion.div>
      ))}
    </div>
  )
}

/**
 * Every panel stays in the DOM. The inactive ones are hidden with `hidden="until-found"` so browser find,
 * screen readers and search crawlers can still reach the text, while only the selected panel is painted.
 * React's `hidden` prop is boolean-only, so the ref upgrades it after mount.
 */
function TabPanel({ active, id, labelledBy, children }: { active: boolean; id: string; labelledBy: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const panel = ref.current
    if (!panel) return
    if (active) panel.removeAttribute("hidden")
    else panel.setAttribute("hidden", "until-found")
  }, [active])
  return (
    <motion.div
      ref={ref}
      id={id}
      role="tabpanel"
      aria-labelledby={labelledBy}
      hidden={!active}
      initial={false}
      animate={active ? { opacity: 1, y: 0 } : { opacity: 0, y: 4 }}
      transition={spring}
      className="flex flex-col gap-4"
    >
      {children}
    </motion.div>
  )
}

function Tabs({ tabs, id }: { tabs: { label: string; blocks: Block[] }[]; id: string }) {
  const [active, setActive] = useState(0)
  // Only the selected tab is in the tab order, so Arrow/Home/End must move selection and focus together.
  const move = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const next =
      event.key === "ArrowRight" ? (active + 1) % tabs.length : event.key === "ArrowLeft" ? (active - 1 + tabs.length) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1
    if (next < 0) return
    event.preventDefault()
    setActive(next)
    requestAnimationFrame(() => document.getElementById(`${id}-tab-${next}`)?.focus())
  }
  return (
    <div className="flex w-full flex-col gap-4">
      <div role="tablist" className="-mx-1 flex items-center gap-1 overflow-x-auto border-b border-(--dev-fiber) px-1 pb-3 [scrollbar-width:none]">
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-selected={i === active}
            aria-controls={`${id}-panel-${i}`}
            tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
            onKeyDown={move}
            className={cn(
              "relative isolate shrink-0 px-3.5 pt-[9px] pb-[11px] text-sm leading-none whitespace-nowrap transition-colors",
              i === active ? "font-semibold text-(--dev-pencil)" : "font-medium text-(--play-ink-soft) hover:text-(--dev-pencil)",
            )}
          >
            {i === active && <motion.span layoutId={`${id}-tab`} transition={spring} className="pixel-box is-ivory absolute inset-0 -z-10" />}
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab, i) => (
        <TabPanel key={tab.label} active={i === active} id={`${id}-panel-${i}`} labelledBy={`${id}-tab-${i}`}>
          <Blocks blocks={tab.blocks} id={`${id}-${i}`} />
        </TabPanel>
      ))}
    </div>
  )
}

const bulletColors = ["bg-(--dev-blue)", "bg-(--green-9)", "bg-(--video-yellow)", "bg-(--video-red)", "bg-(--play-lilac)"]

function BlockView({ block, id }: { block: Block; id: string }): ReactNode {
  switch (block.t) {
    case "p":
      return (
        <p className={cn("max-w-[640px]", block.size === "small" ? "text-[15px] leading-[1.65] text-(--play-ink-soft)" : "text-base leading-[1.65] text-(--play-ink-soft) md:text-[17px]")}>
          <RichText text={block.text} />
        </p>
      )
    case "h3":
      return <h3 className={cn(display, "mt-3 text-xl leading-[1.2] tracking-[-0.4px] md:text-[22px]")}>{block.text}</h3>
    case "actions":
      return <Actions items={block.items} start={block.start} />
    case "terminal":
      return (
        <div className="flex w-full flex-col gap-2">
          <Terminal title={block.title} lines={block.lines} />
          {block.caption && (
            <span className="text-sm leading-[1.55] text-(--play-ink-soft)">
              <RichText text={block.caption} />
            </span>
          )}
        </div>
      )
    case "command":
      return <Command text={block.text} />
    case "result":
      return <Result text={block.text} />
    case "conditions":
      return <Conditions rows={block.rows} />
    case "callout":
      return <Callout kind={block.kind} text={block.text} label={block.label} art={block.art} />
    case "table":
      return <Table block={block} />
    case "cards":
      return <Cards block={block} />
    case "tabs":
      return <Tabs tabs={block.tabs} id={id} />
    case "list":
      return (
        <ul className={cn("grid w-full gap-x-8 gap-y-2.5", block.cols === 2 && "sm:grid-cols-2")}>
          {block.items.map((item, i) => (
            <li key={i} className="flex items-start gap-3 text-[15px] leading-[1.55] text-(--dev-pencil)">
              <span aria-hidden="true" className={cn("mt-[7px] size-2 shrink-0", bulletColors[i % bulletColors.length])} />
              <span>
                <RichText text={item} />
              </span>
            </li>
          ))}
        </ul>
      )
    case "node":
      return <div className="w-full">{block.node}</div>
  }
}

export function Blocks({ blocks, id }: { blocks: Block[]; id: string }) {
  return (
    <>
      {blocks.map((b, i) => (
        <Fragment key={i}>
          <BlockView block={b} id={`${id}-${i}`} />
        </Fragment>
      ))}
    </>
  )
}

/** The "Read the page" arrow link used by next cards and the help card. */
export function ArrowLink({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-[14.5px] leading-none font-semibold text-(--dev-blue)">
      {children}
      <ArrowRight className="size-4 transition-transform duration-300 ease-(--spring) group-hover:translate-x-1" />
    </span>
  )
}
