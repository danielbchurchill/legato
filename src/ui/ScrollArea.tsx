import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from 'react'

/* An overlay scrollbar — a hand port of gpui-kit's Scrollbar (crates/base/
 * src/scrollbar.rs) in its default Scrolling mode. The native bar is hidden
 * on this viewport (.scrollbar-none, index.css) and a thumb is drawn over
 * the content instead, so the scrollbar takes no width from a 300px panel
 * and isn't there at all until the content moves.
 *
 * gpui-kit's geometry: a 6px thumb inset 4px from the edge, widening to 8px
 * under the pointer or while dragged, never shorter than 48px, square-
 * ended (THUMB_RADIUS is zero there). --color-control, lifted to
 * --color-muted-hi while hovered or dragged. It appears on scroll, stays
 * while the pointer is over its rail, and fades out on --motion-base two
 * seconds after the last activity — gpui-kit's DEFAULT_IDLE.
 *
 * Dragging the thumb scrolls proportionally with the pointer captured; a
 * press on the bare rail pages toward it. Wheel, touch and keyboard scrolling
 * are the viewport's own, untouched — this only draws and drags.
 *
 * Vertical only: every scroller this wraps pins overflow-x hidden on
 * purpose (issue #86 — see InspectorPanel.tsx), so there is never a
 * horizontal bar to draw.
 *
 * `reveal="hover"` (Legato v4, #633) is for content that scrolls on its own:
 * synced lyrics move every line, so a thumb shown on scroll never went
 * away. There the thumb shows only while a mouse or pen is over the area,
 * while it's being dragged, or while the viewport has keyboard focus
 * (:focus-visible), and a scroll alone never shows it. A touch never does:
 * a finger has nothing to hover with, and the content is already moving
 * under it. Its geometry and its fade are the same as ever. */

const THUMB_INSET = 4
const MIN_THUMB = 48
const IDLE_MS = 2000

type ScrollAreaProps = {
  children: ReactNode
  /** Sizing for the outer box — typically `min-h-0 flex-1`. */
  className?: string
  /** Padding and layout for the scrolled content itself. */
  contentClassName?: string
  /** The element that actually scrolls, for a caller that needs it (a
   * virtualizer's scroll element, scroll-to-top on navigation). */
  viewportRef?: Ref<HTMLDivElement>
  /** Classes for that element too, such as a mask fading the content at
   * its ends. The thumb sits beside it, so it isn't masked. */
  viewportClassName?: string
  /** When the thumb shows: 'scroll', on a scroll and for two seconds after
   * (the default); or 'hover', only under the pointer (see above). */
  reveal?: 'scroll' | 'hover'
}

