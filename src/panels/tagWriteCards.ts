import { plural } from '../ui/format'
import { formatDiffValue, formatWhen, parseDiff, type FieldDiff, type TagWrite, type TagWriteStatus } from './healthData'

/* Library health's Tag writes list as cards (#667). An edit made from the
 * details panel is one write per file (#464): an album's twelve files are
 * one card under the album, not twelve rows saying "Tag write #id". A write
 * made on its own (a gap filled, a release matched by hand) is a card of its
 * own. Each names its track, album and artist, as the server names them
 * (server/src/routes/tag-writes.ts's listTagWrites). */

export type TagWriteCard = {
  key: string
  /** The edit the writes belong to, or null for a write on its own. */
  editId: number | null
  /** As the server lists them: an edit's in the order it made them. */
  writes: TagWrite[]
}

/** The writes, a card per edit and one per write on its own, in the order
 * the server gave them. */
export function tagWriteCards(writes: TagWrite[]): TagWriteCard[] {
  const cards: TagWriteCard[] = []
  const edits = new Map<number, TagWriteCard>()
  for (const write of writes) {
    const editId = write.edit_id ?? null
    const known = editId != null ? edits.get(editId) : undefined
    if (known) {
      known.writes.push(write)
      continue
    }
    const card = { key: editId != null ? `edit-${editId}` : `write-${write.id}`, editId, writes: [write] }
    if (editId != null) edits.set(editId, card)
    cards.push(card)
  }
  return cards
}

const KIND: Record<string, string> = { release: 'album', recording: 'track', artist: 'artist' }

function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

/** What one write is to: its track's title, else its file's name. A server
 * from before #667 names neither, so the write keeps its number. */
export function writeTitle(write: TagWrite): string {
  if (write.track_title) return write.track_title
  if (write.file_path) return fileName(write.file_path)
  if (write.file_path === null) return 'A file no longer in the library'
  return `Tag write #${write.id}`
}

/** The line under a write's title: its artist and album. */
export function writeByline(write: TagWrite): string {
  return [write.artist, write.album_title].filter(Boolean).join(' · ')
}

/** A card's heading: what the edit was made on, or the one write's track,
 * and the node a click opens. */
export function cardHeading(card: TagWriteCard): { title: string; nodeId: number | null } {
  const first = card.writes[0]!
  if (card.editId != null && first.edit_node_title) return { title: first.edit_node_title, nodeId: first.edit_node_id ?? null }
  if (card.editId != null && first.edit_node_title === undefined && card.writes.length > 1) {
    // A server from before #667: the edit, by its number.
    return { title: `Edit #${card.editId}`, nodeId: null }
  }
  return { title: writeTitle(first), nodeId: first.track_id ?? null }
}

/** The line under a card's heading. An edit says what it was made on and how
 * many files it writes ("album · Low · 12 files"); a write on its own, its
 * artist and album. */
export function cardByline(card: TagWriteCard): string {
  const first = card.writes[0]!
  if (card.editId == null || !first.edit_node_title) return writeByline(first)
  const kind = KIND[first.edit_node_type ?? ''] ?? null
  const files = plural(card.writes.length, 'file')
  if (first.edit_node_type === 'artist') return [kind, files].filter(Boolean).join(' · ')
  if (first.edit_node_type === 'release') return [kind, mostCommon(card.writes.map((w) => w.artist)), files].filter(Boolean).join(' · ')
  return [kind, writeByline(first), card.writes.length > 1 ? files : null].filter(Boolean).join(' · ')
}

function mostCommon(values: (string | null | undefined)[]): string | null {
  const counts = new Map<string, number>()
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best: string | null = null
  for (const [v, n] of counts) if (best == null || n > counts.get(best)!) best = v
  return best
}

/** A change every file in a card makes: its field and new value, with the old
 * value when every file had the same one, else null. */
export type SharedChange = { field: string; oldValue: FieldDiff['oldValue'] | null; newValue: FieldDiff['newValue'] }

/** The changes, once for the card, when every write makes the same ones (an
 * album's new label on each of its files). Null when they differ from file
 * to file, so each write shows its own. */
export function sharedChanges(card: TagWriteCard): SharedChange[] | null {
  const diffs = card.writes.map(parseDiff)
  const key = (diff: FieldDiff[]) =>
    JSON.stringify(diff.map((d) => [d.field, formatDiffValue(d.newValue)]).sort((a, b) => a[0]!.localeCompare(b[0]!)))
  const first = diffs[0] ?? []
  if (diffs.some((d) => key(d) !== key(first))) return null
  return first.map((d) => {
    const olds = new Set(diffs.map((diff) => formatDiffValue(diff.find((x) => x.field === d.field)?.oldValue ?? '')))
    return { field: d.field, oldValue: olds.size === 1 ? d.oldValue : null, newValue: d.newValue }
  })
}

export const STATUS_WORDS: Record<TagWriteStatus, string> = {
  pending_review: 'waiting for review',
  approved: 'writing…',
  written: 'written',
  failed: "couldn't write",
  reverted: 'reverted',
}

/** One write's state in words: "written 22:31 yesterday". */
export function statusLine(write: TagWrite): string {
  const when = write.status === 'written' ? write.written_at : write.status === 'reverted' ? write.reverted_at : null
  return [STATUS_WORDS[write.status], formatWhen(when)].filter(Boolean).join(' ')
}

/** Whether every write in a card is in the same state. */
export function oneStatus(card: TagWriteCard): TagWriteStatus | null {
  const status = card.writes[0]!.status
  return card.writes.every((w) => w.status === status) ? status : null
}

/** A card's state: one write's, the newest when they agree, or how many are
 * in each ("9 written · 1 couldn't write"). */
export function cardStatusLine(card: TagWriteCard): string {
  if (oneStatus(card)) return statusLine(card.writes[0]!)
  const counts = new Map<TagWriteStatus, number>()
  for (const w of card.writes) counts.set(w.status, (counts.get(w.status) ?? 0) + 1)
  return [...counts].map(([status, n]) => `${n} ${STATUS_WORDS[status]}`).join(' · ')
}

/** The writes in a card in one state. */
export function writesIn(card: TagWriteCard, status: TagWriteStatus): TagWrite[] {
  return card.writes.filter((w) => w.status === status)
}
