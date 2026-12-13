import { plural } from '../../ui/format'
import type { TrackToPlay } from '../../playback/usePlayback'
import { creditKindLine, useJsonState } from '../nodeDetailsData'

/* A person's works, from GET /nodes/:id/works (server/src/nodeWorks.ts,
 * #637): every track they're credited on, by album, with what they did on
 * each, and who they worked with most. The details panel's person draws it
 * (PersonTracks.tsx, PersonWorks.tsx, PersonDetails.tsx), and so does an
 * artist's tracks tab when the artist is credited on someone else's record.
 * The phone's person page mounts the same components with `sheet` set.
 *
 * Roles are the nouns of DESIGN.md's Words table ("producer", "player",
 * "mixer"), then "artist" and "featured" for an artist's own lines. */

export type WorkTrack = {
  id: number
  title: string
  trackNo: number | null
  durationMs: number | null
  roles: string[]
  /** The parts they played ("guitar, bass, keys"), where MusicBrainz names any. */
  roleDetail?: string
}

export type WorkRelease = {
  id: number
  title: string
  year: number | null
  artistId: number | null
  artistTitle: string | null
  coverHash: string | null
}

export type WorksWith = {
  id: number
  title: string
  type: string
  role: string
  roles: string[]
  count: number
  hasImage: boolean
  album: { id: number; title: string } | null
  member: boolean
}

export type PersonWorksData = {
  totals: { tracks: number; albums: number; artists: number }
  roles: { role: string; count: number }[]
  albums: { release: WorkRelease; tracks: WorkTrack[] }[]
  loose: WorkTrack[]
  with: WorksWith[]
  hasImage: boolean
  elsewhere: number
  sources: string[]
  years: { from: number; to: number } | null
}

/** A node's works, for a person or an artist. `version` asks again when it
 * changes, as the rest of the panel's reads do after a reload. */
export function usePersonWorks(nodeId: number | null, version?: unknown) {
  return useJsonState<PersonWorksData>(nodeId != null ? `/nodes/${nodeId}/works` : null, version)
}

/** An artist is drawn with a person's tracks once they're credited on
 * someone else's record: otherwise their tracks are their own. */
export function creditedElsewhere(works: PersonWorksData | null): boolean {
  return works != null && works.elsewhere > 0
}

/** "producer · player": their roles, most tracks first (#668). Where
 * /works names none (a server from before it, or nothing of theirs with a
 * file), the kind line their own lines give, `fallback`, else "credit". */
export function personKindLine(works: PersonWorksData | null, fallback?: string): string {
  const roles = works?.roles.map((r) => r.role) ?? []
  return roles.length > 0 ? creditKindLine(roles) : (fallback ?? creditKindLine([]))
}

/** "22 tracks · 2 albums · 2 artists", leaving out a count of none after
 * the tracks. */
export function totalsLine({ tracks, albums, artists }: PersonWorksData['totals']): string {
  return [plural(tracks, 'track'), albums > 0 ? plural(albums, 'album') : null, artists > 0 ? plural(artists, 'artist') : null]
    .filter(Boolean)
    .join(' · ')
}

/** What they did on a track: "producer · guitar, bass, keys". A player's
 * parts, where the credits name them, say it better than "player". */
export function trackRoleLine(track: WorkTrack): string {
  return track.roles.map((role) => (role === 'player' && track.roleDetail ? track.roleDetail : role)).join(' · ')
}

/** How someone in "works with" is connected: "artist · on Full Moon
 * Fever", "band · a member", "producer, player · alongside". */
export function withLine(person: WorksWith): string {
  if (person.member) return 'band · a member'
  if (person.role === 'artist') return person.album ? `artist · on ${person.album.title}` : 'artist'
  return `${person.roles.join(', ')} · alongside`
}

/** The years their albums span: "1988 to 1989", or the one year. */
export function creditedSpan(years: PersonWorksData['years']): string | null {
  if (!years) return null
  return years.from === years.to ? String(years.from) : `${years.from} to ${years.to}`
}

const SOURCE_WORD: Record<string, string> = { local: 'tags', musicbrainz: 'MusicBrainz', manual: 'you' }

/** How they came to be credited: "MusicBrainz · by name". Every credit,
 * from the files' tags or from MusicBrainz, finds its person by name. */
export function matchedLine(sources: string[]): string | null {
  const words = sources.map((s) => SOURCE_WORD[s] ?? s)
  if (words.length === 0) return null
  return `${words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]} · by name`
}

/** Their tracks, narrowed to a role: the albums' groups, each in album
 * order, and those on no album. */
export function narrowed(works: PersonWorksData, role: string | null) {
  const keep = (t: WorkTrack) => role == null || t.roles.includes(role)
  return {
    albums: works.albums.map((a) => ({ release: a.release, tracks: a.tracks.filter(keep) })).filter((a) => a.tracks.length > 0),
    loose: works.loose.filter(keep),
  }
}

/** Everything they worked on, album by album, as play takes it. */
export function everything(works: PersonWorksData, role: string | null = null): TrackToPlay[] {
  const { albums, loose } = narrowed(works, role)
  return [...albums.flatMap((a) => a.tracks), ...loose].map((t) => ({ id: t.id, title: t.title }))
}
