// @vitest-environment jsdom
import { act, createElement, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { usePlayback } from '../playback/usePlayback'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The shell itself: the tabs, the dock and what they do to each other. The
 * tabs' own pages have their own specs; here each is a stand-in with a
 * scroller and a way to open something. */
const pages = vi.hoisted(() => ({
  showOnMap: null as null | ((id: number) => void),
  commands: null as null | import('../search/commands').CommandContext['actions'],
  viewMode: null as null | string,
  mapMode: undefined as undefined | import('../shell/panels').MapMode,
}))
vi.mock('./PhoneLibrary', () => ({
  PhoneLibrary: ({ onOpenNode }: { onOpenNode: (id: number) => void }) =>
    createElement(
      'div',
      { 'data-tab-scroller': '', 'data-testid': 'library' },
      createElement('button', { onClick: () => onOpenNode(4) }, 'album 4'),
    ),
}))
vi.mock('./PhoneCollections', () => ({ PhoneCollections: () => createElement('div', { 'data-tab-scroller': '' }, 'collections') }))
vi.mock('./PhoneSearch', () => ({
  SearchTab: ({
    inputRef,
    commandContext,
  }: {
    inputRef: RefObject<HTMLInputElement | null>
    commandContext: Omit<import('../search/commands').CommandContext, 'topResult'>
  }) => {
    pages.commands = commandContext.actions
    pages.viewMode = commandContext.viewMode
    pages.mapMode = commandContext.mapMode
    return createElement('div', { 'data-tab-scroller': '' }, createElement('input', { ref: inputRef, 'aria-label': 'the search field' }))
  },
}))
vi.mock('./PhonePages', () => ({
  PhonePages: ({ onShowOnMap }: { onShowOnMap: (id: number) => void }) => {
    pages.showOnMap = onShowOnMap
    return null
  },
}))
// The card and the map actions measure themselves for the camera.
vi.mock('./NodeCardSheet', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    CARD_GAP: 8,
    NodeCardSheet: ({ nodeId, onHeight, onDetails }: { nodeId: number; onHeight: (h: number) => void; onDetails: () => void }) => {
      useLayoutEffect(() => onHeight(146), [onHeight])
      return createElement('section', { 'data-map-card': '', 'aria-label': `card ${nodeId}` }, createElement('button', { onClick: onDetails }, 'details'))
    },
  }
})
// The bars draw from the graph; here they say what they were given.
vi.mock('./MapBars', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    MapBars: ({ path, selection, onHeight }: { path: { from: number; to: number } | null; selection: readonly number[] | null; onHeight: (h: number) => void }) => {
      useLayoutEffect(() => onHeight(124), [onHeight])
      return createElement(
        'div',
        { 'data-map-bars': '' },
        `${path ? `path ${path.from}-${path.to}` : ''}${selection ? ` selection ${selection.join(',')}` : ''}`,
      )
    },
  }
})
vi.mock('./MapTools', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    MapTools: ({ nodeId, onHeight }: { nodeId: number; onHeight: (h: number) => void }) => {
      useLayoutEffect(() => onHeight(230), [onHeight])
      return createElement('section', { 'data-map-card': '', 'aria-label': `tools ${nodeId}` })
    },
  }
})
vi.mock('./AwayNoticeSheet', () => ({ AwayNoticeSheet: () => null }))
vi.mock('../panels/DeleteMusic', () => ({ DeleteMusicHost: () => null }))
vi.mock('./MapOptionsSheet', () => ({ MapOptionsHeader: () => null, MapOptionsBody: () => null }))
vi.mock('./usePlayingTrack', () => ({
  usePlayingTrack: () => ({ nodeId: null, detail: null, artist: null, album: null }),
}))
vi.mock('./searchState', () => ({
  usePhoneSearch: () => ({ query: '', setQuery: () => undefined, results: { items: [], playlists: [] }, top: null, groups: [] }),
}))

import { getMapModes, resetMapModesForTest, setMapMode } from '../canvas/mapModes'
import { addToSelection, clearSelection } from '../canvas/lasso'
import { clearPath, resetPathForTest, showPath } from '../canvas/pathBetween'
import { PhoneShell } from './PhoneShell'
import { pushPhonePage, selectPhoneTab } from './navigation'
import { closePhoneNode, holdPhoneNode, openPhoneNode } from './nodeDetail'

