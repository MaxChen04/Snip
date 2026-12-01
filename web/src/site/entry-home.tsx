// Home entry for the two-page public site. The landing page is the only React
// tree in this bundle: no docs, no guide, no theme provider, no router shell.
import { StrictMode } from "react"
import { hydrateRoot } from "react-dom/client"
import { Router } from "wouter"
import { LandingPage } from "@/components/landing-page"
import "./site-entry.css"

hydrateRoot(
  document.getElementById("root")!,
  <StrictMode>
    <Router>
      <LandingPage />
    </Router>
  </StrictMode>,
)
