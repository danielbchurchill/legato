// @vitest-environment jsdom
//
// Legato v4 (#635): the one details panel. The playing track follows
// playback and a pinned node doesn't; the playing chip; each node's tabs;
// an album and its track as one place, the cover the same element; back,
// forward and the stepper; and what v2's details did that it still does
// (#451's byline, #588's menus, #357's named queues).
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../../canvas/graphContext'
import type { GraphNode } from '../../canvas/useGraphData'
import type { usePlayback } from '../../playback/usePlayback'
import { ToastProvider } from '../../ui/Toast'
import type { Edge, FileRow, NodeDetail } from '../useNodeDetail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The node as GET /nodes/:id sends it, by id.
const details = vi.hoisted(() => ({ byId: new Map<number, unknown>() }))

vi.mock('../useNodeDetail', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../useNodeDetail')>()
  return {
    ...actual,
    useNodeDetail: (id: number | null) => ({ node: id == null ? null : (details.byId.get(id) ?? null), reload: () => undefined }),
  }
})

import { DetailsPanel } from './DetailsPanel'
import { placeNodes, resetPlacementsForTest } from '../../canvas/placed'
import { useDetailsPanel, type DetailsPanelState } from './useDetailsPanel'

type Playback = ReturnType<typeof usePlayback>

const edge = (other_id: number, other_title: string, other_type: string, type: string, direction: 'in' | 'out' = 'out'): Edge => ({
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

const file = (n: number): FileRow => ({
  id: 100 + n,
  file_path: `/music/Dylan Moss/Dylan Moss Live/0${n}.flac`,
  format: 'flac',
  bitrate: 900_000,
  track_no: n,
  bpm: null,
  label: null,
  release_date: '1965',
  release_type: 'Album',
})

const ARTIST = detail({
  id: 1,
  type: 'artist',
  title: 'Dylan Moss',
  releases: [{ id: 2, title: 'Dylan Moss Live', trackCount: 3, totalDurationMs: 360_000, yearMin: 1965, yearMax: 1965 }],
})
// A record names its artist only through the graph's subtitle.
const ALBUM = detail({ id: 2, type: 'release', title: 'Dylan Moss Live' })
const track = (id: number, title: string, n: number) =>
  detail({
    id,
    type: 'recording',
    title,
    recording: { canonical_duration_ms: n * 60_000 },
    files: [file(n)],
    edges: [edge(1, 'Dylan Moss', 'artist', 'performed_by'), edge(2, 'Dylan Moss Live', 'release', 'appears_on')],
  })
const TRACKS = [track(3, "Dylan's Dream", 1), track(4, 'Highway Blues', 2), track(5, 'Desolation Lane', 3)]
const PERSON = detail({ id: 9, type: 'credit', title: 'Bo Johnson', edges: [edge(3, "Dylan's Dream", 'recording', 'produced_by', 'in')] })
const TRACKLIST = TRACKS.map((t, i) => ({ id: t.id, title: t.title, track_no: i + 1, canonical_duration_ms: (i + 1) * 60_000 }))

const graphNodes = [
  { id: 1, type: 'artist', title: 'Dylan Moss', subtitle: null },
  { id: 9, type: 'credit', title: 'Bo Johnson', subtitle: null },
  { id: 2, type: 'release', title: 'Dylan Moss Live', subtitle: 'Dylan Moss' },
  ...TRACKLIST.map((t) => ({
    id: t.id,
    type: 'recording',
    title: t.title,
    subtitle: 'Dylan Moss',
    canonical_duration_ms: t.canonical_duration_ms,
  })),
] as unknown as GraphNode[]
const graph: GraphData = {
  nodes: graphNodes,
  edges: [],
  loading: false,
  refetch: async () => undefined,
  byId: new Map(graphNodes.map((n) => [n.id, n])),
}

function summaryFor(id: number) {
  if (id === 1) return { kind: 'artist', releases: 1, tracks: 3 }
  if (id === 2) return { kind: 'release', tracks: 3, totalDurationMs: 360_000, releaseDate: '1965-08-30' }
  const t = TRACKS.find((x) => x.id === id)
  return t
    ? { kind: 'recording', trackNo: t.files[0].track_no, durationMs: t.recording!.canonical_duration_ms, releaseDate: '1965' }
    : { kind: 'other' }
}

beforeEach(() => {
  details.byId = new Map([ARTIST, ALBUM, PERSON, ...TRACKS].map((n) => [n.id, n]))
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
      const id = Number(path.match(/\/nodes\/(\d+)/)?.[1])
      const body = path.endsWith('/2/tracklist')
        ? TRACKLIST
        : path.endsWith('/credits')
          ? { tracks: [3, 4, 5], people: [{ id: 9, title: 'Bo Johnson', type: 'credit', role: 'producer', count: 3 }] }
          : path.endsWith('/summary')
            ? summaryFor(id)
            : /\/nodes\/\d+$/.test(path)
              ? (details.byId.get(id) ?? null)
              : null
      return { ok: body != null, json: async () => body }
    }),
  )
})

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

