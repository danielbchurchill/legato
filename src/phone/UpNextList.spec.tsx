// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphNode } from '../canvas/useGraphData'
import type { QueueEntry, usePlayback } from '../playback/usePlayback'
import { resetOutwardForTest, setOutwardForTest, type OutwardStation, type OutwardStep } from '../canvas/outward'
import { setRouteShown } from '../canvas/MapRoute'
import { NUMBER_COLUMN } from '../panels/details/UpNextTab'
import { UpNextList } from './UpNextList'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Playback = ReturnType<typeof usePlayback>

const roots: Root[] = []

beforeEach(() => {
  // The reach control's underline watches for nothing in jsdom.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  act(() => setRouteShown([]))
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const QUEUE: QueueEntry[] = [
  { recordingNodeId: 11, title: 'Low Tide', durationMs: 220_000 },
  { recordingNodeId: 12, title: 'Harbour Wall', durationMs: 303_000 },
  { recordingNodeId: 13, title: 'Night Ferry', durationMs: 110_000 },
]

const GRAPH = {
  nodes: [],
  edges: [],
  loading: false,
  refetch: async () => undefined,
  byId: new Map([11, 12, 13].map((id) => [id, { id, subtitle: 'Harbour Lights' } as GraphNode])),
} as GraphData

function fakePlayback(patch: Partial<Playback> = {}): Playback {
  return {
    currentTitle: 'Tidewater part 1',
    upNext: QUEUE,
    queueBusy: false,
    next: vi.fn(async () => undefined),
    moveUpNext: vi.fn(async () => undefined),
    removeUpNext: vi.fn(async () => undefined),
    clearUpNext: vi.fn(async () => undefined),
    queueSource: { kind: 'release', nodeId: 2 },
    ...patch,
  } as unknown as Playback
}

function render(playback: Playback, albumTitle: string | null = 'Tidewater', onShuffleLibrary = vi.fn()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() =>
    root.render(
      createElement(GraphDataContext.Provider, { value: GRAPH }, createElement(UpNextList, { playback, albumTitle, onShuffleLibrary })),
    ),
  )
  const titles = () => [...container.querySelectorAll('ol > li span[title]')].map((el) => el.textContent)
  const button = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
    )!
  return { container, titles, button }
}

