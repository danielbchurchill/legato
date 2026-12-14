// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import { ToastProvider } from '../ui/Toast'
import type { Edge, NodeDetail } from '../panels/useNodeDetail'
import type { usePlayback } from '../playback/usePlayback'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The node as GET /nodes/:id sends it, by id.
const details = vi.hoisted(() => ({ byId: new Map<number, NodeDetail>() }))

vi.mock('../panels/useNodeDetail', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../panels/useNodeDetail')>()
  return {
    ...actual,
    useNodeDetail: (id: number | null) => ({ node: id == null ? null : (details.byId.get(id) ?? null), reload: () => undefined }),
  }
})

import { DetailsPage, type DetailsPageProps } from './PhoneNode'

type Playback = ReturnType<typeof usePlayback>

const edge = (other_id: number, other_title: string, other_type: string, type: string, direction: 'in' | 'out'): Edge => ({
  id: other_id * 100,
  type,
  source: 'tags',
  label: null,
  note: null,
  direction,
  other_id,
  other_title,
  other_type,
})

function detail(patch: Partial<NodeDetail> & Pick<NodeDetail, 'id' | 'type' | 'title'>): NodeDetail {
  return {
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
    ...patch,
  }
}

const ALBUM = detail({ id: 2, type: 'release', title: 'Dylan Moss Live', edges: [edge(1, 'Dylan Moss', 'artist', 'performed_by', 'out')] })
const trackOf = (id: number, title: string) =>
  detail({
    id,
    type: 'recording',
    title,
    recording: { canonical_duration_ms: 27_000 },
    edges: [edge(1, 'Dylan Moss', 'artist', 'performed_by', 'out'), edge(2, 'Dylan Moss Live', 'release', 'appears_on', 'out')],
  })
const TRACK = trackOf(3, "Dylan's Dream")
const NEXT = trackOf(4, 'Highway Blues')
const ARTIST = detail({
  id: 1,
  type: 'artist',
  title: 'Dylan Moss',
  releases: [{ id: 2, title: 'Dylan Moss Live', yearMin: '1966', trackCount: 2, totalDurationMs: 75_000 } as unknown as NodeDetail['releases'][number]],
})
const PERSON = detail({
  id: 5,
  type: 'credit',
  title: 'Dylan Hart',
  edges: [edge(3, "Dylan's Dream", 'recording', 'produced_by', 'in'), edge(4, 'Highway Blues', 'recording', 'performed_credit', 'in')],
})

// #679: a record label, which put out both tracks on Dylan Moss Live.
const LABEL = detail({
  id: 7,
  type: 'label',
  title: 'Iron Coast Records',
  edges: [edge(3, "Dylan's Dream", 'recording', 'released_on', 'in'), edge(4, 'Highway Blues', 'recording', 'released_on', 'in')],
})
const line = (id: number, from: number, to: number, type: string) => ({ id, from_node: from, to_node: to, type, source: 'local', label: null, note: null })

// GET /nodes/5/works (W04, #637).
const WORKS = {
  totals: { tracks: 2, albums: 1, artists: 1 },
  roles: [
    { role: 'producer', count: 2 },
    { role: 'player', count: 1 },
  ],
  albums: [
    {
      release: { id: 2, title: 'Dylan Moss Live', year: 1966, artistId: 1, artistTitle: 'Dylan Moss', coverHash: null },
      tracks: [
        { id: 3, title: "Dylan's Dream", trackNo: 1, durationMs: 27_000, roles: ['producer'] },
        { id: 4, title: 'Highway Blues', trackNo: 2, durationMs: 48_000, roles: ['producer', 'player'], roleDetail: 'guitar' },
      ],
    },
  ],
  loose: [],
  with: [{ id: 1, title: 'Dylan Moss', type: 'artist', role: 'artist', roles: ['artist'], count: 2, hasImage: false, album: null, member: false }],
  hasImage: false,
  elsewhere: 0,
  sources: [],
  years: { from: 1966, to: 1966 },
}

