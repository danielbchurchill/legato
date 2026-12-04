/* Mirrors server/src/routes/library.ts's row shapes and sort keys. Kept as
 * a plain duplicate rather than a shared import — the frontend has no
 * existing precedent for importing server/src types (every other panel just
 * shapes its own fetch response inline), and the two are small enough that
 * drifting out of sync would show up immediately as a type error at the one
 * call site that spreads a row's fields. */

export type AlbumRow = {
  id: number
  title: string
  artistId: number | null
  artistName: string | null
  year: number | null
  trackCount: number
  totalDurationMs: number
  dateAdded: string
  coverHash: string | null
}

export type TrackRow = {
  id: number
  title: string
  artistId: number | null
  artistName: string | null
  albumId: number | null
  albumTitle: string | null
  durationMs: number | null
  format: string | null
  dateAdded: string
}

export type ArtistRow = {
  id: number
  name: string
  releases: number
}

/** What a person did on a track, in the Words table's nouns (the server's
 * routes/library.ts, ROLE_NOUNS). */
export type CreditRole =
  | 'producer'
  | 'engineer'
  | 'mixer'
  | 'mastering engineer'
  | 'player'
  | 'arranger'
  | 'conductor'
  | 'remixer'
  | 'DJ mixer'

/** Each line that credits a person with a role, and what it makes them, in
 * the order a person's roles are listed: the server's own table, for the
 * people the graph already holds (the search palette). */
export const CREDIT_ROLE_NOUNS: Readonly<Record<string, CreditRole>> = {
  produced_by: 'producer',
  engineered_by: 'engineer',
  mixed_by: 'mixer',
  mastered_by: 'mastering engineer',
  performed_credit: 'player',
  arranged_by: 'arranger',
  conducted_by: 'conductor',
  remixed_by: 'remixer',
  dj_mixed_by: 'DJ mixer',
}

/** Someone credited with a role (GET /library/credits): what they did, and
 * on how many tracks. */
export type CreditRow = {
  id: number
  name: string
  roles: CreditRole[]
  tracks: number
}

export type AlbumSort = 'artist' | 'title' | 'year' | 'dateAdded' | 'recentlyPlayed'
export type TrackSort = 'title' | 'artist' | 'album' | 'duration' | 'format' | 'dateAdded'
export type SortDir = 'asc' | 'desc'

export const ALBUM_SORT_OPTIONS: { id: AlbumSort; label: string }[] = [
  { id: 'artist', label: 'artist' },
  { id: 'title', label: 'title' },
  { id: 'year', label: 'year' },
  { id: 'dateAdded', label: 'date added' },
  { id: 'recentlyPlayed', label: 'recently played' },
]

export const TRACK_SORT_OPTIONS: { id: TrackSort; label: string }[] = [
  { id: 'title', label: 'title' },
  { id: 'artist', label: 'artist' },
  { id: 'album', label: 'album' },
  { id: 'duration', label: 'duration' },
  { id: 'format', label: 'format' },
  { id: 'dateAdded', label: 'date added' },
]

/* Words for each direction, by what the field is: names run A–Z, numbers
 * low to high, dates oldest or newest first, counts most or fewest first. The sort pill and the phone's
 * sort line both say them. */
export type SortKind = 'text' | 'number' | 'date' | 'count'

export function directionLabel(kind: SortKind, dir: SortDir): string {
  if (kind === 'text') return dir === 'asc' ? 'A–Z' : 'Z–A'
  if (kind === 'date') return dir === 'asc' ? 'oldest first' : 'newest first'
  if (kind === 'count') return dir === 'asc' ? 'fewest first' : 'most first'
  return dir === 'asc' ? 'low to high' : 'high to low'
}

export const ALBUM_SORT_KIND: Record<AlbumSort, SortKind> = {
  artist: 'text',
  title: 'text',
  year: 'number',
  dateAdded: 'date',
  recentlyPlayed: 'date',
}

export const TRACK_SORT_KIND: Record<TrackSort, SortKind> = {
  title: 'text',
  artist: 'text',
  album: 'text',
  duration: 'number',
  format: 'text',
  dateAdded: 'date',
}
