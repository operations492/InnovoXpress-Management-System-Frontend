import { useEffect, useSyncExternalStore } from "react"

/**
 * Whether any window (DialogContent) is open. The alert pop-ups read it: they lie
 * over every window, so while one is open they make room for its buttons.
 */
let open = 0
const readers = new Set<() => void>()
const change = (by: number) => {
  open += by
  readers.forEach((read) => read())
}
const subscribe = (read: () => void) => {
  readers.add(read)
  return () => void readers.delete(read)
}

/** Rendered inside every window: it counts for as long as the window is on screen. */
export function OpenWindowMark() {
  useEffect(() => {
    change(1)
    return () => change(-1)
  }, [])
  return null
}

export const useWindowOpen = () => useSyncExternalStore(subscribe, () => open > 0)

/** Put this on what floats above the windows without belonging to one: a click on it closes none. */
export const ABOVE_WINDOWS = { "data-above-windows": "" }
/** Also for what has left the page: a card is gone by the time the window hears of the press on its close button. */
export const isAboveWindows = (target: EventTarget | null) =>
  target instanceof Element && (!target.isConnected || target.closest("[data-above-windows]") !== null)
