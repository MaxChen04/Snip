import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { ThemeProvider } from "@/components/theme-provider"
import { MessageDrawer } from "@/components/message-drawer"
import { SearchModelsNotice } from "@/components/search-models-notice"
import { TooltipProvider } from "@/components/ui/tooltip"
import { App } from "./App"
import "./index.css"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider>
        {/* Before the pages in the DOM, so Tab reaches its buttons without passing every tile. */}
        <MessageDrawer />
        <App />
        <SearchModelsNotice />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
)
