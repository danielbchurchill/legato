import { useCallback, useEffect, useRef, useState } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { useReconnectEpoch } from '../connect/reconnect'
import { useWsEvent } from '../hooks/useWs'
import type { TrackToPlay, usePlayback } from '../playback/usePlayback'
import { formatClock, plural } from '../ui/format'
import { useFetched } from './healthData'

/* History's data (#642): the sessions GET /plays/history serves, the most
 * played GET /plays/top ranks, and the words they're shown with. The server
 * says what a session is (server/src/plays/history.ts); this side names it
 * by when it was, in the device's own time. Since #672 most played ranks
 * artists and albums too, and carries what's on repeat: Insights' cards,
 * moved here, where they follow plays as they land. */

/** One play, as the contract between W09, W06 and W11 has it. */
export type HistoryPlay = {
  id: number
  recordingNodeId: number
  fileId: number
  title: string
  artistTitle: string | null
  releaseNodeId: number | null
  coverHash: string | null
  /** ISO 8601, UTC. */
  startedAt: string
  /** Every play of the track, imported totals included. */
  playCount: number
}

/** A run of plays, newest first. Its id is its first play's start. */
export type HistorySession = {
  id: string
  startedAt: string
  endedAt: string
  /** Time listened: the sum of its plays' lengths. */
  durationMs: number
  plays: HistoryPlay[]
}

export type TopTrack = {
  recordingNodeId: number
  title: string
  artistTitle: string | null
  releaseNodeId: number | null
  coverHash: string | null
  playCount: number
  lastPlayedAt: string | null
}

/** #672: an artist or an album by plays in the range. */
export type TopArtist = { nodeId: number; title: string; playCount: number; lastPlayedAt: string | null }
export type TopAlbum = TopArtist & { artistTitle: string | null }

/** GET /plays/top: the range's tracks, artists and albums, and the tracks
 * on repeat, played three times or more in the last 30 days whatever the
 * range. */
export type TopPlays = { tracks: TopTrack[]; artists: TopArtist[]; albums: TopAlbum[]; onRepeat: TopTrack[] }

export type TopRange = '30d' | 'year' | 'all'

export const TOP_RANGES = [
  { value: '30d', label: '30 days' },
  { value: 'year', label: 'a year' },
  { value: 'all', label: 'all time' },
] as const satisfies readonly { value: TopRange; label: string }[]

/** A session can still grow while its last play ended less than this long
 *  ago: the server's rule for where one session ends. */
export const SESSION_GAP_MS = 30 * 60 * 1000

/** What a play landing, or music leaving the library, broadcasts. */
const PLAY_EVENTS = ['plays:recorded', 'trash:changed']

/* ---------- words ---------- */

// The parts of a day a session is named by. The evening runs on past
// midnight: music started at 1 am is still tonight's, and yesterday
// evening's by the morning.
const MORNING_FROM = 5
const AFTERNOON_FROM = 12
const EVENING_FROM = 17

type DayPart = 'morning' | 'afternoon' | 'evening'

/** The listening day a moment belongs to (its date at 5 am) and the part of
 *  it, so 1 am on the 9th is the evening of the 8th. */
function listeningDay(at: Date): { day: Date; part: DayPart } {
  const shifted = new Date(at.getFullYear(), at.getMonth(), at.getDate(), at.getHours() - MORNING_FROM, at.getMinutes())
  const day = new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate())
  const hour = shifted.getHours() + MORNING_FROM
  const part: DayPart = hour < AFTERNOON_FROM ? 'morning' : hour < EVENING_FROM ? 'afternoon' : 'evening'
  return { day, part }
}

function daysBetween(earlier: Date, later: Date): number {
  // Calendar days, not 24-hour spans, so a clock change doesn't move a day.
  const a = Date.UTC(earlier.getFullYear(), earlier.getMonth(), earlier.getDate())
  const b = Date.UTC(later.getFullYear(), later.getMonth(), later.getDate())
  return Math.round((b - a) / 86_400_000)
}

/* Times and dates follow the device's locale. Each formatter below takes
 * the locale to write in, undefined for the device's own; only specs name
 * one, so they read the same on every machine (#642). */

