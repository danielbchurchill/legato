// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphEdge, GraphNode } from '../canvas/useGraphData'
import type { usePlayback } from '../playback/usePlayback'
import { ToastProvider } from '../ui/Toast'
import { SearchPalette } from './SearchPalette'
import { registerCommands, type CommandContext } from './commands'
import { readRecentSearches } from './recents'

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
  node(7, 'artist', 'Dylan Quinn'),
  node(8, 'artist', 'Dylan Rhodes'),
  node(9, 'artist', 'Dylan Sands'),
  node(10, 'artist', 'Dylan Tate'),
  node(11, 'artist', 'Dylan Vale'),
  node(12, 'label', 'Dylan Records'),
]
const edges = [
  edge(1, 3, 1, 'performed_by'),
  edge(2, 4, 1, 'performed_by'),
  edge(3, 3, 2, 'appears_on'),
  edge(4, 4, 2, 'appears_on'),
  edge(5, 3, 5, 'mixed_by'),
  edge(6, 4, 6, 'engineered_by'),
  edge(7, 3, 6, 'produced_by'),
  edge(8, 3, 12, 'released_on'),
  edge(9, 4, 12, 'released_on'),
]
const ARTIST_AND_ALBUM = [
  { id: 1, type: 'artist', title: 'Dylan Moss' },
  { id: 2, type: 'release', title: 'Dylan Moss Live' },
]
let searchHits: { id: number; type: string; title: string }[] = ARTIST_AND_ALBUM
let playlistList: { id: number; name: string; track_count: number }[] = []
const graph: GraphData = { nodes, edges, loading: false, refetch: async () => undefined, byId: new Map(nodes.map((n) => [n.id, n])) }

const roots: Root[] = []

beforeEach(() => {
  searchHits = ARTIST_AND_ALBUM
  playlistList = []
  localStorage.clear()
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
            ? playlistList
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
    status: { currentRecordingNodeId: null, playing: false },
    playNode: vi.fn(async () => undefined),
    playAlbum: vi.fn(async () => undefined),
    playPlaylist: vi.fn(async () => undefined),
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({ placed: where, count: tracks.length })),
  } as unknown as Playback
}

type Actions = CommandContext['actions']

function fakeActions(): Actions {
  return {
    setViewMode: vi.fn(),
    openLeft: vi.fn(),
    shuffleLibrary: vi.fn(),
    fitMap: vi.fn(),
    openMapOptions: vi.fn(),
    setTheme: vi.fn(),
    setLayoutLocked: vi.fn(),
  }
}

/* The palette as App.tsx holds it: Lock layout's state is the app's, and
 * running the command changes it there. */
function Harness({
  playback,
  onClose,
  onOpen,
  actions,
}: {
  playback: Playback
  onClose: () => void
  onOpen: (id: number) => void
  actions: Actions
}) {
  const [locked, setLocked] = useState(false)
  const commandContext: Omit<CommandContext, 'topResult'> = {
    viewMode: 'map',
    playingNode: graph.byId.get(4)!,
    selectedNode: null,
    theme: 'dark',
    layoutLocked: locked,
    actions: {
      ...actions,
      setLayoutLocked: (next) => {
        actions.setLayoutLocked(next)
        setLocked(next)
      },
    },
  }
  return createElement(SearchPalette, { onClose, onOpen, onOpenPlaylist: () => undefined, playback, commandContext })
}

function type(input: HTMLInputElement, query: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function search(query: string, playback: Playback, onClose = vi.fn(), { onOpen = vi.fn(), actions = fakeActions() } = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(GraphDataContext.Provider, { value: graph }, createElement(Harness, { playback, onClose, onOpen, actions })),
      ),
    ),
  )
  const input = container.querySelector<HTMLInputElement>('input')!
  type(input, query)
  // Past the search's debounce, and its answer.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
  return { container, input, onClose, onOpen, actions }
}

