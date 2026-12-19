// Docs entry for the two-page public site: every /docs/* page (and the 404)
// hydrates from here, with no landing page and no motion library in the bundle.
import { StrictMode } from "react"
import { hydrateRoot } from "react-dom/client"
import { Route, Router, Switch } from "wouter"
import { DocsRoute } from "@/components/docs/docs-route"
import { AlternativesHubPage } from "@/components/site/compare/alternatives-hub-page"
import { ComparePage, isCompareSlug } from "@/components/site/compare/compare-page"
import { NotFoundPage } from "@/components/site/not-found-page"
import "./site-entry.css"

function DocsEntry() {
  return (
    <Switch>
      <Route path="/docs">{(params) => <DocsRoute slug="install" />}</Route>
      <Route path="/docs/:slug">{(params) => <DocsRoute slug={params.slug} />}</Route>
      <Route path="/alternatives">{() => <AlternativesHubPage />}</Route>
      <Route path="/alternatives/:slug">{(params) => (isCompareSlug(params.slug) ? <ComparePage slug={params.slug} /> : <NotFoundPage />)}</Route>
      <Route component={NotFoundPage} />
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
