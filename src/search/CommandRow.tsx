import { Icon } from '../ui/Icon'
import { Kbd } from '../ui/Kbd'
import { commandOptionId, type CommandRow } from './commands'

/* A command as a row (Legato v4, #641), for the desktop's palette and the
 * phone's search tab: its glyph in ink-2, its title, then at the right
 * whatever it has to say (a count in mono, a toggle's "on" or "off") and,
 * on the desktop, its key.
 *
 * The desktop's row is 44px with the palette's cursor, which the pointer
 * moves as a result row's does, so hover and the arrow keys light the same
 * wash. The phone's is 52px, with a 22px glyph and 16px text, no keys and
 * no cursor: a tap runs it. */

export function DeskCommandRow({
  row,
  selected,
  onRun,
  onHover,
}: {
  row: CommandRow
  selected: boolean
  onRun: () => void
  onHover: () => void
}) {
  return (
    <button
      type="button"
      id={commandOptionId(row)}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      onClick={onRun}
      onPointerMove={onHover}
      className={`-mx-[8px] flex h-[44px] min-w-0 items-center gap-[10px] rounded-[var(--radius-control)] px-[8px] text-left transition-colors duration-[var(--motion-fast)] ${
        selected ? 'bg-[var(--color-wash-2)]' : ''
      }`}
    >
      <Icon name={row.command.icon} size={20} className="shrink-0 text-[var(--color-ink-2)]" />
      <span title={row.title} className="min-w-0 flex-1 truncate text-[length:var(--text-body)] leading-[20px] text-[var(--color-ink)]">
        {row.title}
      </span>
      <CommandRowEnd row={row} />
      {row.command.shortcut && <Kbd>{row.command.shortcut}</Kbd>}
    </button>
  )
}

export function PhoneCommandRow({ row, onRun }: { row: CommandRow; onRun: () => void }) {
  return (
    <button
      type="button"
      onClick={onRun}
      className="flex min-h-[52px] w-full min-w-0 items-center gap-[12px] text-left text-[var(--color-ink)] [&+&]:border-t [&+&]:border-[var(--color-line)]"
    >
      <Icon name={row.command.icon} size={22} className="shrink-0 text-[var(--color-ink-2)]" />
      <span title={row.title} className="min-w-0 flex-1 truncate text-[16px] leading-[22px]">
        {row.title}
      </span>
      <CommandRowEnd row={row} phone />
    </button>
  )
}

/* The phone's list of commands, under its recents: 52px rows with a
 * hairline between them. Running one is the caller's: a toggle stays,
 * anything else goes on to what it opened. */
export function PhoneCommandList({ rows, onRun }: { rows: readonly CommandRow[]; onRun: (row: CommandRow) => void }) {
  return (
    <div className="flex flex-col">
      {rows.map((row) => (
        <PhoneCommandRow key={row.command.id} row={row} onRun={() => onRun(row)} />
      ))}
    </div>
  )
}

/* A count in mono, then a toggle's state, at the row's right. A toggle's
 * state is said in words, so it reads the same to a screen reader. */
function CommandRowEnd({ row, phone = false }: { row: CommandRow; phone?: boolean }) {
  return (
    <>
      {row.detail && <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{row.detail}</span>}
      {row.state && <span className={`shrink-0 text-[var(--color-ink-2)] ${phone ? 'text-secondary' : 'text-small'}`}>{row.state}</span>}
    </>
  )
}
