// @vitest-environment jsdom
//
// Play outward (#640): the walk's steps from each kind of start, reach,
// recent plays at the back of their step, a step through a person, and the
// station keeping 20 ahead as tracks play.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matchCommands, type CommandContext } from '../search/commands'
import { GraphDataContext, type GraphData } from './graphContext'
import type { GraphEdge, GraphNode } from './useGraphData'
import {
  QUEUE_AHEAD,
  REFILL_BELOW,
  getOutwardStation,
  indexGraph,
  linkRoute,
  outwardMarks,
  outwardWalk,
  resetOutwardForTest,
  setOutwardReach,
  shuffleStep,
  startOutward,
  stopOutward,
  useOutwardStation,
  walkPlan,
  type OutwardWalk,
} from './outward'

/* A small library. Bob Dylan (1) has Highway 61 Revisited (10: tracks
 * 101 to 105, two produced by Tom Wilson, 50) and Blonde on Blonde (11:
 * 111 to 113, one produced by Bob Johnston, 51, and one featuring Johnny
 * Cash, 4). He's in the Traveling Wilburys (2: Vol. 1, 12, tracks 121 and
 * 122, produced by Jeff Lynne, 52) with Tom Petty (3: Full Moon Fever, 13,
 * tracks 131 and 132, one produced by Jeff Lynne). Johnny Cash has At
 * Folsom Prison (14: 141, 142). Tom Wilson also produced Nico (5)'s 151 on
 * Chelsea Girl (15). */
function library(): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const node = (id: number, type: string, title: string, durationMs: number | null = null) =>
    nodes.push({
      id,
      type,
      title,
      mbid: null,
      canonical_duration_ms: durationMs,
      seed_x: null,
      seed_y: null,
      user_x: null,
      user_y: null,
      settled_x: null,
      settled_y: null,
      cover_hash: null,
      subtitle: null,
    })
  const edge = (from: number, to: number, type: string) =>
    edges.push({ id: edges.length + 1, from_node: from, to_node: to, type, source: 'local', label: null, note: null })
  node(1, 'artist', 'Bob Dylan')
  node(2, 'artist', 'Traveling Wilburys')
  node(3, 'artist', 'Tom Petty')
  node(4, 'artist', 'Johnny Cash')
  node(5, 'artist', 'Nico')
  node(50, 'credit', 'Tom Wilson')
  node(51, 'credit', 'Bob Johnston')
  node(52, 'credit', 'Jeff Lynne')
  const album = (id: number, title: string, artist: number, tracks: number[]) => {
    node(id, 'release', title)
    for (const t of tracks) {
      node(t, 'recording', `${title} ${t}`, 200_000)
      edge(t, id, 'appears_on')
      edge(t, artist, 'performed_by')
    }
  }
  album(10, 'Highway 61 Revisited', 1, [101, 102, 103, 104, 105])
  album(11, 'Blonde on Blonde', 1, [111, 112, 113])
  album(12, 'Vol. 1', 2, [121, 122])
  album(13, 'Full Moon Fever', 3, [131, 132])
  album(14, 'At Folsom Prison', 4, [141, 142])
  album(15, 'Chelsea Girl', 5, [151])
  edge(101, 50, 'produced_by')
  edge(102, 50, 'produced_by')
  edge(151, 50, 'produced_by')
  edge(111, 51, 'produced_by')
  edge(112, 4, 'featured_artist')
  edge(121, 52, 'produced_by')
  edge(131, 52, 'produced_by')
  edge(1, 2, 'member_of')
  edge(3, 2, 'member_of')
  return { nodes, edges }
}

const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b)
const steps = (walk: OutwardWalk | null) =>
  walk!.steps.map((s) => ({ step: s.step, words: s.words, anchor: s.anchor, tracks: sorted(s.tracks) }))