type FakePlayback = Playback &
  Record<'playTracks' | 'playAlbum' | 'playNode' | 'queueTracks' | 'pause' | 'resume', ReturnType<typeof vi.fn>>

function fakePlayback(playing: number | null, title = ''): FakePlayback {
  return {
    status: {
      playing: playing != null,
      positionMs: 0,
      currentRecordingNodeId: playing,
      currentFileId: null,
      currentDurationMs: null,
      streaming: false,
      volume: 1,
    },
    currentTitle: playing != null ? title : null,
    queueBusy: false,
    upNext: [],
    queueSource: null,
    playTracks: vi.fn(async () => undefined),
    playAlbum: vi.fn(async () => undefined),
    playNode: vi.fn(async () => undefined),
    queueTracks: vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({ placed: where, count: tracks.length })),
    pause: vi.fn(),
    resume: vi.fn(),
    next: vi.fn(async () => undefined),
    clearUpNext: vi.fn(async () => undefined),
    moveUpNext: vi.fn(async () => undefined),
    removeUpNext: vi.fn(async () => undefined),
  } as unknown as FakePlayback
}

const panel = { current: null as unknown as DetailsPanelState }
const onShowOnMap = vi.fn()
const onOpenHistory = vi.fn()

function Harness({ playback, wide }: { playback: Playback; wide: boolean }) {
  const state = useDetailsPanel(playback.status.currentRecordingNodeId, playback.currentTitle != null)
  panel.current = state
  return state.open
    ? createElement(DetailsPanel, { panel: state, playback, wide, onShuffleLibrary: () => undefined, onShowOnMap, onOpenHistory })
    : null
}

function frame(children: ReactNode) {
  return createElement(ToastProvider, null, createElement(GraphDataContext.Provider, { value: graph }, children))
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  })

async function mount(playback: Playback, open: (state: DetailsPanelState) => void, wide = false) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(frame(createElement(Harness, { playback, wide }))))
  act(() => open(panel.current))
  await settle()
  const rerender = async (next: Playback) => {
    act(() => root!.render(frame(createElement(Harness, { playback: next, wide }))))
    await settle()
  }
  return { container, rerender }
}

const title = (container: HTMLElement) => container.querySelector('h2')?.textContent
const tabs = (container: HTMLElement) => [...container.querySelectorAll('[role="tab"]')].map((t) => t.textContent)
const selectedTab = (container: HTMLElement) => container.querySelector('[role="tab"][aria-selected="true"]')?.textContent
const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  )
const crumbs = (container: HTMLElement) =>
  [...(container.querySelector('[data-crumbs]')?.querySelectorAll('button, span[title]') ?? [])].map((c) => c.textContent)
const kindLine = (container: HTMLElement) => container.querySelector('[data-hero-words] > div')?.textContent
const chip = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('button[aria-label^="Back to the playing track"]')
const click = async (el: HTMLElement | null | undefined) => {
  expect(el).toBeTruthy()
  act(() => el!.click())
  await settle()
}

describe('the playing track', () => {
  it('follows playback, leading with up next and a pause circle, with no chip', async () => {
    const { container, rerender } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying())
    expect(title(container)).toBe('Highway Blues')
    expect(tabs(container)).toEqual(['up next', 'lyrics', 'credits', 'details'])
    expect(kindLine(container)).toBe('playing · track 2 of 3')
    expect(button(container, 'Pause')).toBeDefined()
    expect(chip(container)).toBeNull()

    await rerender(fakePlayback(5, 'Desolation Lane'))
    expect(title(container)).toBe('Desolation Lane')
    expect(kindLine(container)).toBe('playing · track 3 of 3')
  })

  it('heads up next with where the queue came from', async () => {
    const playback = fakePlayback(4, 'Highway Blues')
    Object.assign(playback, {
      queueSource: { kind: 'release', nodeId: 2 },
      upNext: [{ recordingNodeId: 5, title: 'Desolation Lane', durationMs: 180_000 }],
    })
    const { container, rerender } = await mount(playback, (s) => s.togglePlaying())
    expect(container.textContent).toContain('playing from Dylan Moss Live')
    // A session replayed from History (#642), started a minute ago.
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    await rerender(
      Object.assign(fakePlayback(4, 'Highway Blues'), { queueSource: { kind: 'session', sessionId: startedAt }, upNext: playback.upNext }),
    )
    expect(container.textContent).toMatch(/replaying (tonight|this morning|this afternoon)/)
  })

  it("keeps the tab it's on as the track changes", async () => {
    const { container, rerender } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying())
    await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'credits'))
    await rerender(fakePlayback(5, 'Desolation Lane'))
    expect(selectedTab(container)).toBe('credits')
  })
})

