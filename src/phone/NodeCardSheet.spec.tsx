// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import { ToastProvider } from '../ui/Toast'
import type { Edge, NodeDetail } from '../panels/useNodeDetail'
import type { usePlayback } from '../playback/usePlayback'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const details = vi.hoisted(() => ({ byId: new Map<number, NodeDetail>() }))
vi.mock('../panels/useNodeDetail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../panels/useNodeDetail')>()),
  useNodeDetail: (id: number | null) => ({ node: id == null ? null : (details.byId.get(id) ?? null), reload: () => undefined }),
}))

import { clearSelection, getSelection } from '../canvas/lasso'
import { getMapModes, resetMapModesForTest } from '../canvas/mapModes'
import { getPath, getPathPick, resetPathForTest } from '../canvas/pathBetween'
import { MapTools } from './MapTools'

const outward = vi.hoisted(() => ({ start: vi.fn(async (_id: number) => true) }))
vi.mock('../canvas/outward', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../canvas/outward')>()),
  startOutward: (id: number) => outward.start(id),
}))
import { NodeCardSheet } from './NodeCardSheet'

type Playback = ReturnType<typeof usePlayback>

const edge = (other_id: number, other_title: string, other_type: string, type: string): Edge => ({
  id: other_id * 100,
  type,
  source: 'tags',
  label: null,
  note: null,
  direction: 'out',
  other_id,
  other_title,
  other_type,
})
const node = (patch: Partial<NodeDetail> & Pick<NodeDetail, 'id' | 'type' | 'title'>): NodeDetail =>
  ({ mbid: null, created_at: null, recording: null, files: [], edges: [], facts: [], releases: [], is_favourite: false, ...patch }) as NodeDetail

const ALBUM = node({ id: 2, type: 'release', title: 'Night Ferry', edges: [edge(1, 'Harbour Lights', 'artist', 'performed_by')] })
const TRACK = node({
  id: 3,
  type: 'recording',
  title: 'Idle Wind',
  edges: [edge(1, 'Harbour Lights', 'artist', 'performed_by'), edge(2, 'Night Ferry', 'release', 'appears_on')],
})

// #668: a credit's lines come in to it, from the tracks it's credited on.
const credited = (other_id: number, type: string): Edge => ({ ...edge(other_id, `Track ${other_id}`, 'recording', type), direction: 'in' })
const CREDIT = node({
  id: 5,
  type: 'credit',
  title: 'Mara Quill',
  edges: [credited(3, 'produced_by'), credited(11, 'produced_by'), credited(3, 'performed_credit')],
})
const UNSUNG = node({ id: 6, type: 'credit', title: 'Ivo Dunn' })
// #679: a record label, which has no art.
const LABEL = node({ id: 7, type: 'label', title: 'Iron Coast Records', edges: [credited(3, 'released_on')] })

const graph: GraphData = { nodes: [], edges: [], loading: false, refetch: async () => undefined, byId: new Map() }
const roots: Root[] = []

beforeEach(() => {
  details.byId = new Map([ALBUM, TRACK, CREDIT, UNSUNG, LABEL].map((n) => [n.id, n]))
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
      const body = path.endsWith('/2/summary')
        ? { kind: 'release', tracks: 6, totalDurationMs: 1_800_000, releaseDate: '2021-03-01' }
        : path.endsWith('/2/tracklist')
          ? [1, 2, 3, 4, 5, 6].map((n) => ({ id: 10 + n, title: `Track ${n}`, track_no: n, canonical_duration_ms: 200_000 }))
          : path.endsWith('/credits')
            ? { tracks: [], people: [] }
            : { kind: 'other' }
      return { ok: true, json: async () => body }
    }),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function fakePlayback(): Playback {
  return {
    queueBusy: false,
    playAlbum: vi.fn(async () => undefined),
    playNode: vi.fn(async () => undefined),
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({ placed: where, count: tracks.length })),
  } as unknown as Playback
}

