import { useEffect, useLayoutEffect, useRef } from "react"
import { toast, useSonner, type Action, type ToastT } from "sonner"
import { AlertCircleIcon, CheckIcon, InfoIcon, TriangleAlertIcon } from "@/components/icons"
import { Announcer } from "@/components/notify"
import { DismissButton, DrawerRow, textAction } from "@/components/drawer-row"
import { CapturePreview, CaptureStatus } from "@/components/canvas/capture-card"
import { Spinner } from "@/components/ui/spinner"
import { useCaptureSession, useCaptureView } from "@/lib/capture-session"
import { cn } from "@/lib/utils"

const DURATION = 4000
/** What went wrong takes longer to read, and often has something to do about it. */
const ERROR_DURATION = 8000

/**
 * What Snip is doing and what it has to say, in one drawer at the bottom right of the window, above the bottom controls and in
 * front of the capture preview. Mounted once, outside the pages, so it stays put through a pan, a zoom, a scroll, and a switch
 * between Canvas, Grid, a website and a board. Messages come from sonner's store (toast and notify), newest on top; the running
 * capture's status sits under them. With neither, there is no drawer.
 */
export function MessageDrawer() {
  const { toasts } = useSonner()
  const captures = useCaptureSession()
  const view = useCaptureView()
  const idle = !toasts.length && !captures.length
  const drawer = useRef<HTMLElement>(null)
  const list = useRef<HTMLOListElement>(null)

  // How high the drawer stands, for the Grid's last row to scroll clear of it and for the preview to stand on.
  useLayoutEffect(() => {
    const el = drawer.current!
    const ro = new ResizeObserver(() => document.body.style.setProperty("--drawer-height", `${el.offsetHeight}px`))
    ro.observe(el, { box: "border-box" })
    return () => {
      ro.disconnect()
      document.body.style.removeProperty("--drawer-height")
    }
  }, [])

  // Dismissing what has the focus passes it to the messages left, else back to where it came from.
  const from = useRef<HTMLElement | null>(null)
  const focused = useRef(false)
  useLayoutEffect(() => {
    if (!focused.current || document.activeElement !== document.body) return
    focused.current = false
    // Focusing the messages from nowhere would forget the place to go back to.
    const back = from.current
    ;(list.current ?? back)?.focus({ preventScroll: true })
    from.current = back
  }, [toasts, captures, view])

  // Option+T moves the keyboard to the messages, newest first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === "KeyT" && list.current) {
        e.preventDefault()
        list.current.focus()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  return (
    <>
      <CapturePreview />
      <Announcer />
      {/* Under the top bar's search results and dialogs, until it has a message: that shows over them, as it may be about them. */}
      <section
        ref={drawer}
        aria-label="Activity"
        data-message-drawer
        // React sends a dialog's focus events here too when the drawer opened it; that focus is the dialog's to manage.
        onFocus={(e) => {
          focused.current = e.currentTarget.contains(e.target)
          if (!focused.current) return
          if (!e.currentTarget.contains(e.relatedTarget)) from.current = e.relatedTarget as HTMLElement | null
        }}
        onBlur={() => void (focused.current = false)}
        className={cn(
          "fixed bottom-(--toast-bottom,24px) right-4 flex max-h-[calc(100svh-var(--toast-bottom,24px)-1rem)] w-fit max-w-[min(24rem,calc(100vw-2rem))] flex-col overflow-y-auto text-xs sm:right-6 [@media(pointer:coarse)_and_(min-width:360px)]:text-sm",
          !idle && "surface-raised transition-none rounded-[20px] bg-card p-1.5 text-foreground shadow-modal motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-200",
          toasts.length ? "z-[60] sm:right-[calc(1.5rem+var(--details-room,0px))]" : "z-40",
        )}
      >
        {/* Always here, so a screen reader is already listening when the first message comes. aria-live keeps it heard while a dialog is open. */}
        <div role="status" aria-live="polite" aria-atomic={false} className="shrink-0">
          {toasts.length > 0 && (
            <ol ref={list} tabIndex={-1} aria-label="Messages" className="flex max-h-[40svh] flex-col overflow-y-auto [:not(:last-child)>&]:mb-1 [:not(:last-child)>&]:border-b-[0.5px] [:not(:last-child)>&]:border-border [:not(:last-child)>&]:pb-1">
              {toasts.map((t) => <Message key={t.id} t={t} list={list} />)}
            </ol>
          )}
        </div>
        <CaptureStatus />
      </section>
    </>
  )
}

const ICONS = {
  success: <CheckIcon className="text-(--green-11)" />,
  error: <AlertCircleIcon className="text-(--red-11)" />,
  warning: <TriangleAlertIcon className="text-(--note-ink)" />,
  loading: <Spinner aria-hidden className="text-ink-10" />,
  info: <InfoIcon className="text-ink-10" />,
}

const isAction = (a: ToastT["action"]): a is Action => !!a && typeof a === "object" && "onClick" in a

function Message({ t, list }: { t: ToastT; list: React.RefObject<HTMLOListElement | null> }) {
  // Each message leaves by itself, but not while it is being read (pointed at or focused by keyboard) or in a hidden tab. After
  // that it has its time again, so it can still be read on coming back.
  useEffect(() => {
    if (t.type === "loading" || t.duration === Infinity) return
    let timer: ReturnType<typeof setTimeout>
    const lasts = t.duration ?? (t.type === "error" ? ERROR_DURATION : DURATION)
    const held = () => document.hidden || !!list.current?.matches(":focus-visible, :has(:focus-visible)") || (matchMedia("(hover: hover)").matches && !!list.current?.matches(":hover"))
    const release = () => {
      timer = held() ? setTimeout(release, 1000) : setTimeout(expire, lasts)
    }
    const expire = () => {
      if (held()) return release()
      t.onAutoClose?.(t)
      toast.dismiss(t.id)
    }
    timer = setTimeout(expire, lasts)
    const again = () => {
      clearTimeout(timer)
      release()
    }
    const el = list.current
    document.addEventListener("visibilitychange", again)
    el?.addEventListener("pointerleave", again)
    el?.addEventListener("focusout", again)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", again)
      el?.removeEventListener("pointerleave", again)
      el?.removeEventListener("focusout", again)
    }
  }, [t, list])

  if (t.jsx) return <li data-message>{t.jsx}</li>
  const close = () => {
    t.onDismiss?.(t)
    toast.dismiss(t.id)
  }
  const button = (a: ToastT["action"]) =>
    isAction(a) && (
      <button
        type="button"
        onClick={(e) => {
          a.onClick(e)
          if (!e.defaultPrevented) close()
        }}
        className={textAction}
      >
        {a.label}
      </button>
    )
  return (
    <li data-message data-type={t.type} className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200">
      <DrawerRow
        glyph={ICONS[t.type as keyof typeof ICONS] ?? ICONS.info}
        detail={typeof t.description === "function" ? t.description() : t.description}
        actions={
          <>
            {button(t.cancel)}
            {button(t.action)}
            {/* One that waits for a choice (an unsaved note to use or discard) has only its choices. */}
            {t.type !== "loading" && !(t.cancel && t.duration === Infinity) && <DismissButton label="Dismiss message" onClick={close} />}
          </>
        }
      >
        {typeof t.title === "function" ? t.title() : t.title}
      </DrawerRow>
    </li>
  )
}
