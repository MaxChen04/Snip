// Entry for the public site build (vite.site.config.ts): only the signed-out
// pages, with no API calls. The app entry is main.tsx.
import { lazy, StrictMode, Suspense, useEffect, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { AnimatePresence, motion } from "motion/react"
import { ThemeProvider } from "@/components/theme-provider"
import { Redirect, Route, Switch, useLocation } from "wouter"
import { Spinner } from "@/components/ui/spinner"
import { LandingPage } from "@/components/landing-page"
import "./index.css"

const GuidePage = lazy(() => import("@/components/guide-page").then((m) => ({ default: m.GuidePage })))
// The docs load as their own chunk: the landing page does not pay for them.
const Docs = lazy(() => import("@/components/docs/docs-route").then((m) => ({ default: m.DocsRoute })))

function NotFound() {
  return (
    <div className="grid min-h-svh place-items-center px-4 text-center">
      <div className="flex flex-col items-center gap-3">
        <p className="text-xs font-medium text-muted-foreground">404</p>
        <h1 className="text-2xl font-medium tracking-[-0.03em]">This page isn’t on the shelf</h1>
        <a href="/" className="mt-2 rounded-full bg-fill-2 px-3.5 py-1.5 text-xs font-medium text-foreground hover:bg-fill-3">
          Back to home
        </a>
      </div>
    </div>
  )
}

const Loading = () => (
  <div className="grid min-h-svh place-items-center">
    <Spinner className="size-5 text-muted-foreground" />
  </div>
)

/** After a page change, lands on the URL's #section if it has one. */
function Area({ children }: { children: ReactNode }) {
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1))
    if (id) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }))
  }, [])
  return children
}

/** Landing ↔ docs ↔ guide crossfade. Moves within the docs are animated by the docs layout itself. */
function Site() {
  const [path] = useLocation()
  const area = path === "/" ? "home" : path.startsWith("/docs") ? "docs" : path
  return (
    <AnimatePresence mode="wait" initial={false} onExitComplete={() => window.scrollTo({ top: 0 })}>
      <motion.div
        key={area}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.28, ease: [0.23, 1, 0.32, 1] } }}
        exit={{ opacity: 0, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } }}
      >
        <Suspense fallback={<Loading />}>
          <Switch location={path}>
            <Route path="/">
              <Area>
                <LandingPage />
              </Area>
            </Route>
            <Route path="/docs">
              <Redirect to="/docs/install" replace />
            </Route>
            <Route path="/docs/:slug">{(params) => <Docs slug={params.slug} />}</Route>
            <Route path="/guide">
              <GuidePage signedIn={false} />
            </Route>
            <Route>
              <NotFound />
            </Route>
          </Switch>
        </Suspense>
      </motion.div>
    </AnimatePresence>
  )
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <Site />
    </ThemeProvider>
  </StrictMode>,
)
