// @vitest-environment jsdom
//
// #588: in the desktop's details panel, an album's tracklist rows and the
// album itself have the row menu: play next, add to queue, add to playlist.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { usePlayback } from '../playback/usePlayback'
import { ToastProvider } from '../ui/Toast'
import type { NodeDetail } from './useNodeDetail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const details = vi.hoisted(() => ({ byId: new Map<number, unknown>() }))

vi.mock('./useNodeDetail', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./useNodeDetail')>()
  return {
    ...actual,
    useNodeDetail: (id: number | null) => ({ node: id == null ? null : (details.byId.get(id) ?? null), reload: () => undefined }),
  }
})

import { NodeDetails } from './NodeDetails'

type Playback = ReturnType<typeof usePlayback>

const ALBUM: NodeDetail = {
  id: 2,
  type: 'release',
  title: 'Dylan Moss Live',
  mbid: null,
  created_at: '2026-10-11 03:17:11',
  recording: null,
  files: [],
  edges: [],
  facts: [],
  article: null,
  description: null,
  playCount: null,
  is_favourite: false,
  releases: [],
}
const TRACKLIST = [
  { id: 3, title: "Dylan's Dream", track_no: 1, canonical_duration_ms: 27_000 },
  { id: 4, title: 'Highway Blues', track_no: 2, canonical_duration_ms: 48_000 },
]
const graph: GraphData = { nodes: [], edges: [], loading: false, refetch: async () => undefined, byId: new Map() }

let root: Root | null = null

beforeEach(() => {
  details.byId = new Map([[2, ALBUM]])
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(url, 'http://test').pathname
      const body = path.endsWith('/2/tracklist')
        ? TRACKLIST
        : path.endsWith('/credits')
          ? { tracks: [3, 4], people: [] }
          : path.endsWith('/summary')
            ? { kind: 'release', tracks: 2, totalDurationMs: 75_000 }
            : null
      return { ok: true, json: async () => body }
    }),
  )
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function render(tab: 'overview' | 'tracks') {
  const playback = {
    queueBusy: false,
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({ placed: where, count: tracks.length })),
  } as unknown as Playback & { queueTracks: ReturnType<typeof vi.fn>; playTracks: ReturnType<typeof vi.fn> }
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root!.render(
      createElement(
        ToastProvider,
        null,
        createElement(
          GraphDataContext.Provider,
          { value: graph },
          createElement(NodeDetails, { nodeId: 2, tab, onTabChange: () => undefined, playback, onFocusNode: () => undefined }),
        ),
      ),
    ),
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return { container, playback }
}

const menu = () => document.querySelector<HTMLElement>('[role="menu"]')
const item = (label: string) =>
  [...(menu()?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].find((b) => b.textContent === label)!
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

describe.each(['overview', 'tracks'] as const)("an album's tracklist in its details (%s)", (tab) => {
  it("opens a track's menu from a right-click on its row, without playing it", async () => {
    const { container, playback } = await render(tab)
    const row = [...container.querySelectorAll('li')].find((li) => li.textContent?.includes('Highway Blues'))!
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })
    act(() => {
      row.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(menu()?.getAttribute('aria-label')).toBe('Track')
    expect([...menu()!.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual([
      'play next',
      'add to queue',
      'add to playlist',
    ])
    await act(async () => item('play next').click())
    await settle()
    expect(playback.queueTracks).toHaveBeenCalledWith([{ id: 4, title: 'Highway Blues' }], 'next')
    expect(playback.playTracks).not.toHaveBeenCalled()
  })

  it("shows the row's more beside its + on hover and focus", async () => {
    const { container } = await render(tab)
    const row = [...container.querySelectorAll('li')].find((li) => li.textContent?.includes("Dylan's Dream"))!
    const more = row.querySelector<HTMLButtonElement>('button[aria-label="More"]')!
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    expect(more.closest('[class*="grid-area"]')!.className).toContain('group-focus-within:opacity-100')
    act(() => more.click())
    expect(document.activeElement).toBe(item('play next'))
  })
})

describe("an album's own details", () => {
  it('has more beside its +, for the whole album in order', async () => {
    const { container, playback } = await render('overview')
    const more = container.querySelector<HTMLButtonElement>('button[aria-label="More for this album"]')!
    act(() => more.click())
    expect(menu()?.getAttribute('aria-label')).toBe('Album')
    await act(async () => item('add to queue').click())
    await settle()
    expect(playback.queueTracks).toHaveBeenCalledWith(
      [
        { id: 3, title: "Dylan's Dream" },
        { id: 4, title: 'Highway Blues' },
      ],
      'end',
    )
    expect(document.activeElement).toBe(more)
    expect([...document.querySelectorAll('[role="status"]')].map((t) => t.textContent)).toContain(
      'added to the queueDylan Moss Live · 2 tracks',
    )
  })
})