export function ScrollArea({
  children,
  className = '',
  contentClassName = '',
  viewportRef,
  viewportClassName = '',
  reveal = 'scroll',
}: ScrollAreaProps) {
  const hoverOnly = reveal === 'hover'
  const viewport = useRef<HTMLDivElement | null>(null)
  const content = useRef<HTMLDivElement>(null)
  const [metrics, setMetrics] = useState({ thumbTop: 0, thumbHeight: 0, scrollable: false })
  const [visible, setVisible] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [dragging, setDragging] = useState(false)
  // Under 'hover': a mouse or pen over the area, and keyboard focus on the
  // viewport.
  const [pointerOver, setPointerOver] = useState(false)
  const [focusVisible, setFocusVisible] = useState(false)
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null)
  const drag = useRef({ startY: 0, startScroll: 0 })

  const setViewport = useCallback(
    (el: HTMLDivElement | null) => {
      viewport.current = el
      if (typeof viewportRef === 'function') viewportRef(el)
      // Forwarding the element to the caller's object ref is exactly what a
      // ref callback is for; nothing about this is React state.
      // oxlint-disable-next-line react/immutability
      else if (viewportRef) viewportRef.current = el
    },
    [viewportRef],
  )

  const measure = useCallback(() => {
    const el = viewport.current
    if (!el) return
    const { scrollTop, scrollHeight, clientHeight } = el
    const scrollable = scrollHeight > clientHeight + 1
    const track = clientHeight - THUMB_INSET * 2
    const thumbHeight = scrollable ? Math.max(MIN_THUMB, (clientHeight / scrollHeight) * track) : 0
    const maxScroll = scrollHeight - clientHeight
    const thumbTop = THUMB_INSET + (maxScroll > 0 ? (scrollTop / maxScroll) * (track - thumbHeight) : 0)
    setMetrics({ thumbTop, thumbHeight, scrollable })
  }, [])

  // Shows the thumb for IDLE_MS, as a scroll does under 'scroll'. Under
  // 'hover' nothing but the pointer, a drag or focus shows it.
  const showBriefly = useCallback(() => {
    if (hoverOnly) return
    setVisible(true)
    if (idle.current) clearTimeout(idle.current)
    idle.current = setTimeout(() => setVisible(false), IDLE_MS)
  }, [hoverOnly])

  useLayoutEffect(() => {
    measure()
    const observer = new ResizeObserver(measure)
    if (viewport.current) observer.observe(viewport.current)
    if (content.current) observer.observe(content.current)
    return () => observer.disconnect()
  }, [measure])

  useEffect(
    () => () => {
      if (idle.current) clearTimeout(idle.current)
    },
    [],
  )

  const onThumbPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !viewport.current) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { startY: e.clientY, startScroll: viewport.current.scrollTop }
    setDragging(true)
  }

  const onThumbPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = viewport.current
    if (!dragging || !el) return
    const track = el.clientHeight - THUMB_INSET * 2 - metrics.thumbHeight
    const maxScroll = el.scrollHeight - el.clientHeight
    if (track <= 0) return
    el.scrollTop = drag.current.startScroll + ((e.clientY - drag.current.startY) / track) * maxScroll
  }

  const onThumbPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    setDragging(false)
    showBriefly()
  }

  const onRailPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = viewport.current
    if (e.button !== 0 || !el) return
    const railTop = e.currentTarget.getBoundingClientRect().top
    const above = e.clientY - railTop < metrics.thumbTop
    el.scrollBy({ top: (above ? -1 : 1) * el.clientHeight * 0.9 })
  }

  const active = hovered || dragging
  const shown = metrics.scrollable && (hoverOnly ? pointerOver || dragging || focusVisible : visible || active)

  return (
    <div
      className={`relative flex min-h-0 flex-col ${className}`}
      onPointerEnter={hoverOnly ? (e) => setPointerOver(e.pointerType !== 'touch') : undefined}
      onPointerLeave={hoverOnly ? () => setPointerOver(false) : undefined}
    >
      <div
        ref={setViewport}
        onScroll={() => {
          measure()
          showBriefly()
        }}
        onFocus={hoverOnly ? (e) => e.target === e.currentTarget && setFocusVisible(isFocusVisible(e.currentTarget)) : undefined}
        onBlur={hoverOnly ? (e) => e.target === e.currentTarget && setFocusVisible(false) : undefined}
        className={`scrollbar-none min-h-0 flex-1 overflow-x-hidden overflow-y-auto ${viewportClassName}`}
      >
        <div ref={content} className={contentClassName}>
          {children}
        </div>
      </div>
      {metrics.scrollable && (
        <div
          aria-hidden="true"
          onPointerEnter={() => {
            setHovered(true)
            setVisible(true)
          }}
          onPointerLeave={() => {
            setHovered(false)
            showBriefly()
          }}
          onPointerDown={onRailPointerDown}
          className="absolute top-0 right-0 bottom-0 w-[16px] transition-opacity duration-[var(--motion-base)] ease-[var(--ease-out)]"
          style={{ opacity: shown ? 1 : 0, pointerEvents: shown ? 'auto' : 'none' }}
        >
          <div
            onPointerDown={onThumbPointerDown}
            onPointerMove={onThumbPointerMove}
            onPointerUp={onThumbPointerUp}
            onPointerCancel={onThumbPointerUp}
            className={`absolute right-[4px] transition-[width,background-color] duration-[var(--motion-fast)] ease-[var(--ease-out)] ${
              active ? 'w-[8px] bg-[var(--color-muted-hi)]' : 'w-[6px] bg-[var(--color-control)]'
            }`}
            style={{ top: `${metrics.thumbTop}px`, height: `${metrics.thumbHeight}px` }}
          />
        </div>
      )}
    </div>
  )
}

/** Whether focus came from the keyboard, as the browser decides it. An
 * engine that can't answer the question has its answer taken as no. */
function isFocusVisible(el: Element): boolean {
  try {
    return el.matches(':focus-visible')
  } catch {
    return false
  }
}
