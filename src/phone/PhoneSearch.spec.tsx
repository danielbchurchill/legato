// @vitest-environment jsdom
import { act, createElement, useMemo, useRef, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphEdge, GraphNode } from '../canvas/useGraphData'
import type { usePlayback } from '../playback/usePlayback'
import { ToastProvider } from '../ui/Toast'
import { SearchField, SearchResultsList, SearchTab } from './PhoneSearch'
import { clearRecentSearches, readRecentSearches } from '../search/recents'
import type { CommandContext } from '../search/commands'
import { usePhoneSearch, type PhoneSearchState } from './searchState'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Playback = ReturnType<typeof usePlayback>

const node = (id: number, type: string, title: string, subtitle: string | null = null, duration: number | null = null): GraphNode => ({
  id,
  type,
  title,
  subtitle,
  canonical_duration_ms: duration,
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

// Dylan Moss, their record Dylan Moss Live with two tracks, and Dylan Hart,
// who produced both.
const nodes = [
  node(1, 'artist', 'Dylan Moss'),
  node(2, 'release', 'Dylan Moss Live', 'Dylan Moss'),
  node(3, 'recording', "Dylan's Dream", 'Dylan Moss', 27_000),
  node(4, 'recording', 'Highway Blues', 'Dylan Moss', 48_000),
  node(5, 'credit', 'Dylan Hart'),
]
const edges = [
  edge(1, 3, 1, 'performed_by'),
  edge(2, 4, 1, 'performed_by'),
  edge(3, 3, 2, 'appears_on'),
  edge(4, 4, 2, 'appears_on'),
  edge(5, 3, 5, 'produced_by'),
  edge(6, 4, 5, 'produced_by'),
]
const graph: GraphData = { nodes, edges, loading: false, refetch: async () => undefined, byId: new Map(nodes.map((n) => [n.id, n])) }

// The server's answers, in its rank order (#463): artists, albums, tracks,
// then producers.
const HITS = [
  { id: 1, type: 'artist', title: 'Dylan Moss' },
  { id: 2, type: 'release', title: 'Dylan Moss Live' },
  { id: 3, type: 'recording', title: "Dylan's Dream" },
  { id: 5, type: 'credit', title: 'Dylan Hart' },
]

let hits = HITS
const asked: string[] = []

const roots: Root[] = []

beforeEach(() => {
  hits = HITS
  asked.length = 0
  localStorage.clear()
  clearRecentSearches()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url)
      const path = new URL(url, 'http://test').pathname
      const body = path.endsWith('/search')
        ? hits
        : path.endsWith('/playlists')
          ? [{ id: 7, name: 'Dylan mix', track_count: 3 }]
          : path.endsWith('/summary')
            ? { releaseDate: '1966-05-16' }
            : null
      return { ok: true, json: async () => body }
    }),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function render(node: ReactNode) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(GraphDataContext.Provider, { value: graph }, node)))
  return container
}

/* Past the search's debounce, and the answers it asked for. */
async function answered() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
}

function fakePlayback(): Playback {
  return {
    queueBusy: false,
    playNode: vi.fn(async () => undefined),
    playAlbum: vi.fn(async () => undefined),
    playPlaylist: vi.fn(async () => undefined),
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({ placed: where, count: tracks.length })),
  } as unknown as Playback
}

type Handlers = {
  onSubmit?: (search: PhoneSearchState) => void
  onOpenNode?: (id: number) => void
  onOpenPlaylist?: (id: number) => void
}

function Search({ query, playback, handlers = {} }: { query?: string; playback: Playback; handlers?: Handlers }) {
  const search = usePhoneSearch(true)
  const inputRef = useRef<HTMLInputElement>(null)
  if (query != null && search.query === '' && query !== '') search.setQuery(query)
  return (
    <>
      <SearchField search={search} inputRef={inputRef} onSubmit={() => handlers.onSubmit?.(search)} />
      <SearchResultsList
        search={search}
        playback={playback}
        onOpenNode={handlers.onOpenNode ?? (() => undefined)}
        onOpenPlaylist={handlers.onOpenPlaylist ?? (() => undefined)}
      />
    </>
  )
}

/* The whole tab, with a command context whose actions are spies and a
 * layout lock that flips, as App.tsx's does. */
