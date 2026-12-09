// @vitest-environment jsdom
//
// The path between two (#640): asking for it, which of the map's lines
// draw each step, what's hidden, the pill's collapse, playing it, and
// search's command.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Path } from '../panels/insightsData'
import { matchCommands, type CommandContext } from '../search/commands'
import type { GraphEdge, GraphNode } from './useGraphData'
import { indexGraph } from './outward'
import {
  cancelPathPick,
  chainSteps,
  clearPath,
  getPath,
  getPathPick,
  hiddenStops,
  hiddenWords,
  pillStops,
  playPath,
  resetPathForTest,
  showPath,
  startPathPick,
} from './pathBetween'

const ref = (id: number, title: string, type = 'artist') => ({ id, title, type })

/* Highway 61 Revisited (10) has track 101 by Bob Dylan (1); Dylan is in
 * the Wilburys (2), with Tom Petty (3), whose Full Moon Fever (13) has
 * track 131, produced by Jeff Lynne (52). */
function graph() {
  const nodes = [
    { id: 1, type: 'artist' },
    { id: 2, type: 'artist' },
    { id: 3, type: 'artist' },
    { id: 10, type: 'release' },
    { id: 13, type: 'release' },
    { id: 52, type: 'credit' },
    { id: 101, type: 'recording' },
    { id: 131, type: 'recording' },
  ] as GraphNode[]
  const edge = (from: number, to: number, type: string) => ({ id: from * 1000 + to, from_node: from, to_node: to, type }) as GraphEdge
  const edges = [
    edge(101, 10, 'appears_on'),
    edge(101, 1, 'performed_by'),
    edge(1, 2, 'member_of'),
    edge(3, 2, 'member_of'),
    edge(131, 13, 'appears_on'),
    edge(131, 3, 'performed_by'),
    edge(131, 52, 'produced_by'),
  ]
  return indexGraph(nodes, edges)
}

const H61_TO_FMF: Path = {
  nodes: [
    ref(10, 'Highway 61 Revisited', 'release'),
    ref(1, 'Bob Dylan'),
    ref(2, 'Traveling Wilburys'),
    ref(3, 'Tom Petty'),
    ref(13, 'Full Moon Fever', 'release'),
  ],
  links: [],
  focus: [10, 1, 2, 3, 13, 101, 131],
}

const answers = (body: unknown) => vi.fn(async () => ({ ok: true, json: async () => body }) as Response)

beforeEach(() => resetPathForTest())
afterEach(() => vi.unstubAllGlobals())

describe('showing a path', () => {
  it('asks for it, shows it once it comes, and clears', async () => {
    vi.stubGlobal('fetch', answers({ path: H61_TO_FMF }))
    const shown = showPath(10, 13)
    expect(getPath()).toEqual({ status: 'loading', from: 10, to: 13 })
    await shown
    expect(getPath()).toEqual({ status: 'ready', from: 10, to: 13, path: H61_TO_FMF })
    expect(vi.mocked(fetch).mock.calls[0]![0]).toContain('/insights/path?from=10&to=13')
    clearPath()
    expect(getPath()).toBeNull()
  })

  it('says there is none when nothing joins them, and keeps only the newest answer', async () => {
    vi.stubGlobal('fetch', answers({ path: null }))
    const first = showPath(10, 13)
    const second = showPath(1, 3)
    await Promise.all([first, second])
    expect(getPath()).toEqual({ status: 'none', from: 1, to: 3 })
  })

  it("waits for a second node after the card's branch, and a path or Escape ends the wait", async () => {
    vi.stubGlobal('fetch', answers({ path: H61_TO_FMF }))
    startPathPick(10)
    expect(getPathPick()).toBe(10)
    cancelPathPick()
    expect(getPathPick()).toBeNull()
    startPathPick(10)
    await showPath(10, 13)
    expect(getPathPick()).toBeNull()
  })
})

