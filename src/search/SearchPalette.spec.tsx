// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphEdge, GraphNode } from '../canvas/useGraphData'
import type { usePlayback } from '../playback/usePlayback'
import { ToastProvider } from '../ui/Toast'
import { SearchPalette } from './SearchPalette'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Playback = ReturnType<typeof usePlayback>

const node = (id: number, type: string, title: string): GraphNode => ({
  id,
  type,
  title,
  subtitle: null,
  canonical_duration_ms: null,
  mbid: null,
  seed_x: null,
  seed_y: null,
  user_x: null,
  user_y: null,
  settled_x: null,
  settled_y: null,
  cover_hash: null,
})
const edge = (id: number, from: number, to: number, type: string): GraphEdge => ({
  id,
  from_node: from,
  to_node: to,
  type,
  source: 'tags',
  label: null,
  note: null,
})

// Dylan Moss and their record Dylan Moss Live, with two tracks.
// Two people credited on them: one who only mixed, one who produced one
// track and engineered the other.
const nodes = [
  node(1, 'artist', 'Dylan Moss'),
  node(2, 'release', 'Dylan Moss Live'),
  node(3, 'recording', "Dylan's Dream"),
  node(4, 'recording', 'Highway Blues'),
  node(5, 'credit', 'Dylan Faders'),
  node(6, 'credit', 'Dylan Desk'),
]
const edges = [
  edge(1, 3, 1, 'performed_by'),
  edge(2, 4, 1, 'performed_by'),
  edge(3, 3, 2, 'appears_on'),
  edge(4, 4, 2, 'appears_on'),
  edge(5, 3, 5, 'mixed_by'),
  edge(6, 4, 6, 'engineered_by'),
  edge(7, 3, 6, 'produced_by'),
]
const ARTIST_AND_ALBUM = [
  { id: 1, type: 'artist', title: 'Dylan Moss' },
  { id: 2, type: 'release', title: 'Dylan Moss Live' },
]
let searchHits: { id: number; type: string; title: string }[] = ARTIST_AND_ALBUM
const graph: GraphData = { nodes, edges, loading: false, refetch: async () => undefined, byId: new Map(nodes.map((n) => [n.id, n])) }

const roots: Root[] = []

beforeEach(() => {
  searchHits = ARTIST_AND_ALBUM
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(url, 'http://test').pathname
      const body = path.endsWith('/search')
        ? searchHits
        : path.endsWith('/2/tracklist')
          ? [
              { id: 3, title: "Dylan's Dream", track_no: 1, canonical_duration_ms: 27_000 },
              { id: 4, title: 'Highway Blues', track_no: 2, canonical_duration_ms: 48_000 },
            ]
          : path.endsWith('/playlists')
            ? []
            : path.endsWith('/summary')
              ? { releaseDate: '1966-05-16' }
              : null
      return { ok: true, json: async () => body }
    }),
  )
  Element.prototype.scrollIntoView = () => undefined
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function fakePlayback(): Playback {
  return {
    playNode: vi.fn(async () => undefined),
    playAlbum: vi.fn(async () => undefined),
    playPlaylist: vi.fn(async () => undefined),
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({ placed: where, count: tracks.length })),
  } as unknown as Playback
}

async function search(query: string, playback: Playback, onClose = vi.fn()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(
          GraphDataContext.Provider,
          { value: graph },
          createElement(SearchPalette, { onClose, onOpen: () => undefined, onOpenPlaylist: () => undefined, playback }),
        ),
      ),
    ),
  )
  const input = container.querySelector<HTMLInputElement>('input')!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // Past the search's debounce, and its answer.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
  return { container, input, onClose }
}

describe('playing an artist from the search palette', () => {
  it("plays the artist's tracks as a queue named for them (#357)", async () => {
    const playback = fakePlayback()
    const { container, onClose } = await search('dyl', playback)
    const play = [...container.querySelectorAll('button')].find((b) => b.textContent === 'play')!
    act(() => play.click())
    expect(playback.playTracks).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 3, title: "Dylan's Dream" }), expect.objectContaining({ id: 4, title: 'Highway Blues' })],
      0,
      { kind: 'artist', nodeId: 1, name: 'Dylan Moss' },
    )
    expect(onClose).toHaveBeenCalled()
  })

  it('names the queue the same way from ⇧↵', async () => {
    const playback = fakePlayback()
    const { input } = await search('dyl', playback)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }))
    })
    expect(playback.playTracks).toHaveBeenCalledWith(expect.any(Array), 0, { kind: 'artist', nodeId: 1, name: 'Dylan Moss' })
  })
})

