import { plural } from '../ui/format'

/* A joined artist line decided by hand (#595): the server's answers
 * (server/src/match/artistLines.ts) and the words ArtistLineActions.tsx and
 * Library health show for them. */

/* Mirrors server/src/match/artistLineDecisions.ts's LineDecision. */
export type LineDecision = { id: number; line: string; kind: 'split' | 'whole'; names: string[] | null; decidedAt: string }

/* Mirrors server/src/match/artistLines.ts's ArtistLines. */
export type ArtistLines = {
  joined: { line: string; names: string[]; decision: LineDecision | null } | null
  splitFrom: { line: string }[]
  splitByHand: { line: string; decision: LineDecision }[]
}

export type LineChoice = { line: string; kind: 'split' | 'whole'; names: string[] | null }

/* Mirrors server/src/match/artistLines.ts's LineReview. */
export type LineReview = {
  line: string
  kind: 'split' | 'whole'
  tracks: number
  albums: number
  artists: { name: string; existing: boolean; tracks: number; albums: number }[]
  replaces: LineDecision | null
}

/** "3 tracks on 1 album". */
export function tracksAndAlbums(tracks: number, albums: number): string {
  return albums > 0 ? `${plural(tracks, 'track')} on ${plural(albums, 'album')}` : plural(tracks, 'track')
}

/** "Willie Nelson and Somebody", "A, B and C". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** The names a split can be applied with: trimmed, without blanks, and at
 *  least two that differ by more than case. */
export function usableNames(names: readonly string[]): string[] | null {
  const trimmed = names.map((name) => name.trim().replace(/\s+/g, ' ')).filter((name) => name !== '')
  const distinct = [...new Map(trimmed.map((name) => [name.toLowerCase(), name])).values()]
  return distinct.length >= 2 ? distinct : null
}

/** What Library health says a decision was. */
export function decisionLine(decision: LineDecision): string {
  return decision.kind === 'whole'
    ? `Kept “${decision.line}” as one artist`
    : `Split “${decision.line}” into ${listNames(decision.names ?? [])}`
}
