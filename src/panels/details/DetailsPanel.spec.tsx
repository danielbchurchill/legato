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

// #637: what GET /nodes/:id/works says. Bo Johnson produced the record's
// three tracks and played guitar on the first; Dylan Moss's are his own
// unless a test credits him on someone else's.
const work = (id: number, title: string, n: number, roles: string[], roleDetail?: string) => ({
  id,
  title,
  trackNo: n,
  durationMs: n * 60_000,
  roles,
  ...(roleDetail ? { roleDetail } : {}),
})
const LIVE = { id: 2, title: 'Dylan Moss Live', year: 1965, artistId: 1, artistTitle: 'Dylan Moss', coverHash: 'live' }
const works = vi.hoisted(() => ({ personImage: false, elsewhere: false, missing: false }))
function worksFor(id: number) {
  if (works.missing) return null
  if (id === 9) {
    return {
      totals: { tracks: 3, albums: 1, artists: 1 },
      roles: [
        { role: 'producer', count: 3 },
        { role: 'player', count: 1 },
      ],
      albums: [
        {
          release: LIVE,
          tracks: [
            work(3, "Dylan's Dream", 1, ['producer', 'player'], 'guitar'),
            work(4, 'Highway Blues', 2, ['producer']),
            work(5, 'Desolation Lane', 3, ['producer']),
          ],
        },
      ],
      loose: [],
      with: [
        {
          id: 1,
          title: 'Dylan Moss',
          type: 'artist',
          role: 'artist',
          roles: ['artist'],
          count: 3,
          hasImage: true,
          album: { id: 2, title: 'Dylan Moss Live' },
          member: false,
        },
      ],
      hasImage: works.personImage,
      elsewhere: 3,
      sources: ['musicbrainz'],
      years: { from: 1965, to: 1965 },
    }
  }
  if (id === 1) {
    const own = { release: LIVE, tracks: TRACKLIST.map((t, i) => work(t.id, t.title, i + 1, ['artist'])) }
    const theirs = {
      release: { id: 20, title: 'Their Record', year: 1970, artistId: 21, artistTitle: 'Someone Else', coverHash: null },
      tracks: [work(22, 'Guest Spot', 1, ['player'], 'harmonica')],
    }
    return {
      totals: { tracks: works.elsewhere ? 4 : 3, albums: works.elsewhere ? 2 : 1, artists: works.elsewhere ? 1 : 0 },
      roles: [{ role: 'artist', count: 3 }, ...(works.elsewhere ? [{ role: 'player', count: 1 }] : [])],
      albums: works.elsewhere ? [own, theirs] : [own],
      loose: [],
      with: [],
      hasImage: true,
      elsewhere: works.elsewhere ? 1 : 0,
      sources: ['local'],
      years: { from: 1965, to: works.elsewhere ? 1970 : 1965 },
    }
  }
  return null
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
  Object.assign(works, { personImage: false, elsewhere: false, missing: false })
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
            : path.endsWith('/works')
              ? worksFor(id)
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

async function mount(playback: Playback, open: (state: DetailsPanelState) => void, wide = false, parent: HTMLElement = document.body) {
  const container = document.createElement('div')
  parent.appendChild(container)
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
    ['a person', 9, ['tracks', 'works with', 'details'], 'producer · player'],
  ] as const)('gives %s its own, opening on the first', async (_what, id, expected, kind) => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(id))
    expect(tabs(container)).toEqual(expected)
    expect(selectedTab(container)).toBe(expected[0])
    expect(kindLine(container)).toBe(kind)
  })

  it("draws a person's header with no image slot", async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    // No avatar element, and nothing asks for a picture of them.
    expect(container.querySelector('img[src*="/nodes/9/cover"]')).toBeNull()
    expect(title(container)).toBe('Bo Johnson')
    expect(container.querySelector('h2')!.className).toContain('text-display')
    expect(container.querySelector('[data-hero-words] p.mono')?.textContent).toBe('3 tracks · 1 album · 1 artist')
  })
})

