// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphEdge, GraphNode } from '../canvas/useGraphData'
import type { PathShown } from '../canvas/pathBetween'
import type { usePlayback } from '../playback/usePlayback'
import { ToastProvider } from '../ui/Toast'
import { MapBars } from './MapBars'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Playback = ReturnType<typeof usePlayback>

const node = (id: number, type: string, title: string, ms = 0) => ({ id, type, title, canonical_duration_ms: ms }) as GraphNode
const edge = (from_node: number, to_node: number, type: string) => ({ from_node, to_node, type }) as GraphEdge

const NODES = [
  node(1, 'artist', 'Tidal Fern'),
  node(2, 'release', 'Shameika Street'),
  node(3, 'release', 'Glasshouse'),
  node(5, 'credit', 'Sam Okafor'),
  node(11, 'recording', 'Relay', 200_000),
  node(12, 'recording', 'Cosmonauts', 100_000),
  node(13, 'recording', 'Long Road', 60_000),
]
const EDGES = [
  edge(11, 2, 'appears_on'),
  edge(12, 2, 'appears_on'),
  edge(13, 3, 'appears_on'),
  edge(11, 1, 'performed_by'),
  edge(12, 1, 'performed_by'),
  edge(11, 5, 'produced_by'),
  edge(13, 5, 'produced_by'),
]
const graph: GraphData = {
  nodes: NODES,
  edges: EDGES,
  loading: false,
  refetch: async () => undefined,
  byId: new Map(NODES.map((n) => [n.id, n])),
}

const READY: PathShown = {
  status: 'ready',
  from: 2,
  to: 3,
  path: {
    nodes: [
      { id: 2, title: 'Shameika Street', type: 'release' },
      { id: 5, title: 'Sam Okafor', type: 'credit' },
      { id: 3, title: 'Glasshouse', type: 'release' },
    ],
    links: [{ kind: 'producer' }, { kind: 'producer' }],
  } as never,
}

const roots: Root[] = []

beforeEach(() => {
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
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(url, 'http://test').pathname
      const body = path.endsWith('/insights/path/tracks')
        ? { tracks: [{ id: 11, title: 'Relay' }, null, { id: 13, title: 'Long Road' }] }
        : path.endsWith('/2/tracklist')
          ? [{ id: 12 }, { id: 11 }]
          : path.endsWith('/playlists')
            ? []
            : null
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function fakePlayback(playing: number | null = null): Playback {
  return {
    queueBusy: false,
    status: { currentRecordingNodeId: playing },
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({ placed: where, count: tracks.length })),
  } as unknown as Playback
}

type Props = { path?: PathShown | null; selection?: readonly number[] | null; settings?: Record<string, string>; playback?: Playback }

async function render({ path = null, selection = null, settings = { showProducers: 'true' }, playback = fakePlayback() }: Props) {
  const onHeight = vi.fn()
  const onLeaveSelection = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(
          GraphDataContext.Provider,
          { value: graph },
          createElement(MapBars, { bottom: '132px', onHeight, path, selection, settings, playback, onLeaveSelection }),
        ),
      ),
    ),
  )
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)
  return { container, button, onHeight, onLeaveSelection, playback }
}

describe("the path's bar on the phone", () => {
  it("sits where a card does, names the path's ends over its links, and plays it, one track per stop", async () => {
    const { container, button, onHeight, playback } = await render({ path: READY })
    const bars = container.querySelector<HTMLElement>('[data-map-bars]')!
    expect(bars.className).toContain('inset-x-[8px]')
    expect(bars.style.bottom).toBe('132px')
    expect(onHeight).toHaveBeenCalled()
    const bar = container.querySelector('[aria-label="Path between two"]')!
    expect(bar.className).toContain('rounded-[22px]')
    expect(bar.querySelector('[aria-label="From Shameika Street to Glasshouse"]')).not.toBeNull()
    expect(bar.querySelector('[role="status"]')!.textContent).toBe('2 links')
    await act(async () => button('play the path')!.click())
    await vi.waitFor(() =>
      expect(playback.playTracks).toHaveBeenCalledWith(
        [
          { id: 11, title: 'Relay' },
          { id: 13, title: 'Long Road' },
        ],
        0,
        { kind: 'path', from: 2, to: 3, fromName: 'Shameika Street', toName: 'Glasshouse' },
      ),
    )
  })

  it('keeps its height while the way is found, with play waiting', async () => {
    const { container, button } = await render({ path: { status: 'loading', from: 2, to: 3 } })
    expect(container.querySelector('[role="status"]')!.textContent).toBe('finding the way…')
    expect(container.textContent).toContain('Shameika Street')
    expect(button('play the path')!.disabled).toBe(true)
  })

  it('says when nothing joins the two, and when the map leaves out a stop', async () => {
    const none = await render({ path: { status: 'none', from: 2, to: 3 } })
    expect(none.container.textContent).toContain('no path on the map')
    expect(none.container.textContent).toContain('No path between Shameika Street and Glasshouse')
    act(() => roots.splice(0).forEach((root) => root.unmount()))
    // With the producers chip off, Sam Okafor isn't drawn.
    const hidden = await render({ path: READY, settings: {} })
    expect(hidden.container.textContent).toContain('no path on the map')
    expect(hidden.container.textContent).toContain("The map doesn't draw Sam Okafor")
    expect(hidden.button('play the path')).toBeUndefined()
  })
})

describe("the selection's bar on the phone", () => {
  it('counts the selection, an album as its tracks, and plays it in the order picked', async () => {
    const { container, button, playback } = await render({ selection: [2, 13] })
    expect(container.textContent).toContain('2 selected')
    expect(container.textContent).toContain('1 album · 3 tracks · 6:00')
    await act(async () => button('play')!.click())
    await vi.waitFor(() =>
      expect(playback.playTracks).toHaveBeenCalledWith(
        [
          { id: 12, title: 'Cosmonauts' },
          { id: 11, title: 'Relay' },
          { id: 13, title: 'Long Road' },
        ],
        0,
        { kind: 'selection', count: 2 },
      ),
    )
  })

  it('adds it to the queue, or next from more, and says so', async () => {
    const { button, playback } = await render({ selection: [2], playback: fakePlayback(99) })
    await act(async () => button('add to queue')!.click())
    await vi.waitFor(() => expect(playback.queueTracks).toHaveBeenCalledWith(expect.any(Array), 'end'))
    await vi.waitFor(() => expect(document.body.textContent).toContain('added to the queue'))
    act(() => button('More')!.click())
    const next = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === 'play next')!
    await act(async () => next.click())
    await vi.waitFor(() => expect(playback.queueTracks).toHaveBeenCalledWith(expect.any(Array), 'next'))
  })

  it('says how to pick while "Select several" is on with nothing picked, and closes', async () => {
    const { container, button, onLeaveSelection } = await render({ selection: [] })
    expect(container.textContent).toContain('Select several')
    expect(container.textContent).toContain('Tap dots, or draw around them')
    expect(button('play')!.disabled).toBe(true)
    act(() => button('Clear the selection')!.click())
    expect(onLeaveSelection).toHaveBeenCalledOnce()
  })
})
