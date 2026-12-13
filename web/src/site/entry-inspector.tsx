// The homepage hero's inspector (site/inspector.html, framed by components/site/hero-app-window.tsx): the app's own
// ItemInspector over the sample library, in a document of its own so the app's code and styles never load with the
// homepage. The hero says which save to open; closing, or picking the website, tells the hero.
import { StrictMode, useEffect, useState, type MouseEvent } from "react"
import { createRoot } from "react-dom/client"
import { Toaster } from "sonner"
import { ItemInspector } from "@/components/canvas/item-inspector"
import type { CanvasItem } from "@/components/canvas/types"
import type { InspectorMessage } from "@/components/site/hero-app-window"
import { sampleLibrary, type SampleLibrary } from "./sample-api"
import "./inspector.css"

const post = (m: InspectorMessage) => window.parent.postMessage(m, window.location.origin)

/** A canvas key ("page:<id>", "section:<page>:<index>", "animation:<id>") as the item the app's canvas would open. */
function itemOf(lib: SampleLibrary, key: string): CanvasItem | null {
  const [kind, id, index] = key.split(":")
  for (const { reference: r, pages, animations } of Object.values(lib.references)) {
    const reference = { id: r.id, title: r.title, name: r.name, domain: r.domain, favicon: r.favicon }
    if (kind === "animation") {
      const a = animations.find((x) => x.id === id)
      if (a) return { kind, id, animation: { ...a, reference } }
      continue
    }
    const page = pages.find((p) => p.id === id)
    if (!page) continue
    if (kind === "page") return { kind, id, page: { ...page, reference } }
    const i = Number(index)
    const s = page.sections[i]
    if (!s) return null
    return {
      kind: "section",
      id: id + ":" + i,
      section: { id: id + ":" + i, pageId: id, referenceId: r.id, index: i, kind: s.kind, label: s.label, key: s.key, thumbKey: null, width: page.desktopWidth ?? 1440, height: s.height, path: page.path, url: page.url, reference, createdAt: page.createdAt },
    }
  }
  return null
}

function Inspector() {
  const [lib, setLib] = useState<SampleLibrary | null>(null)
  const [open, setOpen] = useState<{ key: string; keys: string[] } | null>(null)

  useEffect(() => {
    // Each open reads the library again if the last read failed; a save it doesn't hold tells the hero it failed.
    const onMessage = (e: MessageEvent<InspectorMessage>) => {
      if (e.origin !== window.location.origin || e.source !== window.parent || e.data.type !== "open") return
      const { key, keys } = e.data
      sampleLibrary().then(
        (l) => {
          if (!itemOf(l, key)) return post({ type: "failed" })
          setLib(l)
          setOpen({ key, keys })
        },
        () => post({ type: "failed" }),
      )
    }
    window.addEventListener("message", onMessage)
    void sampleLibrary().catch(() => {})
    post({ type: "ready" })
    return () => window.removeEventListener("message", onMessage)
  }, [])

  const item = lib && open ? itemOf(lib, open.key) : null
  useEffect(() => {
    if (item) post({ type: "shown" })
  }, [item?.kind, item?.id])

  if (!open || !item) return null
  const index = open.keys.indexOf(open.key)
  const step = (to: number) => () => setOpen({ ...open, key: open.keys[to] })
  const close = () => {
    setOpen(null)
    post({ type: "closed" })
  }
  // Links into a website go to the app's canvas, which this page is not: the site's own chip shows it on the hero's
  // canvas instead, and a link to one of its saves opens that save here.
  const onClickCapture = (e: MouseEvent) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="/?site="]')
    if (!link) return
    e.preventDefault()
    e.stopPropagation()
    const params = new URL(link.href).searchParams
    const key = params.get("open")
    if (key) setOpen({ ...open, key })
    else {
      post({ type: "site", id: params.get("site")! })
      close()
    }
  }
  return (
    <div onClickCapture={onClickCapture}>
      <ItemInspector
        readOnly
        item={item}
        onClose={close}
        position={index >= 0 ? { index, total: open.keys.length } : undefined}
        onPrev={index > 0 ? step(index - 1) : undefined}
        onNext={index >= 0 && index < open.keys.length - 1 ? step(index + 1) : undefined}
      />
    </div>
  )
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Inspector />
    <Toaster position="bottom-center" theme="light" />
  </StrictMode>,
)