function Tab({ playback, onOpenNode = () => undefined }: { playback: Playback; onOpenNode?: (id: number) => void }) {
  const search = usePhoneSearch(true)
  const inputRef = useRef<HTMLInputElement>(null)
  const [locked, setLocked] = useState(false)
  const actions = useMemo(() => ({ ...tabActions, setLayoutLocked: (next: boolean) => setLocked(next) }), [])
  const commandContext: Omit<CommandContext, 'topResult'> = {
    viewMode: 'map',
    playingNode: null,
    selectedNode: null,
    theme: 'dark',
    layoutLocked: locked,
    actions,
  }
  return createElement(SearchTab, {
    search,
    playback,
    onOpenYou: () => undefined,
    inputRef,
    onOpenNode,
    onOpenPlaylist: () => undefined,
    commandContext,
  })
}

let tabActions: CommandContext['actions']

function renderTab(onOpenNode?: (id: number) => void) {
  tabActions = {
    setViewMode: vi.fn(),
    openLeft: vi.fn(),
    shuffleLibrary: vi.fn(),
    fitMap: vi.fn(),
    openMapOptions: vi.fn(),
    setTheme: vi.fn(),
    setLayoutLocked: vi.fn(),
  }
  return render(createElement(ToastProvider, null, createElement(Tab, { playback: fakePlayback(), onOpenNode })))
}

const section = (container: HTMLElement, label: string) => container.querySelector<HTMLElement>(`section[aria-label="${label}"]`)

const input = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input')!
const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.includes(text) || b.getAttribute('aria-label') === text,
  )!