const graph: GraphData = {
  nodes: [],
  edges: [line(1, 3, 2, 'appears_on'), line(2, 4, 2, 'appears_on'), line(3, 3, 7, 'released_on'), line(4, 4, 7, 'released_on')] as never,
  loading: false,
  refetch: async () => undefined,
  byId: new Map([
    [3, { id: 3, title: "Dylan's Dream", canonical_duration_ms: 27_000 }],
    [4, { id: 4, title: 'Highway Blues', canonical_duration_ms: 48_000 }],
  ] as never),
}

const roots: Root[] = []

beforeEach(() => {
  details.byId = new Map([ALBUM, TRACK, NEXT, ARTIST, PERSON, LABEL].map((n) => [n.id, n]))
  // jsdom lays nothing out: the tabs' indicator watches for nothing.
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
      const tracklist = [
        { id: 3, title: "Dylan's Dream", track_no: 1, canonical_duration_ms: 27_000 },
        { id: 4, title: 'Highway Blues', track_no: 2, canonical_duration_ms: 48_000 },
      ]
      const body = path.endsWith('/2/summary')
        ? { kind: 'release', tracks: 2, totalDurationMs: 75_000, releaseDate: '1966-05-16' }
        : path.endsWith('/2/tracklist')
          ? tracklist
          : /\/[34]\/summary$/.test(path)
            ? { kind: 'recording', trackNo: 1, durationMs: 27_000, releaseDate: '1966-05-16' }
            : path.endsWith('/1/credits') || path.endsWith('/2/credits')
              ? { tracks: [3, 4], people: [] }
              : path.endsWith('/credits')
                ? { tracks: [], people: [] }
                : path.endsWith('/summary')
                  ? { kind: 'other' }
                  : path.endsWith('/5/works')
                    ? WORKS
                    : path.endsWith('/lyrics')
                    ? { found: false, plainLyrics: null, syncedLyrics: null, instrumental: false }
                    : path.endsWith('/playlists')
                      ? []
                      : null
      return { ok: body != null, json: async () => body }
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
    currentTitle: playing != null ? (details.byId.get(playing)?.title ?? 'Something') : null,
    problem: null,
    shuffled: false,
    upNext: [],
    queueSource: { kind: 'release', nodeId: 2 },
    status: { currentRecordingNodeId: playing, playing: true, positionMs: 4_000, currentDurationMs: 27_000, currentFileId: null, streaming: false },
    playAlbum: vi.fn(async () => undefined),
    playNode: vi.fn(async () => undefined),
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({ placed: where, count: tracks.length })),
    seek: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    next: vi.fn(async () => undefined),
    previous: vi.fn(async () => undefined),
    clearUpNext: vi.fn(async () => undefined),
    toggleShuffle: vi.fn(async () => undefined),
  } as unknown as Playback
}

type Props = Partial<DetailsPageProps> & { nodeId: number | null }

function page(props: Props): DetailsPageProps {
  return {
    follows: false,
    back: 'Library',
    visible: true,
    playback: fakePlayback(),
    repeatMode: 'off',
    onCycleRepeat: () => undefined,
    onShuffleLibrary: () => undefined,
    onShowOnMap: () => undefined,
    onBack: () => undefined,
    onOpenNode: () => undefined,
    onVisit: () => undefined,
    onTitle: () => undefined,
    onOpenHistory: () => undefined,
    ...props,
  }
}

const tree = (props: DetailsPageProps) =>
  createElement(ToastProvider, null, createElement(GraphDataContext.Provider, { value: graph }, createElement(DetailsPage, props)))

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function render(props: Props) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(tree(page(props))))
  await settle()
  return {
    container,
    rerender: async (next: Props) => {
      await act(async () => root.render(tree(page(next))))
      await settle()
    },
  }
}

const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  )
const tabs = (root: ParentNode) => [...root.querySelectorAll('[role="tab"]')].map((t) => t.textContent)
const selectTab = (root: ParentNode, name: string) =>
  act(() => [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent === name)!.click())