describe('playing an artist from the search palette', () => {
  it("plays the artist's tracks as a queue named for them (#357)", async () => {
    const playback = fakePlayback()
    const { container, onClose } = await search('dyl', playback)
    const play = container.querySelector<HTMLButtonElement>('button[aria-label="Play Dylan Moss"]')!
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

// #603: each person found says what they did, mixers included, and #668
// names the group "credits", as the Words table does. Legato v4 (#641) has
// no filter chips: a group is opened in place.
describe('credits in the search palette', () => {
  it('labels the group credits, and says what each person did', async () => {
    searchHits = [
      { id: 5, type: 'credit', title: 'Dylan Faders' },
      { id: 6, type: 'credit', title: 'Dylan Desk' },
    ]
    const { container } = await search('dyl', fakePlayback())
    expect([...container.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['credits', 'commands'])
    expect(container.textContent).not.toContain('producers')
    expect(container.textContent).not.toContain('people')
    // Dylan Faders tops it; Dylan Desk is under "credits".
    expect(document.getElementById('search-n5')!.textContent).toContain('Dylan Fadersmixer')
    expect(document.getElementById('search-n6')!.textContent).toContain('Dylan Deskproducer · engineer')
  })

  // #668: one the graph holds no role for is a credit, not a person.
  it('says "credit" for someone whose role the graph does not hold', async () => {
    searchHits = [
      { id: 1, type: 'artist', title: 'Dylan Moss' },
      { id: 99, type: 'credit', title: 'Dylan Unsung' },
    ]
    await search('dyl', fakePlayback())
    expect(document.getElementById('search-n99')!.textContent).toContain('Dylan Unsungcredit')
    expect(document.getElementById('search-n99')!.textContent).not.toContain('person')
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

// #679: record labels, after credits, named first like a person, and with
// nothing to play.
describe('labels in the search palette', () => {
  it('groups labels after credits and says what each put out', async () => {
    searchHits = [
      { id: 1, type: 'artist', title: 'Dylan Moss' },
      { id: 6, type: 'credit', title: 'Dylan Desk' },
      { id: 12, type: 'label', title: 'Dylan Records' },
    ]
    const { container } = await search('dyl', fakePlayback())
    expect([...container.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['credits', 'labels', 'commands'])
    const row = document.getElementById('search-n12')!
    expect(row.textContent).toBe('Dylan Recordslabel · 1 album · 2 tracks')
    // The name leads the row: no cover, and no picture after it.
    expect(row.querySelector('img, [data-cover]')).toBeNull()
    expect(row.firstElementChild?.tagName).toBe('SPAN')
  })

  it('has no play circle when a label is the top result', async () => {
    searchHits = [{ id: 12, type: 'label', title: 'Dylan Records' }]
    const onOpen = vi.fn()
    const { container } = await search('dyl', fakePlayback(), vi.fn(), { onOpen })
    expect(container.textContent).toContain('Dylan Recordslabel · 1 album · 2 tracks')
    expect(container.querySelector('button[aria-label="Play Dylan Records"]')).toBeNull()
    act(() => document.getElementById('search-n12')!.click())
    expect(onOpen).toHaveBeenCalledWith(12)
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

// Legato v4 (#641): commands in the palette.
describe('commands in the search palette', () => {
  // A feature's command about the top result, as the outward path (W07)
  // registers one.
  registerCommands([
    {
      id: 'test.outward',
      title: (ctx) => `Play outward from ${ctx.topResult!.title}`,
      icon: 'pulse',
      when: (ctx) => ctx.topResult != null,
      run: () => undefined,
    },
  ])

  const key = (target: Element, init: KeyboardEventInit) =>
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
    })
  const labels = (container: Element) => [...container.querySelectorAll('h3')].map((h) => h.textContent)
  const commandRows = (container: Element) => [...container.querySelectorAll<HTMLElement>('[id^="search-command-"]')]
  const active = (input: HTMLInputElement) => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')

  it('lists the groups in order, commands last, with a command about the top result', async () => {
    searchHits = [
      { id: 1, type: 'artist', title: 'Dylan Moss' },
      { id: 7, type: 'artist', title: 'Dylan Quinn' },
      { id: 2, type: 'release', title: 'Dylan Moss Live' },
      { id: 3, type: 'recording', title: "Dylan's Dream" },
      { id: 5, type: 'credit', title: 'Dylan Faders' },
    ]
    playlistList = [{ id: 9, name: 'Dylan on Sundays', track_count: 4 }]
    const { container } = await search('dyl', fakePlayback())
    expect(labels(container)).toEqual(['artists', 'albums', 'tracks', 'credits', 'playlists', 'commands'])
    // The top result is a row of its own, labelled in it rather than over it.
    expect(document.getElementById('search-n1')!.textContent).toBe('Dylan Mossartist · 1 album · 2 trackstop result')
    expect(commandRows(container).map((row) => row.textContent)).toEqual(['Play outward from Dylan Moss'])
  })

  it('flips a toggle on Enter and stays open to show it', async () => {
    searchHits = []
    const { input, onClose, actions } = await search('lock', fakePlayback())
    expect(active(input)?.textContent).toBe('Lock layoutoff')
    key(input, { key: 'Enter' })
    expect(actions.setLayoutLocked).toHaveBeenCalledWith(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(active(input)?.textContent).toBe('Lock layouton')
    key(input, { key: 'Enter' })
    expect(actions.setLayoutLocked).toHaveBeenLastCalledWith(false)
    expect(active(input)?.textContent).toBe('Lock layoutoff')
  })

  it('runs any other command on Enter and closes', async () => {
    searchHits = []
    const { input, onClose, actions } = await search('settings', fakePlayback())
    expect(active(input)?.textContent).toContain('Open Settings')
    key(input, { key: 'Enter' })
    expect(actions.openLeft).toHaveBeenCalledWith('settings')
    expect(onClose).toHaveBeenCalled()
  })

  it('runs a command on a click', async () => {
    searchHits = []
    const { container, onClose, actions } = await search('shuffle', fakePlayback())
    act(() => commandRows(container)[0]!.click())
    expect(actions.shuffleLibrary).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('shows four, then all of them from "all commands"', async () => {
    searchHits = []
    const { container, input } = await search('open', fakePlayback())
    expect(commandRows(container)).toHaveLength(4)
    const more = document.getElementById('search-all-commands')!
    expect(more.textContent).toBe('all commands6')
    for (let i = 0; i < 4; i++) key(input, { key: 'ArrowDown' })
    expect(active(input)).toBe(more)
    key(input, { key: 'Enter' })
    expect(commandRows(container)).toHaveLength(6)
    expect(document.getElementById('search-all-commands')).toBeNull()
    // The cursor goes on to the first one it showed.
    expect(active(input)).toBe(commandRows(container)[4])
  })

  it('lists commands alone after ">", and asks the server nothing', async () => {
    const { container } = await search('>', fakePlayback())
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url))
    expect(asked.some((url) => url.includes('/search'))).toBe(false)
    expect(labels(container)).toEqual(['commands'])
    // Every core command that applies on the map, and no command about a top
    // result there isn't.
    expect(commandRows(container).map((row) => row.textContent)).toContain('Go to the library')
    expect(commandRows(container).map((row) => row.textContent)).not.toContain('Go to the map')
    expect(commandRows(container).some((row) => row.textContent?.startsWith('Play outward'))).toBe(false)
    expect(commandRows(container)).toHaveLength(12)
    expect(container.textContent).toContain('commands only')
  })

  it('says when no command matches after ">"', async () => {
    const { container } = await search('> zzz', fakePlayback())
    expect(container.textContent).toContain('No commands match “zzz”')
  })

  it('lists recent searches, then four commands, for an empty query', async () => {
    const { container, input, onOpen } = await search('dyl', fakePlayback())
    key(input, { key: 'Enter' })
    expect(onOpen).toHaveBeenCalledWith(1)
    expect(readRecentSearches().map((item) => item.title)).toEqual(['Dylan Moss'])
    type(input, '')
    expect(labels(container)).toEqual(['recent', 'commands'])
    expect(document.getElementById('search-n1')?.textContent).toContain('Dylan Moss')
    expect(commandRows(container)).toHaveLength(4)
    // Lock layout leads until a command has run on this device.
    expect(commandRows(container)[0]?.textContent).toBe('Lock layoutoff')
  })

  it('opens History from its command', async () => {
    searchHits = []
    const { input, actions, onClose } = await search('history', fakePlayback())
    expect(active(input)?.textContent).toBe('Open History')
    key(input, { key: 'Enter' })
    expect(actions.openLeft).toHaveBeenCalledWith('history')
    expect(onClose).toHaveBeenCalled()
  })

  it('names the new placeholder', async () => {
    const { input } = await search('', fakePlayback())
    expect(input.placeholder).toBe('Search, or run a command')
  })
})

// Legato v4 (#641): the palette's frame, as DeskSearch draws it.
describe("the search palette's frame", () => {
  const key = (target: Element, init: KeyboardEventInit) =>
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
    })
  const active = (input: HTMLInputElement) => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')
  const ARTISTS = [1, 7, 8, 9, 10, 11].map((id) => ({ id, type: 'artist', title: nodes.find((n) => n.id === id)!.title }))

  it('has no filter chips, one listbox, and a footer of three keys', async () => {
    const { container } = await search('dyl', fakePlayback())
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'all')).toBe(false)
    expect(container.querySelectorAll('[role="listbox"]')).toHaveLength(1)
    const footer = container.querySelector('[role="dialog"]')!.lastElementChild!
    expect(footer.textContent).toBe('↵open⇧↵play>commands only')
  })

  it('cuts a long group at its limit, and opens the rest in place from "all"', async () => {
    searchHits = ARTISTS
    const { container, input } = await search('dyl', fakePlayback())
    const group = () => [...container.querySelectorAll('[id^="search-n"]')].map((row) => row.id)
    // Dylan Moss tops it; three more are under "artists".
    expect(group()).toEqual(['search-n1', 'search-n7', 'search-n8', 'search-n9'])
    const all = document.getElementById('search-all-artist')!
    expect(all.textContent).toBe('all artists5')
    for (let i = 0; i < 4; i++) key(input, { key: 'ArrowDown' })
    expect(active(input)).toBe(all)
    expect(container.querySelector('[role="dialog"]')!.lastElementChild!.textContent).toContain('↵show all')
    key(input, { key: 'Enter' })
    expect(group()).toEqual(['search-n1', 'search-n7', 'search-n8', 'search-n9', 'search-n10', 'search-n11'])
    expect(document.getElementById('search-all-artist')).toBeNull()
    // The cursor goes on to the first row it opened.
    expect(active(input)?.id).toBe('search-n10')
  })

  it('cuts it again for a new query', async () => {
    searchHits = ARTISTS
    const { container, input } = await search('dyl', fakePlayback())
    act(() => document.getElementById('search-all-artist')!.click())
    expect(container.querySelectorAll('[id^="search-n"]')).toHaveLength(6)
    type(input, 'dyla')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200))
    })
    expect(container.querySelectorAll('[id^="search-n"]')).toHaveLength(4)
  })

  it("plays the top result from its circle, and keeps the cursor row's menus", async () => {
    searchHits = [
      { id: 2, type: 'release', title: 'Dylan Moss Live' },
      { id: 3, type: 'recording', title: "Dylan's Dream" },
    ]
    const playback = fakePlayback()
    const { container, input } = await search('dyl', playback)
    const top = document.getElementById('search-n2')!.parentElement!
    // The cursor starts on it, so its "more" is there; an album has no +.
    expect(top.querySelector('button[aria-label="More"]')).not.toBeNull()
    act(() => top.querySelector<HTMLButtonElement>('button[aria-label="Play Dylan Moss Live"]')!.click())
    expect(playback.playAlbum).toHaveBeenCalledWith(2)
    // The track's row takes them when the cursor moves to it.
    key(input, { key: 'ArrowDown' })
    const track = document.getElementById('search-n3')!.parentElement!
    expect(track.querySelector('button[aria-label="More"]')).not.toBeNull()
    expect(container.querySelector('#search-n2')!.parentElement!.querySelector('button[aria-label="More"]')).toBeNull()
  })

  it('draws the playing track in the accent with the equaliser where its duration goes', async () => {
    searchHits = [
      { id: 1, type: 'artist', title: 'Dylan Moss' },
      { id: 3, type: 'recording', title: "Dylan's Dream" },
      { id: 4, type: 'recording', title: 'Highway Blues' },
    ]
    const playback = { ...fakePlayback(), status: { currentRecordingNodeId: 4, playing: true } } as unknown as Playback
    await search('dyl', playback)
    const playing = document.getElementById('search-n4')!
    expect(playing.querySelector('[title="Highway Blues"]')!.className).toContain('--color-accent')
    expect(playing.querySelector('[aria-hidden="true"] > span[class*="animate-"]')).not.toBeNull()
    expect(document.getElementById('search-n3')!.querySelector('[class*="animate-"]')).toBeNull()
  })
})
