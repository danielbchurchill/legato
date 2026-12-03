import { plural } from '../ui/format'

/* What an album's release set by hand (#594) is reviewed and reported in:
 * the server's answers (server/src/enrich/manualMatch.ts) and the words
 * AlbumReleaseMatch.tsx shows for them. */

/* Mirrors server/src/enrich/manualMatch.ts's ReleaseReview. */
export type ReleaseReview = {
  token: string
  release: { mbid: string; title: string | null; artist: string | null; date: string | null; discs: number; tracks: number }
  replaces: { mbid: string; title: string | null; byHand: boolean } | null
  placed: {
    fileId: number
    title: string
    disc: number
    position: number
    releaseTitle: string | null
    durationMs: number | null
    fileDurationMs: number | null
    by: 'number' | 'title'
    titleAgrees: boolean
  }[]
  unplaced: { fileId: number; title: string; disc: number | null; trackNo: number | null; reason: string }[]
  missing: { disc: number; position: number; title: string | null; durationMs: number | null }[]
  writes: { fileCount: number; formats: string[]; skipped: { fileId: number; path: string; reason: string }[] }
}

export type Applied = {
  placed: number
  written: number
  failed: { fileId: number; path: string; error: string }[]
  notReadBack: { fileId: number; path: string }[]
}

/** "1", or "2-05" on a release of more than one disc. */
export function trackNumber(disc: number, position: number, discs: number): string {
  return discs > 1 ? `${disc}-${String(position).padStart(2, '0')}` : String(position)
}

/** What applying it said, in one or two sentences. */
export function appliedLine(applied: Applied, title: string): string {
  const matched = `Matched ${plural(applied.placed, 'track')} from ${title}.`
  if (applied.written === 0) return `${matched} The IDs are kept in Legato.`
  return `${matched} MusicBrainz IDs written to ${plural(applied.written, 'file')}; you can revert them from Library health.`
}
