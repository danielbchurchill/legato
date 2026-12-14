import { plural } from '../../ui/format'

/* #679: what a record label put out, from the lines the graph already
 * holds: its tracks (the released_on lines into it) and the albums they're
 * on (each track's first appears_on, the album the map files it under). The
 * details panel's and the phone's headers say it under the label's name,
 * and search says it under a label's row. Worked out once per fetch of the
 * graph, as mapShow.ts's personRoles is, so no request asks for it. */

type Line = { from_node: number; to_node: number; type: string }

export type LabelTotals = { albums: number; tracks: number }

const totalsByEdges = new WeakMap<readonly object[], ReadonlyMap<number, LabelTotals>>()

/** How many albums and tracks a label put out. */
export function labelTotals(edges: readonly Line[], labelId: number): LabelTotals {
  let all = totalsByEdges.get(edges)
  if (!all) {
    const albumOf = new Map<number, number>()
    const tracksOf = new Map<number, Set<number>>()
    for (const edge of edges) {
      if (edge.type === 'appears_on') {
        if (!albumOf.has(edge.from_node)) albumOf.set(edge.from_node, edge.to_node)
      } else if (edge.type === 'released_on') {
        let tracks = tracksOf.get(edge.to_node)
        if (!tracks) tracksOf.set(edge.to_node, (tracks = new Set()))
        tracks.add(edge.from_node)
      }
    }
    const totals = new Map<number, LabelTotals>()
    for (const [label, tracks] of tracksOf) {
      const albums = new Set<number>()
      for (const track of tracks) {
        const album = albumOf.get(track)
        if (album != null) albums.add(album)
      }
      totals.set(label, { albums: albums.size, tracks: tracks.size })
    }
    totalsByEdges.set(edges, totals)
    all = totals
  }
  return all.get(labelId) ?? { albums: 0, tracks: 0 }
}

/** "2 albums · 5 tracks", leaving out albums when none are known. */
export function labelTotalsLine({ albums, tracks }: LabelTotals): string {
  return [albums > 0 ? plural(albums, 'album') : null, plural(tracks, 'track')].filter(Boolean).join(' · ')
}
