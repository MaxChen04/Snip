// Server entry for the prerender step. It renders one canonical route with
// renderToString so the browser receives the whole page, then the matching
// client entry hydrates it. The SEO data and structured-data builders are
// re-exported here so scripts/prerender-site.mjs can import one SSR module
// instead of starting a TypeScript loader.
import { StrictMode, type ReactNode } from "react"
import { renderToString } from "react-dom/server"
import { Router } from "wouter"
import { LandingPage } from "@/components/landing-page"
import { DocsPage, isDocSlug } from "@/components/docs/docs-page"
import { AlternativesHubPage } from "@/components/site/compare/alternatives-hub-page"
import { ComparePage, isCompareSlug } from "@/components/site/compare/compare-page"
import { gutter, Nav, SiteFooter } from "@/components/site/site-chrome"
import { cn } from "@/lib/utils"

export { ALL_SITE_PATHS, DOC_PATHS, galleryComparison, siteSeo } from "@/site/seo-copy"
export type { SitePath } from "@/site/seo-copy"
export { buildStructuredData, serializeJsonLd } from "@/site/structured-data"

/**
 * The 404 tree. Kept byte-for-byte in sync with the same component in
 * entry-docs.tsx: the prerendered HTML must match what hydration renders.
 */
function NotFound() {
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

function tree(pathname: string): { node: ReactNode; status: number; template: "home" | "docs" } {
  if (pathname === "/") return { node: <LandingPage />, status: 200, template: "home" }
  if (pathname.startsWith("/docs/")) {
    const slug = pathname.slice("/docs/".length)
    if (isDocSlug(slug)) return { node: <DocsPage slug={slug} />, status: 200, template: "docs" }
  }
  if (pathname === "/alternatives") return { node: <AlternativesHubPage />, status: 200, template: "docs" }
  if (pathname.startsWith("/alternatives/")) {
    const slug = pathname.slice("/alternatives/".length)
    if (isCompareSlug(slug)) return { node: <ComparePage slug={slug} />, status: 200, template: "docs" }
  }
  return { node: <NotFound />, status: 404, template: "docs" }
}

/** Render one public route. `urlPath` may carry a query or hash; they are ignored. */
export function render(urlPath: string): { html: string; status: number; template: "home" | "docs" } {
  const pathname = urlPath.split(/[?#]/)[0] || "/"
  const { node, status, template } = tree(pathname)
  const html = renderToString(
    <StrictMode>
      <Router ssrPath={pathname}>{node}</Router>
    </StrictMode>,
  )
  return { html, status, template }
}
