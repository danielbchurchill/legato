import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { GRIP_WIDTH, INSET, PANEL_GAP, RAIL_WIDTH, type PanelSide } from './layout'

/* A side panel's resize grip (#634, DESIGN.md "Legato v4" › Panels): a
 * 12px strip centred on the 8px gap beside the panel's inner edge, the
 * panel's full height, over the panel and the stage.
 *
 * At rest it draws nothing; the edge is the panel's own. Under the pointer
 * a 3 × 44 ink-2 pill fades in and the cursor is col-resize. Dragging, the
 * pill is accent and 3 × 64, and the width reads out beside it in mono,
 * 12px to the stage side of the panel's edge and 60px above the middle.
 * The panel follows the pointer exactly: nothing eases.
 *
 * It's a separator with its value, limits and a name. Left and Right move
 * the edge 16px (Shift, 64), Home and End go to the limits, and Enter or a
 * double-click put it back at its default. Focused from the keyboard, the
 * pill is ink inside the standard focus ring.
 *
 * Controlled: `width` is what the panel draws at, and every change goes to
 * `onResize`, `live` while a drag is under way and kept when it lets go. */

const STEP = 16
const BIG_STEP = 64
/* From the panel's inner edge to the readout. */
const READOUT_GAP = 12

/* The strip's offset from its side of the window: the panel's edge, then
 * half the gap, less half the strip. */
const LEFT_EDGE = INSET + RAIL_WIDTH + PANEL_GAP // 76
const STRIP_OFFSET = PANEL_GAP / 2 - GRIP_WIDTH / 2 // -2

type PanelGripProps = {
  side: PanelSide
  label: string
  width: number
  min: number
  max: number
  defaultWidth: number
  onResize: (width: number, options: { live: boolean }) => void
}

export function PanelGrip({ side, label, width, min, max, defaultWidth, onResize }: PanelGripProps) {
  const [dragging, setDragging] = useState(false)
  // The latest props, for the pointer handlers of a drag that started a
  // render or more ago.
  const latest = useRef({ min, max, onResize })
  latest.current = { min, max, onResize }
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; width: number; moved: boolean } | null>(null)

  const clamp = (value: number) => Math.min(latest.current.max, Math.max(latest.current.min, Math.round(value)))
  // Toward the stage widens the panel: right for the left panel, left for
  // the details panel.
  const outward = side === 'left' ? 1 : -1

  const endDrag = (pointerId: number) => {
    const current = drag.current
    if (!current || current.pointerId !== pointerId) return
    drag.current = null
    setDragging(false)
    document.documentElement.style.removeProperty('cursor')
    document.documentElement.style.removeProperty('user-select')
    if (current.moved) latest.current.onResize(current.width, { live: false })
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width, width, moved: false }
    setDragging(true)
    // The pointer outruns the strip: the whole page keeps its cursor and
    // selects no text until it lets go.
    document.documentElement.style.setProperty('cursor', 'col-resize')
    document.documentElement.style.setProperty('user-select', 'none')
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    const next = clamp(current.startWidth + outward * (event.clientX - current.startX))
    if (next === current.width) return
    current.width = next
    current.moved = true
    latest.current.onResize(next, { live: true })
  }

  const set = (next: number) => onResize(Math.min(max, Math.max(min, next)), { live: false })

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? BIG_STEP : STEP
    switch (event.key) {
      case 'ArrowRight':
        set(width + outward * step)
        break
      case 'ArrowLeft':
        set(width - outward * step)
        break
      case 'Home':
        set(min)
        break
      case 'End':
        set(max)
        break
      case 'Enter':
        set(defaultWidth)
        break
      default:
        return
    }
    event.preventDefault()
  }

  const strip = width + (side === 'left' ? LEFT_EDGE : INSET) + STRIP_OFFSET
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-focus-ring="part"
      data-dragging={dragging ? '' : undefined}
      className="group absolute top-[var(--inset)] bottom-[var(--inset)] z-20 flex w-[var(--grip-width)] cursor-col-resize touch-none items-center justify-center outline-none"
      // index.css dims anything focusable to 70% while it's pressed, which
      // would read as the drag letting go.
      style={{ [side]: strip, opacity: 1 }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => endDrag(event.pointerId)}
      onPointerCancel={(event) => endDrag(event.pointerId)}
      onLostPointerCapture={(event) => endDrag(event.pointerId)}
      onDoubleClick={() => set(defaultWidth)}
      onKeyDown={onKeyDown}
    >
      <span
        aria-hidden
        className={`focus-ring-part w-[3px] rounded-[2px] transition-colors duration-[var(--motion-fast)] ease-[var(--ease-out)] ${
          dragging
            ? 'h-[64px] bg-[var(--color-accent)]'
            : 'h-[44px] bg-transparent group-hover:bg-[var(--color-ink-2)] group-focus-visible:bg-[var(--color-ink)]'
        }`}
      />
      {dragging && (
        <span
          aria-hidden
          className="mono pointer-events-none absolute top-[calc(50%-60px)] rounded-[6px] border border-[var(--color-line)] bg-[var(--color-solid)] px-[7px] py-[3px] text-[length:var(--text-mono)] leading-[16px] whitespace-nowrap text-[var(--color-ink)] shadow-[var(--shadow-sm)]"
          // From the strip's own edge on the panel's side to READOUT_GAP
          // past the panel's edge.
          style={{ [side]: READOUT_GAP - STRIP_OFFSET }}
        >
          {width}
        </span>
      )}
    </div>
  )
}