async function render(element: ReturnType<typeof createElement>) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(ToastProvider, null, createElement(GraphDataContext.Provider, { value: graph }, element))))
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  const button = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)
  return { container, button }
}

describe("the map's card (PhoneMapCard)", () => {
  it('sits 8px in from the sides at the bottom it is given, glass with 22px corners, and reports its height', async () => {
    const onHeight = vi.fn()
    const { container } = await render(
      createElement(NodeCardSheet, { nodeId: 2, bottom: '132px', playback: fakePlayback(), onHeight, onClose: vi.fn(), onDetails: vi.fn() }),
    )
    const card = container.querySelector<HTMLElement>('[data-map-card]')!
    expect(card.className).toContain('inset-x-[8px]')
    expect(card.className).toContain('rounded-[22px]')
    expect(card.className).toContain('glass')
    expect(card.style.bottom).toBe('132px')
    expect(onHeight).toHaveBeenCalled()
  })

  it('names the node by its kind line, title and artist, with play, favourite, add, close and details', async () => {
    const playback = fakePlayback()
    const onClose = vi.fn()
    const onDetails = vi.fn()
    const { container, button } = await render(
      createElement(NodeCardSheet, { nodeId: 2, bottom: '132px', playback, onHeight: vi.fn(), onClose, onDetails }),
    )
    expect(container.textContent).toContain('album · 2021')
    expect(container.textContent).toContain('Night Ferry')
    expect(container.textContent).toContain('Harbour Lights')
    expect(container.querySelector('.size-\\[64px\\]')).not.toBeNull()
    act(() => button('play')!.click())
    expect(playback.playAlbum).toHaveBeenCalledWith(2)
    expect(button('Add to favourites')).toBeDefined()
    expect(button('Add album to playlist')).toBeDefined()
    act(() => button('Close')!.click())
    act(() => button('details')!.click())
    expect(onClose).toHaveBeenCalledOnce()
    expect(onDetails).toHaveBeenCalledOnce()
  })
})

// #668: a credit's kind line is what they did, most tracks first, or
// "credit" where nothing says; the card has no picture for them.
describe("a credit's card", () => {
  it('names their roles, most tracks first, with no cover', async () => {
    const { container } = await render(
      createElement(NodeCardSheet, { nodeId: 5, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose: vi.fn(), onDetails: vi.fn() }),
    )
    expect(container.textContent).toContain('producer · player')
    expect(container.textContent).not.toContain('person')
    expect(container.querySelector('.size-\\[64px\\]')).toBeNull()
  })

  it('says "credit" where no role is known', async () => {
    const { container } = await render(
      createElement(NodeCardSheet, { nodeId: 6, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose: vi.fn(), onDetails: vi.fn() }),
    )
    expect(container.querySelector('[data-map-card] .text-small')!.textContent).toBe('credit')
  })

  it('heads their map actions with their roles', async () => {
    const { container } = await render(
      createElement(MapTools, { nodeId: 5, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose: vi.fn(), onDetails: vi.fn() }),
    )
    expect(container.textContent).toContain('producer · player')
    expect(container.textContent).not.toContain('person')
  })
})

// #679: a record label's card and map actions have no cover either.
describe("a record label's card", () => {
  it('draws no cover on its card or over its map actions', async () => {
    const card = await render(
      createElement(NodeCardSheet, { nodeId: 7, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose: vi.fn(), onDetails: vi.fn() }),
    )
    expect(card.container.textContent).toContain('Iron Coast Records')
    expect(card.container.querySelector('.size-\\[64px\\]')).toBeNull()
    const tools = await render(
      createElement(MapTools, { nodeId: 7, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose: vi.fn(), onDetails: vi.fn() }),
    )
    expect(tools.container.textContent).toContain('Iron Coast Records')
    expect(tools.container.querySelector('.size-\\[44px\\].shrink-0')).toBeNull()
    // Play outward can't start from a label (the server answers 422
    // cannot_start), so its row is disabled.
    const outward = [...tools.container.querySelectorAll('button')].find((b) => b.textContent?.includes('Play outward from here'))!
    expect(outward.disabled).toBe(true)
  })
})