describe('UpNextList', () => {
  it('names where the queue came from as the desktop does, with the count and length in mono, and clear', () => {
    const playback = fakePlayback()
    const { container, button } = render(playback)
    expect(container.textContent).toContain('playing from Tidewater')
    expect(container.textContent).toContain('3 · 10:33')
    act(() => button('clear').click())
    expect(playback.clearUpNext).toHaveBeenCalledOnce()
  })

  it("says a replayed session is replaying it (#642), and just up next when the queue came from nowhere", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 8, 22, 0), toFake: ['Date'] })
    const { container } = render(fakePlayback({ queueSource: { kind: 'session', sessionId: new Date(2026, 11, 8, 20, 30).toISOString() } }))
    expect(container.textContent).toContain('replaying tonight')
    vi.useRealTimers()
    act(() => roots.splice(0).forEach((root) => root.unmount()))
    document.body.innerHTML = ''
    const { container: plain } = render(fakePlayback({ queueSource: null }), null)
    expect(plain.textContent).toContain('up next')
  })

  it('draws 52px rows of the position in a plain badge, a 40px cover, the title over the artist, and the length', () => {
    const { container, titles } = render(fakePlayback())
    expect(titles()).toEqual(['Low Tide', 'Harbour Wall', 'Night Ferry'])
    const row = container.querySelector<HTMLElement>('ol > li')!
    expect(row.style.height).toBe('52px')
    expect(row.querySelector('[data-position]')!.textContent).toBe('1')
    expect(row.querySelector('[data-position]')!.className).toContain('bg-[var(--color-wash-2)]')
    expect(row.querySelector('[data-position]')!.className).not.toContain('accent-fill')
    expect(row.querySelector('.size-\\[40px\\]')).not.toBeNull()
    expect(row.textContent).toContain('Harbour Lights')
    expect(row.textContent).toContain('3:40')
  })

  it('keeps the covers in line at 9, 10 and 100: the desktop’s number column, three digits wide (#669)', () => {
    const long = Array.from({ length: 100 }, (_, i) => ({ recordingNodeId: 1000 + i, title: `Track ${i + 1}`, durationMs: 200_000 }))
    const { container } = render(fakePlayback({ upNext: long }))
    const grids = [...container.querySelectorAll<HTMLElement>('ol > li [data-swipe] > div')]
    expect(grids.every((g) => g.style.gridTemplateColumns.startsWith(`${NUMBER_COLUMN}px 40px `))).toBe(true)
    const positions = [8, 9, 99].map((i) => grids[i]!.querySelector('[data-position]')!)
    expect(positions.map((p) => p.textContent)).toEqual(['9', '10', '100'])
    expect(positions.every((p) => p.className.includes('justify-self-end'))).toBe(true)
  })

  it('lights a position only where the desktop would: while the map’s route numbers its stop (#669)', () => {
    const { container } = render(fakePlayback())
    const lit = () => [...container.querySelectorAll('[data-position]')].map((p) => p.hasAttribute('data-lit'))
    expect(lit()).toEqual([false, false, false])
    act(() => setRouteShown([0, 2]))
    expect(lit()).toEqual([true, false, true])
    expect(container.querySelector('[data-position]')!.className).toContain('accent-fill')
  })

  it('plays a row by stepping forward to it, as the desktop does', async () => {
    const playback = fakePlayback()
    const { container } = render(playback)
    const third = container.querySelectorAll('ol > li span[title]')[2].closest('button')!
    await act(async () => third.click())
    // Each step waits on the last.
    await vi.waitFor(() => expect(playback.next).toHaveBeenCalledTimes(3))
  })

  it('moves and removes rows from buttons a keyboard or a screen reader can reach, showing the edit at once', () => {
    const playback = fakePlayback()
    const { titles, button } = render(playback)
    expect(button('Move Low Tide up').disabled).toBe(true)
    expect(button('Move Night Ferry down').disabled).toBe(true)

    act(() => button('Move Low Tide down').click())
    expect(playback.moveUpNext).toHaveBeenCalledWith(0, 1)
    expect(titles()).toEqual(['Harbour Wall', 'Low Tide', 'Night Ferry'])

    act(() => button('Remove Night Ferry from up next').click())
    expect(playback.removeUpNext).toHaveBeenCalledWith(2)
    expect(titles()).toEqual(['Harbour Wall', 'Low Tide'])
  })

  it('keeps a moved row its own element, so the focus goes with it', () => {
    const { container, button } = render(fakePlayback())
    const row = container.querySelector('ol > li')!
    act(() => button('Move Low Tide down').click())
    expect(container.querySelectorAll('ol > li')[1]).toBe(row)
  })

  it('keeps the swiped-open remove out of reach until a row is swiped', () => {
    const { container } = render(fakePlayback())
    const action = container.querySelector<HTMLButtonElement>('[data-swipe-action]')!
    expect(action.getAttribute('aria-hidden')).toBe('true')
    expect(action.tabIndex).toBe(-1)
  })

  it('says nothing is after this track, with a way to keep going', () => {
    const onShuffleLibrary = vi.fn()
    const { container, button } = render(fakePlayback({ upNext: [] }), 'Tidewater', onShuffleLibrary)
    expect(container.textContent).toContain('Nothing after this track')
    expect(container.textContent).not.toContain('clear')
    act(() => button('Shuffle library').click())
    expect(onShuffleLibrary).toHaveBeenCalledOnce()
  })

  it('says nothing is playing with nothing loaded', () => {
    const { container } = render(fakePlayback({ currentTitle: null, upNext: [] }))
    expect(container.textContent).toContain('Nothing playing')
  })

  it("heads play outward's steps, counts what's queued so far, and offers its reach and its stop (#640)", () => {
    const step = (n: number, words: string) => ({ step: n, words, anchor: null, ringed: [], tracks: [] }) as unknown as OutwardStep
    const station = {
      origin: 9,
      name: 'Harbour Lights',
      reach: 'links',
      walk: {},
      stepOf: new Map([
        [11, step(1, 'their own tracks')],
        [12, step(1, 'their own tracks')],
        [13, step(3, 'the people they worked with')],
      ]),
      plan: [11, 12, 13],
      queuedTo: 3,
      stopped: false,
      generation: 1,
    } as unknown as OutwardStation
    setOutwardForTest(station)
    const { container } = render(fakePlayback({ queueSource: { kind: 'outward', nodeId: 9, name: 'Harbour Lights', reach: 'links' } }))
    expect(container.textContent).toContain('outward from Harbour Lights')
    expect(container.textContent).toContain('3 so far')
    expect([...container.querySelectorAll('li[aria-label^="Step"]')].map((l) => l.getAttribute('aria-label'))).toEqual([
      'Step 1: their own tracks',
      'Step 3: the people they worked with',
    ])
    // A header sits before the first row of each step, outside the rows a
    // hold lifts.
    const items = [...container.querySelectorAll('ol > li')].map((l) => l.getAttribute('aria-label') ?? `row ${l.getAttribute('data-index')}`)
    expect(items).toEqual(['Step 1: their own tracks', 'row 0', 'row 1', 'Step 3: the people they worked with', 'row 2'])
    const reach = container.querySelector('[role="tablist"][aria-label="How far outward"]')!
    expect([...reach.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['album', 'artist', 'their links', 'everything'])
    expect(reach.querySelector('[aria-selected="true"]')!.textContent).toBe('their links')
    expect(container.querySelector('button[aria-label="Stop playing outward"]')).not.toBeNull()
    // Its rows' numbers stay plain with the route on, and the steps keep
    // their accent badges, in the rows' number column (#669).
    act(() => setRouteShown([0, 1, 2]))
    expect([...container.querySelectorAll('[data-position]')].some((p) => p.hasAttribute('data-lit'))).toBe(false)
    const head = container.querySelector<HTMLElement>('li[aria-label^="Step"]')!
    expect((head.firstElementChild as HTMLElement).style.width).toBe(`${NUMBER_COLUMN}px`)
    expect(head.firstElementChild!.firstElementChild!.className).toContain('accent-fill')
    resetOutwardForTest()
  })

  it('leaves the reach off once play outward is stopped, and the steps off when the queue is something else', () => {
    setOutwardForTest({ origin: 9, name: 'Harbour Lights', reach: 'links', stepOf: new Map(), stopped: true } as unknown as OutwardStation)
    const stopped = render(fakePlayback({ queueSource: { kind: 'outward', nodeId: 9, name: 'Harbour Lights', reach: 'links' } }))
    expect(stopped.container.querySelector('[aria-label="How far outward"]')).toBeNull()
    expect(stopped.container.textContent).toContain('so far')
    const other = render(fakePlayback())
    expect(other.container.textContent).not.toContain('so far')
    resetOutwardForTest()
  })
})