describe('the walk outward', () => {
  const { nodes, edges } = library()
  const index = indexGraph(nodes, edges)

  it('from a track: the track, the rest of its album, the artist, then bands, guests and the people on its album', () => {
    const walk = outwardWalk(index, 102)
    expect(walk!.lead).toBe(102)
    expect(steps(walk).slice(0, 3)).toEqual([
      { step: 1, words: 'this album', anchor: 102, tracks: [101, 103, 104, 105] },
      { step: 2, words: 'more from Bob Dylan', anchor: 1, tracks: [111, 112, 113] },
      // The Wilburys, Johnny Cash (a guest on Blonde on Blonde) and Tom
      // Wilson (credited on step 1), whose Nico track comes with him.
      { step: 3, words: 'the bands and people they link to', anchor: 2, tracks: [121, 122, 141, 142, 151] },
    ])
    // Then a link further: Tom Petty and Jeff Lynne through the Wilburys,
    // and Bob Johnston, who produced Bob Dylan's other record.
    expect(steps(walk).slice(3)).toEqual([{ step: 4, words: 'further out', anchor: null, tracks: [131, 132] }])
    // Rings: the album's tracks, the artist's other records, step 3's anchors.
    expect(walk!.steps.map((s) => sorted(s.ringed))).toEqual([[101, 102, 103, 104, 105], [11], [2, 4, 50], []])
  })

  it('from an album: its tracks, then the same', () => {
    const walk = outwardWalk(index, 10)
    expect(walk!.lead).toBeNull()
    expect(steps(walk).map((s) => s.tracks)).toEqual([
      [101, 102, 103, 104, 105],
      [111, 112, 113],
      [121, 122, 141, 142, 151],
      [131, 132],
    ])
    // The links taken: the album to its artist through one of its tracks,
    // the artist to his band directly. Every one is a line on the map.
    expect(walk!.links).toEqual([
      { from: 1, nodes: [10, 101, 1] },
      { from: 2, nodes: [1, 2] },
    ])
  })

  it('from an artist: their tracks, their bands and guests, then the people they worked with', () => {
    expect(steps(outwardWalk(index, 1))).toEqual([
      { step: 1, words: 'their own tracks', anchor: 1, tracks: [101, 102, 103, 104, 105, 111, 112, 113] },
      { step: 2, words: 'their bands and guests', anchor: 2, tracks: [121, 122, 141, 142] },
      { step: 3, words: 'the people they worked with', anchor: 50, tracks: [131, 132, 151] },
    ])
  })

  it("from a person: what they're credited on, those records' artists, then those artists' other records", () => {
    const walk = outwardWalk(index, 52)
    expect(steps(walk).slice(0, 3)).toEqual([
      { step: 1, words: "tracks they're credited on", anchor: 52, tracks: [121, 131] },
      { step: 2, words: 'the artists they worked with', anchor: 2, tracks: [122, 132] },
      { step: 3, words: "those artists' other records", anchor: null, tracks: [] },
    ])
    // Then Bob Dylan, a Wilbury.
    expect(steps(walk)[3]!.tracks).toEqual([101, 102, 103, 104, 105, 111, 112, 113])
  })

  it('stops where its reach says: the album, the artist, their links, or everything', () => {
    const walk = outwardWalk(index, 102)!
    expect(sorted(walkPlan(walk, 'album'))).toEqual([101, 102, 103, 104, 105])
    expect(walkPlan(walk, 'album')[0]).toBe(102)
    expect(walkPlan(walk, 'artist')).toHaveLength(8)
    expect(walkPlan(walk, 'links')).toHaveLength(13)
    expect(walkPlan(walk, 'everything')).toHaveLength(15)
  })

  it('shuffles each step, with anything played in the last hour at the back', () => {
    const walk = outwardWalk(index, 10, { recent: new Set([101, 103]) })!
    expect(sorted(walk.steps[0]!.tracks.slice(3))).toEqual([101, 103])
    expect(shuffleStep([1, 2, 3, 4], new Set([2]), () => 0)).toEqual([3, 4, 1, 2])
  })

  it("plays a step through a person whatever the map shows: it reads the library's lines, not the map's", () => {
    // Tom Wilson's Nico track is in step 3 from Highway 61 Revisited,
    // whether or not the map draws producers; the walk never asks.
    expect(outwardWalk(index, 10)!.steps[2]!.tracks).toContain(151)
  })

  it("can't start from something with nothing to walk", () => {
    expect(outwardWalk(index, 999)).toBeNull()
  })

  it('marks the first three steps on the map: rings at 90, 55 and 35%, a badge on each anchor, and the links taken', () => {
    const marks = outwardMarks(outwardWalk(index, 10)!, String)
    expect(marks.badges).toEqual([
      { key: '10', step: 1 },
      { key: '1', step: 2 },
      { key: '2', step: 3 },
    ])
    expect(marks.rings.filter((r) => r.alpha === 0.9).map((r) => r.key)).toEqual(['101', '102', '103', '104', '105'])
    expect(marks.rings.filter((r) => r.alpha === 0.55)).toEqual([{ key: '11', alpha: 0.55, out: 4 }])
    expect(marks.links).toEqual([
      { keys: ['10', '101', '1'], alpha: 0.9 },
      { keys: ['1', '2'], alpha: 0.5 },
    ])
  })

  it('draws a link only along lines the map has', () => {
    expect(linkRoute(index, 10, 1)).toEqual([10, 101, 1])
    expect(linkRoute(index, 1, 2)).toEqual([1, 2])
    expect(linkRoute(index, 4, 52)).toBeNull()
  })
})

