export { cn } from "cn"

/** True once the text is on the clipboard; false when the browser refuses it or has no clipboard API. */
export const copyToClipboard = (text: string) =>
  (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(() => true, () => false)

export function formatBytes(n: number) {
  if (n < 1024 ** 2) return `${Math.max(0, Math.round(n / 1024))} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`
  return `${+(n / 1024 ** 3).toFixed(1)} GB`
}