/** "Wednesday, Dec 2", with the year when it isn't this one. */
export function formatDay(at: Date, now: Date, locale?: string): string {
  return at.toLocaleDateString(locale, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
}

/** A session's name, by when it started: "Tonight", "This afternoon",
 *  "This morning", "Yesterday evening" and so on, then the date. */
export function sessionName(startedAt: string, now: Date = new Date(), locale?: string): string {
  const at = new Date(startedAt)
  if (Number.isNaN(at.getTime())) return 'A session'
  const then = listeningDay(at)
  const today = listeningDay(now)
  const ago = daysBetween(then.day, today.day)
  if (ago === 0) return then.part === 'evening' ? 'Tonight' : then.part === 'morning' ? 'This morning' : 'This afternoon'
  if (ago === 1) return `Yesterday ${then.part}`
  return formatDay(then.day, now, locale)
}

/** The name as a label or inside a sentence: "tonight", "yesterday
 *  evening". A date keeps its capitals. */
export function lowerName(name: string): string {
  return /^(Tonight|This |Yesterday |A session)/.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name
}

/** A time without the day period: "9:42" on a 12-hour clock, "21:42" on a
 *  24-hour one. */
export function formatPlayTime(iso: string, locale?: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
    .formatToParts(at)
    .filter((part) => part.type !== 'dayPeriod')
    .map((part) => part.value)
    .join('')
    .trim()
}

/** A time with its day period, lowercase: "8:58 pm" in US English, "8:58
 *  p.m." in Canadian English, "20:58" on a 24-hour clock. */
export function formatPlayClock(iso: string, locale?: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
    .formatToParts(at)
    .map((part) => (part.type === 'dayPeriod' ? part.value.toLowerCase() : part.value))
    .join('')
}

/** Whether a play now would still join the session. */
export function sessionIsLive(session: HistorySession, now: Date = new Date()): boolean {
  return now.getTime() - new Date(session.endedAt).getTime() < SESSION_GAP_MS
}

/** "10 tracks · 44:18", and for the newest session when it was:
 *  "· since 8:58 pm" while it can still grow, "· from 8:58 pm" after. */
export function sessionSummary(session: HistorySession, options: { when?: boolean; now?: Date; locale?: string } = {}): string {
  const parts = [plural(session.plays.length, 'track'), formatClock(session.durationMs)]
  if (options.when) {
    parts.push(`${sessionIsLive(session, options.now) ? 'since' : 'from'} ${formatPlayClock(session.startedAt, options.locale)}`)
  }
  return parts.join(' · ')
}

/** A session's tracks in the order they were heard, oldest first, for
 *  replay. A track heard twice is queued twice. */
export function replayOrder(session: HistorySession): TrackToPlay[] {
  return session.plays
    .slice()
    .reverse()
    .map((play) => ({ id: play.recordingNodeId, title: play.title }))
}

/* ---------- fetching ---------- */

/** Pages of all history, newest first. A play landing fetches the newest
 *  session alone and puts it in place, since a play only ever lands there;
 *  music leaving the library, or the server coming back, starts again from
 *  the first page. */
export function useHistory(pageSize = 200): {
  sessions: HistorySession[] | null
  more: boolean
  loadingMore: boolean
  loadMore: () => void
} {
  const [sessions, setSessions] = useState<HistorySession[] | null>(null)
  const [more, setMore] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  // Bumped by a fresh start, so an answer to an older request is dropped.
  const generation = useRef(0)

  const loadFirst = useCallback(() => {
    const request = ++generation.current
    fetchSessions(`scope=all&limit=${pageSize}`).then((page) => {
      if (request !== generation.current || page == null) return
      setSessions(page)
      setMore(page.length > 0)
    })
  }, [pageSize])

  const refreshNewest = useCallback(() => {
    const request = generation.current
    fetchSessions('scope=session').then((page) => {
      if (request !== generation.current || page == null || page.length === 0) return
      setSessions((current) => mergeNewest(current, page[0]!))
    })
  }, [])

  const loadMore = useCallback(() => {
    const before = sessions?.at(-1)?.startedAt
    if (!more || loadingMore || before == null) return
    setLoadingMore(true)
    const request = generation.current
    fetchSessions(`scope=all&limit=${pageSize}&before=${encodeURIComponent(before)}`)
      .then((page) => {
        if (request !== generation.current || page == null) return
        if (page.length === 0) setMore(false)
        else setSessions((current) => [...(current ?? []), ...page])
      })
      .finally(() => setLoadingMore(false))
  }, [sessions, more, loadingMore, pageSize])

  const reconnects = useReconnectEpoch()
  useEffect(() => {
    loadFirst()
  }, [loadFirst, reconnects])
  useWsEvent(['plays:recorded'], refreshNewest)
  useWsEvent(['trash:changed'], loadFirst)

  return { sessions, more, loadingMore, loadMore }
}

function fetchSessions(query: string): Promise<HistorySession[] | null> {
  return fetch(`${API}/plays/history?${query}`)
    .then((r) => (r.ok ? (r.json() as Promise<{ sessions: HistorySession[] }>) : null))
    .then((body) => body?.sessions ?? null)
    .catch(() => null)
}

/** The list with its newest session replaced by `newest`, or `newest` put
 *  before it when a play started a session of its own. */
export function mergeNewest(sessions: HistorySession[] | null, newest: HistorySession): HistorySession[] {
  if (sessions == null || sessions.length === 0) return [newest]
  if (sessions[0]!.id === newest.id) return [newest, ...sessions.slice(1)]
  return [newest, ...sessions]
}

/** The most played in a range, kept fresh as plays land. A server from
 * before #672 ranks tracks alone. */
export function useTopPlays(range: TopRange, limit = 50): TopPlays | null {
  const data = useFetched<Partial<TopPlays>>(`/plays/top?range=${range}&limit=${limit}`, PLAY_EVENTS, { keep: true }).data
  return data ? { tracks: data.tracks ?? [], artists: data.artists ?? [], albums: data.albums ?? [], onRepeat: data.onRepeat ?? [] } : null
}

type Playback = ReturnType<typeof usePlayback>

/** Plays an artist's tracks as a queue named for them, as their details'
 * play does (#357): GET /nodes/:id/credits names the tracks, `titleOf` their
 * titles where the map knows them. */
export async function playArtist(playback: Playback, artist: { id: number; title: string }, titleOf: (id: number) => string) {
  const credits = await fetch(`${API}/nodes/${artist.id}/credits`)
    .then((r) => (r.ok ? (r.json() as Promise<{ tracks?: number[] }>) : null))
    .catch(() => null)
  const tracks = (credits?.tracks ?? []).map((id) => ({ id, title: titleOf(id) }))
  if (tracks.length > 0) await playback.playTracks(tracks, 0, { kind: 'artist', nodeId: artist.id, name: artist.title })
}

/** The newest few plays, across sessions: Collections' "recently played". */
export function useRecentPlays(count = 3): HistoryPlay[] | null {
  const sessions = useFetched<{ sessions: HistorySession[] }>(`/plays/history?scope=all&limit=${count}`, PLAY_EVENTS, { keep: true }).data
    ?.sessions
  return sessions ? sessions.flatMap((s) => s.plays).slice(0, count) : null
}
