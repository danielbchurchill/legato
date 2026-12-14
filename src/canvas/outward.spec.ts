// @vitest-environment jsdom
//
// Play outward (#640, scored since #677): what the map draws of the circles
// inside the reach, and the station asking the server for its tracks and
// keeping 20 ahead as they play. The server's scoring has its own specs
// (server/src/outward/).
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matchCommands, type CommandContext } from '../search/commands'
import { GraphDataContext, type GraphData } from './graphContext'
import type { GraphEdge, GraphNode } from './useGraphData'
import {
  DEFAULT_REACH,
  OUTWARD_SINCE,
  PAGE,
  QUEUE_AHEAD,
  REFILL_BELOW,
  getOutwardStation,
  indexGraph,
  linkRoute,
  outwardFailure,
  outwardMarks,
  resetOutwardForTest,
  setOutwardReach,
  startOutward,
  stopOutward,
  useOutwardStation,
  walkOf,
  type OutwardAnswer,
  type OutwardReach,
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

/* What the server answers from Highway 61 Revisited (POST /outward): the
 * three circles the station draws, and a page of tracks. */
const CIRCLES = [
  { step: 1, words: 'this album', anchor: 10, ringed: [101, 102, 103, 104, 105] },
  { step: 2, words: 'more from Bob Dylan', anchor: 1, ringed: [11] },
  { step: 3, words: 'the bands and people they link to', anchor: 2, ringed: [2, 4, 50] },
]
const answer = (over: Partial<OutwardAnswer> = {}): OutwardAnswer => ({
  origin: 10,
  name: 'Highway 61 Revisited',
  reach: 'links',
  lead: null,
  circles: CIRCLES,
  tracks: [],
  more: false,
  ...over,
})

describe('what the map draws of a station', () => {
  const { nodes, edges } = library()
  const index = indexGraph(nodes, edges)

  it('the circles inside its reach: one for an album, two for an artist, all three for their links and everything', () => {
    const steps = (reach: OutwardReach) => walkOf(answer(), reach, index).steps.map((s) => s.step)
    expect(steps('album')).toEqual([1])
    expect(steps('artist')).toEqual([1, 2])
    expect(steps('links')).toEqual([1, 2, 3])
    expect(steps('everything')).toEqual([1, 2, 3])
  })

  it('marks them: rings at 90, 55 and 35%, a badge on each anchor, and the links taken between them', () => {
    const marks = outwardMarks(walkOf(answer(), 'everything', index), String)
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

  it('draws nothing past its reach: no badge, ring or link for a circle it leaves out', () => {
    const marks = outwardMarks(walkOf(answer(), 'artist', index), String)
    expect(marks.badges.map((b) => b.step)).toEqual([1, 2])
    expect(marks.rings.some((r) => r.alpha === 0.35)).toBe(false)
    expect(marks.links).toEqual([{ keys: ['10', '101', '1'], alpha: 0.9 }])
    const album = outwardMarks(walkOf(answer(), 'album', index), String)
    expect(album.badges).toEqual([{ key: '10', step: 1 }])
    expect(album.links).toEqual([])
  })

  it('draws a link only along lines the map has', () => {
    expect(linkRoute(index, 10, 1)).toEqual([10, 101, 1])
    expect(linkRoute(index, 1, 2)).toEqual([1, 2])
    expect(linkRoute(index, 4, 52)).toBeNull()
  })
})

/* ---- The station ----------------------------------------------------------------- */

type Entry = { recordingNodeId: number; title: string; durationMs: number | null }

function fakePlayback() {
  const calls: { kind: string; ids: number[]; titles?: string[]; source?: unknown }[] = []
  const playback = {
    upNext: [] as Entry[],
    queueSource: null as unknown,
    status: { currentRecordingNodeId: null as number | null },
    playTracks: vi.fn(async (tracks: { id: number; title: string }[], _start: number, source: unknown) => {
      calls.push({ kind: 'play', ids: tracks.map((t) => t.id), titles: tracks.map((t) => t.title), source })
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

/* The server, as far as the station sees it: 60 tracks (1001 to 1060) in
 * the order they play, answered 25 at a time whatever's asked, leaving out
 * what the station names. "album" has only the first 8. */
function fakeServer() {
  const requests: { nodeId: number; reach: OutwardReach; seed: number; limit: number; exclude?: number[] }[] = []
  const all = Array.from({ length: 60 }, (_, i) => 1001 + i)
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.endsWith('/outward')) throw new Error(`outward.spec: unexpected fetch ${url}`)
    const body = JSON.parse(init!.body as string) as (typeof requests)[number]
    requests.push(body)
    const exclude = new Set(body.exclude ?? [])
    const left = (body.reach === 'album' ? all.slice(0, 8) : all).filter((id) => !exclude.has(id))
    const page = left.slice(0, Math.min(25, body.limit))
    return {
      ok: true,
      json: async () =>
        answer({
          reach: body.reach,
          tracks: page.map((id) => ({ id, title: `Track ${id}`, circle: 1, score: 0.5 })),
          more: left.length > page.length,
        }),
    } as unknown as Response
  })
  return { requests, fetchMock }
}

describe('the station', () => {
  let container: HTMLDivElement
  let root: Root
  let server: ReturnType<typeof fakeServer>
  const graph = library()
  const data: GraphData = { ...graph, loading: false, refetch: async () => {}, byId: new Map(graph.nodes.map((n) => [n.id, n])) }

  function Station({ playback }: { playback: unknown }) {
    useOutwardStation({ ...(playback as object) } as Parameters<typeof useOutwardStation>[0])
    return null
  }
  const render = (playback: unknown) =>
    act(() => root.render(createElement(GraphDataContext.Provider, { value: data }, createElement(Station, { playback }))))
  // Long enough for a page the station asked for to land and be queued.
  const settle = (playback: unknown) =>
    act(async () => {
      for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        await render(playback)
      }
    })

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    server = fakeServer()
    vi.stubGlobal('fetch', server.fetchMock)
    container = document.createElement('div')
    root = createRoot(container)
    resetOutwardForTest()
  })
  afterEach(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })

  it('asks the server, replaces the queue with its best 20 ahead, and starts at everything', async () => {
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      expect(await startOutward(10)).toBe(true)
    })
    expect(DEFAULT_REACH).toBe('everything')
    expect(server.requests[0]).toMatchObject({ nodeId: 10, reach: 'everything', limit: PAGE })
    expect(calls[0]!.kind).toBe('play')
    expect(calls[0]!.ids).toEqual(Array.from({ length: QUEUE_AHEAD + 1 }, (_, i) => 1001 + i))
    // Titles as the server named them, so a track the map isn't holding
    // still has one.
    expect(calls[0]!.titles![0]).toBe('Track 1001')
    expect(calls[0]!.source).toEqual({ kind: 'outward', nodeId: 10, name: 'Highway 61 Revisited', reach: 'everything' })
    expect(getOutwardStation()?.walk.steps.map((s) => s.step)).toEqual([1, 2, 3])
  })

  it('tops back up to 20 once fewer than 10 are left, and asks for the next page once it has queued the last', async () => {
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      await startOutward(10)
    })
    await render(playback)
    // Ten tracks play: ten left, and nothing's queued, since each top-up
    // rebuilds the desktop app's native queue.
    playback.upNext = playback.upNext.slice(QUEUE_AHEAD - REFILL_BELOW)
    await settle(playback)
    expect(calls).toHaveLength(1)
    // One more: nine left, and it's back to 20, the page's last four.
    playback.upNext = playback.upNext.slice(1)
    await settle(playback)
    expect(calls[1]).toMatchObject({ kind: 'queue', ids: [1022, 1023, 1024, 1025] })
    expect(server.requests).toHaveLength(1)
    // The page ran out with 13 ahead. Eleven more play, two left: it asks
    // for the next page, naming everything it has, and fills back to 20
    // from it.
    expect(playback.upNext).toHaveLength(13)
    playback.upNext = playback.upNext.slice(11)
    await settle(playback)
    expect(server.requests[1]).toMatchObject({ nodeId: 10, reach: 'everything', seed: server.requests[0]!.seed })
    expect(server.requests[1]!.exclude).toEqual(Array.from({ length: 25 }, (_, i) => 1001 + i))
    expect(calls[2]).toMatchObject({ kind: 'queue', ids: Array.from({ length: 18 }, (_, i) => 1026 + i) })
    expect(playback.upNext).toHaveLength(QUEUE_AHEAD)
    const queued = calls.filter((c) => c.kind === 'queue').flatMap((c) => c.ids)
    // Nothing is queued twice.
    const all = [...calls[0]!.ids, ...queued]
    expect(new Set(all).size).toBe(all.length)
  })

  it('plays out what it has once the server has nothing more', async () => {
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      await startOutward(10, 'album')
    })
    expect(calls[0]!.ids).toHaveLength(8)
    playback.upNext = []
    await settle(playback)
    expect(server.requests).toHaveLength(1)
    expect(calls).toHaveLength(1)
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
    await settle(playback)
    expect(calls.filter((c) => c.kind === 'queue')).toHaveLength(0)
    expect(getOutwardStation()?.stopped).toBe(true)
    playback.queueSource = { kind: 'release', nodeId: 11 }
    await render(playback)
    expect(getOutwardStation()).toBeNull()
  })

  it('asks again when its reach changes, leaving out what has been heard, and draws the new reach', async () => {
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      await startOutward(10)
    })
    await render(playback)
    // Three have played: 1004 is playing, with 17 ahead.
    playback.status.currentRecordingNodeId = 1004
    playback.upNext = playback.upNext.slice(3)
    await render(playback)
    await act(async () => {
      await setOutwardReach('album')
    })
    expect(server.requests[1]).toMatchObject({ reach: 'album', seed: server.requests[0]!.seed })
    expect(server.requests[1]!.exclude).toEqual([1001, 1002, 1003, 1004])
    expect(calls.map((c) => c.kind)).toEqual(['play', 'clear', 'queue'])
    // The album's other four tracks are all an album's reach has left.
    expect(calls[2]!.ids).toEqual([1005, 1006, 1007, 1008])
    expect(getOutwardStation()?.reach).toBe('album')
    expect(getOutwardStation()?.walk.steps.map((s) => s.step)).toEqual([1])
  })

  it("doesn't start from a node the server can't start from, and says there's nothing to play", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 422,
        json: async () => ({ error: "play outward can't start there", reason: 'cannot_start' }),
      })),
    )
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      expect(await startOutward(999)).toBe(false)
    })
    expect(calls).toHaveLength(0)
    expect(getOutwardStation()).toBeNull()
    expect(outwardFailure('Highway 61 Revisited')).toEqual({
      title: "couldn't play outward",
      description: 'Nothing links out from Highway 61 Revisited to play.',
    })
  })

  it('says a server from before POST /outward needs updating, in the out-of-date notice’s words (#193)', async () => {
    // A server without the route answers Fastify's own 404.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 404,
        json: async () => ({ message: 'Route POST:/api/v1/outward not found', error: 'Not Found', statusCode: 404 }),
      })),
    )
    const { playback, calls } = fakePlayback()
    await render(playback)
    await act(async () => {
      expect(await startOutward(10)).toBe(false)
    })
    expect(calls).toHaveLength(0)
    expect(OUTWARD_SINCE).toBe('0.7.0')
    expect(outwardFailure('Highway 61 Revisited')).toEqual({
      title: "couldn't play outward",
      description: 'Play outward needs this server updated to 0.7.0.',
    })
    // The next start that fails for another reason says that instead.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    await act(async () => {
      expect(await startOutward(10)).toBe(false)
    })
    expect(outwardFailure('Highway 61 Revisited').description).toBe('Nothing links out from Highway 61 Revisited to play.')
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