describe('a person (#637)', () => {
  it('gives a person with a picture of their own the round photo, and the totals under the name', async () => {
    works.personImage = true
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    const photo = container.querySelector('img[src*="/nodes/9/cover"]')
    expect(photo).not.toBeNull()
    expect(photo!.parentElement!.className).toContain('rounded-full')
    expect(container.querySelector('h2')!.className).toContain('text-title')
    expect(kindLine(container)).toBe('producer · player')
    expect(container.querySelector('[data-hero-words] p.mono')?.textContent).toBe('3 tracks · 1 album · 1 artist')
  })

  it('lists their tracks by album, each with what they did on it', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    const group = container.querySelector('section[aria-label="Dylan Moss Live"]')!
    expect(group.textContent).toContain('Dylan Moss · 1965')
    expect([...group.querySelectorAll('li')].map((li) => li.querySelector('span.text-small')?.textContent)).toEqual([
      'producer · guitar',
      'producer',
      'producer',
    ])
  })

  it('plays everything they worked on, and queues it from more', async () => {
    const playback = fakePlayback(null)
    const { container } = await mount(playback, (s) => s.openNode(9))
    await click(button(container, 'play'))
    expect(playback.playTracks.mock.calls[0][0].map((t: { id: number }) => t.id)).toEqual([3, 4, 5])
    expect(button(container, 'shuffle')).toBeDefined()
    expect(button(container, 'Add to a playlist')).toBeUndefined()
    await click(button(container, 'More'))
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)
    expect(items).toEqual(['play next', 'add to queue', 'play outward from here'])
    await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === 'play next'))
    expect(playback.queueTracks).toHaveBeenCalledWith(
      [
        { id: 3, title: "Dylan's Dream" },
        { id: 4, title: 'Highway Blues' },
        { id: 5, title: 'Desolation Lane' },
      ],
      'next',
    )
  })

  it('lists who they work with, and opens one', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'works with'))
    expect(container.textContent).toContain('artist · on Dylan Moss Live')
    await click(button(container, 'Dylan Mossartist · on Dylan Moss Live3 tracks'))
    expect(title(container)).toBe('Dylan Moss')
  })

  it('shows their totals, roles and years in details, with no edit tags', async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'details'))
    expect(container.textContent).toContain('rolesproducer · player')
    expect(container.textContent).toContain('credited1965')
    expect(button(container, 'edit tags')).toBeUndefined()
  })

  it('keeps tracks and details for a person on a server from before /works', async () => {
    works.missing = true
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    expect(tabs(container)).toEqual(['tracks', 'details'])
    // #668: what the node's own lines credit them with.
    expect(kindLine(container)).toBe('producer')
    expect(container.textContent).toContain("Dylan's Dream")
  })

  it("keeps an artist's own tabs until they're credited on someone else's record", async () => {
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(1))
    expect(tabs(container)).toEqual(['albums', 'tracks', 'credits', 'details'])
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''

    works.elsewhere = true
    const again = await mount(fakePlayback(null), (s) => s.openNode(1))
    expect(tabs(again.container)).toEqual(['albums', 'tracks', 'works with', 'credits', 'details'])
    expect(kindLine(again.container)).toBe('artist')
    expect(again.container.querySelector('img[src*="/nodes/1/cover"]')!.parentElement!.className).toContain('rounded-full')
    await click([...again.container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'tracks'))
    expect([...again.container.querySelectorAll('section')].map((g) => g.getAttribute('aria-label'))).toEqual([
      'Dylan Moss Live',
      'Their Record',
    ])
    expect(again.container.textContent).toContain('harmonica')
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
      // #640
      'play outward from here',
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

  // #679: a record label is renamed from its details, as an artist is: its
  // more holds "edit tags", which opens the details tab's editor on its name.
  it("renames a label from more's edit tags, and says first when it merges into another", async () => {
    const LABEL = detail({ id: 7, type: 'label', title: 'Iron Coast', edges: [edge(3, "Dylan's Dream", 'recording', 'released_on', 'in')] })
    details.byId.set(7, LABEL)
    const served = globalThis.fetch
    const posted: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = new URL(url, 'http://test').pathname
        if (path.endsWith('/tag-writes/node/7')) return { ok: true, json: async () => ({ type: 'label', values: { title: 'Iron Coast' } }) }
        if (path.endsWith('/tag-writes') && init?.method === 'POST') {
          posted.push(JSON.parse(String(init.body)))
          const dry = { noop: false, editId: 40, writeIds: [41], fileCount: 1, formats: ['FLAC'], skipped: [], merge: { id: 8, title: 'Iron Coast Records' } }
          return { ok: true, json: async () => dry }
        }
        return served(url, init)
      }),
    )
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(7))
    // A label has no art, so no image slot: its name in text-display.
    expect(container.querySelector('.size-\\[96px\\]')).toBeNull()
    expect(container.querySelector('h2')!.className).toContain('text-display')
    expect(kindLine(container)).toBe('label')
    await click(button(container, 'More'))
    const menu = document.querySelector('[role="menu"]')!
    expect(menu.getAttribute('aria-label')).toBe('Label')
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual(['edit tags'])
    await click([...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => b.textContent === 'edit tags'))
    expect(selectedTab(container)).toBe('details')

    // The form starts from the label's own name.
    const field = container.querySelector<HTMLInputElement>('input[aria-label="name"]')!
    expect(field.value).toBe('Iron Coast')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(field, 'Iron Coast Records')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(button(container, 'Review change'))
    expect(posted).toEqual([{ nodeId: 7, changes: { name: 'Iron Coast Records' } }])
    expect(container.textContent).toContain('A label called Iron Coast Records already exists, so this merges into it')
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