describe('a node the panel is pinned to', () => {
  it('stays while the music moves on, with the playing chip back to it', async () => {
    const { container, rerender } = await mount(fakePlayback(3, "Dylan's Dream"), (s) => s.openNode(5))
    expect(title(container)).toBe('Desolation Lane')
    expect(tabs(container)).toEqual(['lyrics', 'credits', 'details'])
    expect(kindLine(container)).toBe('track 3 of 3 · 1965')
    expect(button(container, 'play')).toBeDefined()
    expect(button(container, 'play next')).toBeDefined()

    await rerender(fakePlayback(4, 'Highway Blues'))
    expect(title(container)).toBe('Desolation Lane')
    expect(chip(container)?.getAttribute('aria-label')).toBe('Back to the playing track, Highway Blues')
    expect(chip(container)?.textContent).toBe('playing')

    await click(chip(container))
    expect(title(container)).toBe('Highway Blues')
    expect(panel.current.focus).toEqual({ kind: 'playing' })
    expect(chip(container)).toBeNull()
  })

  it('shows no chip while nothing plays', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2))
    expect(title(container)).toBe('Dylan Moss Live')
    expect(chip(container)).toBeNull()
  })
})

describe("each node's tabs", () => {
  it.each([
    ['an album', 2, ['tracks', 'credits', 'details'], 'album · 1965'],
    ['an artist', 1, ['albums', 'tracks', 'credits', 'details'], 'artist'],
    ['a person', 9, ['tracks', 'details'], 'producer'],
  ] as const)('gives %s its own, opening on the first', async (_what, id, expected, kind) => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(id))
    expect(tabs(container)).toEqual(expected)
    expect(selectedTab(container)).toBe(expected[0])
    expect(kindLine(container)).toBe(kind)
  })

  it("draws a person's header with no image slot", async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    expect(container.querySelector('img')).toBeNull()
    expect(title(container)).toBe('Bo Johnson')
  })
})

describe('an album and its track, as one place', () => {
  it('keeps the very same cover element going in, and back out to the tracks tab', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2))
    expect(crumbs(container)).toEqual(['Dylan Moss'])
    const cover = container.querySelector('img')!
    expect(cover.getAttribute('src')).toContain('/nodes/2/cover')

    // A track's title in the list is a link: it opens the track here.
    await click(button(container, 'Highway Blues'))
    expect(title(container)).toBe('Highway Blues')
    expect(crumbs(container)).toEqual(['Dylan Moss', 'Dylan Moss Live'])
    expect(container.querySelector('img')).toBe(cover)

    await click(button(container, 'Back'))
    expect(title(container)).toBe('Dylan Moss Live')
    expect(selectedTab(container)).toBe('tracks')
    expect(container.querySelector('img')).toBe(cover)
    expect(crumbs(container)).toEqual(['Dylan Moss'])

    await click(button(container, 'Forward'))
    expect(title(container)).toBe('Highway Blues')
    expect(container.querySelector('img')).toBe(cover)
  })

  it('opens the album and the artist from the crumbs and the byline', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(3))
    const byline = container.querySelector('[data-hero-words] p')!
    expect(byline.textContent).toBe('Dylan Moss · Dylan Moss Live')
    await click(button(byline, 'Dylan Moss Live'))
    expect(title(container)).toBe('Dylan Moss Live')
    // The album's artist, found by name: a record has no edge to them.
    await click(button(container.querySelector('[data-crumbs]')!, 'Dylan Moss'))
    expect(title(container)).toBe('Dylan Moss')
    expect(container.querySelector('[data-crumbs]')).toBeNull()
  })

  it('steps to the next and previous track on the album, keeping the tab', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(4))
    await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'details'))
    await click(button(container, 'Next track on this album'))
    expect(title(container)).toBe('Desolation Lane')
    expect(selectedTab(container)).toBe('details')
    expect(button(container, 'Next track on this album')!.disabled).toBe(true)
    await click(button(container, 'Previous track on this album'))
    await click(button(container, 'Previous track on this album'))
    expect(title(container)).toBe("Dylan's Dream")
    expect(button(container, 'Previous track on this album')!.disabled).toBe(true)
  })

  it('has back and forward as buttons in the tab order, disabled with nowhere to go', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2))
    const back = button(container, 'Back')!
    const forward = button(container, 'Forward')!
    expect([back.type, forward.type]).toEqual(['button', 'button'])
    expect(back.disabled && forward.disabled).toBe(true)
    await click(button(container, 'Highway Blues'))
    expect(button(container, 'Back')!.disabled).toBe(false)
    expect(button(container, 'Back')!.tabIndex).toBe(0)
  })
})

