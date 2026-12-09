// @vitest-environment jsdom
//
// Up next and the queue as a route (#639): a row's number is an accent badge
// while the map numbers its stop, pointing at a row rings its stop on the
// map, and pointing at a badge on the map washes its row.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../../canvas/graphContext'
import { getRouteHover, setRouteHover, setRouteShown } from '../../canvas/MapRoute'
import type { GraphNode } from '../../canvas/useGraphData'
import type { usePlayback } from '../../playback/usePlayback'
import { UpNextTab } from './UpNextTab'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const graph: GraphData = { nodes: [] as GraphNode[], edges: [], loading: false, refetch: async () => {}, byId: new Map() }

const upNext = Array.from({ length: 11 }, (_, i) => ({ recordingNodeId: 100 + i, title: `Track ${i + 1}`, durationMs: 200_000 }))

function fakePlayback() {
  return {
    upNext,
    queueSource: null,
    queueBusy: false,
    next: vi.fn(async () => undefined),
    moveUpNext: vi.fn(),
    removeUpNext: vi.fn(),
    clearUpNext: vi.fn(),
  } as unknown as ReturnType<typeof usePlayback>
}

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  act(() => {
    setRouteShown([])
    setRouteHover(null)
  })
  document.body.innerHTML = ''
})

function render(playback = fakePlayback()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root!.render(createElement(GraphDataContext.Provider, { value: graph }, createElement(UpNextTab, { playback, albumTitle: null, onShuffleLibrary: () => undefined }))),
  )
  return container
}

const rows = (container: HTMLElement) => [...container.querySelectorAll('li')]
const lit = (container: HTMLElement) => rows(container).map((row) => row.querySelector('[data-position]')!.hasAttribute('data-lit'))

describe('up next and the route', () => {
  it('draws plain badges while the map numbers nothing', () => {
    const container = render()
    expect(lit(container).every((l) => !l)).toBe(true)
  })

  it('lights the numbers the map shows, the first nine at most', () => {
    const container = render()
    act(() => setRouteShown([0, 1, 3, 9, 10]))
    expect(lit(container)).toEqual([true, true, false, true, false, false, false, false, false, false, false])
    const first = rows(container)[0]!.querySelector('[data-position]')!
    expect(first.className).toContain('bg-[image:var(--accent-fill)]')
  })

  it('rings a row’s stop while the pointer is on the row', () => {
    const container = render()
    const row = rows(container)[2]!
    act(() => row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })))
    expect(getRouteHover()).toEqual({ index: 2, from: 'list' })
    act(() => row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })))
    expect(getRouteHover()).toBeNull()
  })

  it('washes the row whose badge the pointer is on', () => {
    const container = render()
    act(() => setRouteHover({ index: 4, from: 'map' }))
    expect(rows(container)[4]!.className).toContain('bg-[var(--color-wash)]')
    expect(rows(container)[3]!.className).not.toMatch(/ bg-\[var\(--color-wash\)\]/)
  })

  it('lets the ring go when the tab goes', () => {
    const container = render()
    act(() => rows(container)[1]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })))
    act(() => root!.unmount())
    root = null
    expect(getRouteHover()).toBeNull()
  })
})
