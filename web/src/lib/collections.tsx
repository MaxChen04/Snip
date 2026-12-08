import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react"
import { RELOAD_EVENT } from "@/components/canvas/types"
import { api, type Collection } from "@/lib/api"

const Ctx = createContext<{ collections: Collection[]; refresh: () => Promise<void> }>({
  collections: [],
  refresh: async () => {},
})

export function CollectionsProvider({ children }: { children: ReactNode }) {
  const [collections, setCollections] = useState<Collection[]>([])
  const refresh = useCallback(async () => setCollections(await api.collections()), [])
  useEffect(() => {
    // Boards change elsewhere too (an agent makes one): every library reload reads them again.
    const load = () => void refresh().catch(() => {})
    load()
    window.addEventListener(RELOAD_EVENT, load)
    return () => window.removeEventListener(RELOAD_EVENT, load)
  }, [refresh])
  return <Ctx.Provider value={{ collections, refresh }}>{children}</Ctx.Provider>
}

export const useCollections = () => useContext(Ctx)