type Playback = ReturnType<typeof usePlayback>

const roots: Root[] = []

function fakePlayback(currentTitle: string | null = null): Playback {
  return {
    currentTitle,
    status: {
      playing: false,
      positionMs: 0,
      currentDurationMs: null,
      currentRecordingNodeId: currentTitle != null ? 7 : null,
      currentFileId: null,
      streaming: false,
    },
    queueBusy: false,
    problem: null,
    pause: vi.fn(),
    resume: vi.fn(),
    next: vi.fn(),
  } as unknown as Playback
}

function render(playback = fakePlayback(), mapModes: Pick<import('../search/commands').CommandContext, 'mapMode'> & { setMapMode?: (m: import('../shell/panels').MapMode) => void } = {}) {
  const props = {
    stage: createElement('div', { 'data-testid': 'map' }, 'the map'),
    playback,
    playingArtist: null,
    canShuffle: true,
    onShuffleLibrary: vi.fn(),
    onFocusNode: vi.fn(),
    onFocusNodes: vi.fn(),
    onSelectNode: vi.fn(),
    onCentreNode: vi.fn(),
    onFitMap: vi.fn(),
    selectedNodeId: null,
    settings: {},
    updateSettings: async () => undefined,
    mapPresets: {} as never,
    themePreference: 'dark' as const,
    onSetThemePreference: () => undefined,
    searchOpen: false,
    onSearchOpenChange: () => undefined,
    unreachable: null,
    commandContext: {
      viewMode: 'library' as const,
      playingNode: null,
      selectedNode: null,
      theme: 'dark' as const,
      layoutLocked: false,
      actions: {
        setViewMode: vi.fn(),
        openLeft: vi.fn(),
        shuffleLibrary: vi.fn(),
        fitMap: vi.fn(),
        openMapOptions: vi.fn(),
        setTheme: vi.fn(),
        setLayoutLocked: vi.fn(),
        ...(mapModes.setMapMode ? { setMapMode: mapModes.setMapMode } : {}),
      },
      ...(mapModes.mapMode ? { mapMode: mapModes.mapMode } : {}),
    },
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(PhoneShell, props)))
  const tab = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) => b.textContent?.trim() === name)!
  const root_ = (label: string) => container.querySelector<HTMLElement>(`section[aria-label="${label}"]`)
  return { container, props, tab, root: root_ }
}

/* The next popstate, waited for in an act of its own once awaited. */
function popped(): PromiseLike<void> {
  const landed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
  return { then: (ok, fail) => act(async () => await landed).then(ok, fail) }
}