// #603: the chip says people, as the Words table does, and each person
// found says what they did, mixers included.
describe('people in the search palette', () => {
  it('names the chip people, and says what each person did', async () => {
    searchHits = [
      { id: 5, type: 'credit', title: 'Dylan Faders' },
      { id: 6, type: 'credit', title: 'Dylan Desk' },
    ]
    const { container } = await search('dyl', fakePlayback())
    const chips = [...container.querySelectorAll('button')].map((b) => b.textContent ?? '')
    expect(chips).toContain('people2')
    expect(chips.some((text) => text.startsWith('producers'))).toBe(false)

    act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'people2')!.click())
    expect(container.textContent).toContain('Dylan Fadersmixer')
    expect(container.textContent).toContain('Dylan Deskproducer · engineer')
    expect(container.textContent).not.toContain('producers')
  })

  // Legato v4 (#641): who they mostly worked with, and their tracks.
  it('says who each person mostly worked with, and their tracks', async () => {
    searchHits = [
      { id: 1, type: 'artist', title: 'Dylan Moss' },
      { id: 6, type: 'credit', title: 'Dylan Desk' },
    ]
    const { container } = await search('dyl', fakePlayback())
    expect(document.getElementById('search-n6')!.textContent).toBe('Dylan Deskproducer · engineer · mostly with Dylan Moss2 tracks')
    expect(container.textContent).toContain('artist · 1 album · 2 tracks')
  })
})

// #588: a track's or an album's menu, from the palette's keyboard and
// pointer, with the field keeping the focus around it.
describe("a result's menu in the search palette", () => {
  beforeEach(() => {
    // jsdom lays nothing out: the menu's position watches for nothing.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  })

  const key = (target: Element, init: KeyboardEventInit) =>
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
    })
  const cursorOn = (input: HTMLInputElement, title: string) => {
    for (let i = 0; i < 6; i++) {
      const active = document.getElementById(input.getAttribute('aria-activedescendant') ?? '')
      if (active?.textContent?.includes(title)) return active
      key(input, { key: 'ArrowDown' })
    }
    throw new Error(`no result for ${title}`)
  }
  const menu = () => document.querySelector<HTMLElement>('[role="menu"]')
  const item = (label: string) =>
    [...(menu()?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].find((b) => b.textContent === label)!

  it("opens the cursor's album menu with Shift+F10 in the field, queues the album in order, and gives the field the focus back", async () => {
    const playback = fakePlayback()
    const { input } = await search('dyl', playback)
    input.focus()
    cursorOn(input, 'Dylan Moss Live')
    key(input, { key: 'F10', shiftKey: true })
    expect(menu()?.getAttribute('aria-label')).toBe('Album')
    expect(document.activeElement).toBe(item('play next'))
    // ↓ moves through the items, and the palette's cursor stays put.
    const before = input.getAttribute('aria-activedescendant')
    key(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('add to queue'))
    expect(input.getAttribute('aria-activedescendant')).toBe(before)
    await act(async () => {
      item('add to queue').click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(playback.queueTracks).toHaveBeenCalledWith(
      [
        { id: 3, title: "Dylan's Dream" },
        { id: 4, title: 'Highway Blues' },
      ],
      'end',
    )
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('leaves the palette open when Escape closes the menu', async () => {
    const playback = fakePlayback()
    const { input, onClose } = await search('dyl', playback)
    input.focus()
    cursorOn(input, 'Dylan Moss Live')
    key(input, { key: 'ContextMenu' })
    key(document.activeElement!, { key: 'Escape' })
    expect(menu()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input)
  })

  it("opens an album's menu at the pointer on a right-click, and from the cursor row's more", async () => {
    const playback = fakePlayback()
    const { container, input } = await search('dyl', playback)
    const row = cursorOn(input, 'Dylan Moss Live')
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 })
    act(() => {
      row.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(menu()?.getAttribute('aria-label')).toBe('Album')
    // A pointer's menu has nothing highlighted until something's picked.
    expect(document.activeElement).toBe(menu())
    key(menu()!, { key: 'Escape' })

    const more = row.parentElement!.querySelector<HTMLButtonElement>('button[aria-label="More"]')!
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    act(() => more.click())
    expect(more.getAttribute('aria-expanded')).toBe('true')
    act(() => more.click())
    expect(menu()).toBeNull()
    expect(container.isConnected).toBe(true)
  })

  it('queues the album from ⌘↵ in one go, and says so', async () => {
    const playback = fakePlayback()
    const { input } = await search('dyl', playback)
    cursorOn(input, 'Dylan Moss Live')
    key(input, { key: 'Enter', metaKey: true })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(playback.queueTracks).toHaveBeenCalledTimes(1)
    expect([...document.querySelectorAll('[role="status"]')].map((t) => t.textContent)).toContain(
      'added to the queueDylan Moss Live · 2 tracks',
    )
  })
})
