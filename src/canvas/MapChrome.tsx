import { useEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Tabs } from '../ui/Tabs'
import { usePrefersReducedMotion } from '../ui/usePrefersReducedMotion'
import { useShellLayout, type ShellLayout } from '../shell/layout'
import type { MapMode } from '../shell/panels'
import { toggleFollow, toggleRoute, toggleTrail, type TrailScope } from './mapModes'
import { GROUP_GAP, PILL_TOP, TOOLBAR_WIDTH, type ChromeGroup } from './mapChromeGeometry'
import { MiniMap } from './MiniMap'

/* The map's own floating chrome: the toolbar and the mini-map, one group at
 * the bottom right of the free space, and the map options popover the
 * toolbar opens; and the pills that hang under the capsule while a map mode
 * needs words (Legato v4, #639, #675). All of it follows the side panels so
 * it stays in the free space. The map had a legend pill at the left,
 * counting each node type; the library view's header carries those counts. */


type MapToolbarProps = {
  onZoomIn: () => void
  onZoomOut: () => void
  onFit: () => void
  options: ReactNode
  /** The map options popover, open or closed: held by the map, so the
   * "Map options" command (#641) can open it from outside. */
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The map's modes (#639). Without them the toolbar has only its own
   * four buttons. */
  mode?: MapMode
  onModeChange?: (mode: MapMode) => void
  /** Where the group sits (mapChromeGroup), worked out by the map, which
   * frames its fits and flights clear of it too. */
  group: ChromeGroup
  /** The mini-map, drawn immediately left of the toolbar while `shown`. */
  miniMap?: Omit<ComponentProps<typeof MiniMap>, 'layout'>
}

const PORTALED_FROM_POPOVER = '[role="listbox"], [role="alertdialog"], [role="dialog"][aria-modal="true"]'

/* The map modes over a hairline, then zoom, fit and the map options. Map
 * settings used to be a whole rail destination; they're about the map, so
 * they live on it. */
export function MapToolbar({ onZoomIn, onZoomOut, onFit, options, open, onOpenChange: setOpen, mode, onModeChange, group, miniMap }: MapToolbarProps) {
  const layout = useShellLayout()
  const toolbarRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const optionsRef = useRef<HTMLButtonElement>(null)
  const transition = useGroupTransition(layout)

  // Outside press or Escape closes the popover. Escape is claimed (default
  // prevented) so the shell's own Escape doesn't also close a panel, and it
  // hands the focus back to "Map options", where a keyboard user left from
  // (#675). An outside press leaves the focus where it went.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element
      // A select's listbox is portaled to <body>; pressing it isn't outside.
      // Nor is a modal dialog the popover opened (Tidy map's confirmation,
      // #638): closing the popover would take the dialog with it.
      if (toolbarRef.current?.contains(target) || popoverRef.current?.contains(target) || target.closest?.(PORTALED_FROM_POPOVER)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      setOpen(false)
      optionsRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, setOpen])

  return (
    <>
      {/* One group, one baseline: the mini-map, then the toolbar's column,
       * bottoms aligned, moving together. */}
      <div
        data-map-chrome=""
        className="pointer-events-none absolute z-10 flex items-end"
        style={{ right: group.right, bottom: group.bottom, gap: GROUP_GAP, transition }}
      >
        {/* The group takes no pointer itself; each part takes its own, and
         * a hidden mini-map none, so the map under it stays reachable. */}
        {miniMap && <MiniMap {...miniMap} layout={layout} />}
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label="Map"
          aria-orientation="vertical"
          // 36px buttons, 4px in, inside glass's 1px border: 46px wide.
          className="glass pointer-events-auto flex shrink-0 flex-col items-center gap-[2px] rounded-[var(--radius-card)] p-[4px]"
          style={{ width: TOOLBAR_WIDTH }}
        >
          {mode && onModeChange && (
            <>
              <ModeButton
                icon="location"
                // Following lights the glyph in the accent. Paused keeps the
                // wash with an ink glyph, and the button then resumes, so it
                // says so rather than reading as pressed.
                label={mode.follow === 'paused' ? 'Resume follow along' : 'Follow along'}
                shortcut="F"
                state={mode.follow === 'following' ? 'accent' : mode.follow === 'paused' ? 'on' : 'off'}
                pressed={mode.follow === 'following'}
                onClick={() => onModeChange(toggleFollow(mode))}
              />
              <ModeButton
                icon="directions"
                label="Show the queue as a route"
                shortcut="R"
                state={mode.route ? 'on' : 'off'}
                pressed={mode.route}
                onClick={() => onModeChange(toggleRoute(mode))}
              />
              <ModeButton
                icon="history"
                label="Show the listening trail"
                shortcut="T"
                state={mode.trail != null ? 'on' : 'off'}
                pressed={mode.trail != null}
                onClick={() => onModeChange(toggleTrail(mode))}
              />
              {/* #640: a plain drag lassos and a plain click toggles, until
               * it's pressed again or Escape. */}
              <ModeButton
                icon="square-drag"
                label="Select several"
                state={mode.selecting ? 'on' : 'off'}
                pressed={mode.selecting}
                onClick={() => onModeChange({ ...mode, selecting: !mode.selecting })}
              />
              <span aria-hidden="true" className="my-[4px] h-px w-[24px] bg-[var(--color-line)]" />
            </>
          )}
          <IconButton icon="add" label="Zoom in" size={36} onClick={onZoomIn} tooltipPlacement="left" />
          <IconButton icon="subtract" label="Zoom out" size={36} onClick={onZoomOut} tooltipPlacement="left" />
          <IconButton icon="eye" label="Fit the map" size={36} onClick={onFit} tooltipPlacement="left" />
          <IconButton
            ref={optionsRef}
            icon="sliders"
            label="Map options"
            size={36}
            active={open}
            aria-expanded={open}
            aria-haspopup="dialog"
            onClick={() => setOpen(!open)}
            tooltipPlacement="left"
          />
        </div>
      </div>
      {open && (
        // Beside the toolbar, where the mini-map sits, its bottom on the
        // group's baseline (#675). Where it reaches across the player, as at
        // 1440 with no panels and a track playing, it's drawn over it, z-40
        // to the player's z-20, as the app's other popovers are: it's
        // transient, and a press outside or Escape closes it. Five sliders
        // make it taller than a short window has room for under the capsule,
        // so past that it scrolls rather than running under it (#467).
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Map options"
          className="glass absolute z-40 flex w-[300px] flex-col gap-[14px] overflow-y-auto overscroll-contain rounded-[var(--radius-rail)] p-[16px]"
          style={{
            right: group.right + TOOLBAR_WIDTH + GROUP_GAP,
            bottom: group.bottom,
            maxHeight: `calc(100vh - ${group.bottom + PILL_TOP}px)`,
            transition,
          }}
        >
          {options}
        </div>
      )}
    </>
  )
}

