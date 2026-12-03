import { Fragment, type Ref } from 'react'
import { Icon } from '../ui/Icon'
import { PEOPLE, SHOW, isOn, type ShowKey } from '../panels/mapShow'
import type { Settings } from '../hooks/useSettings'

/* What floats over the map on the phone (#389, Legato Mobile v2 "Floating
 * over the map"): the search capsule with the settings button beside it,
 * and the node-type chips under them, led by the map options button
 * (#467). They start 6px under the status bar, 16px in
 * from each side, and fade away as the sheet comes up to large, where the
 * sheet's own dim covers the map. */

/* The handoff's labels and each type's colour on the map. The chips show
 * and hide the same node types the desktop's map options do: the same
 * settings, so the map is the same on both. */
const KIND_COLOR: Record<ShowKey, string> = {
  showArtists: 'var(--color-node-artist)',
  showReleases: 'var(--color-node-release)',
  showTracks: 'var(--color-node-recording)',
}

/* #592: the handoff's one "credits" chip, which the app called people, is a
 * chip per role, as in the map options. Every person is the same colour on
 * the map, so every role's chip carries it. Nine chips don't fit one row at
 * 390px, so they stay one row that scrolls sideways, as the four already
 * did where they ran past the edge, the roles after a hairline. One row
 * keeps the map the controls cover where it was (MAP_CONTROLS_CLEARANCE),
 * and a thumb reaches every chip by sliding the row. */
const CHIPS = [
  ...SHOW.map(({ key, label, defaultOn }) => ({ key, label, defaultOn, color: KIND_COLOR[key] })),
  ...PEOPLE.map(({ key, label, defaultOn }) => ({ key, label, defaultOn, color: 'var(--color-node-credit)' })),
]

/* How far under the status bar the controls end (6 + 48 + 10 + 32), and
 * 16px more: where anything laid out on the map under them starts. The
 * map's camera keeps what it fits below this. */
export const MAP_CONTROLS_CLEARANCE = 112

type MapControlsProps = {
  settings: Settings
  updateSettings: (partial: Settings) => Promise<void>
  onOpenSearch: () => void
  onOpenSettings: () => void
  /** The rest of the map options, in the sheet (MapOptionsSheet.tsx). */
  onOpenMapOptions: () => void
  /** While the sheet is large they're gone: out of reach and out of the tab
   * order. */
  hidden: boolean
  ref?: Ref<HTMLDivElement>
}

export function MapControls({ settings, updateSettings, onOpenSearch, onOpenSettings, onOpenMapOptions, hidden, ref }: MapControlsProps) {
  return (
    <div
      ref={ref}
      inert={hidden}
      className="absolute inset-x-[16px] top-[calc(env(safe-area-inset-top)+6px)] z-10 flex flex-col gap-[10px]"
    >
      <div className="flex gap-[10px]">
        {/* Glass with the small shadow, as the handoff draws both. */}
        <button
          type="button"
          onClick={onOpenSearch}
          className="glass flex h-[48px] min-w-0 flex-1 items-center gap-[10px] rounded-[24px] px-[16px] text-left"
          style={{ boxShadow: 'var(--shadow-sm)' }}
        >
          <Icon name="search" size={20} className="shrink-0 text-[var(--color-ink-2)]" />
          <span className="truncate text-[15px] leading-[20px] text-[var(--color-ink-3)]">Search artists, albums, people</span>
        </button>
        <button
          type="button"
          aria-label="Settings"
          onClick={onOpenSettings}
          className="glass grid size-[48px] shrink-0 place-items-center rounded-full text-[var(--color-ink-2)]"
          style={{ boxShadow: 'var(--shadow-sm)' }}
        >
          <Icon name="settings" size={20} />
        </button>
      </div>
      {/* Out to the screen's right edge, so the row runs off it as a row
       * that scrolls does. */}
      <div className="-mr-[16px] flex items-center gap-[6px]">
        {/* Leading the row and pinned there, as a filter button leads a row
         * of filter chips: the chips' flat glass and height, round, in a
         * 44px target, with the desktop toolbar's own sliders glyph. */}
        <button
          type="button"
          aria-label="Map options"
          onClick={onOpenMapOptions}
          className="glass relative grid size-[32px] shrink-0 place-items-center rounded-full text-[var(--color-ink)] before:absolute before:-inset-[6px] before:content-['']"
          style={{ boxShadow: 'none' }}
        >
          <Icon name="sliders" size={16} />
        </button>
        {/* The chips scroll sideways, since a phone can't fit all nine
         * beside the button. Padded so each chip's 44px target isn't
         * clipped. */}
        <div
          role="group"
          aria-label="Show on the map"
          className="scrollbar-none -my-[6px] flex min-w-0 flex-1 items-center gap-[6px] overflow-x-auto py-[6px] pr-[16px]"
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
                  // 32px tall, inside a 44px target. No shadow: the handoff's
                  // chips are flat glass.
                  className={`glass relative inline-flex h-[32px] shrink-0 items-center gap-[6px] rounded-[16px] px-[12px] text-secondary font-medium whitespace-nowrap before:absolute before:inset-x-0 before:-inset-y-[6px] before:content-[''] ${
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
      </div>
    </div>
  )
}