beforeEach(() => {
  history.replaceState(null, '')
  localStorage.clear()
  resetMapModesForTest()
  resetPathForTest()
  clearSelection()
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
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the phone shell', () => {
  it('opens on the map tab, full bleed, under its controls and the dock', () => {
    const { container, tab } = render()
    expect(tab('map').getAttribute('aria-current')).toBe('page')
    const map = container.querySelector('[data-testid="map"]')!.parentElement!
    expect(map.hasAttribute('inert')).toBe(false)
    expect(container.querySelector('button[aria-label="Map options"]')).not.toBeNull()
    expect(container.querySelector('[role="toolbar"] button[aria-label="Fit the map"]')).not.toBeNull()
    // No search capsule and no settings button over the map any more.
    expect(container.querySelector('button[aria-label="Settings"]')).toBeNull()
  })

  it('shows a tab as a full-height page over the map, which goes out of reach', () => {
    const { container, tab, root } = render()
    act(() => tab('library').click())
    expect(tab('library').getAttribute('aria-current')).toBe('page')
    expect(tab('map').getAttribute('aria-current')).toBeNull()
    const library = root('Library')!
    expect(library.className).toContain('absolute inset-0')
    expect(library.className).toContain('bg-[var(--color-canvas)]')
    expect(library.style.visibility).toBe('')
    expect(container.querySelector('[data-testid="map"]')!.parentElement!.hasAttribute('inert')).toBe(true)
  })

  it('focuses the search field in the same tap that selects the tab, so iOS raises the keyboard', () => {
    const { container, tab } = render()
    act(() => tab('search').click())
    expect(document.activeElement).toBe(container.querySelector('input[aria-label="the search field"]'))
  })

  it("keeps each tab's root mounted, hidden, across switches, so it keeps its scroll", () => {
    const { tab, root } = render()
    act(() => tab('library').click())
    const library = root('Library')!
    act(() => tab('collections').click())
    expect(root('Library')).toBe(library)
    expect(library.style.visibility).toBe('hidden')
    expect(library.hasAttribute('inert')).toBe(true)
    act(() => tab('library').click())
    expect(root('Library')).toBe(library)
    expect(library.style.visibility).toBe('')
  })

  it('scrolls the page showing to its top on a tap of its selected tab, and fits the map on the map', () => {
    const scrolled: { el: Element; top: number | undefined }[] = []
    // jsdom has no scrollTo on elements.
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value(this: HTMLElement, options?: ScrollToOptions) {
        scrolled.push({ el: this, top: options?.top })
      },
    })
    const { container, tab, props } = render()
    act(() => tab('map').click())
    expect(props.onFitMap).toHaveBeenCalledOnce()
    act(() => tab('library').click())
    expect(scrolled).toEqual([])
    act(() => tab('library').click())
    expect(scrolled).toEqual([{ el: container.querySelector('[data-testid="library"]'), top: 0 }])
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo
  })

  it("is 116px with the mini player, and 58px with the tab row alone while the playing track's page shows; pages pad by it", () => {
    const { container } = render(fakePlayback('Low Tide'))
    const dock = () => container.querySelector<HTMLElement>('[data-phone-dock]')!
    const shell = container.querySelector<HTMLElement>('[data-phone-shell]')!
    expect(dock().style.height).toBe('116px')
    expect(shell.style.getPropertyValue('--dock-height')).toBe('116px')
    act(() => pushPhonePage('now-playing'))
    expect(dock().style.height).toBe('58px')
    expect(shell.style.getPropertyValue('--dock-height')).toBe('58px')
    expect(dock().querySelector('[role="region"][aria-label="Player"]')).toBeNull()
    // Nothing else is out of reach under it: it's a page like any other.
    expect(shell.hasAttribute('inert')).toBe(false)
  })

  it("opens the playing track's page from the mini player's cover and its words, on up next", () => {
    const { container } = render(fakePlayback('Low Tide'))
    act(() => container.querySelector<HTMLButtonElement>('[data-phone-dock] button[aria-label^="Open up next"]')!.click())
    expect(history.state).toMatchObject({ legatoPhone: { stacks: { map: [{ kind: 'page', page: 'now-playing' }] } } })
  })

  it('folds the mini player away under the page of the track that plays, too', () => {
    const { container } = render(fakePlayback('Low Tide'))
    act(() => selectPhoneTab('library'))
    act(() => openPhoneNode(7, { push: true }))
    expect(container.querySelector<HTMLElement>('[data-phone-dock]')!.style.height).toBe('58px')
  })

  it("selects a node as its details open, and what's under them as they close; switching tabs selects nothing", async () => {
    const { container, tab, props } = render()
    act(() => tab('library').click())
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="library"] button')!.click())
    expect(props.onSelectNode).toHaveBeenLastCalledWith(4)
    const switched = popped()
    act(() => tab('search').click())
    await switched
    act(() => tab('library').click())
    expect(props.onSelectNode).toHaveBeenCalledTimes(1)
    const back = popped()
    history.back()
    await back
    expect(props.onSelectNode).toHaveBeenLastCalledWith(null)
  })

  it("shows a node on the map from a page: the map tab with the node's card, the page left on its own tab", async () => {
    const { container, tab, props } = render()
    act(() => selectPhoneTab('library'))
    act(() => pushPhonePage('you'))
    const landed = popped()
    act(() => pages.showOnMap!(42))
    expect(tab('map').getAttribute('aria-current')).toBe('page')
    await landed
    expect(history.state).toMatchObject({ legatoPhone: { tab: 'map', stacks: { map: [{ kind: 'card', id: 42 }] } } })
    expect(container.querySelector('section[aria-label="card 42"]')).not.toBeNull()
    expect(props.onCentreNode).toHaveBeenCalledWith(42, expect.objectContaining({ bottomInset: 0 + 8 + 116 + 8 + 146 }))
    // The card is the map tab's own, so leaving it rewinds past it first.
    const left = popped()
    act(() => tab('library').click())
    await left
    expect(history.state).toMatchObject({ legatoPhone: { tab: 'library', stacks: { library: [{ kind: 'page', page: 'you' }] } } })
  })
})

