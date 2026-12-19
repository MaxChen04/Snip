import { gutter, Nav, SiteFooter } from "@/components/site/site-chrome"
import { cn } from "@/lib/utils"

/**
 * The public site's 404 tree, shared by SSR prerendering and the docs client
 * entry so prerendered HTML matches hydration byte-for-byte.
 */
export function NotFoundPage() {
  return (
    <div className="snip-site min-h-svh overflow-x-clip">
      <Nav />
      <main className={cn("mx-auto flex min-h-[60svh] max-w-[720px] flex-col items-start justify-center gap-4", gutter)}>
        <p className="[font-family:var(--gallery-mono)] text-xs font-medium tracking-[1.4px] text-(--play-ink-soft) uppercase">404</p>
        <h1 className={cn("[font-family:var(--play-display)] text-[44px] leading-[0.95] font-bold tracking-[-0.04em] md:text-[64px]")}>This page isn’t on the shelf</h1>
        <p className="text-[17px] leading-[1.55] text-(--play-ink-soft)">The link may be old, or the page may have moved into the docs.</p>
        <div className="flex flex-wrap gap-3 pt-2">
          <a href="/" className="site-btn is-primary">
            Back to home
          </a>
          <a href="/docs/install" className="site-btn is-paper">
            Read the docs
          </a>
        </div>
      </main>
      <SiteFooter />
    </div>
  )
}
