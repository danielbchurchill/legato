import { Fragment, type Ref } from 'react'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { PEOPLE, SHOW, isOn, type ShowKey } from '../panels/mapShow'
import type { Settings } from '../hooks/useSettings'
import { AvatarButton } from './PhonePage'

/* What floats over the map tab (Legato v4, #643): a row 12px under the top
 * safe-area inset, 16px in from each side, of the map options button, the
 * show chips, and the avatar, which opens You; and the tool column at the
 * right edge, above the dock. Search is a tab of its own now, and Settings
 * is in You. */

/* The handoff's labels and each type's colour on the map. The chips show
 * and hide the same node types the desktop's map options do: the same
 * settings, so the map is the same on both. */
const KIND_COLOR: Record<ShowKey, string> = {
  showArtists: 'var(--color-node-artist)',
  showReleases: 'var(--color-node-release)',
  showTracks: 'var(--color-node-recording)',
}

/* #592: a chip per role, as in the map options. Every person is the same
 * colour on the map, so every role's chip carries it. Nine chips don't fit
 * between the two buttons at 390px, so they're one row that scrolls
 * sideways, the roles after a hairline, and a thumb reaches every chip by
 * sliding it. */
const CHIPS = [
  ...SHOW.map(({ key, label, defaultOn }) => ({ key, label, defaultOn, color: KIND_COLOR[key] })),
  ...PEOPLE.map(({ key, label, defaultOn }) => ({ key, label, defaultOn, color: 'var(--color-node-credit)' })),
]

/* How far under the status bar the row ends (12 + 44), and 16px more: where
 * anything laid out on the map under it starts. The map's camera keeps what
 * it fits below this. */
export const MAP_CONTROLS_CLEARANCE = 72

type MapControlsProps = {
  settings: Settings
  updateSettings: (partial: Settings) => Promise<void>
  /** The rest of the map options, in a sheet (MapOptionsSheet.tsx). */
  onOpenMapOptions: () => void
  onOpenYou: () => void
  ref?: Ref<HTMLDivElement>
}

export function MapControls({ settings, updateSettings, onOpenMapOptions, onOpenYou, ref }: MapControlsProps) {
  return (
    <div ref={ref} className="absolute inset-x-[16px] top-[calc(env(safe-area-inset-top)+12px)] z-10 flex h-[44px] items-center gap-[8px]">
      {/* Glass with the small shadow, round, 44px, as the handoff draws both
       * buttons. */}
      <button
        type="button"
        aria-label="Map options"
        onClick={onOpenMapOptions}
        className="glass grid size-[44px] shrink-0 place-items-center rounded-full text-[var(--color-ink)]"
        style={{ boxShadow: 'var(--shadow-sm)' }}
      >
        <Icon name="sliders" size={22} />
      </button>
      {/* The chips scroll sideways between the buttons. Padded so each
       * chip's target isn't clipped. */}
      <div
        role="group"
        aria-label="Show on the map"
        className="scrollbar-none -my-[7px] flex min-w-0 flex-1 items-center gap-[6px] overflow-x-auto py-[7px]"
      >
        {CHIPS.map(({ key, label, defaultOn, color }, i) => {
          const on = isOn(settings, key, defaultOn)
          return (
            <Fragment key={key}>
              {/* Where the kinds end and the people begin. */}
              {i === SHOW.length && <span aria-hidden="true" className="mx-[2px] h-[20px] w-px shrink-0 bg-[var(--color-line-strong)]" />}
              <button
                type="button"
                aria-pressed={on}
                onClick={() => void updateSettings({ [key]: String(!on) })}
                // 32px tall, inside a 44px target: 7px over and under the
                // padding box, which glass's 1px border makes 30px. No
                // shadow: the chips are flat glass.
                className={`glass relative inline-flex h-[32px] shrink-0 items-center gap-[6px] rounded-[16px] px-[12px] text-secondary font-medium whitespace-nowrap before:absolute before:inset-x-0 before:-inset-y-[7px] before:content-[''] ${
                  on ? 'text-[var(--color-ink)]' : 'text-[var(--color-ink-2)]'
                }`}
                style={{ boxShadow: 'none' }}
              >
                <span aria-hidden="true" className="size-[8px] rounded-full" style={{ background: color }} />
                {label}
              </button>
            </Fragment>
          )
        })}
      </div>
      <AvatarButton glass onClick={onOpenYou} />
    </div>
  )
}

/* The column's distance from the right edge and above the dock. */
const TOOLS_INSET = 12

/** The tool column at the map's right edge, 12px in and 12px above the
 * dock: a 52px-wide glass column with 18px corners, of 44px buttons. The
 * handoff puts follow along, the queue as a route and the trail over a
 * hairline above "fit"; until they're built (#639, #644), it's "fit" alone. */
export function MapToolColumn({ onFit, dockTop }: { onFit: () => void; /** The dock's top, from the bottom edge. */ dockTop: string }) {
  return (
    <div
      role="toolbar"
      aria-label="Map"
      className="glass absolute z-10 flex w-[52px] flex-col items-center gap-[2px] rounded-[18px] p-[4px]"
      style={{ right: TOOLS_INSET, bottom: `calc(${dockTop} + ${TOOLS_INSET}px)`, boxShadow: 'var(--shadow-sm)' }}
    >
      <IconButton icon="eye" label="Fit the map" size={44} iconSize={24} tone="ink-2" tooltip={false} onClick={onFit} />
    </div>
  )
}