describe('a node on the map (#644)', () => {
  it('opens its card 8px above the dock, centres the node above it, selects it, and lifts the tool column clear', () => {
    const { container, props } = render()
    act(() => openPhoneNode(5))
    expect(container.querySelector('section[aria-label="card 5"]')).not.toBeNull()
    expect(props.onSelectNode).toHaveBeenLastCalledWith(5)
    expect(props.onCentreNode).toHaveBeenCalledTimes(1)
    expect(props.onCentreNode).toHaveBeenLastCalledWith(5, { bottomInset: 8 + 116 + 8 + 146, topInset: 72 })
    const tools = container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Map"]')!
    expect(tools.style.bottom).toContain(`${8 + 116 + 8 + 146}px`)
    // The map stays in reach under it.
    expect(container.querySelector('[data-testid="map"]')!.parentElement!.hasAttribute('inert')).toBe(false)
  })

  it('swaps the card for the map actions on a hold, centring again for their height', () => {
    const { container, props } = render()
    act(() => openPhoneNode(5))
    act(() => holdPhoneNode(5))
    expect(container.querySelector('section[aria-label="tools 5"]')).not.toBeNull()
    expect(props.onCentreNode).toHaveBeenLastCalledWith(5, { bottomInset: 8 + 116 + 8 + 230, topInset: 72 })
  })

  it("opens the playing track's page from the card's details on the playing node", () => {
    const { container } = render(fakePlayback('Low Tide'))
    act(() => openPhoneNode(7))
    act(() => container.querySelector<HTMLButtonElement>('section[aria-label="card 7"] button')!.click())
    expect(history.state).toMatchObject({ legatoPhone: { stacks: { map: [{ kind: 'card', id: 7 }, { kind: 'page', page: 'now-playing' }] } } })
  })

  it('closes the card on a tap on the empty map, and selects nothing', async () => {
    const { container, props } = render()
    act(() => openPhoneNode(5))
    const back = popped()
    act(() => {
      closePhoneNode()
    })
    await back
    expect(container.querySelector('[data-map-card]')).toBeNull()
    expect(props.onSelectNode).toHaveBeenLastCalledWith(null)
  })
})