function type(container: HTMLElement, value: string) {
  const el = input(container)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function press(container: HTMLElement, key: string) {
  act(() => {
    input(container).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}

describe('the phone search field', () => {
  // Legato v4 (#643): the tab's 44px field, its text 16px. The shell
  // focuses it in the tap that selects the tab (PhoneShell.spec).
  it('is a 44px field across the width, with the 16px text iOS needs no zoom for', () => {
    const container = render(<Search playback={fakePlayback()} />)
    expect(input(container).className).toContain('text-[16px]')
    expect(input(container).parentElement!.className).toContain('h-[44px]')
  })

  it('opens the top result on Enter; Escape clears the query, then lets the field go', async () => {
    const submitted: (string | undefined)[] = []
    const container = render(<Search playback={fakePlayback()} handlers={{ onSubmit: (search) => submitted.push(search.top?.title) }} />)
    act(() => input(container).focus())
    type(container, 'dyl')
    await answered()
    press(container, 'Enter')
    expect(submitted).toEqual(['Dylan Moss'])
    press(container, 'Escape')
    expect(input(container).value).toBe('')
    expect(document.activeElement).toBe(input(container))
    press(container, 'Escape')
    expect(document.activeElement).not.toBe(input(container))
  })

  it('clears the query from its clear button, shown only with something to clear', () => {
    const container = render(<Search playback={fakePlayback()} />)
    expect(button(container, 'Clear search')).toBeUndefined()
    type(container, 'dyl')
    act(() => button(container, 'Clear search').click())
    expect(input(container).value).toBe('')
    expect(button(container, 'Clear search')).toBeUndefined()
    expect(document.activeElement).toBe(input(container))
  })
})

describe('the phone search results', () => {
  it("asks the palette's search, and groups what it finds in the palette's order", async () => {
    const container = render(<Search query="dyl" playback={fakePlayback()} />)
    await answered()
    expect(asked.some((url) => url.includes('/search?q=dyl&perKind=40'))).toBe(true)
    const labels = [...container.querySelectorAll('h3')].map((h) => h.textContent)
    // The artist is the top result, so its group has nothing left to show.
    // #668: credits, as the palette's group and the library's tab say.
    expect(labels).toEqual(['top result', 'albums', 'tracks', 'credits', 'playlists'])
  })

  it('shows credits in their own group after the tracks, not with the artists', async () => {
    hits = [
      { id: 2, type: 'release', title: 'Dylan Moss Live' },
      { id: 1, type: 'artist', title: 'Dylan Moss' },
      { id: 3, type: 'recording', title: "Dylan's Dream" },
      { id: 5, type: 'credit', title: 'Dylan Hart' },
    ]
    const container = render(<Search query="dyl" playback={fakePlayback()} />)
    await answered()
    const groups = [...container.querySelectorAll('section')].map((section) => [
      section.getAttribute('aria-label'),
      [...section.querySelectorAll('button')].map((b) => b.textContent),
    ])
    expect(groups.map(([label]) => label)).toEqual(['artists', 'tracks', 'credits', 'playlists'])
    expect(groups[0][1]).toEqual([expect.stringContaining('Dylan Moss')])
    expect(groups[2][1]).toEqual([expect.stringContaining('Dylan Hart')])
  })

  it('says what each result is, from the graph', async () => {
    const container = render(<Search query="dyl" playback={fakePlayback()} />)
    await answered()
    const text = container.textContent!
    expect(text).toContain('artist · 1 album · 2 tracks')
    expect(text).toContain('Dylan Moss · 1966')
    expect(text).toContain('producer · worked with Dylan Moss')
    expect(text).toContain('2 tracks')
    expect(text).toContain('0:27')
    expect(text).toContain('playlist · 3 tracks')
  })

  // #668: a credit whose role the graph doesn't hold says "credit", not
  // "producer".
  it('calls a credit with no known role a credit', async () => {
    hits = [
      { id: 1, type: 'artist', title: 'Dylan Moss' },
      { id: 9, type: 'credit', title: 'Dylan Unsung' },
    ]
    const container = render(<Search query="dyl" playback={fakePlayback()} />)
    await answered()
    const row = button(container, 'Dylan Unsung')!
    expect(row.textContent).toContain('credit')
    expect(row.textContent).not.toContain('producer')
  })

  it('opens a node or a playlist, and plays the top result', async () => {
    const opened: number[] = []
    const playlists: number[] = []
    const playback = fakePlayback()
    const container = render(
      <Search
        query="dyl"
        playback={playback}
        handlers={{ onOpenNode: (id) => opened.push(id), onOpenPlaylist: (id) => playlists.push(id) }}
      />,
    )
    await answered()
    act(() => button(container, 'Dylan Moss Live').click())
    act(() => button(container, 'Dylan Hart').click())
    act(() => button(container, 'Dylan mix').click())
    expect(opened).toEqual([2, 5])
    expect(playlists).toEqual([7])
    // The artist's tracks, as the palette plays them, as a queue named for
    // the artist (#357).
    act(() => button(container, 'Play Dylan Moss').click())
    expect(playback.playTracks).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 3, title: "Dylan's Dream" }), expect.objectContaining({ id: 4, title: 'Highway Blues' })],
      0,
      { kind: 'artist', nodeId: 1, name: 'Dylan Moss' },
    )
  })

  it('offers no play for a producer at the top', async () => {
    hits = [{ id: 5, type: 'credit', title: 'Dylan Hart' }]
    const container = render(<Search query="hart" playback={fakePlayback()} />)
    await answered()
    expect(button(container, 'Play Dylan Hart')).toBeUndefined()
  })

  it('says when nothing matches, and asks nothing with nothing typed', async () => {
    const empty = render(<Search playback={fakePlayback()} />)
    await answered()
    expect(empty.textContent).toContain('Artists, albums, tracks and credits')
    expect(asked.some((url) => url.includes('/search'))).toBe(false)

    hits = []
    const none = render(<Search query="zzz" playback={fakePlayback()} />)
    await answered()
    expect(none.textContent).toContain('No matches for “zzz”')
  })
})

// #588: a held album in the results offers what a held track does.
describe('holding a result on the phone', () => {
  const touch = (target: Element, type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    const touches = type === 'touchend' ? [] : [{ identifier: 0, clientX: 10, clientY: 10, target }]
    Object.defineProperty(event, 'touches', { value: touches })
    target.dispatchEvent(event)
  }
  const hold = (target: Element) => {
    touch(target, 'touchstart')
    act(() => vi.advanceTimersByTime(400))
  }
  const items = () => [...(document.querySelector('[role="menu"]')?.querySelectorAll('[role="menuitem"]') ?? [])].map((b) => b.textContent)

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  })
  afterEach(() => vi.useRealTimers())

  it("opens an album's menu, and a track's with go to album", async () => {
    const container = render(
      <ToastProvider>
        <Search query="dyl" playback={fakePlayback()} />
      </ToastProvider>,
    )
    await answered()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    hold(button(container, 'Dylan Moss Live'))
    expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Album')
    expect(items()).toEqual(['play next', 'add to queue', 'add to playlist'])
    touch(button(container, 'Dylan Moss Live'), 'touchend')
    hold(button(container, "Dylan's Dream"))
    expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Track')
    expect(items()).toEqual(['play next', 'add to queue', 'add to playlist', 'go to album'])
  })
})