describe('on the map', () => {
  it("draws each step along the map's own lines: an album to its artist through a track", () => {
    expect(chainSteps(H61_TO_FMF, graph())).toEqual([
      [10, 101, 1],
      [1, 2],
      [2, 3],
      [3, 131, 13],
    ])
  })

  it('has no line for a step the map has no line for', () => {
    const throughLabel: Path = {
      nodes: [ref(1, 'Bob Dylan'), ref(99, 'Columbia', 'label'), ref(3, 'Tom Petty')],
      links: [],
      focus: [1, 99, 3],
    }
    expect(chainSteps(throughLabel, graph())).toEqual([null, null])
  })

  it("names what the map leaves out, in Insights' words, a track or an album as what it is", () => {
    const path: Path = {
      nodes: [ref(101, 'Like a Rolling Stone', 'recording'), ref(1, 'Bob Dylan'), ref(52, 'Jeff Lynne', 'credit'), ref(3, 'Tom Petty')],
      links: [
        { kind: 'by' as never, artistFirst: false, weight: 1 },
        { kind: 'producer', artistFirst: true, weight: 1 },
        { kind: 'producer', artistFirst: false, weight: 1 },
      ],
      focus: [],
    }
    const hidden = hiddenStops(path, (id) => id === 1 || id === 3)
    expect(hidden.map((h) => h.role)).toEqual(['track', 'producer'])
    expect(hiddenWords(hidden)).toBe("The map doesn't draw Like a Rolling Stone, track, or Jeff Lynne, producer.")
  })

  it('collapses the stops between the ends to "… N more …" when the pill has no room', () => {
    const stops = ['A', 'B', 'C', 'D', 'E', 'F']
    expect(pillStops(stops, () => true)).toEqual(stops)
    const room = (n: number) => (list: readonly unknown[]) => list.length <= n
    expect(pillStops(stops, room(5))).toEqual(['A', 'B', { more: 2 }, 'E', 'F'])
    expect(pillStops(stops, room(3))).toEqual(['A', { more: 4 }, 'F'])
    expect(pillStops(stops, () => false)).toEqual(['A', { more: 4 }, 'F'])
  })
})

describe('playing it', () => {
  it('queues one track per stop, in order, as the path', async () => {
    vi.stubGlobal('fetch', answers({ tracks: [{ id: 101, title: 'Like a Rolling Stone' }, null, { id: 131, title: 'Free Fallin’' }] }))
    const playTracks = vi.fn(async () => {})
    expect(await playPath(H61_TO_FMF, { playTracks } as never)).toBe(2)
    expect(vi.mocked(fetch).mock.calls[0]![0]).toContain('/insights/path/tracks?stops=10,1,2,3,13')
    expect(playTracks).toHaveBeenCalledWith(
      [
        { id: 101, title: 'Like a Rolling Stone' },
        { id: 131, title: 'Free Fallin’' },
      ],
      0,
      { kind: 'path', from: 10, to: 13, fromName: 'Highway 61 Revisited', toName: 'Full Moon Fever' },
    )
  })
})

describe("search's command", () => {
  const node = (id: number, title: string) => ({ id, title, type: 'artist' }) as GraphNode
  const context = (over: Partial<CommandContext>): CommandContext => ({
    viewMode: 'library',
    playingNode: null,
    selectedNode: null,
    topResult: null,
    theme: 'dark',
    layoutLocked: false,
    actions: {
      setViewMode: vi.fn(),
      openLeft: () => {},
      shuffleLibrary: () => {},
      fitMap: () => {},
      openMapOptions: () => {},
      setTheme: () => {},
      setLayoutLocked: () => {},
    },
    ...over,
  })

  it('runs from the playing track, or the selection, to the top result, and shows the map', () => {
    vi.stubGlobal('fetch', answers({ path: H61_TO_FMF }))
    const ctx = context({ playingNode: node(101, 'Tombstone Blues'), selectedNode: node(1, 'Bob Dylan'), topResult: node(3, 'Tom Petty') })
    const row = matchCommands('path', ctx).find((r) => r.command.id === 'map.path')!
    expect(row.title).toBe('Path from Tombstone Blues to Tom Petty')
    row.command.run(ctx)
    expect(ctx.actions.setViewMode).toHaveBeenCalledWith('map')
    expect(getPath()).toMatchObject({ from: 101, to: 3 })
    expect(matchCommands('path', context({ selectedNode: node(1, 'Bob Dylan'), topResult: node(3, 'Tom Petty') }))[0]!.title).toBe(
      'Path from Bob Dylan to Tom Petty',
    )
    expect(matchCommands('path', context({ topResult: node(3, 'Tom Petty') })).some((r) => r.command.id === 'map.path')).toBe(false)
  })

  it("is on the phone too, whose path bar sits where the map's card does (#644)", () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const ctx = context({ selectedNode: node(1, 'Bob Dylan'), topResult: node(3, 'Tom Petty') })
    expect(matchCommands('path', ctx).some((r) => r.command.id === 'map.path')).toBe(true)
    vi.unstubAllGlobals()
  })
})
