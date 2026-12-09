import { NO_VALUE } from '../../ui/format'

/* When things happened, as a details tab says it: "yesterday" or "Nov 30" on
 * a stat tile, "Wednesday, Dec 2" and "9:42 pm" in recent plays. The server
 * sends ISO 8601 times (W09), read with `new Date`; a node's own created_at
 * is SQLite's "YYYY-MM-DD HH:MM:SS" in UTC, without the zone. */

function parse(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** A node's created_at (SQLite, UTC) as a Date. */
export function fromSqlite(value: string | null | undefined): Date | null {
  return value ? parse(`${value.replace(' ', 'T')}Z`) : null
}

function daysBefore(date: Date, now: Date): number {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return Math.round((start(now) - start(date)) / 86_400_000)
}

function monthDay(date: Date, now: Date): string {
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
}

/** A stat tile's day: "today", "yesterday", "Nov 30" (with the year when
 * it isn't this one). */
export function tileDay(value: string | Date | null | undefined, now = new Date()): string {
  const date = value instanceof Date ? value : parse(value)
  if (!date) return NO_VALUE
  const days = daysBefore(date, now)
  if (days === 0) return 'today'
  if (days === 1) return 'yesterday'
  return monthDay(date, now)
}

/** A recent play's day: "Today", "Yesterday", "Wednesday, Dec 2". */
export function playDay(value: string, now = new Date()): string {
  const date = parse(value)
  if (!date) return NO_VALUE
  const days = daysBefore(date, now)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return `${date.toLocaleDateString('en-US', { weekday: 'long' })}, ${monthDay(date, now)}`
}

/** A recent play's time: "9:42 pm". */
export function playTime(value: string): string {
  const date = parse(value)
  if (!date) return NO_VALUE
  // ICU puts a narrow no-break space before "PM".
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, ' ').toLowerCase()
}
