// @vitest-environment jsdom
//
// Selecting several (#640): the lasso's point-in-polygon, shift-click
// toggling, the path-versus-toggle rule, and the bar's count.
import { describe, expect, it, vi } from 'vitest'
import { matchCommands, type CommandContext } from '../search/commands'
import type { MapMode } from '../shell/panels'
import type { GraphEdge, GraphNode } from './useGraphData'
import {
  added,
  extendLasso,
  insideLasso,
  lassoPath,
  nodeClick,
  nodesInLasso,
  selectionTracks,
  summarise,
  summaryLine,
  toggled,
} from './lasso'
import { indexGraph } from './outward'

const square = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
]

describe('the lasso', () => {
  it('holds a point inside its outline and not one outside it', () => {
    expect(insideLasso({ x: 5, y: 5 }, square)).toBe(true)
    expect(insideLasso({ x: 15, y: 5 }, square)).toBe(false)
    expect(insideLasso({ x: 5, y: -1 }, square)).toBe(false)
  })

  it('follows a hand-drawn shape, not its box: a C leaves its mouth out', () => {
    const c = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 3 },
      { x: 3, y: 3 },
      { x: 3, y: 7 },
      { x: 10, y: 7 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]
    expect(insideLasso({ x: 1, y: 5 }, c)).toBe(true)
    expect(insideLasso({ x: 7, y: 5 }, c)).toBe(false)
  })

  it('encloses nothing with fewer than three points', () => {
    expect(insideLasso({ x: 0, y: 0 }, square.slice(0, 2))).toBe(false)
    expect(nodesInLasso(square.slice(0, 2), [{ x: 1, y: 1 }])).toEqual([])
  })

  it('picks the dots inside, of those drawn', () => {
    const dots = [
      { key: 'a', x: 2, y: 2 },
      { key: 'b', x: 20, y: 2 },
      { key: 'c', x: 8, y: 8, hidden: true },
    ]
    expect(nodesInLasso(square, dots).map((d) => d.key)).toEqual(['a'])
  })

  it('adds a point only once the pointer has moved 3px, and closes as an SVG path', () => {
    const one = extendLasso([], { x: 0, y: 0 })
    expect(extendLasso(one, { x: 1, y: 1 })).toBe(one)
    expect(extendLasso(one, { x: 3, y: 0 })).toEqual([
      { x: 0, y: 0 },
      { x: 3, y: 0 },
    ])
    expect(
      lassoPath([
        { x: 0, y: 0 },
        { x: 3, y: 0 },
        { x: 3, y: 4.25 },
      ]),
    ).toBe('M0.0,0.0L3.0,0.0L3.0,4.3Z')
  })
})

describe('a click on a node', () => {
  const none = { selected: null, several: 0 }

  it('selects it, as it always has, without shift', () => {
    expect(nodeClick(5, { shift: false, selecting: false, ...none })).toEqual({ kind: 'select' })
  })

  it('asks for the path with shift, one node selected and none by lasso', () => {
    expect(nodeClick(5, { shift: true, selecting: false, selected: 3, several: 0 })).toEqual({ kind: 'path', from: 3, to: 5 })
  })

  it('toggles with shift once several are selected, or nothing is, or it is the selected one', () => {
    expect(nodeClick(5, { shift: true, selecting: false, selected: null, several: 2 })).toEqual({ kind: 'toggle' })
    expect(nodeClick(5, { shift: true, selecting: false, selected: 3, several: 2 })).toEqual({ kind: 'toggle' })
    expect(nodeClick(5, { shift: true, selecting: false, ...none })).toEqual({ kind: 'toggle' })
    expect(nodeClick(3, { shift: true, selecting: false, selected: 3, several: 0 })).toEqual({ kind: 'toggle' })
  })

  it('toggles without shift while "Select several" is on', () => {
    expect(nodeClick(5, { shift: false, selecting: true, selected: 3, several: 0 })).toEqual({ kind: 'toggle' })
  })

  it('adds or takes out a node, keeping the order they were picked in', () => {
    expect(toggled([1, 2], 3)).toEqual([1, 2, 3])
    expect(toggled([1, 2, 3], 2)).toEqual([1, 3])
    expect(added([1, 2], [2, 4, 4, 5])).toEqual([1, 2, 4, 5])
  })
})

/* An album (10) of three tracks (1 to 3, a minute each), by an artist (20)
 * who also has a fourth track (4) on no album; a person (30) produced
 * track 4. */
function graph(): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const node = (id: number, type: string, ms: number | null = null) =>
    ({ id, type, title: `${type} ${id}`, canonical_duration_ms: ms }) as GraphNode
  const edge = (from: number, to: number, type: string) => ({ id: from * 100 + to, from_node: from, to_node: to, type }) as GraphEdge
  return {
    nodes: [
      node(1, 'recording', 60_000),
      node(2, 'recording', 60_000),
      node(3, 'recording', 60_000),
      node(4, 'recording', 90_000),
      node(10, 'release'),
      node(20, 'artist'),
      node(30, 'credit'),
    ],
    edges: [
      edge(1, 10, 'appears_on'),
      edge(2, 10, 'appears_on'),
      edge(3, 10, 'appears_on'),
      ...[1, 2, 3, 4].map((t) => edge(t, 20, 'performed_by')),
      edge(4, 30, 'produced_by'),
    ],
  }
}

describe("the bar's count", () => {
  const { nodes, edges } = graph()
  const index = indexGraph(nodes, edges)

  it('counts an album and three of its own tracks as its tracks, once', () => {
    const summary = summarise(index, [10, 1, 2, 3])
    expect(summary.count).toBe(4)
    expect(summary.albums).toBe(1)
    expect(summary.tracks).toEqual([1, 2, 3])
    expect(summaryLine(summary)).toBe('1 album · 3 tracks · 3:00')
  })

  it("counts an artist as theirs and a person as what they're credited on", () => {
    expect(summaryLine(summarise(index, [20]))).toBe('1 artist · 4 tracks · 4:30')
    // #668: a credited node counts as a credit, as the library's tab says.
    expect(summaryLine(summarise(index, [30, 10]))).toBe('1 album · 1 credit · 4 tracks · 4:30')
  })

  it('plays an album in its own order, then the rest as they were picked, each track once', async () => {
    const tracks = await selectionTracks(index, [4, 10, 2], async () => [3, 1, 2])
    expect(tracks).toEqual([4, 3, 1, 2])
  })
})

describe("search's command", () => {
  const mode = (selecting: boolean): MapMode => ({ follow: 'off', route: false, trail: null, selecting })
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
      setMapMode: () => {},
    },
    ...over,
  })

  it('turns "Select several" on and off, on the map', () => {
    let set: MapMode | null = null
    const ctx = context({ mapMode: mode(false), actions: { ...context({}).actions, setMapMode: (m) => (set = m) } })
    const row = matchCommands('select several', ctx).find((r) => r.command.id === 'map.select')!
    expect(row.state).toBe('off')
    row.command.run(ctx)
    expect(set).toEqual(mode(true))
    expect(matchCommands('select several', context({ mapMode: mode(true) })).find((r) => r.command.id === 'map.select')!.state).toBe('on')
    expect(
      matchCommands('select several', context({ viewMode: 'library', mapMode: mode(false) })).some((r) => r.command.id === 'map.select'),
    ).toBe(false)
  })

  it('is on the phone too, whose hold menu and bar carry a selection (#644)', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    expect(matchCommands('select several', context({ mapMode: mode(false) })).some((r) => r.command.id === 'map.select')).toBe(true)
    vi.unstubAllGlobals()
  })
})
