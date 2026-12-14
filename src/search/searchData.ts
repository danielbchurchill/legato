import { useEffect, useMemo, useState } from 'react'
import { useGraph, type GraphData } from '../canvas/graphContext'
import { computeClusters } from '../canvas/clusters'
import { API_BASE as API } from '../config/serverHost'
import { useReconnectEpoch } from '../connect/reconnect'
import type { usePlayback } from '../playback/usePlayback'
import type { MusicTarget } from '../panels/musicActions'
import { CREDIT_ROLE_NOUNS } from '../library/types'
import { labelTotals, type LabelTotals } from '../panels/details/labelTotals'
import { parseCommandQuery } from './commands'

/* What a search finds, for both of its surfaces: the desktop's palette and
 * the phone's search (#389). Both ask /search for the matches and take the
 * same top result, so a query finds the same things on either. How each
 * lays the results out, and what it says under a title, is its own.
 *
 * The server ranks (#463, routes/search.ts): an exact title first, then
 * artists, albums, tracks, then people (anyone credited with a role), then
 * record labels (#679), each by how well it matches and then by listening. The rows arrive in that order and keep
 * it; playlists, matched here by name, follow them.
 *
 * Everything shown about a match beyond its title (covers, artists, albums,
 * durations, counts) comes from the graph the client already holds. Only a
 * record's year needs asking for, and only for the few rows on screen. */

type Hit = { id: number; type: string; title: string }
export type Playlist = { id: number; name: string; track_count: number }

/* One row anything in a search can be: a graph node, or a playlist. A
 * credit is a person credited with a role on a track (#603); a label is a
 * record label a track names (#679). */
export type Item = { key: string; kind: 'artist' | 'release' | 'recording' | 'credit' | 'label' | 'playlist'; id: number; title: string }

/* Each kind is its own group, and its own filter. */
export type Filter = 'all' | Item['kind']

export type Group = { type: Item['kind']; rows: Item[] }

const DEBOUNCE_MS = 120
export const GROUP_LIMIT: Record<Item['kind'], number> = { artist: 3, release: 4, recording: 6, credit: 3, label: 3, playlist: 3 }
/** The most rows one kind shows under its filter. The server sends this many
 * of each kind (`perKind`), so a query that matches thousands of artists
 * still brings its albums, tracks and people. */
const FILTERED_LIMIT = 40

/** The groups under the top result, on the desktop and the phone alike:
 * the server's kind order, then playlists. */
export const GROUP_ORDER = ['artist', 'release', 'recording', 'credit', 'label', 'playlist'] as const satisfies readonly Item['kind'][]

/* The full-text search, debounced, with stale responses dropped. Asked
 * again after an outage (#119), when an answer that failed came back empty. */
