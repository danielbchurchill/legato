import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './IconButton'
import { enterOffset, useAnchoredPosition, type Align, type Placement } from './floating'
import { useMenu, type MenuAction, type MenuHandle, type Opening } from './useMenu'
import { useMountFade } from './useMountFade'
import { usePrefersReducedMotion } from './usePrefersReducedMotion'

/* A row's menu (#588): what can be done to the track or album a row shows,
 * on the glass every popup shares (DESIGN.md "Controls"). One menu, opened
 * three ways, each landing focus where WAI-ARIA's menu pattern puts it:
 *
 *  - A right-click on the row (`rowProps`) opens it at the pointer, with the
 *    focus on the menu itself, so nothing is highlighted until a key or the
 *    pointer picks an item. The row's onContextMenu takes the event, so the
 *    browser's or the webview's own menu never shows.
 *  - The row's "more" button (`MoreButton`, `triggerProps`) opens it under
 *    the button, focus on the first item; ↓ and ↑ on the button open it on
 *    the first or the last.
 *  - Shift+F10 or the Menu key on anything focused in the row opens it from
 *    the keyboard, under the row's more button where it has one.
 *
 * Inside: ↑ and ↓ move through the items (wrapping), Home and End go to the
 * ends, a letter goes to the next item starting with it, Enter or Space
 * picks one, and Escape or Tab closes it. The focus goes back to whatever
 * had it before, the more button for a click on it. A press anywhere else
 * closes it and leaves the focus where the press put it.
 *
 * The items are data (`MenuAction`), so a later issue adds a line to a
 * list rather than a second menu. An item either does something, after the
 * menu has closed, or turns the menu into a view of its own: add to
 * playlist turns it into the playlist picker, as the phone's menus always
 * have. The menu is portaled, so no panel's overflow clip crops it, and it
 * stops the clicks and keys inside it from reaching the row behind it in
 * React's tree: a row that opens its details on a click, or the search
 * palette, which reads every key.
 *
 * `size="sheet"` is the phone's: 44px rows at the body size, the rows the
 * phone's menus already used (phone/MenuItem.tsx). The desktop's are 32px at
 * the secondary size, as the playlist picker's rows are. */

/** A menu for each row of a list drawn inline, with no row component of
 * its own to call useMenu in: `<WithMenu>{(menu) => <li …/>}</WithMenu>`. */
export function WithMenu({ children }: { children: (menu: MenuHandle) => ReactNode }) {
  const menu = useMenu()
  return <>{children(menu)}</>
}

type MenuProps = {
  menu: MenuHandle
  /** The menu's accessible name: "Track", "Album". */
  label: string
  items: MenuAction[]
  size?: 'md' | 'sheet'
  /** Where it hangs off an element; at a point it always hangs down and
   * to the right of it, flipping where the window has no room. */
  placement?: Placement
  align?: Align
}

export function Menu({ menu, ...props }: MenuProps) {
  if (menu.opening == null) return null
  return <MenuPopup key={menu.opening.serial} menu={menu} opening={menu.opening} {...props} />
}

const ITEM = {
  md: 'h-[32px] px-[10px] text-[length:var(--text-secondary)]',
  sheet: 'h-[44px] px-[12px] text-[length:var(--text-body)]',
} as const