describe("a node's map actions (PhoneMapTools)", () => {
  it('heads them with a 44px cover and "album · Harbour Lights · 2021", then Play next and Details', async () => {
    const { container } = await render(
      createElement(MapTools, { nodeId: 2, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose: vi.fn(), onDetails: vi.fn() }),
    )
    expect(container.textContent).toContain('album · Harbour Lights · 2021')
    expect(container.querySelector('.size-\\[44px\\]')).not.toBeNull()
    const rows = [...container.querySelectorAll('li button')]
    expect(rows.map((b) => b.textContent)).toEqual([
      'Play outward from here',
      'Path from here to…tap another',
      'Select several',
      'Play next6 tracks',
      'Details',
    ])
    for (const row of rows) expect(row.className).toContain('min-h-[52px]')
  })

  it('queues an album to play next, says so, and closes; Details pushes the page', async () => {
    const playback = fakePlayback()
    const onClose = vi.fn()
    const onDetails = vi.fn()
    const { button } = await render(createElement(MapTools, { nodeId: 2, bottom: '132px', playback, onHeight: vi.fn(), onClose, onDetails }))
    await act(async () => button('Play next6 tracks')!.click())
    expect(onClose).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(playback.queueTracks).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 11 })]), 'next'))
    await vi.waitFor(() => expect(document.body.textContent).toContain('playing next'))
    act(() => button('Details')!.click())
    expect(onDetails).toHaveBeenCalledOnce()
  })

  it("has no count for a single track's Play next", async () => {
    const { container } = await render(
      createElement(MapTools, { nodeId: 3, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose: vi.fn(), onDetails: vi.fn() }),
    )
    expect([...container.querySelectorAll('li button')].map((b) => b.textContent)).toContain('Play next')
  })

  it("waits for the path's other end with a hint in the rows' place, and gives the pick up as it closes", async () => {
    resetPathForTest()
    const view = await render(
      createElement(MapTools, { nodeId: 2, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose: vi.fn(), onDetails: vi.fn() }),
    )
    act(() => view.button('Path from here to…tap another')!.click())
    expect(getPathPick()).toBe(2)
    expect(view.container.querySelector('[role="status"]')!.textContent).toBe('Tap another nodecancel')
    expect(view.container.querySelector('li')).toBeNull()
    // Cancel brings the rows back; picking again then closing gives it up.
    act(() => view.button('cancel')!.click())
    expect(getPathPick()).toBeNull()
    act(() => view.button('Path from here to…tap another')!.click())
    act(() => roots.splice(0).forEach((root) => root.unmount()))
    expect(getPathPick()).toBeNull()
    expect(getPath()).toBeNull()
  })

  it('plays outward from the node, replacing the queue, and closes', async () => {
    const onClose = vi.fn()
    const { button } = await render(
      createElement(MapTools, { nodeId: 2, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose, onDetails: vi.fn() }),
    )
    await act(async () => button('Play outward from here')!.click())
    expect(outward.start).toHaveBeenCalledWith(2)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('selects the node and turns "Select several" on, clearing a path, then closes', async () => {
    localStorage.clear()
    resetMapModesForTest()
    clearSelection()
    const onClose = vi.fn()
    const { button } = await render(
      createElement(MapTools, { nodeId: 2, bottom: '132px', playback: fakePlayback(), onHeight: vi.fn(), onClose, onDetails: vi.fn() }),
    )
    act(() => button('Select several')!.click())
    expect(getSelection()).toEqual([2])
    expect(getMapModes().mode.selecting).toBe(true)
    expect(onClose).toHaveBeenCalledOnce()
  })
})