/* ---- The station ----------------------------------------------------------------- */

function bigLibrary(): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const { nodes, edges } = library()
  // Thirty more Bob Dylan tracks on one more record, so there's more to
  // queue than 20 ahead.
  nodes.push({ ...nodes.find((n) => n.id === 11)!, id: 16, title: 'Desire' })
  for (let t = 160; t < 190; t++) {
    nodes.push({ ...nodes.find((n) => n.id === 101)!, id: t, title: `Desire ${t}` })
    edges.push({ id: edges.length + 1, from_node: t, to_node: 16, type: 'appears_on', source: 'local', label: null, note: null })
    edges.push({ id: edges.length + 1, from_node: t, to_node: 1, type: 'performed_by', source: 'local', label: null, note: null })
  }
  return { nodes, edges }
}

type Entry = { recordingNodeId: number; title: string; durationMs: number | null }

function fakePlayback() {
  const calls: { kind: string; ids: number[]; source?: unknown }[] = []
  const playback = {
    upNext: [] as Entry[],
    queueSource: null as unknown,
    status: { currentRecordingNodeId: null as number | null },
    playTracks: vi.fn(async (tracks: { id: number }[], _start: number, source: unknown) => {
      calls.push({ kind: 'play', ids: tracks.map((t) => t.id), source })
      playback.queueSource = source
      playback.status.currentRecordingNodeId = tracks[0]!.id
      playback.upNext = tracks.slice(1).map((t) => ({ recordingNodeId: t.id, title: '', durationMs: null }))
    }),
    queueTracks: vi.fn(async (tracks: { id: number }[]) => {
      calls.push({ kind: 'queue', ids: tracks.map((t) => t.id) })
      playback.upNext = [...playback.upNext, ...tracks.map((t) => ({ recordingNodeId: t.id, title: '', durationMs: null }))]
      return { placed: 'end' as const, count: tracks.length }
    }),
    clearUpNext: vi.fn(async () => {
      calls.push({ kind: 'clear', ids: [] })
      playback.upNext = []
    }),
  }
  return { playback, calls }
}

