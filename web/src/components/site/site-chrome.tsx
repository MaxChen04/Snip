import { useEffect, useState, type MouseEvent, type ReactNode } from "react"
import { Link, useLocation } from "wouter"
import { ArrowRight, GithubIcon } from "@/components/site/site-icons"
import { cn } from "@/lib/utils"
import { PUBLIC_SITE, REPO_URL, signInHref } from "@/lib/site"
import "@/components/site/site.css"

// Shared chrome for the public site's pages: nav, buttons, links and footer.
// No motion library here: the two-entry site navigates with real page loads
// (sped up by Speculation Rules) and every transition below is CSS.

// Self-hosted instances sign in; the public site points to the source.
const primaryHref = () => (PUBLIC_SITE ? REPO_URL : signInHref())
const primaryLabel = PUBLIC_SITE ? "Star on GitHub" : "Sign in"
// The public site has its own docs; a self-hosted instance keeps the in-app guide.
export const docsHref = PUBLIC_SITE ? "/docs/install" : "/guide"
export const display = "[font-family:var(--play-display)] font-bold"
// Side margins per breakpoint (16 / 20 / 24 / 40 / 64 px) live in site.css and never sit under the iOS safe area.
export const gutter = "site-gutter"

export function Mascot({ className }: { className?: string }) {
  return <img src="/site/mascot.webp" alt="" width={256} height={256} loading="eager" decoding="async" draggable={false} className={cn("select-none", className)} />
}

export function PrimaryButton({ className }: { className?: string }) {
  return (
    <a href={primaryHref()} className={cn("site-btn is-primary", className)}>
      {PUBLIC_SITE && <GithubIcon className="size-[18px]" />}
      {primaryLabel}
    </a>
  )
}

/** The nav's GitHub (or Sign in) link: paper, so each page's own call to action is its only dark button. */
function NavButton({ className }: { className?: string }) {
  return (
    <a href={primaryHref()} className={cn("site-btn is-paper is-small", className)}>
      {PUBLIC_SITE && <GithubIcon className="size-4" />}
      {PUBLIC_SITE ? "GitHub" : "Sign in"}
    </a>
  )
}

export function PaperButton({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <SiteLink href={href} className={cn("site-btn is-paper", className)}>
      {children}
    </SiteLink>
  )
}

const navLinks = [
  ["Product", "/#watch"],
  ["Docs", docsHref],
  ...(PUBLIC_SITE ? ([["Alternatives", "/alternatives"]] as [string, string][]) : []),
  ["Changelog", `${REPO_URL}/releases`],
]

/** Which prerendered page a path belongs to: the home entry or the docs/compare entry. */
const entryOf = (path: string) =>
  path === "/" || path === "" ? "home" : path.startsWith("/docs") || path.startsWith("/alternatives") ? "docs" : "other"

/**
 * A link that stays inside the current prerendered entry (the router handles it)
 * and is a plain anchor for everything else: the other entry, other sites,
 * llms.txt and self-hosted instances. Crossing entries on the public site is a
 * real navigation, which is exactly what the Speculation Rules prefetch and
 * prerender. Same-page hashes scroll smoothly without a reload.
 */
export function SiteLink({ href, onClick, ...props }: React.ComponentProps<"a"> & { href: string }) {
  const [location, navigate] = useLocation()
  const external = !href.startsWith("/") || href.startsWith("//")
  const fileLike = href.startsWith("/llms.txt") || /\.md($|\?)/.test(href)
  const hashAt = href.indexOf("#")
  const hash = hashAt === -1 ? "" : href.slice(hashAt + 1)
  const rawPath = hashAt === -1 ? href : href.slice(0, hashAt)
  const path = rawPath || location
  const routed = !external && !fileLike && (PUBLIC_SITE ? entryOf(path) === entryOf(location) : true)
  const samePage = path === location

  const scrollToHash = () => {
    if (hash) document.getElementById(hash)?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  const onAnchorClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented || !routed) return
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (event.currentTarget.target && event.currentTarget.target !== "_self") return
    if (samePage) {
      if (!hash) return
      event.preventDefault()
      scrollToHash()
      window.history.pushState(null, "", href)
      return
    }
    event.preventDefault()
    navigate(path)
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior })
      if (hash) requestAnimationFrame(scrollToHash)
    })
  }

  if (routed && !hash) return <Link href={href} onClick={onClick} {...props} />
  return <a href={href} onClick={onAnchorClick} {...props} />
}

const isActive = (location: string, href: string) => {
  if (!href.startsWith("/") || href.startsWith("/#") || href === "/") return false
  const section = href === "/docs" || href.startsWith("/docs/") ? "/docs" : href
  return location === section || location.startsWith(`${section}/`)
}

