import { useCallback, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { pointAnchor, type VirtualAnchor } from './floating'

/* The row menu's state and the props that open it (#588). Menu.tsx draws
 * it; this is split out so that file exports only components. */

export type MenuAction = {
  /** What the item says, lowercase like every control's label. */
  label: string
  disabled?: boolean
  /** Runs once the menu has closed and given the focus back. */
  onSelect?: () => void
  /** Or the menu becomes this, named by the item's label, until `close`. */
  view?: (close: () => void) => ReactNode
}

type Focus = 'first' | 'last' | 'menu'

export type Opening = {
  anchor: HTMLElement | VirtualAnchor
  /** Opened at the pointer, which puts the menu's corner there. */
  atPoint: boolean
  focus: Focus
  /** Where the focus goes back to on close. */
  returnTo: HTMLElement | null
  /** Each opening is a fresh menu: a view chosen last time isn't kept. */
  serial: number
}

export type MenuHandle = {
  open: boolean
  opening: Opening | null
  id: string
  /** Opens the menu off an element (the phone's held row) or at a point. */
  openAt: (anchor: HTMLElement | { x: number; y: number }, options?: { focus?: Focus; returnTo?: HTMLElement | null }) => void
  close: (returnFocus?: boolean) => void
  /** Spread on the row. */
  rowProps: {
    onContextMenu: (e: MouseEvent<HTMLElement>) => void
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void
  }
  /** Spread on the more button (MoreButton does). */
  triggerProps: {
    ref: RefObject<HTMLButtonElement | null>
    onClick: (e: MouseEvent<HTMLButtonElement>) => void
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void
    'aria-haspopup': 'menu'
    'aria-expanded': boolean
    'aria-controls': string | undefined
  }
}

/** Shift+F10 and the Menu key: the platform's ways to ask for a context
 * menu from the keyboard. */
export function isMenuKey(e: { key: string; shiftKey: boolean }): boolean {
  return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)
}

function focusedElement(): HTMLElement | null {
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}

export function useMenu({ onClose }: { onClose?: () => void } = {}): MenuHandle {
  const [opening, setOpening] = useState<Opening | null>(null)
  // What's open now, for handlers that run between renders.
  const current = useRef<Opening | null>(null)
  const serial = useRef(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const id = useId()
  const latestOnClose = useRef(onClose)
  latestOnClose.current = onClose

  const openAt = useCallback<MenuHandle['openAt']>((anchor, options = {}) => {
    const atPoint = !(anchor instanceof Element)
    const next: Opening = {
      anchor: anchor instanceof Element ? anchor : pointAnchor(anchor.x, anchor.y),
      atPoint,
      focus: options.focus ?? (atPoint ? 'menu' : 'first'),
      returnTo: options.returnTo === undefined ? focusedElement() : options.returnTo,
      serial: ++serial.current,
    }
    current.current = next
    setOpening(next)
  }, [])

  const close = useCallback((returnFocus = true) => {
    const was = current.current
    if (was == null) return
    current.current = null
    setOpening(null)
    if (returnFocus && was.returnTo?.isConnected) was.returnTo.focus({ preventScroll: true })
    latestOnClose.current?.()
  }, [])

  const open = opening != null
  return {
    open,
    opening,
    id,
    openAt,
    close,
    rowProps: {
      onContextMenu: (e) => {
        // A menu inside the row (this one, or a nested row's) took it.
        if (e.defaultPrevented) return
        e.preventDefault()
        openAt({ x: e.clientX, y: e.clientY }, { focus: 'menu' })
      },
      onKeyDown: (e) => {
        if (!isMenuKey(e)) return
        e.preventDefault()
        e.stopPropagation()
        openAt(triggerRef.current ?? e.currentTarget, { focus: 'first', returnTo: e.target instanceof HTMLElement ? e.target : null })
      },
    },
    triggerProps: {
      ref: triggerRef,
      onClick: (e) => {
        // The row behind it opens its details on a click.
        e.stopPropagation()
        if (current.current) close()
        else openAt(e.currentTarget, { focus: 'first', returnTo: e.currentTarget })
      },
      onKeyDown: (e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && !isMenuKey(e)) return
        e.preventDefault()
        e.stopPropagation()
        openAt(e.currentTarget, { focus: e.key === 'ArrowUp' ? 'last' : 'first', returnTo: e.currentTarget })
      },
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      'aria-controls': open ? id : undefined,
    },
  }
}