function useSearch(query: string): { hits: Hit[] | null; pending: boolean } {
  const [state, setState] = useState<{ query: string; hits: Hit[] } | null>(null)
  const reconnects = useReconnectEpoch()
  useEffect(() => {
    const q = query.trim()
    if (!q) return
    let cancelled = false
    const timer = setTimeout(() => {
      fetch(`${API}/search?${new URLSearchParams({ q, perKind: String(FILTERED_LIMIT) })}`)
        .then((r) => r.json())
        .then((hits: Hit[]) => !cancelled && setState({ query, hits }))
        .catch(() => !cancelled && setState({ query, hits: [] }))
    }, DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, reconnects])
  if (!query.trim()) return { hits: null, pending: false }
  return { hits: state?.hits ?? null, pending: state?.query !== query }
}

function usePlaylists(enabled: boolean): Playlist[] {
  const [playlists, setPlaylists] = useState<Playlist[]>([])
  const reconnects = useReconnectEpoch()
  useEffect(() => {
    if (!enabled) return
    fetch(`${API}/playlists`)
      .then((r) => r.json())
      .then(setPlaylists)
      .catch(() => undefined)
  }, [reconnects, enabled])
  return playlists
}

export type SearchResults = {
  /** Null until there's a query and an answer to it. */
  hits: Hit[] | null
  /** A newer query than the answer showing is on its way. */
  pending: boolean
  /** Every match, best first: graph nodes in the server's order, then
   * playlists by name. */
  items: Item[]
  playlists: Playlist[]
}

/** `enabled` false asks for nothing: the phone's search keeps this mounted
 * while it's closed. Opening it again lists the playlists afresh. A query
 * with ">" first finds no music, as it asks for commands alone. */
export function useSearchResults(query: string, enabled = true): SearchResults {
  // A query with ">" first asks for commands alone (#641): no music.
  const { hits, pending } = useSearch(enabled && !parseCommandQuery(query).commandsOnly ? query : '')
  const playlists = usePlaylists(enabled)
  const items = useMemo(() => {
    if (!hits) return []
    const q = query.trim().toLowerCase()
    const nodeItems: Item[] = hits
      .filter((h) => h.type === 'artist' || h.type === 'release' || h.type === 'recording' || h.type === 'credit' || h.type === 'label')
      .map((h) => ({ key: `n${h.id}`, kind: h.type as Item['kind'], id: h.id, title: h.title }))
    const playlistItems: Item[] = playlists
      .filter((p) => p.name.toLowerCase().includes(q))
      .map((p) => ({ key: `p${p.id}`, kind: 'playlist', id: p.id, title: p.name }))
    return [...nodeItems, ...playlistItems]
  }, [hits, playlists, query])
  return { hits, pending, items, playlists }
}

/** The top result is the best match in view, the first row in the
 * server's order; the groups list the rest, in the order given, each up to
 * its limit. */
export function groupResults(
  items: readonly Item[],
  filter: Filter,
  order: readonly Item['kind'][] = GROUP_ORDER,
): { visible: Item[]; top: Item | null; groups: Group[] } {
  const visible = filter === 'all' ? [...items] : items.filter((item) => item.kind === filter)
  const top = visible[0] ?? null
  const groups = (filter === 'all' ? order : [filter]).map((type) => ({
    type,
    rows: visible
      .filter((item) => item !== top && item.kind === type)
      .slice(0, filter === 'all' ? GROUP_LIMIT[type] : FILTERED_LIMIT),
  }))
  return { visible, top, groups }
}

/** A group in the desktop palette (#641): the rows it shows, and how many
 * of its kind came back, so a group cut at its limit can offer the rest. */
export type PaletteGroup = Group & { total: number }

/** The desktop palette's groups, under its top result: each kind in the
 * given order, up to its limit, or every match that came back (up to
 * FILTERED_LIMIT) once it's expanded. The palette has no filter chips, so a
 * long group is opened in place. */
export function paletteGroups(
  items: readonly Item[],
  top: Item | null,
  expanded: ReadonlySet<Item['kind']>,
  order: readonly Item['kind'][] = GROUP_ORDER,
): PaletteGroup[] {
  return order.map((type) => {
    const all = items.filter((item) => item !== top && item.kind === type).slice(0, FILTERED_LIMIT)
    return { type, rows: expanded.has(type) ? all : all.slice(0, GROUP_LIMIT[type]), total: all.length }
  })
}

const NO_YEARS = new Map<number, string | null>()

/* A record's year, from its summary — fetched once per record, cached for
 * the search's life, or until an outage ends (#119): a summary that failed
 * while the server was gone is cached as no year. */
export function useReleaseYears(ids: number[]): Map<number, string | null> {
  const reconnects = useReconnectEpoch()
  const [cache, setCache] = useState({ epoch: reconnects, years: new Map<number, string | null>() })
  const years = cache.epoch === reconnects ? cache.years : NO_YEARS
  const wanted = ids.filter((id) => !years.has(id)).join(',')
  useEffect(() => {
    if (!wanted) return
    let cancelled = false
    const list = wanted.split(',').map(Number)
    void Promise.all(
      list.map((id) =>
        fetch(`${API}/nodes/${id}/summary`)
          .then((r) => (r.ok ? r.json() : null))
          .then((s: { releaseDate?: string | null } | null) => [id, s?.releaseDate?.slice(0, 4) ?? null] as const)
          .catch(() => [id, null] as const),
      ),
    ).then((entries) => {
      if (cancelled) return
      setCache((prev) => {
        const next = new Map(prev.epoch === reconnects ? prev.years : NO_YEARS)
        for (const [id, year] of entries) next.set(id, year)
        return { epoch: reconnects, years: next }
      })
    })
    return () => {
      cancelled = true
    }
  }, [wanted, reconnects])
  return years
}

export type SearchRelations = {
  /** A track's record: its first appears_on. */
  releaseOf: Map<number, number>
  /** A record's track count. */
  trackCount: Map<number, number>
  /** An artist's records, by the map's cluster rule. */
  releasesOf: Map<number, number[]>
  /** Each node's artist, by the same rule. */
  clusterOf: Map<number, number>
}

/** What the graph knows that /search doesn't: each record's track count
 * and each track's record, from the edges; each artist's records, from the
 * same cluster logic the map uses. */
export function useSearchRelations(): SearchRelations {
  const graph = useGraph()
  return useMemo(() => {
    const releaseOf = new Map<number, number>()
    const trackCount = new Map<number, number>()
    for (const edge of graph.edges) {
      if (edge.type !== 'appears_on') continue
      if (!releaseOf.has(edge.from_node)) releaseOf.set(edge.from_node, edge.to_node)
      trackCount.set(edge.to_node, (trackCount.get(edge.to_node) ?? 0) + 1)
    }
    const { releasesOf, clusterOf } = computeClusters(graph.nodes, graph.edges)
    return { releaseOf, trackCount, releasesOf, clusterOf }
  }, [graph.nodes, graph.edges])
}

/** What a search row says about a person (#641), from the lines the graph
 * holds: what they did, in the Words table's nouns and the people tab's
 * order ("producer · mixer"), the artist they worked with on the most
 * tracks, and how many tracks they're credited on. */
export type PersonFacts = { roles: string; mostlyWith: string | null; tracks: number }

/** An artist's tracks (those the map files under them), each person's
 * facts and each label's, for the rows that say them. */
export type SearchPeople = {
  artistTracks: (artistId: number) => number
  person: (creditId: number) => PersonFacts
  /** What a record label put out (#679, labelTotals.ts). */
  label: (labelId: number) => LabelTotals
}

export function useSearchPeople(relations: SearchRelations): SearchPeople {
  const { nodes, edges, byId } = useGraph()
  const { clusterOf } = relations
  return useMemo(() => {
    const artistTracks = new Map<number, number>()
    for (const node of nodes) {
      if (node.type !== 'recording') continue
      const artist = clusterOf.get(node.id)
      if (artist != null) artistTracks.set(artist, (artistTracks.get(artist) ?? 0) + 1)
    }
    const credits = new Map<number, { types: Set<string>; tracks: Set<number>; artists: Map<number, Set<number>> }>()
    for (const edge of edges) {
      if (!Object.hasOwn(CREDIT_ROLE_NOUNS, edge.type)) continue
      let entry = credits.get(edge.to_node)
      if (!entry) credits.set(edge.to_node, (entry = { types: new Set(), tracks: new Set(), artists: new Map() }))
      entry.types.add(edge.type)
      if (byId.get(edge.from_node)?.type !== 'recording') continue
      entry.tracks.add(edge.from_node)
      const artist = clusterOf.get(edge.from_node)
      if (artist == null) continue
      let tracks = entry.artists.get(artist)
      if (!tracks) entry.artists.set(artist, (tracks = new Set()))
      tracks.add(edge.from_node)
    }
    const order = Object.keys(CREDIT_ROLE_NOUNS)
    return {
      artistTracks: (artistId) => artistTracks.get(artistId) ?? 0,
      label: (labelId) => labelTotals(edges, labelId),
      person: (creditId) => {
        const entry = credits.get(creditId)
        if (!entry) return { roles: 'credit', mostlyWith: null, tracks: 0 }
        let best: number | null = null
        for (const [artist, tracks] of entry.artists) if (best == null || tracks.size > entry.artists.get(best)!.size) best = artist
        return {
          roles: order
            .filter((type) => entry.types.has(type))
            .map((type) => CREDIT_ROLE_NOUNS[type])
            .join(' · '),
          mostlyWith: best != null ? (byId.get(best)?.title ?? null) : null,
          tracks: entry.tracks.size,
        }
      },
    }
  }, [nodes, edges, byId, clusterOf])
}

type Playback = ReturnType<typeof usePlayback>

/** Plays a result: a track, a record, a playlist, or an artist's tracks
 * (those the map files under them), as a queue named for the artist (#357).
 * A producer or a record label has no one thing to play. */
export function playItem(item: Item, playback: Playback, graph: GraphData, relations: SearchRelations) {
  if (item.kind === 'recording') void playback.playNode(item.id, item.title)
  else if (item.kind === 'release') void playback.playAlbum(item.id)
  else if (item.kind === 'playlist') void playback.playPlaylist(item.id)
  else if (item.kind === 'artist') {
    const tracks = graph.nodes.filter((n) => n.type === 'recording' && relations.clusterOf.get(n.id) === item.id)
    if (tracks.length) void playback.playTracks(tracks, 0, { kind: 'artist', nodeId: item.id, name: item.title })
  }
}

/** What a result queues, and what its row menu is for (#588): a track, or
 * a record's tracks in order (panels/musicActions.tsx). Anything else has no
 * single thing to queue. */
export function musicTarget(item: Pick<Item, 'kind' | 'id' | 'title'>): MusicTarget | null {
  if (item.kind === 'recording') return { kind: 'track', id: item.id, title: item.title }
  if (item.kind === 'release') return { kind: 'album', id: item.id, title: item.title }
  return null
}