/** How the group moves (#675): a lift, and a panel opening or closing, over
 * --motion-slow on --ease-out. While the details panel's width changes (its
 * grip dragged, a key on it, the window holding it narrower) it follows the
 * panel's edge as the panel does, without easing. Reduced motion jumps. */
function useGroupTransition(layout: ShellLayout): string {
  const reduced = usePrefersReducedMotion()
  const last = useRef(layout.rightPanelWidth)
  const widthMoved = last.current !== layout.rightPanelWidth
  useEffect(() => {
    last.current = layout.rightPanelWidth
  })
  if (reduced) return 'none'
  const ease = 'var(--motion-slow) var(--ease-out)'
  return widthMoved ? `bottom ${ease}` : `right ${ease}, bottom ${ease}`
}

/** A mode's button: plain when off, ink on wash-2 when on, the accent glyph
 * on wash-2 for following. */
function ModeButton({
  icon,
  label,
  shortcut,
  state,
  pressed,
  onClick,
}: {
  icon: 'location' | 'directions' | 'history' | 'square-drag'
  label: string
  shortcut?: string
  state: 'off' | 'on' | 'accent'
  pressed: boolean
  onClick: () => void
}) {
  return (
    <IconButton
      icon={icon}
      label={label}
      shortcut={shortcut}
      size={36}
      active={state !== 'off'}
      className={state === 'accent' ? 'text-[var(--color-accent)]!' : ''}
      aria-pressed={pressed}
      onClick={onClick}
      tooltipPlacement="left"
    />
  )
}

/* ---- Pills under the capsule ------------------------------------------------------------- */

const TRAIL_SCOPE_OPTIONS = [
  { value: 'session', label: 'this session' },
  { value: 'today', label: 'today' },
  { value: 'week', label: '7 days' },
] as const satisfies readonly { value: TrailScope; label: string }[]

type MapPillsProps = {
  mode: MapMode
  onModeChange: (mode: MapMode) => void
  /** Whether anything is playing: with nothing to follow, the paused pill
   * doesn't show. */
  playing: boolean
  /** The trail's name and its mono count, once it has them. */
  trail: { name: string; count: string } | null
  /** Pills of other map modes, under these: play outward's and the path's
   * (#640). Given only while one of them shows. */
  extra?: ReactNode
}

/** Follow along's paused pill, and the trail's under it, 8px apart, 12px
 * under the capsule at the middle of the free space, then any others. */
export function MapPills({ mode, onModeChange, playing, trail, extra }: MapPillsProps) {
  const layout = useShellLayout()
  const paused = mode.follow === 'paused' && playing
  const trailShown = mode.trail != null
  if (!paused && !trailShown && extra == null) return null
  return (
    <div
      className="pointer-events-none absolute z-10 flex -translate-x-1/2 flex-col items-center gap-[8px]"
      style={{ left: layout.cx, top: PILL_TOP, maxWidth: Math.max(0, layout.free - 48) }}
    >
      {paused && (
        <div role="status" className={PILL}>
          <span className="flex shrink-0 text-[var(--color-ink-2)]">
            <Icon name="location" size={20} />
          </span>
          <span className="truncate text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink)]">Follow along is paused</span>
          <Button variant="secondary" size="sm" onClick={() => onModeChange({ ...mode, follow: 'following' })}>
            resume
          </Button>
        </div>
      )}
      {mode.trail != null && (
        <div role="group" aria-label="Listening trail" className={PILL}>
          <span className="flex shrink-0 text-[var(--color-ink-2)]">
            <Icon name="history" size={20} />
          </span>
          <span className="truncate text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink)]">
            {trail?.name ?? 'The listening trail'}
          </span>
          {trail && <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{trail.count}</span>}
          <Tabs
            label="Trail covers"
            options={TRAIL_SCOPE_OPTIONS}
            value={mode.trail}
            onChange={(scope) => onModeChange({ ...mode, trail: scope })}
            size="xs"
            className="shrink-0"
          />
          <IconButton icon="cancel" label="Hide the trail" size={28} onClick={() => onModeChange({ ...mode, trail: null })} />
        </div>
      )}
      {extra}
    </div>
  )
}

const PILL =
  'glass pointer-events-auto flex min-h-[44px] max-w-full items-center gap-[10px] rounded-full py-[6px] pr-[8px] pl-[14px] whitespace-nowrap'