// #674: the playing track's cover opens at the panel's full content width
// and collapses into the header every other node keeps as the tab scrolls.
describe("the playing track's full-width cover", () => {
  const coverSlot = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-hero-cover]')!
  const header = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-hero]')!.parentElement!
  const words = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-hero-words]')!
  const scroller = (container: HTMLElement) => container.querySelector<HTMLElement>('.scrollbar-none')!
  const room = (container: HTMLElement) => scroller(container).firstElementChild!.firstElementChild as HTMLElement
  const scrollTo = (container: HTMLElement, top: number) =>
    act(() => {
      scroller(container).scrollTop = top
      scroller(container).dispatchEvent(new Event('scroll'))
    })

  // jsdom lays nothing out: the default panel's 336px inside, a 600px tab
  // and 72px of words (a one-line title).
  function layOut() {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(336)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(72)
  }
  afterEach(() => vi.restoreAllMocks())

  // The panel's frame, which takes the cover colour's wash (App.tsx).
  function surface() {
    const el = document.createElement('div')
    el.setAttribute('role', 'complementary')
    document.body.appendChild(el)
    return el
  }

  it('lays the full-size image over the small one, and leaving for the album keeps the small one', async () => {
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying())
    const [small, full] = [...coverSlot(container).querySelectorAll('img')]
    expect(small.getAttribute('src')).toContain('/nodes/2/cover?size=thumb')
    expect(full.getAttribute('src')).toContain('/nodes/2/cover?size=full')
    expect(full.getAttribute('alt')).toBe('')

    await click(button(container, 'Dylan Moss Live'))
    expect(title(container)).toBe('Dylan Moss Live')
    expect(coverSlot(container).querySelectorAll('img')).toHaveLength(1)
    expect(coverSlot(container).querySelector('img')).toBe(small)
  })

  it('opens at the full width and collapses into the 96px header, tied to the scroll', async () => {
    layOut()
    const frame = surface()
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying(), false, frame)
    // 336 + 12 + 72 tall, collapsing to 96: 324px of scrolling.
    expect(coverSlot(container).style.width).toBe('336px')
    expect(words(container).style.transform).toBe('translate(0px, 348px)')
    expect(header(container).style.marginBottom).toBe('-324px')
    expect(room(container).style.height).toBe('324px')
    expect(frame.style.getPropertyValue('--details-hero-grow')).toBe('324px')

    scrollTo(container, 100)
    expect(coverSlot(container).style.width).toBe('236px')
    expect(coverSlot(container).style.height).toBe('236px')
    expect(header(container).style.marginBottom).toBe('-224px')
    expect(frame.style.getPropertyValue('--details-hero-grow')).toBe('224px')

    scrollTo(container, 400)
    expect(coverSlot(container).style.width).toBe('96px')
    expect(words(container).style.transform).toBe('translate(108px, 12px)')
    expect(header(container).style.marginBottom).toBe('0px')
    expect(frame.style.getPropertyValue('--details-hero-grow')).toBe('0px')

    scrollTo(container, 0)
    expect(coverSlot(container).style.width).toBe('336px')
  })

  it('opens another tab as collapsed as the last one was', async () => {
    layOut()
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying())
    scrollTo(container, 500)
    await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'credits'))
    expect(selectedTab(container)).toBe('credits')
    expect(scroller(container).scrollTop).toBe(324)
    // The lyrics scroll in an element of their own.
    await click([...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'lyrics'))
    expect(scroller(container).scrollTop).toBe(324)
  })

  it('scrolls the tab from a wheel over the cover', async () => {
    layOut()
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying())
    act(() => {
      coverSlot(container).dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true }))
    })
    expect(scroller(container).scrollTop).toBe(60)
  })

  // A touch-screen laptop: the open cover fills most of the panel.
  const finger = (target: Element, type: string, x: number, y: number, pointerType = 'touch') =>
    act(() => {
      target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType, isPrimary: true, clientX: x, clientY: y }),
      )
    })

  it('scrolls the tab from a finger dragged up or down the cover, following it', async () => {
    layOut()
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying())
    expect(header(container).style.touchAction).toBe('pan-x')
    const cover = coverSlot(container)
    finger(cover, 'pointerdown', 100, 300)
    // Within the slop it could still be a tap.
    finger(cover, 'pointermove', 102, 295)
    expect(scroller(container).scrollTop).toBe(0)
    // A drag from here, without jumping by the slop.
    finger(cover, 'pointermove', 102, 280)
    expect(scroller(container).scrollTop).toBe(0)
    finger(cover, 'pointermove', 104, 180)
    expect(scroller(container).scrollTop).toBe(100)
    finger(cover, 'pointermove', 104, 230)
    expect(scroller(container).scrollTop).toBe(50)
    finger(cover, 'pointerup', 104, 230)
    finger(cover, 'pointermove', 104, 100)
    expect(scroller(container).scrollTop).toBe(50)
  })

  it('leaves a sideways drag to the browser', async () => {
    layOut()
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying())
    const cover = coverSlot(container)
    finger(cover, 'pointerdown', 100, 300)
    finger(cover, 'pointermove', 130, 296)
    finger(cover, 'pointermove', 130, 200)
    finger(cover, 'pointerup', 130, 200)
    expect(scroller(container).scrollTop).toBe(0)
  })

  it("lets a tap press a button, and doesn't press the one a drag ends on", async () => {
    layOut()
    const playback = fakePlayback(4, 'Highway Blues')
    const { container } = await mount(playback, (s) => s.togglePlaying())
    const pause = button(container, 'Pause')!
    finger(pause, 'pointerdown', 40, 500)
    finger(pause, 'pointerup', 40, 500)
    act(() => pause.click())
    expect(playback.pause).toHaveBeenCalledTimes(1)

    finger(pause, 'pointerdown', 40, 500)
    finger(pause, 'pointermove', 40, 470)
    finger(pause, 'pointermove', 40, 440)
    finger(pause, 'pointerup', 40, 440)
    expect(scroller(container).scrollTop).toBe(30)
    act(() => pause.click())
    expect(playback.pause).toHaveBeenCalledTimes(1)
    // Only the drag's own click.
    act(() => pause.click())
    expect(playback.pause).toHaveBeenCalledTimes(2)
  })

  it("scrolls nothing from a mouse drag, or from a finger on another node's header", async () => {
    layOut()
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying())
    finger(coverSlot(container), 'pointerdown', 100, 300, 'mouse')
    finger(coverSlot(container), 'pointermove', 100, 200, 'mouse')
    finger(coverSlot(container), 'pointerup', 100, 200, 'mouse')
    expect(scroller(container).scrollTop).toBe(0)

    await click(button(container, 'Dylan Moss Live'))
    expect(title(container)).toBe('Dylan Moss Live')
    finger(coverSlot(container), 'pointerdown', 100, 300)
    finger(coverSlot(container), 'pointermove', 100, 200)
    finger(coverSlot(container), 'pointerup', 100, 200)
    expect(scroller(container).scrollTop).toBe(0)
  })

  it("leaves any other node's header as it was, with nothing written on it", async () => {
    layOut()
    const frame = surface()
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.openNode(2), false, frame)
    expect(title(container)).toBe('Dylan Moss Live')
    for (const el of [coverSlot(container), header(container), words(container), room(container)])
      expect(el.getAttribute('style')).toBeNull()
    expect(header(container).className).not.toContain('z-[1]')
    expect(coverSlot(container).querySelectorAll('img')).toHaveLength(1)
    expect(frame.getAttribute('style')).toBeNull()

    // A track that isn't the one playing.
    await click(button(container, "Dylan's Dream"))
    expect(title(container)).toBe("Dylan's Dream")
    expect(coverSlot(container).getAttribute('style')).toBeNull()
    expect(coverSlot(container).querySelectorAll('img')).toHaveLength(1)
  })

  it('takes everything it wrote back off when the panel leaves the playing track', async () => {
    layOut()
    const frame = surface()
    const { container } = await mount(fakePlayback(4, 'Highway Blues'), (s) => s.togglePlaying(), false, frame)
    scrollTo(container, 50)
    await click(button(container, 'Dylan Moss Live'))
    expect(title(container)).toBe('Dylan Moss Live')
    for (const el of [coverSlot(container), header(container), words(container), room(container)])
      expect(el.getAttribute('style') || null).toBeNull()
    expect(scroller(container).parentElement!.getAttribute('style') || null).toBeNull()
    expect(frame.getAttribute('style') || null).toBeNull()
  })
})

