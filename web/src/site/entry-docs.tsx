// Docs entry for the two-page public site: every /docs/* page (and the 404)
// hydrates from here, with no landing page and no motion library in the bundle.
import { StrictMode } from "react"
import { hydrateRoot } from "react-dom/client"
import { Route, Router, Switch } from "wouter"
import { DocsRoute } from "@/components/docs/docs-route"
import { AlternativesHubPage } from "@/components/site/compare/alternatives-hub-page"
import { ComparePage, isCompareSlug } from "@/components/site/compare/compare-page"
import { gutter, Nav, SiteFooter } from "@/components/site/site-chrome"
import { cn } from "@/lib/utils"
import "./site-entry.css"

/** Unknown paths and the prerendered 404: a real page, not a blank screen. */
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

function DocsEntry() {
  return (
    <Switch>
      <Route path="/docs">{(params) => <DocsRoute slug="install" />}</Route>
      <Route path="/docs/:slug">{(params) => <DocsRoute slug={params.slug} />}</Route>
      <Route path="/alternatives">{() => <AlternativesHubPage />}</Route>
      <Route path="/alternatives/:slug">{(params) => (isCompareSlug(params.slug) ? <ComparePage slug={params.slug} /> : <NotFound />)}</Route>
      <Route component={NotFound} />
    </Switch>
  )
}

hydrateRoot(
  document.getElementById("root")!,
  <StrictMode>
    <Router>
      <DocsEntry />
    </Router>
  </StrictMode>,
)
