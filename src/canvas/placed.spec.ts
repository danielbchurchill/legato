// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyReleased,
  forgetPlacements,
  isPlacedNode,
  placeNodes,
  placedIds,
  releasePlacement,
  resetPlacementsForTest,
  tidyMap,
  usePlacements,
  type Placements,
} from './placed'
import type { GraphNode } from './useGraphData'
import { GraphDataContext, type GraphData } from './graphContext'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Legato v4 (#638): which nodes are placed, from the graph's flags and
// what this session has done since.

const node = (id: number, placed?: number | boolean): Pick<GraphNode, 'id' | 'placed'> => (placed === undefined ? { id } : { id, placed })

let requests: { url: string; method: string; body: unknown }[] = []

beforeEach(() => {
  resetPlacementsForTest()
  requests = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return new Response('{}', { status: 200 })
    }),
  )
})

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
})

describe('isPlacedNode', () => {
  it('reads a node from a server without the flag, or with a 0, as not placed', () => {
    expect(isPlacedNode(node(1))).toBe(false)
    expect(isPlacedNode(node(1, 0))).toBe(false)
    expect(isPlacedNode({ id: 1, placed: null })).toBe(false)
    expect(isPlacedNode(node(1, 1))).toBe(true)
    expect(isPlacedNode(node(1, true))).toBe(true)
  })
})

describe('placedIds', () => {
  it("lays this session's drops and releases over the graph's flags", async () => {
    const nodes = [node(1, 1), node(2, 0), node(3)]
    expect([...placedIds(nodes)]).toEqual([1])

    await placeNodes([{ id: 2, x: 4, y: 5 }])
    expect([...placedIds(nodes)].sort()).toEqual([1, 2])
    expect(requests).toEqual([
      { url: expect.stringMatching(/\/layout\/settled$/), method: 'PUT', body: { positions: [{ id: 2, x: 4, y: 5, placed: true }] } },
    ])

    await releasePlacement(1)
    expect([...placedIds(nodes)]).toEqual([2])
    expect(requests[1]).toEqual({ url: expect.stringMatching(/\/layout\/release$/), method: 'POST', body: { ids: [1] } })
  })

  it('a tidy lets go of every node placed, before the graph is fetched again', async () => {
    const nodes = [node(1, 1), node(2, 1)]
    await tidyMap(placedIds(nodes))
    expect(placedIds(nodes).size).toBe(0)
    expect(requests[0]).toMatchObject({ url: expect.stringMatching(/\/layout\/tidy$/), method: 'POST' })
  })

  it('rebuild forgets everything this session did, back to the graph', async () => {
    await placeNodes([{ id: 2, x: 0, y: 0 }])
    forgetPlacements()
    expect(placedIds([node(2, 0)]).size).toBe(0)
  })
})

describe('usePlacements', () => {
  function mount(nodes: Pick<GraphNode, 'id' | 'placed'>[]): { current: Placements } {
    const seen = { current: null as unknown as Placements }
    const graph = { nodes, edges: [], loading: false, refetch: async () => {}, byId: new Map() } as unknown as GraphData
    function Probe() {
      seen.current = usePlacements()
      return null
    }
    root = createRoot(document.createElement('div'))
    act(() => root!.render(createElement(GraphDataContext.Provider, { value: graph }, createElement(Probe))))
    return seen
  }

  it("counts a tidy once on the device that asked, when the server's broadcast comes back", async () => {
    const result = mount([node(1, 1), node(2, 1)])
    expect([...result.current.ids].sort()).toEqual([1, 2])
    expect(result.current.tidies).toBe(0)

    await act(async () => {
      await tidyMap(result.current.ids)
    })
    expect(result.current.ids.size).toBe(0)
    expect(result.current.tidies).toBe(1)

    // The echo of this device's own tidy.
    act(() => applyReleased(null, result.current.ids))
    expect(result.current.tidies).toBe(1)

    // Another device's.
    act(() => applyReleased(null, result.current.ids))
    expect(result.current.tidies).toBe(2)
  })

  it("applies another device's release of one node without settling the whole map", () => {
    const result = mount([node(1, 1), node(2, 1)])
    act(() => applyReleased([2], result.current.ids))
    expect([...result.current.ids]).toEqual([1])
    expect(result.current.tidies).toBe(0)
  })
})
