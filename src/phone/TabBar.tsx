import { Icon, type IconName } from '../ui/Icon'
import type { PhoneTab } from './navigation'

/* The dock's tab row (Legato v4, #643): four equal buttons, 56px tall, each
 * a 22px glyph in a 40 × 28 pill over an 11/14 500 label. The selected tab
 * is ink with its pill on wash-2 and says so with aria-current; the others
 * are ink-2 with no pill. Selecting is the shell's: a tap on the selected
 * tab scrolls its page to the top, or fits the map. */

export const TAB_ROW_HEIGHT = 56

const TAB_LABEL: Record<PhoneTab, string> = { map: 'map', library: 'library', search: 'search', collections: 'collections' }

const TAB_ICON: Record<PhoneTab, IconName> = { map: 'map', library: 'library', search: 'search', collections: 'list' }

const TABS: readonly PhoneTab[] = ['map', 'library', 'search', 'collections']

type TabBarProps = {
  tab: PhoneTab
  /** A tab was tapped: the selected one too. */
  onSelect: (tab: PhoneTab) => void
}

export function TabBar({ tab, onSelect }: TabBarProps) {
  return (
    <nav aria-label="Legato" className="flex" style={{ height: TAB_ROW_HEIGHT }}>
      {TABS.map((value) => {
        const selected = value === tab
        return (
          <button
            key={value}
            type="button"
            aria-current={selected ? 'page' : undefined}
            onClick={() => onSelect(value)}
            className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-[2px] text-[11px] leading-[14px] font-medium ${
              selected ? 'text-[var(--color-ink)]' : 'text-[var(--color-ink-2)]'
            }`}
          >
            <span
              aria-hidden="true"
              className={`flex h-[28px] w-[40px] items-center justify-center rounded-full transition-colors duration-[var(--motion-fast)] ${
                selected ? 'bg-[var(--color-wash-2)]' : ''
              }`}
            >
              <Icon name={TAB_ICON[value]} size={22} />
            </span>
            {TAB_LABEL[value]}
          </button>
        )
      })}
    </nav>
  )
}