// #641: search's commands, answered the phone's way.
describe("the phone's commands", () => {
  it("lists the map's own commands, and answers the view switch and the rail with tabs and pages", async () => {
    const { tab, props } = render()
    act(() => tab('search').click())
    expect(pages.viewMode).toBe('map')
    const actions = pages.commands!

    // A rail panel opens as a page on the search tab, back returning to it.
    act(() => actions.openLeft('settings'))
    expect(history.state).toMatchObject({ legatoPhone: { tab: 'search', stacks: { search: [{ kind: 'page', page: 'settings' }] } } })
    expect(props.commandContext.actions.openLeft).not.toHaveBeenCalled()
    await act(async () => {
      const landed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
      history.back()
      await landed
    })

    // History, from You on a phone, is a page too.
    act(() => actions.openLeft('history'))
    expect(history.state).toMatchObject({ legatoPhone: { tab: 'search', stacks: { search: [{ kind: 'page', page: 'history' }] } } })
    await act(async () => {
      const landed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
      history.back()
      await landed
    })

    // Collections and the library are tabs.
    act(() => actions.openLeft('collections'))
    expect(tab('collections').getAttribute('aria-current')).toBe('page')
    act(() => actions.setViewMode('library'))
    expect(tab('library').getAttribute('aria-current')).toBe('page')
    expect(props.commandContext.actions.setViewMode).not.toHaveBeenCalled()
  })

  it('shows the map to fit it, and opens the map options over the map', () => {
    const { tab, props, container } = render()
    act(() => tab('search').click())
    act(() => pages.commands!.fitMap())
    expect(tab('map').getAttribute('aria-current')).toBe('page')
    expect(props.onFitMap).toHaveBeenCalledOnce()

    act(() => tab('search').click())
    act(() => pages.commands!.openMapOptions())
    expect(tab('map').getAttribute('aria-current')).toBe('page')
    expect(history.state).toMatchObject({ legatoPhone: { tab: 'map', stacks: { map: [{ kind: 'map-options' }] } } })
    expect(container.ownerDocument.querySelector('section[aria-label="Map options"]')).not.toBeNull()
  })

  it("keeps the desktop's own answers for the theme, the layout lock and shuffle", () => {
    const { tab, props } = render()
    act(() => tab('search').click())
    pages.commands!.setTheme('light')
    pages.commands!.setLayoutLocked(true)
    pages.commands!.shuffleLibrary()
    expect(props.commandContext.actions.setTheme).toHaveBeenCalledWith('light')
    expect(props.commandContext.actions.setLayoutLocked).toHaveBeenCalledWith(true)
    expect(props.commandContext.actions.shuffleLibrary).toHaveBeenCalledOnce()
  })

  it("hands the map's modes on to the search tab, so F, R and T's commands list there too (#639)", () => {
    const mapMode = { follow: 'following', route: false, trail: null, selecting: false } as const
    const setMapModeSpy = vi.fn()
    const { tab } = render(fakePlayback(), { mapMode, setMapMode: setMapModeSpy })
    act(() => tab('search').click())
    expect(pages.viewMode).toBe('map')
    expect(pages.mapMode).toEqual(mapMode)
    pages.commands!.setMapMode!({ ...mapMode, route: true })
    expect(setMapModeSpy).toHaveBeenCalledWith({ ...mapMode, route: true })
  })
})

describe("the map tab's tool column (#644)", () => {
  it("shows the device's modes and sets them: follow along, the route, the trail", () => {
    const { container } = render()
    const column = container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Map"]')!
    const button = (label: string) => column.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    // Following, as a device that never changed anything starts.
    expect(button('Follow along').getAttribute('aria-pressed')).toBe('true')
    act(() => button('Show the queue as a route').click())
    expect(getMapModes().mode.route).toBe(true)
    expect(button('Show the queue as a route').getAttribute('aria-pressed')).toBe('true')
    // A hand on the map pauses it; the button then resumes it.
    act(() => setMapMode({ ...getMapModes().mode, follow: 'paused' }))
    act(() => button('Resume follow along').click())
    expect(getMapModes().mode.follow).toBe('following')
    act(() => button('Show the listening trail').click())
    expect(getMapModes().mode.trail).toBe('session')
  })

  it('shows the path\'s and the selection\'s bars where a card sits, with the tool column clear of them (#640)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ path: null }), { status: 200 })))
    const { container } = render()
    expect(container.querySelector('[data-map-bars]')).toBeNull()
    await act(async () => {
      addToSelection([4, 5])
      await showPath(4, 9)
    })
    const bars = container.querySelector('[data-map-bars]')!
    expect(bars.textContent).toBe('path 4-9 selection 4,5')
    const tools = container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Map"]')!
    expect(tools.style.bottom).toContain(`${8 + 116 + 8 + 124}px`)
    // A card goes over them: they wait under it.
    act(() => openPhoneNode(4))
    expect(container.querySelector('[data-map-bars]')).toBeNull()
  })

  it('shows the map for a path asked for away from it, and for "Select several" from search', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ path: null }), { status: 200 })))
    const mapMode = { follow: 'off', route: false, trail: null, selecting: false } as const
    const { tab } = render(fakePlayback(), { mapMode, setMapMode })
    act(() => tab('search').click())
    await act(async () => {
      await showPath(4, 9)
    })
    expect(tab('map').getAttribute('aria-current')).toBe('page')
    clearPath()
    act(() => tab('search').click())
    act(() => pages.commands!.setMapMode!({ ...mapMode, selecting: true }))
    expect(tab('map').getAttribute('aria-current')).toBe('page')
    expect(getMapModes().mode.selecting).toBe(true)
  })
})
