// @vitest-environment jsdom
//
// Up next and the queue as a route (#639): a row's number is an accent badge
// while the map numbers its stop, pointing at a row rings its stop on the
// map, and pointing at a badge on the map washes its row. The numbers sit in
// one column three digits wide, and play outward's rows are never lit
// (#669).
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../../canvas/graphContext'
import { getRouteHover, setRouteHover, setRouteShown } from '../../canvas/MapRoute'
import { setOutwardForTest, type OutwardStep } from '../../canvas/outward'
import type { GraphNode } from '../../canvas/useGraphData'
import type { usePlayback } from '../../playback/usePlayback'
import { NUMBER_COLUMN, UpNextTab } from './UpNextTab'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const graph: GraphData = { nodes: [] as GraphNode[], edges: [], loading: false, refetch: async () => {}, byId: new Map() }

const upNext = Array.from({ length: 11 }, (_, i) => ({ recordingNodeId: 100 + i, title: `Track ${i + 1}`, durationMs: 200_000 }))

function fakePlayback(entries = upNext) {
  return {
    upNext: entries,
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

  it('keeps the covers in line at 9, 10 and 100: one column three digits wide', () => {
    const long = Array.from({ length: 100 }, (_, i) => ({ recordingNodeId: 100 + i, title: `Track ${i + 1}`, durationMs: 200_000 }))
    const container = render(fakePlayback(long))
    const columns = rows(container).map((row) => row.querySelector<HTMLElement>('[data-position]')!.parentElement!)
    // Each position sits at the end of the same fixed column, before the cover.
    expect(new Set(columns.map((c) => c.style.width))).toEqual(new Set([`${NUMBER_COLUMN}px`]))
    expect(columns.every((c) => c.className.includes('justify-end') && c.className.includes('shrink-0'))).toBe(true)
    expect([8, 9, 99].map((i) => columns[i]!.textContent)).toEqual(['9', '10', '100'])
    // A three-digit badge, mono 11 with its 5px sides, is 29.1px wide.
    expect(NUMBER_COLUMN).toBe(30)
  })

  it('lets the ring go when the tab goes', () => {
    const container = render()
    act(() => rows(container)[1]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })))
    act(() => root!.unmount())
    root = null
    expect(getRouteHover()).toBeNull()
  })
})

describe('up next while playing outward (#640)', () => {
  const step = (n: number, words: string): OutwardStep => ({ step: n, words, anchor: null, ringed: [], tracks: [] })
  const album = step(1, 'this album')
  const more = step(2, 'more from Bob Dylan')
  const station = (origin: number) => ({
    origin,
    name: 'Highway 61 Revisited',
    reach: 'links' as const,
    walk: { origin, lead: null, steps: [album, more], links: [] },
    // 103 was queued by hand among them.
    stepOf: new Map([
      [100, album],
      [101, album],
      [102, more],
      [104, more],
      [105, more],
    ]),
    plan: [],
    queuedTo: 0,
    stopped: false,
    generation: 1,
  })
  const outward = () =>
    ({ ...fakePlayback(), queueSource: { kind: 'outward', nodeId: 7, name: 'Highway 61 Revisited', reach: 'links' } }) as unknown as ReturnType<
      typeof usePlayback
    >
  afterEach(() => act(() => setOutwardForTest(null)))

  it('says where it walks from, how many so far, and heads each step with its number', () => {
    act(() => setOutwardForTest(station(7)))
    const container = render(outward())
    expect(container.textContent).toContain('outward from Highway 61 Revisited')
    expect(container.textContent).toContain('11 so far')
    const heads = [...container.querySelectorAll('li[aria-label^="Step"]')]
    expect(heads.map((h) => h.textContent)).toEqual(['1this album', '2more from Bob Dylan'])
    // Each header comes right before its step's first row, and a track
    // queued by hand among a step doesn't start it again.
    const items = [...container.querySelector('ol')!.children]
    expect(items.indexOf(heads[0]!)).toBe(0)
    expect(items[items.indexOf(heads[1]!) + 1]!.textContent).toContain('Track 3')
  })

  it('puts each step’s badge in the rows’ number column (#669)', () => {
    act(() => setOutwardForTest(station(7)))
    const container = render(outward())
    const head = container.querySelector('li[aria-label^="Step"]')!
    expect((head.firstElementChild as HTMLElement).style.width).toBe(`${NUMBER_COLUMN}px`)
    expect(head.querySelector('.bg-\\[image\\:var\\(--accent-fill\\)\\]')).not.toBeNull()
  })

  it('keeps its rows’ numbers plain while the route is on, and the steps’ badges lit (#669)', () => {
    act(() => setOutwardForTest(station(7)))
    const container = render(outward())
    act(() => setRouteShown([0, 1, 2, 3]))
    const trackRows = rows(container).filter((row) => row.querySelector('[data-position]'))
    expect(trackRows.map((row) => row.querySelector('[data-position]')!.hasAttribute('data-lit')).every((l) => !l)).toBe(true)
    expect(trackRows[0]!.querySelector('[data-position]')!.className).toContain('bg-[var(--color-wash-2)]')
    expect(container.querySelector('li[aria-label^="Step"] .bg-\\[image\\:var\\(--accent-fill\\)\\]')).not.toBeNull()
  })

  it('heads nothing once the queue comes from somewhere else', () => {
    act(() => setOutwardForTest(station(8)))
    const container = render(outward())
    expect(container.querySelectorAll('li[aria-label^="Step"]')).toHaveLength(0)
    expect(container.textContent).toContain('11 · 36:40')
  })
})
