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
import { NotFoundPage } from "@/components/site/not-found-page"

export { ALL_SITE_PATHS, DOC_PATHS, siteSeo } from "@/site/seo-copy"
export type { SitePath } from "@/site/seo-copy"
export { buildStructuredData, serializeJsonLd } from "@/site/structured-data"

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
  return { node: <NotFoundPage />, status: 404, template: "docs" }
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