describe('the details page on the phone', () => {
  it('heads an album as PhoneAlbum draws it: crumbs, the 88px cover, kind, title, byline, the actions and the tabs', async () => {
    const { container } = await render({ nodeId: 2 })
    expect(container.querySelector('h1')?.textContent).toBe('Dylan Moss Live')
    expect(container.textContent).toContain('album · 1966')
    // The artist is the album's one crumb, and its byline.
    const crumbs = container.querySelector('nav[aria-label="Where this is"]')!
    expect(crumbs.textContent).toBe('Dylan Moss')
    expect(container.querySelector('.size-\\[88px\\]')).not.toBeNull()
    expect(button(container, 'play')!.className).toContain('h-[44px]')
    expect(button(container, 'shuffle')).toBeDefined()
    expect(button(container, 'Add to favourites')).toBeDefined()
    expect(button(container, 'Add album to playlist')).toBeDefined()
    expect(button(container, 'Show on the map')).toBeDefined()
    expect(button(container, 'Back to Library')).toBeDefined()
    expect(tabs(container)).toEqual(['tracks', 'credits', 'details'])
  })

  it('lists the tracks in 48px rows under the mono summary, and plays the list from a row', async () => {
    const playback = fakePlayback()
    const { container } = await render({ nodeId: 2, playback })
    expect(container.textContent).toContain('2 tracks · 1:15')
    const row = button(container, 'Play Highway Blues')!.closest('li')!
    expect(row.className).toContain('min-h-[48px]')
    expect(row.textContent).toBe('2Highway Blues0:48')
    act(() => button(container, 'Play Highway Blues')!.click())
    expect(playback.playTracks).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 4 })]), 1, { kind: 'release', nodeId: 2 })
  })

  it('moves in place by a crumb or the byline, and pushes a page for a link in a list', async () => {
    const visited: number[] = []
    const opened: number[] = []
    const { container } = await render({ nodeId: 3, onVisit: (id) => visited.push(id), onOpenNode: (id) => opened.push(id) })
    expect(container.querySelector('nav[aria-label="Where this is"]')!.textContent).toBe('Dylan MossDylan Moss Live')
    act(() => button(container.querySelector('nav')!, 'Dylan Moss Live')!.click())
    const byline = container.querySelector('h1')!.nextElementSibling!
    expect(byline.textContent).toBe('Dylan Moss · Dylan Moss Live')
    act(() => button(byline, 'Dylan Moss')!.click())
    expect(visited).toEqual([2, 1])
    expect(opened).toEqual([])
  })

  it("gives a track that isn't playing its position, a stepper, play and play next, and the desktop's tabs", async () => {
    const visited: number[] = []
    const { container } = await render({ nodeId: 3, onVisit: (id) => visited.push(id) })
    expect(container.textContent).toContain('track 1 of 2 · 1966')
    expect(button(container, 'play next')).toBeDefined()
    expect(tabs(container)).toEqual(['lyrics', 'credits', 'details'])
    expect(button(container, 'Previous track on this album')!.disabled).toBe(true)
    act(() => button(container, 'Next track on this album')!.click())
    expect(visited).toEqual([4])
  })

  it("gives an artist its round photo and its albums as 52px rows with a 44px cover", async () => {
    const opened: number[] = []
    const { container } = await render({ nodeId: 1, onOpenNode: (id) => opened.push(id) })
    expect(tabs(container)).toEqual(['albums', 'tracks', 'credits', 'details'])
    const album = button(container, 'Dylan Moss Live1966 · 2 tracks1:15')!
    expect(album.className).toContain('min-h-[52px]')
    expect(album.querySelector('.size-\\[44px\\]')).not.toBeNull()
    act(() => album.click())
    expect(opened).toEqual([2])
  })

  // #679: a label has no art, so its header is a person's: no image slot,
  // the name in text-display, and what it put out in mono.
  it('heads a record label with no image slot, over what it put out', async () => {
    const { container } = await render({ nodeId: 7 })
    const name = container.querySelector('h1')!
    expect(name.textContent).toBe('Iron Coast Records')
    expect(name.className).toContain('text-display')
    expect(container.textContent).toContain('label')
    expect(container.textContent).toContain('1 album · 2 tracks')
    expect(container.querySelector('.size-\\[88px\\]')).toBeNull()
  })

  it("heads a person with no image slot, the name in text-display over the mono totals, and mounts W04's tabs at the touch size", async () => {
    const playback = fakePlayback()
    const { container } = await render({ nodeId: 5, playback })
    const name = container.querySelector('h1')!
    expect(name.textContent).toBe('Dylan Hart')
    expect(name.className).toContain('text-display')
    expect(container.textContent).toContain('producer · player')
    expect(container.textContent).not.toContain('person')
    expect(container.textContent).toContain('2 tracks · 1 album · 1 artist')
    expect(container.querySelector('.size-\\[88px\\]')).toBeNull()
    expect(tabs(container)).toEqual(['tracks', 'works with', 'details'])
    // Their tracks by album, with what they did on each.
    expect(container.textContent).toContain('producer · guitar')
    // Play takes everything they worked on.
    act(() => button(container, 'play')!.click())
    expect(playback.playTracks).toHaveBeenCalledWith(
      [
        { id: 3, title: "Dylan's Dream" },
        { id: 4, title: 'Highway Blues' },
      ],
      0,
      null,
    )
    selectTab(container, 'works with')
    expect(container.textContent).toContain('Dylan Moss')
    // More is play next and add to queue for all of it.
    act(() => button(container, 'More')!.click())
    expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(['play next', 'add to queue'])
  })

  it('draws the playing track with the transport in its header, and up next first', async () => {
    const { container } = await render({ nodeId: 3, follows: true, playback: fakePlayback(3) })
    expect(tabs(container)).toEqual(['up next', 'lyrics', 'credits', 'details'])
    expect(container.textContent).toContain('playing · track 1 of 2')
    expect(container.querySelector('[role="slider"][aria-label="Seek"]')).not.toBeNull()
    expect(button(container, 'Pause')).toBeDefined()
    expect(button(container, 'Previous track')).toBeDefined()
    // The collapsed strip, for the scroll to bring in (collapseProgress).
    expect(container.querySelector('[role="region"][aria-label="Player"]')).not.toBeNull()
    expect(container.textContent).toContain('playing from Dylan Moss Live')
  })

  it('keeps the playing page on its tab as the track changes', async () => {
    const { container, rerender } = await render({ nodeId: 3, follows: true, playback: fakePlayback(3) })
    selectTab(container, 'credits')
    await rerender({ nodeId: 4, follows: true, playback: fakePlayback(4) })
    expect(container.querySelector('h1')!.textContent).toBe('Highway Blues')
    expect(container.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('credits')
  })

  it('keeps the tab through the stepper, and a pinned page shows its own node whatever plays', async () => {
    const { container, rerender } = await render({ nodeId: 3 })
    selectTab(container, 'credits')
    act(() => button(container, 'Next track on this album')!.click())
    await rerender({ nodeId: 4 })
    expect(container.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('credits')
    // A track starting doesn't move a pinned page; it only draws the
    // transport while its own node is the one playing.
    await rerender({ nodeId: 4, playback: fakePlayback(3) })
    expect(container.querySelector('h1')!.textContent).toBe('Highway Blues')
    expect(container.querySelector('[role="slider"]')).toBeNull()
  })

  it('opens the editor on the details tab from "edit tags" in more', async () => {
    const { container } = await render({ nodeId: 2 })
    act(() => button(container, 'More')!.click())
    const edit = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === 'edit tags')
    expect(edit).toBeDefined()
    act(() => edit!.click())
    expect(container.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('details')
  })

  // #670: a sixth 44px button doesn't fit the transport row at 320px wide,
  // so the playing track's stop is in more, after the queue's own items.
  it('has stop in more on the playing track, and in no transport row', async () => {
    const playback = { ...fakePlayback(3), stop: vi.fn(async () => undefined) } as Playback
    const { container } = await render({ nodeId: 3, follows: true, playback })
    expect(button(container, 'Stop')).toBeUndefined()
    act(() => button(container, 'More')!.click())
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const labels = items.map((item) => item.textContent)
    expect(labels.indexOf('stop')).toBeGreaterThan(labels.indexOf('add to queue'))
    expect(labels.indexOf('stop')).toBe(labels.indexOf('edit tags') - 1)
    act(() => items.find((item) => item.textContent === 'stop')!.click())
    expect(playback.stop).toHaveBeenCalledOnce()
  })

  it('has no stop in more on a track that is not the one playing', async () => {
    const { container } = await render({ nodeId: 4, playback: fakePlayback(3) })
    act(() => button(container, 'More')!.click())
    expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).not.toContain('stop')
  })
})
