// The sign-in window as a child of Snip.app: `node --import tsx sign-in-main.ts <provider> <accounts folder> [refresh]`. With
// `refresh` it runs the quiet refresh instead of opening a window. It reports over the IPC channel and stops when the app sends
// snip:cancel or goes away.

import { PROVIDERS } from "./accounts"
import { findChrome, refreshSignIn, signIn } from "./sign-in"

export type SignInStatus = "no-chrome" | "waiting" | "saved" | "cancelled" | "timed-out" | "signed-out" | "no-profile" | "failed"

const send = (status: SignInStatus, error?: string) =>
  new Promise<void>((resolve) => (process.send ? process.send({ type: "snip:sign-in", status, ...(error ? { error } : {}) }, () => resolve()) : resolve()))

const [id, dir, mode] = process.argv.slice(2)
const provider = PROVIDERS.find((p) => p.id === id)
if (!provider || !dir || (mode !== undefined && mode !== "refresh")) {
  await send("failed", "Unknown account type.")
  process.exit(2)
}
const chrome = findChrome()
if (!chrome) {
  await send("no-chrome")
  process.exit(0)
}
const stop = new AbortController()
process.on("message", (message: { type?: string } | null) => { if (message?.type === "snip:cancel") stop.abort() })
process.on("disconnect", () => stop.abort())
for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(name, () => stop.abort())
try {
  const result =
    mode === "refresh"
      ? await refreshSignIn({ provider, chrome, dir, signal: stop.signal })
      : await signIn({ provider, chrome, dir, signal: stop.signal, onOpen: () => void send("waiting") })
  await send(result)
  process.exit(0)
} catch (error) {
  // The message is Snip's own (Chrome did not start, the page did not open); nothing from a page or a cookie.
  await send("failed", String((error as Error)?.message ?? error).split("\n")[0]!.slice(0, 300))
  process.exit(1)
}