function MenuPopup({
  menu,
  opening,
  label,
  items,
  size = 'md',
  placement = 'bottom',
  align = 'end',
}: Omit<MenuProps, 'menu'> & { menu: MenuHandle; opening: Opening }) {
  const popupRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef(opening.anchor)
  const [view, setView] = useState<MenuAction | null>(null)
  const shown = useMountFade(true)
  const reduced = usePrefersReducedMotion()
  const position = useAnchoredPosition({
    open: true,
    anchorRef,
    floatingRef: popupRef,
    placement: opening.atPoint ? 'bottom' : placement,
    align: opening.atPoint ? 'start' : align,
    gap: opening.atPoint ? 2 : 6,
  })
  const { close } = menu

  const enabledItems = () => [...(popupRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])]

  // The focus goes in as the menu opens, and into a view as it replaces
  // the items: the first thing in it that takes one, or the popup itself.
  useEffect(() => {
    const popup = popupRef.current
    if (popup == null) return
    if (view != null) {
      const first = popup.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      ;(first ?? popup).focus({ preventScroll: true })
      return
    }
    const all = enabledItems()
    const target = opening.focus === 'first' ? all[0] : opening.focus === 'last' ? all[all.length - 1] : undefined
    ;(target ?? popup).focus({ preventScroll: true })
  }, [opening, view])

  // A press anywhere else closes it, leaving the focus where the press put
  // it. A press on the more button is the button's own toggle.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (popupRef.current?.contains(target) || menu.triggerProps.ref.current?.contains(target)) return
      close(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [close, menu.triggerProps.ref])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Nothing in here is the row's, the palette's or the app's to handle:
    // Space would play or pause, an arrow would move the palette's cursor.
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return
    }
    // A view (the playlist picker) has its own fields and rows to tab
    // through and to type in.
    if (view != null) return
    if (e.key === 'Tab') {
      // Back to where it was opened from; the Tab then moves on from there.
      close()
      return
    }
    const all = enabledItems()
    if (all.length === 0) return
    const at = all.indexOf(document.activeElement as HTMLElement)
    let next: HTMLElement | undefined
    if (e.key === 'ArrowDown') next = all[(at + 1) % all.length]
    else if (e.key === 'ArrowUp') next = all[at <= 0 ? all.length - 1 : at - 1]
    else if (e.key === 'Home') next = all[0]
    else if (e.key === 'End') next = all[all.length - 1]
    else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const letter = e.key.toLowerCase()
      const after = [...all.slice(at + 1), ...all.slice(0, at + 1)]
      next = after.find((item) => item.textContent?.trim().toLowerCase().startsWith(letter))
    }
    if (next == null) return
    e.preventDefault()
    next.focus({ preventScroll: true })
  }

  const pick = (item: MenuAction) => {
    if (item.disabled) return
    if (item.view) {
      setView(item)
      return
    }
    close()
    item.onSelect?.()
  }

  return createPortal(
    <div
      ref={popupRef}
      id={menu.id}
      role={view ? 'dialog' : 'menu'}
      aria-label={view ? view.label.charAt(0).toUpperCase() + view.label.slice(1) : label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      // Neither reaches the row behind it in React's tree.
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      className={`fixed z-40 flex w-[240px] flex-col rounded-[var(--radius-rail)] glass p-[6px] outline-none transition-[opacity,transform] duration-[var(--motion-fast)] ease-[var(--ease-enter)] ${
        view && size === 'md' ? 'p-[8px]' : ''
      }`}
      style={{
        opacity: shown ? 1 : 0,
        transform: shown || reduced ? 'none' : enterOffset(position.placement),
        top: `${position.top}px`,
        left: `${position.left}px`,
      }}
    >
      {view
        ? view.view!(() => close())
        : items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={item.disabled}
              aria-haspopup={item.view ? 'dialog' : undefined}
              // The wash is the highlight, the pointer's or the keyboard's;
              // a ring around every item a key passes would be noise.
              data-focus-ring="part"
              onClick={() => pick(item)}
              className={`flex w-full shrink-0 items-center rounded-[var(--radius-control)] text-left text-[var(--color-ink)] outline-none transition-colors duration-[var(--motion-fast)] hover:bg-[var(--color-wash)] focus-visible:bg-[var(--color-wash)] disabled:text-[var(--color-ink-3)] disabled:hover:bg-transparent ${ITEM[size]}`}
            >
              {item.label}
            </button>
          ))}
    </div>,
    document.body,
  )
}

/** The row's "more" button. A row shows it on hover and on focus, as the
 * duration's swap for add to playlist does (#447), and it stays while its
 * menu is open, which has the focus then. */
export function MoreButton({
  menu,
  label = 'More',
  size = 26,
  round = false,
  className = '',
}: {
  menu: MenuHandle
  label?: string
  size?: number
  /** A circle: the one on an album's cover. */
  round?: boolean
  className?: string
}) {
  const { ref, ...props } = menu.triggerProps
  return <IconButton icon="more" label={label} size={size} round={round} active={menu.open} ref={ref} {...props} className={className} />
}
