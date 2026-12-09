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
    return createElement('div', { 'data-tab-scroller': '' }, createElement('input', { ref: inputRef, 'aria-label': 'the search field' }))
  },
}))
vi.mock('./PhonePages', () => ({
  PhonePages: ({ onShowOnMap }: { onShowOnMap: (id: number) => void }) => {
    pages.showOnMap = onShowOnMap
    return null
  },
}))
vi.mock('./NowPlayingScreen', () => ({ NowPlayingScreen: () => null }))
vi.mock('./AwayNoticeSheet', () => ({ AwayNoticeSheet: () => null }))
vi.mock('../panels/DeleteMusic', () => ({ DeleteMusicHost: () => null }))
vi.mock('./MapOptionsSheet', () => ({ MapOptionsHeader: () => null, MapOptionsBody: () => null }))
vi.mock('./usePlayingTrack', () => ({
  usePlayingTrack: () => ({ nodeId: null, detail: null, artist: null, album: null }),
  usePlayingFrom: () => null,
}))
vi.mock('./searchState', () => ({
  usePhoneSearch: () => ({ query: '', setQuery: () => undefined, results: { items: [], playlists: [] }, top: null, groups: [] }),
}))

import { PhoneShell } from './PhoneShell'
import { pushPhonePage, selectPhoneTab } from './navigation'

type Playback = ReturnType<typeof usePlayback>

const roots: Root[] = []

function fakePlayback(currentTitle: string | null = null): Playback {
  return {
    currentTitle,
    status: { playing: false, positionMs: 0, currentDurationMs: null, currentRecordingNodeId: null, currentFileId: null, streaming: false },
    queueBusy: false,
    problem: null,
    pause: vi.fn(),
    resume: vi.fn(),
    next: vi.fn(),
  } as unknown as Playback
}

function render() {
  const props = {
    stage: createElement('div', { 'data-testid': 'map' }, 'the map'),
    playback: fakePlayback(),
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
      },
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

  it('is 116px with the mini player, and 58px with the tab row alone while up next shows; pages pad by it', () => {
    const { container } = render()
    const dock = () => container.querySelector<HTMLElement>('[data-phone-dock]')!
    const shell = container.querySelector<HTMLElement>('[data-phone-shell]')!
    expect(dock().style.height).toBe('116px')
    expect(shell.style.getPropertyValue('--dock-height')).toBe('116px')
    act(() => pushPhonePage('up-next'))
    expect(dock().style.height).toBe('58px')
    expect(shell.style.getPropertyValue('--dock-height')).toBe('58px')
    expect(dock().querySelector('[role="region"][aria-label="Player"]')).toBeNull()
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

  it('shows a node on the map from a page: the map tab, flown there, the page left on its own tab', async () => {
    const { tab, props } = render()
    act(() => selectPhoneTab('library'))
    act(() => pushPhonePage('you'))
    const landed = popped()
    act(() => pages.showOnMap!(42))
    expect(tab('map').getAttribute('aria-current')).toBe('page')
    expect(props.onFocusNode).toHaveBeenCalledWith(42)
    await landed
    act(() => tab('library').click())
    expect(history.state).toMatchObject({ legatoPhone: { tab: 'library', stacks: { library: [{ kind: 'page', page: 'you' }] } } })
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
})