describe("what v2's details did, in the panel", () => {
  it("plays from a track's number, in the album's order and named for it", async () => {
    const playback = fakePlayback(null)
    const { container } = await mount(playback, (s) => s.openNode(2))
    await click(button(container, 'Play Highway Blues'))
    expect(playback.playTracks).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 3 })]), 1, {
      kind: 'release',
      nodeId: 2,
    })
  })

  it("marks the playing track in its album's list", async () => {
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.openNode(2))
    const row = container.querySelector('li[aria-current="true"]')!
    expect(row.textContent).toContain('Highway Blues')
    expect(row.className).toContain('bg-[var(--color-wash-2)]')
    expect(button(row, 'Highway Blues')!.className).toContain('text-[var(--color-accent)]')
  })

  it("opens a track's row menu from a right-click, without playing it (#588)", async () => {
    const playback = fakePlayback(null)
    const { container } = await mount(playback, (s) => s.openNode(2))
    const row = [...container.querySelectorAll('li')].find((li) => li.textContent?.includes('Highway Blues'))!
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })
    act(() => {
      row.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    const menu = document.querySelector('[role="menu"]')!
    expect(menu.getAttribute('aria-label')).toBe('Track')
    expect(playback.playTracks).not.toHaveBeenCalled()
  })

  it("puts the album's own menu behind more, with edit tags and change cover after the shared items", async () => {
    const playback = fakePlayback(null)
    const { container } = await mount(playback, (s) => s.openNode(2))
    await click(button(container, 'More'))
    const menu = document.querySelector('[role="menu"]')!
    expect(menu.getAttribute('aria-label')).toBe('Album')
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual([
      'play next',
      'add to queue',
      'add to playlist',
      'edit tags',
      'change cover',
    ])
    await click([...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => b.textContent === 'add to queue'))
    expect(playback.queueTracks).toHaveBeenCalledWith(
      TRACKLIST.map((t) => ({ id: t.id, title: t.title })),
      'end',
    )
  })

  it("opens the details tab from more's edit tags", async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2))
    await click(button(container, 'More'))
    await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => b.textContent === 'edit tags'))
    expect(selectedTab(container)).toBe('details')
  })

  it("plays an artist's tracks as a queue named for them, and shuffles them the same way (#357)", async () => {
    const playback = fakePlayback(null)
    const { container } = await mount(playback, (s) => s.openNode(1))
    await click(button(container, 'play'))
    expect(playback.playTracks).toHaveBeenLastCalledWith(
      [
        { id: 3, title: "Dylan's Dream" },
        { id: 4, title: 'Highway Blues' },
        { id: 5, title: 'Desolation Lane' },
      ],
      0,
      { kind: 'artist', nodeId: 1, name: 'Dylan Moss' },
    )
    await click(button(container, 'shuffle'))
    expect(playback.playTracks).toHaveBeenLastCalledWith(expect.any(Array), 0, { kind: 'artist', nodeId: 1, name: 'Dylan Moss' })
  })

  it('shows a node on the map from the target', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2))
    await click(button(container, 'Show on the map'))
    expect(onShowOnMap).toHaveBeenCalledWith(2)
  })

  it('closes from its own close button', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2))
    await click(button(container, 'Close the panel'))
    expect(panel.current.open).toBe(false)
    expect(container.querySelector('h2')).toBeNull()
  })
})

