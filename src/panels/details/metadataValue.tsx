import type { ReactNode } from 'react'
import { NO_VALUE } from '../../ui/format'
import type { Draft } from '../useTagEdit'

/* What GET /tag-writes/node/:id and GET /nodes/:id/metadata say about a
 * node's tags, and how a value reads in a details row: the phone's metadata
 * tab and the panel's details tab both show them (#464). */

export type MetadataValue = { value: string; source: 'tags' | 'musicbrainz' | 'hand' }
export type NodeMetadata = Record<'releaseDate' | 'releaseType' | 'label' | 'mbid', MetadataValue | null>
export type NodeTags = { type: string; values: Draft }

// A value from the files' own tags reads as plain text. One only
// MusicBrainz has is marked, so it's never taken for something the files
// already say; editing a field writes a tag, and that tag is empty.
export function metadataValue(entry: MetadataValue | null): ReactNode {
  if (!entry) return NO_VALUE
  if (entry.source === 'tags') return entry.value
  // A MusicBrainz match the owner made by hand (#594).
  const hand = entry.source === 'hand'
  return (
    <span
      className="flex min-w-0 items-baseline gap-[6px]"
      title={hand ? 'Matched on MusicBrainz by you.' : "From MusicBrainz. Not in this file's tags."}
    >
      {/* Beside the MusicBrainz row's copy button an ID truncates: the whole
       * of it on hover (DESIGN.md, nothing truncated without a way to read
       * it). */}
      <span className="truncate" title={entry.value}>
        {entry.value}
      </span>
      <span className="shrink-0 text-small text-[var(--color-ink-3)]">{hand ? 'set by you' : 'MusicBrainz'}</span>
    </span>
  )
}