describe('the station', () => {
  let container: HTMLDivElement
  let root: Root
  const graph = bigLibrary()
  const data: GraphData = { ...graph, loading: false, refetch: async () => {}, byId: new Map(graph.nodes.map((n) => [n.id, n])) }

  function Station({ playback }: { playback: unknown }) {
    useOutwardStation({ ...(playback as object) } as Parameters<typeof useOutwardStation>[0])
    return null
  }
  const render = (playback: unknown) =>
    act(() => root.render(createElement(GraphDataContext.Provider, { value: data }, createElement(Station, { playback }))))

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ json: async () => ({ sessions: [] }) })),
    )
    container = document.createElement('div')
    root = createRoot(container)
    resetOutwardForTest()
  })
  afterEach(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })

  it('replaces the queue with the walk, 20 ahead, and tops back up to 20 once fewer than 10 are left', async () => {
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      expect(await startOutward(10)).toBe(true)
    })
    expect(calls[0]!.kind).toBe('play')
    expect(calls[0]!.ids).toHaveLength(QUEUE_AHEAD + 1)
    expect(calls[0]!.source).toEqual({ kind: 'outward', nodeId: 10, name: 'Highway 61 Revisited', reach: 'links' })
    await render(playback)
    // Ten tracks play: ten left, and nothing's queued, since each top-up
    // rebuilds the desktop app's native queue.
    playback.upNext = playback.upNext.slice(QUEUE_AHEAD - REFILL_BELOW)
    await render(playback)
    await act(async () => {})
    expect(calls).toHaveLength(1)
    // One more: nine left, and it's back to 20.
    playback.upNext = playback.upNext.slice(1)
    await render(playback)
    await act(async () => {})
    expect(calls[1]).toMatchObject({ kind: 'queue' })
    expect(calls[1]!.ids).toHaveLength(QUEUE_AHEAD - REFILL_BELOW + 1)
    expect(playback.upNext).toHaveLength(QUEUE_AHEAD)
    // Nothing is queued twice.
    const all = [...calls[0]!.ids, ...calls[1]!.ids]
    expect(new Set(all).size).toBe(all.length)
  })

  it('stops topping up once closed, and ends when something else takes the queue', async () => {
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      await startOutward(10)
    })
    await render(playback)
    act(() => stopOutward())
    playback.upNext = playback.upNext.slice(15)
    await render(playback)
    expect(calls.filter((c) => c.kind === 'queue')).toHaveLength(0)
    expect(getOutwardStation()?.stopped).toBe(true)
    playback.queueSource = { kind: 'release', nodeId: 11 }
    await render(playback)
    expect(getOutwardStation()).toBeNull()
  })

  it('queues again from the same walk when its reach changes', async () => {
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      await startOutward(10)
    })
    await render(playback)
    await act(async () => {
      await setOutwardReach('album')
    })
    expect(calls.map((c) => c.kind)).toEqual(['play', 'clear', 'queue'])
    // The album's other four tracks are all an album's reach has left.
    expect(calls[2]!.ids).toHaveLength(4)
    expect(getOutwardStation()?.reach).toBe('album')
  })
})

describe("search's command", () => {
  const context = (over: Partial<CommandContext>): CommandContext => ({
    viewMode: 'map',
    playingNode: null,
    selectedNode: null,
    topResult: null,
    theme: 'dark',
    layoutLocked: false,
    actions: {
      setViewMode: () => {},
      openLeft: () => {},
      shuffleLibrary: () => {},
      fitMap: () => {},
      openMapOptions: () => {},
      setTheme: () => {},
      setLayoutLocked: () => {},
    },
    ...over,
  })
  const node = (id: number, type: string, title: string) => ({ ...library().nodes[0]!, id, type, title })

  it('plays outward from the top result, else the selection, else the playing track', () => {
    const find = (ctx: CommandContext) => matchCommands('play outward', ctx).find((r) => r.command.id === 'map.outward')?.title
    expect(find(context({ topResult: node(3, 'artist', 'Tom Petty'), playingNode: node(102, 'recording', 'x') }))).toBe(
      'Play outward from Tom Petty',
    )
    expect(find(context({ selectedNode: node(10, 'release', 'Highway 61 Revisited') }))).toBe('Play outward from Highway 61 Revisited')
    expect(find(context({ playingNode: node(102, 'recording', 'Tombstone Blues') }))).toBe('Play outward from the playing track')
    expect(find(context({}))).toBeUndefined()
  })
})