// #641: the palette's recents and commands, on the phone's tab.
describe('the search tab, empty', () => {
  it('lists recent searches the library still has, then commands, each row 52px or more', async () => {
    localStorage.setItem(
      'legato:recent-searches',
      JSON.stringify([
        { key: 'n2', kind: 'release', id: 2, title: 'Dylan Moss Live' },
        { key: 'n99', kind: 'artist', id: 99, title: 'Gone from the library' },
        { key: 'n5', kind: 'credit', id: 5, title: 'Dylan Hart' },
      ]),
    )
    const container = renderTab()
    await answered()
    expect([...container.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['recent', 'commands'])
    const recent = section(container, 'recent')!
    expect([...recent.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      expect.stringContaining('Dylan Moss Live'),
      expect.stringContaining('Dylan Hart'),
    ])
    // As its result row would be: an album at 60px, a person at 60px.
    for (const row of recent.querySelectorAll('button')) expect(row.className).toMatch(/h-\[(52|60)px\]/)
    const commands = section(container, 'commands')!.querySelectorAll('button')
    expect(commands.length).toBe(4)
    for (const row of commands) expect(row.className).toContain('min-h-[52px]')
    // No keys on the phone.
    expect(section(container, 'commands')!.querySelector('kbd')).toBeNull()
  })

  it('says "Music, people, or a command" in a field with 16px text', () => {
    const container = renderTab()
    expect(input(container).getAttribute('placeholder')).toBe('Music, people, or a command')
  })

  it('keeps a result opened from search as the first recent', async () => {
    const opened: number[] = []
    const container = renderTab((id) => opened.push(id))
    type(container, 'dyl')
    await answered()
    act(() => button(container, 'Dylan Moss Live').click())
    expect(opened).toEqual([2])
    expect(readRecentSearches().map((item) => item.title)).toEqual(['Dylan Moss Live'])
    type(container, '')
    await answered()
    expect(section(container, 'recent')!.textContent).toContain('Dylan Moss Live')
  })
})

describe('the search tab, running commands', () => {
  it('lists commands alone after ">", asking the server nothing', async () => {
    const container = renderTab()
    type(container, '>lock')
    await answered()
    expect(asked.some((url) => url.includes('/search?'))).toBe(false)
    expect([...container.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['commands'])
    expect(section(container, 'commands')!.textContent).toBe('commands' + 'Lock layout' + 'off')
  })

  it('says so when nothing matches after ">"', async () => {
    const container = renderTab()
    type(container, '>zzz')
    await answered()
    expect(container.textContent).toContain('No commands match “zzz”')
  })

  it('flips a toggle and stays, query and all', async () => {
    const container = renderTab()
    type(container, '>lock')
    await answered()
    act(() => button(container, 'Lock layout').click())
    expect(section(container, 'commands')!.textContent).toContain('on')
    expect(input(container).value).toBe('>lock')
  })

  it('runs anything else and empties the field, as the palette closes', async () => {
    const container = renderTab()
    act(() => input(container).focus())
    type(container, '>settings')
    await answered()
    act(() => button(container, 'Open Settings').click())
    expect(tabActions.openLeft).toHaveBeenCalledWith('settings')
    expect(input(container).value).toBe('')
    expect(document.activeElement).not.toBe(input(container))
  })

  it('runs the first command on Enter after ">"', async () => {
    const container = renderTab()
    type(container, '>shuffle')
    await answered()
    press(container, 'Enter')
    expect(tabActions.shuffleLibrary).toHaveBeenCalledOnce()
  })

  it("ends a music query's results with the commands it matches", async () => {
    hits = [{ id: 1, type: 'artist', title: 'Dylan Moss' }]
    const container = renderTab()
    type(container, 'map')
    await answered()
    const labels = [...container.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))
    expect(labels.at(-1)).toBe('commands')
    expect(section(container, 'commands')!.textContent).toContain('Map options')
  })
})
