import { Redirect } from "wouter"
import { DocsPage, isDocSlug } from "./docs-page"

/** /docs/:slug — unknown slugs go to the first page instead of a dead end. */
export function DocsRoute({ slug }: { slug: string }) {
  return isDocSlug(slug) ? <DocsPage slug={slug} /> : <Redirect to="/docs/install" replace />
}