export function Nav() {
  const [open, setOpen] = useState(false)
  const [location] = useLocation()
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false)
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])
  return (
    // The top padding keeps the bar clear of the notch and Dynamic Island when the page draws edge to edge.
    <header className="site-nav sticky top-0 z-50 pt-[env(safe-area-inset-top)]" data-open={open}>
      <div className={cn("flex h-14 items-center justify-between min-[414px]:h-16 md:h-[76px]", gutter)}>
        <SiteLink href="/" aria-label="Snip home" className="group flex items-center gap-2.5">
          <Mascot className="size-8 transition-transform duration-300 ease-(--spring) group-hover:-rotate-8 group-hover:scale-110 md:size-9" />
          <span className={cn(display, "text-[26px] leading-none tracking-[-0.9px] md:text-[32px]")}>Snip</span>
        </SiteLink>
        <nav aria-label="Main" className="flex items-center gap-2 md:gap-7">
          <div className="hidden items-center gap-1.5 md:flex">
            {navLinks.map(([label, href]) => {
              const active = isActive(location, href)
              return (
                <SiteLink
                  key={label}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "site-link relative isolate rounded-full px-4 py-2.5 text-[15px] leading-none transition-colors duration-150",
                    active ? "font-semibold text-(--dev-pencil)" : "font-medium text-(--play-ink-soft) hover:bg-(--dev-fiber)/50 hover:text-(--dev-pencil)",
                  )}
                >
                  {active && <span aria-hidden="true" className="pixel-pill is-ivory absolute inset-0 -z-10" />}
                  {label}
                </SiteLink>
              )
            })}
          </div>
          <NavButton className="max-md:h-9 max-md:px-3.5 max-md:text-[13px]" />
          <button
            type="button"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="site-menu"
            onClick={() => setOpen((o) => !o)}
            data-open={open}
            className="site-btn is-paper grid size-9 place-items-center p-0! md:hidden"
          >
            <span className="relative block h-3 w-4" aria-hidden="true">
              <span className="site-menu-bar top-px data-[open=true]:top-[5px] data-[open=true]:rotate-45" />
              <span className="site-menu-bar top-[9px] data-[open=true]:top-[5px] data-[open=true]:-rotate-45" />
            </span>
          </button>
        </nav>
      </div>
      {open && (
        <nav id="site-menu" aria-label="Menu" className={cn("site-menu-in absolute inset-x-0 top-full border-b border-(--dev-fiber) bg-(--dev-paper) pb-4 shadow-[0_18px_30px_-20px_var(--dev-shadow)] md:hidden", gutter)}>
          <ul className="flex flex-col">
            {navLinks.map(([label, href]) => (
              <li key={label}>
                <SiteLink href={href} onClick={() => setOpen(false)} aria-current={isActive(location, href) ? "page" : undefined} className="site-link flex h-12 items-center justify-between border-t border-(--dev-fiber) text-[17px] font-semibold aria-[current=page]:text-(--dev-blue)">
                  {label}
                  <ArrowRight className="size-4 text-(--play-ink-soft)" />
                </SiteLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  )
}

export function SiteFooter() {
  const groups: [string, [string, string][]][] = [
    ["Product", [["Capture", "/#capture"], ["Watch it work", "/#watch"], ["Where it lives", "/#places"], ["FAQ", "/#faq"]]],
    ["Docs", PUBLIC_SITE ? [["Install Snip", "/docs/install"], ["Connect your agent", "/docs/connect"], ["Privacy and security", "/docs/privacy"], ["llms.txt", "/llms.txt"]] : [["Setup guide", "/guide#setup"], ["Privacy", "/guide#privacy"], ["llms.txt", "/llms.txt"]]],
    ...(PUBLIC_SITE ? ([["Compare", [["All alternatives", "/alternatives"], ["Snip vs Mobbin", "/alternatives/mobbin"], ["Snip vs Cosmos", "/alternatives/cosmos"], ["Snip vs Refero", "/alternatives/refero"]]]] as [string, [string, string][]][]) : []),
    ["Source", [["GitHub", REPO_URL], ["License", `${REPO_URL}/blob/main/LICENSE`]]],
    ["Resources", [["Changelog", `${REPO_URL}/releases`], ["Security", `${REPO_URL}/blob/main/SECURITY.md`]]],
  ]
  return (
    <footer className={cn("pt-12 pb-[calc(4rem+env(safe-area-inset-bottom))] min-[414px]:pt-14", gutter)}>
      <div className="flex flex-wrap items-start gap-x-[88px] gap-y-9 min-[414px]:gap-y-10">
        <div className="flex w-full max-w-[360px] flex-col gap-3.5">
          <SiteLink href="/" className="group flex w-fit items-center gap-2.5">
            <Mascot className="size-9 transition-transform duration-300 ease-(--spring) group-hover:-translate-y-1 group-hover:rotate-6" />
            <span className={cn(display, "text-[30px] leading-none tracking-[-1px] md:text-[32px] md:tracking-[-1.1px]")}>Snip</span>
          </SiteLink>
          <p className="text-[15px] leading-[1.55] text-(--play-ink-soft)">A private shelf for the websites you admire. Runs on your Mac, or on your own Cloudflare account.</p>
        </div>
        <nav aria-label="Footer" className="grid min-w-0 flex-[1_1_560px] grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-4 sm:gap-x-10">
          {groups.map(([title, links]) => (
            <div key={title} className="flex flex-col gap-1 md:gap-3">
              <p className="pb-1 [font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-(--play-ink-soft) uppercase md:pb-0">{title}</p>
              {links.map(([label, href]) => (
                <SiteLink
                  key={label}
                  href={href}
                  className={cn(
                    "site-link flex min-h-10 w-fit items-center text-[15px] leading-none transition-[color,translate] md:min-h-0 duration-200 hover:translate-x-0.5 hover:text-(--dev-blue)",
                    label === "llms.txt" && "[font-family:var(--gallery-mono)]",
                  )}
                >
                  {label}
                </SiteLink>
              ))}
            </div>
          ))}
        </nav>
      </div>
    </footer>
  )
}