describe("a track's details tab with play counts (#642)", () => {
  it('leads with plays and when last played, lists the recent plays, and opens all history', async () => {
    const recent = ['2026-12-07T21:42:00Z', '2026-12-02T19:15:00Z', '2026-11-28T11:03:00Z']
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const path = new URL(url, 'http://test').pathname
        const id = Number(path.match(/\/nodes\/(\d+)/)?.[1])
        const body = path.endsWith('/2/tracklist')
          ? TRACKLIST
          : path.endsWith('/credits')
            ? { tracks: [3, 4, 5], people: [] }
            : path.endsWith('/summary')
              ? id === 4
                ? { ...summaryFor(4), plays: { count: 31, lastPlayedAt: recent[0], recent }, addedAt: '2026-09-16T10:00:00Z' }
                : summaryFor(id)
              : null
        return { ok: body != null, json: async () => body }
      }),
    )
    onOpenHistory.mockClear()
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(4))
    await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'details'))
    const tiles = [...container.querySelectorAll('dl.grid > div')].map((d) => d.textContent)
    expect(tiles[0]).toBe('31plays')
    expect(tiles[1]).toContain('last played')
    expect(tiles[2]).toContain('added')
    const section = container.querySelector('section[aria-label="Recent plays"]')!
    expect(section.querySelectorAll('li')).toHaveLength(3)
    await click(button(section, 'all history'))
    expect(onOpenHistory).toHaveBeenCalledOnce()
  })

  it('shows no recent plays, and no link, from a server that counts none', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(4))
    await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'details'))
    expect(container.querySelector('section[aria-label="Recent plays"]')).toBeNull()
    expect(button(container, 'all history')).toBeUndefined()
  })
})

describe('the wide panel', () => {
  it('draws a 120px cover, where the narrow one has 96', async () => {
    const narrow = await mount(fakePlayback(null), (s) => s.openNode(2))
    expect(narrow.container.querySelector('img')!.parentElement!.className).toContain('size-[96px]')
    act(() => root!.unmount())
    const wide = await mount(fakePlayback(null), (s) => s.openNode(2), true)
    expect(wide.container.querySelector('img')!.parentElement!.className).toContain('size-[120px]')
  })

  it('lists plays before the length once the server counts them, leaving a track never played blank', async () => {
    const counted = TRACKLIST.map((t, i) => ({ ...t, plays: [12, 0, 3][i] }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const path = new URL(url, 'http://test').pathname
        const id = Number(path.match(/\/nodes\/(\d+)/)?.[1])
        const body = path.endsWith('/2/tracklist')
          ? counted
          : path.endsWith('/credits')
            ? { tracks: [3, 4, 5], people: [] }
            : path.endsWith('/summary')
              ? summaryFor(id)
              : null
        return { ok: body != null, json: async () => body }
      }),
    )
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2), true)
    expect(container.textContent).toContain('plays')
    const plays = [...container.querySelectorAll('li')].map((li) => li.querySelector('.w-\\[40px\\]')?.textContent)
    expect(plays).toEqual(['12', '', '3'])
  })

  it('leaves the plays column out of the narrow panel', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2))
    expect([...container.querySelectorAll('span')].some((s) => s.textContent === 'plays')).toBe(false)
  })
})

// #638: a node someone dragged into place on the map is given back to the
// layout from "more".
describe('release placement', () => {
  afterEach(() => resetPlacementsForTest())
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((b) => b.textContent)

  it("ends an album's more with release placement while it's placed, and releases it", async () => {
    resetPlacementsForTest()
    await placeNodes([{ id: 2, x: 0, y: 0 }])
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(2))
    await click(button(container, 'More'))
    expect(items()).toEqual(['play next', 'add to queue', 'add to playlist', 'edit tags', 'change cover', 'release placement'])

    const fetch = vi.mocked(globalThis.fetch)
    fetch.mockClear()
    await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => b.textContent === 'release placement'))
    const release = fetch.mock.calls.find(([url]) => String(url).endsWith('/layout/release'))!
    expect(release[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ ids: [2] }) })
    // This fake server answers nothing, so it says it couldn't.
    expect(document.body.textContent).toContain("couldn't release it")

    await click(button(container, 'More'))
    expect(items()).not.toContain('release placement')
  })

  it("leaves it out of a node that isn't placed", async () => {
    resetPlacementsForTest()
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(1))
    await click(button(container, 'More'))
    expect(items()).toEqual(['edit tags'])
  })

  it('gives a person a more only while placed, holding release placement alone', async () => {
    resetPlacementsForTest()
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    // The header's own more is 32px; a list's row menus are smaller.
    const headerMore = () =>
      [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="More"]')].find((b) => b.style.width === '32px')
    expect(headerMore()).toBeUndefined()

    await act(async () => {
      await placeNodes([{ id: 9, x: 0, y: 0 }])
    })
    await settle()
    await click(headerMore())
    expect(document.querySelector('[role="menu"]')!.getAttribute('aria-label')).toBe('Person')
    expect(items()).toEqual(['release placement'])
  })
})
