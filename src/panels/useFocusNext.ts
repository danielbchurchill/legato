import { useCallback, useLayoutEffect, useRef } from 'react'

/* Focus for a panel that swaps what it shows in place (#616): an album's
 * release review, an artist's split editor and its review. When the control
 * that has focus is replaced, the browser leaves focus on the page, and a
 * keyboard has to tab through the whole shell to get back to where it was.
 *
 * `focusNext(pick)` asks for focus on what `pick` finds once the next render
 * is on screen: the new content as it opens, the control that opened it as
 * it closes. It's asked before the state change that renders it, and only
 * that render is tried, so a request whose target never appears doesn't
 * jump focus later. The scroll stays put: the new content takes the place
 * of the old, and a sheet's scroller isn't the browser's to move. */

type Pick = () => HTMLElement | null | undefined

export function useFocusNext(): (pick: Pick) => void {
  const pending = useRef<Pick | null>(null)
  useLayoutEffect(() => {
    const pick = pending.current
    if (!pick) return
    pending.current = null
    pick()?.focus({ preventScroll: true })
  })
  return useCallback((pick: Pick) => {
    pending.current = pick
  }, [])
}

/** The element that has focus now, to give it back after a step that fails. */
export function focusedElement(): HTMLElement | null {
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}
