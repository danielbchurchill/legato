import type { KeyboardEvent, MouseEvent, Ref } from 'react'
import { Icon, type IconName } from './Icon'
import { Tooltip } from './Tooltip'
import type { Placement } from './floating'

/* The ghost icon button: no fill at rest, a --color-wash on hover, and
 * --color-wash-2 with an ink glyph while `active` (the rail's open panel, the
 * player's queue button while the queue is showing). Square, with corners at
 * size/3.2 and the glyph at 0.6 × size, so every size keeps one proportion.
 *
 * The label is both the accessible name and the tooltip, so an icon-only
 * control is never unnamed. */

const TONE_CLASSES = {
  ink: 'text-[var(--color-ink)]',
  'ink-2': 'text-[var(--color-ink-2)]',
  'ink-3': 'text-[var(--color-ink-3)]',
  accent: 'text-[var(--color-accent)]',
} as const

type IconButtonProps = {
  icon: IconName
  label: string
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void
  /** A menu button's ↓ and ↑, which open its menu (Menu.tsx). */
  onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void
  size?: number
  active?: boolean
  /** Solid glyph for an on state that needs more than the wash (a favourite). */
  filled?: boolean
  disabled?: boolean
  /** Colour of the glyph at rest. Most sit in ink-2; a few quiet ones in
   * ink-3, and the phone's transport in ink, with its shuffle and repeat in
   * the accent while they're on. */
  tone?: keyof typeof TONE_CLASSES
  /** The glyph's size, where 0.6 × size would crowd it: the phone's 44px
   * targets carry the handoff's 20–22px glyphs. */
  iconSize?: number
  /** A circle rather than the rounded square: the phone's Now playing
   * heart, on its wash. */
  round?: boolean
  tooltip?: boolean
  tooltipPlacement?: Placement
  shortcut?: string
  className?: string
  /** For popovers anchoring to the button. */
  ref?: Ref<HTMLButtonElement>
  'aria-pressed'?: boolean
  'aria-expanded'?: boolean
  'aria-haspopup'?: 'dialog' | 'menu' | 'listbox' | true
  'aria-controls'?: string
}

export function IconButton({
  icon,
  label,
  onClick,
  onKeyDown,
  size = 32,
  active = false,
  filled = false,
  disabled,
  tone = 'ink-2',
  iconSize,
  round = false,
  tooltip = true,
  tooltipPlacement,
  shortcut,
  className = '',
  ref,
  ...aria
}: IconButtonProps) {
  const button = (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      onKeyDown={onKeyDown}
      disabled={disabled}
      aria-label={label}
      {...aria}
      className={`inline-flex shrink-0 items-center justify-center transition-colors duration-[var(--motion-fast)] ease-[var(--ease-out)] disabled:pointer-events-none disabled:opacity-40 ${
        active
          ? 'bg-[var(--color-wash-2)] text-[var(--color-ink)]'
          : `${TONE_CLASSES[tone]} hover:bg-[var(--color-wash)] hover:text-[var(--color-ink)]`
      } ${className}`}
      style={{ width: size, height: size, borderRadius: round ? size / 2 : size / 3.2 }}
    >
      <Icon name={icon} size={iconSize ?? Math.round(size * 0.6)} filled={filled} />
    </button>
  )
  return tooltip ? (
    <Tooltip label={label} placement={tooltipPlacement} shortcut={shortcut}>
      {button}
    </Tooltip>
  ) : (
    button
  )
}