describe('the wide panel', () => {
  it('draws a 120px cover, where the narrow one has 96', async () => {
    const narrow = await mount(fakePlayback(null), (s) => s.openNode(2))
    expect(narrow.container.querySelector('[data-hero-cover]')!.className).toContain('size-[96px]')
    act(() => root!.unmount())
    const wide = await mount(fakePlayback(null), (s) => s.openNode(2), true)
    expect(wide.container.querySelector('[data-hero-cover]')!.className).toContain('size-[120px]')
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
    expect(items()).toEqual([
      'play next',
      'add to queue',
      'add to playlist',
      'play outward from here',
      'edit tags',
      'change cover',
      'release placement',
    ])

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
    expect(items()).toEqual(['play outward from here', 'edit tags'])
  })

  it("ends a person's more with release placement while they're placed", async () => {
    resetPlacementsForTest()
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    // The header's own more is 32px; a list's row menus are smaller.
    const headerMore = () =>
      [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="More"]')].find((b) => b.style.width === '32px')
    await click(headerMore())
    expect(items()).toEqual(['play next', 'add to queue', 'play outward from here'])
    await click(headerMore())

    await act(async () => {
      await placeNodes([{ id: 9, x: 0, y: 0 }])
    })
    await settle()
    await click(headerMore())
    expect(document.querySelector('[role="menu"]')!.getAttribute('aria-label')).toBe('Person')
    expect(items()).toEqual(['play next', 'add to queue', 'play outward from here', 'release placement'])
  })

  it('gives a person on a server from before /works a more with play outward, and release placement while placed', async () => {
    resetPlacementsForTest()
    works.missing = true
    const { container } = await mount(fakePlayback(null), (s) => s.openNode(9))
    const headerMore = () =>
      [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="More"]')].find((b) => b.style.width === '32px')
    // Play outward walks the map's own graph, so it needs nothing new of
    // the server (#640).
    await click(headerMore())
    expect(items()).toEqual(['play outward from here'])
    await click(headerMore())

    await act(async () => {
      await placeNodes([{ id: 9, x: 0, y: 0 }])
    })
    await settle()
    await click(headerMore())
    expect(items()).toEqual(['play outward from here', 'release placement'])
  })
})
