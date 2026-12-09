// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorklistKind } from '../shell/panels'
import { useTouchLayout } from '../ui/touchLayout'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The pages' own content has its own specs; here each says what it was
// given, and whether it's laid out for a finger.
const opened = vi.hoisted(() => ({
  list: null as null | ((list: string, field?: string) => void),
  focus: null as null | ((id: number) => void),
}))
vi.mock('./SettingsPage', () => ({ SettingsPage: () => createElement('p', null, `settings page, touch ${String(useTouchLayout())}`) }))
vi.mock('./HealthPage', () => ({
  HealthPage: ({ onOpen }: { onOpen: (list: string, field?: string) => void }) => {
    opened.list = onOpen
    return createElement('p', null, 'health page')
  },
}))
vi.mock('./YouPage', () => ({ YouPage: () => createElement('p', null, 'you page') }))
vi.mock('./PhoneNode', () => ({
  NodeHeader: ({ node }: { node: { id: number } }) => createElement('p', null, `node ${node.id} header`),
  NodeBody: () => null,
}))
vi.mock('./nodeDetail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./nodeDetail')>()),
  usePhoneNode: (id: number) => ({ id, details: null, tab: 'overview', setTab: () => undefined }),
}))
vi.mock('../panels/Worklists', () => ({
  Worklist: ({
    kind,
    gapView,
    onBack,
    onFocusNode,
  }: {
    kind: WorklistKind
    gapView: { kinds: string[] }
    onBack?: () => void
    onFocusNode: (id: number) => void
  }) => {
    opened.focus = onFocusNode
    return createElement('p', null, `worklist ${kind} on ${gapView.kinds.join('+')}${onBack ? ' with its own back' : ''}`)
  },
}))

import { PhonePages } from './PhonePages'
import { pushPhoneEntry, pushPhonePage, selectPhoneTab, usePhonePlace, type PhonePlace } from './navigation'
import type { PhonePlatform } from './phoneLayout'
import type { PlayingTrack } from './usePlayingTrack'

const roots: Root[] = []
const now: { place: PhonePlace | null } = { place: null }

function Pages({ platform, onShowOnMap }: { platform: PhonePlatform; onShowOnMap: (id: number) => void }) {
  const place = usePhonePlace()
  now.place = place
  return createElement(PhonePages, {
    place,
    platform,
    settings: {},
    updateSettings: async () => undefined,
    themePreference: 'dark',
    onSetThemePreference: () => undefined,
    playback: { currentTitle: null, status: {} } as never,
    track: { nodeId: null, detail: null, artist: null, album: null } as unknown as PlayingTrack,
    playingFrom: null,
    repeatMode: 'off',
    onCycleRepeat: () => undefined,
    onShuffleLibrary: () => undefined,
    onOpenNowPlaying: () => undefined,
    onShowOnMap,
    onShowAllOnMap: () => undefined,
  })
}

function render(platform: PhonePlatform, onShowOnMap = vi.fn()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(Pages, { platform, onShowOnMap })))
  return { container, onShowOnMap }
}

/* The next popstate, waited for in an act of its own once awaited. */
function popped(): PromiseLike<void> {
  const landed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
  return { then: (ok, fail) => act(async () => await landed).then(ok, fail) }
}

beforeEach(() => {
  history.replaceState(null, '')
  opened.list = null
  opened.focus = null
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

const stack = () => now.place!.stacks[now.place!.tab]
const shown = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-phone-visible]')
const backButton = (container: HTMLElement) => shown(container)!.querySelector<HTMLButtonElement>('button[aria-label^="Back to"]')!

describe('pushed pages on the phone', () => {
  it("draws nothing at a tab's root", () => {
    const { container } = render('ios')
    expect(container.querySelector('section')).toBeNull()
  })

  it('on iOS, gives Settings a large title under a back labelled with the tab, and lays it out for a finger', () => {
    const { container } = render('ios')
    act(() => pushPhonePage('settings'))
    const headings = [...shown(container)!.querySelectorAll('h1')]
    expect(headings.map((h) => [h.textContent, h.className.includes('text-[34px]')])).toEqual([['Settings', true]])
    expect(backButton(container).textContent).toBe('Map')
    expect(container.textContent).toContain('settings page, touch true')
  })

  it('on iOS, titles a page in the bar, with the page under it as the back', () => {
    const { container } = render('ios')
    act(() => pushPhonePage('settings'))
    act(() => pushPhonePage('health'))
    expect(shown(container)!.querySelector('header h1')?.textContent).toBe('Library health')
    expect(backButton(container).textContent).toBe('Settings')
    expect(backButton(container).getAttribute('aria-label')).toBe('Back to Settings')
  })

  it("on Android, has a 64px app bar with the back arrow and the page's title", () => {
    const { container } = render('android')
    act(() => pushPhonePage('settings'))
    const bar = shown(container)!.querySelector('header')!
    expect(bar.className).toContain('h-[64px]')
    expect(bar.querySelector('h1')?.textContent).toBe('Settings')
    expect(backButton(container).querySelector('svg')).not.toBeNull()
    expect(backButton(container).className).toContain('size-[48px]')
  })

  it('pops the page with its own back', async () => {
    const { container } = render('android')
    act(() => pushPhonePage('settings'))
    act(() => pushPhonePage('health'))
    const back = popped()
    act(() => backButton(container).click())
    await back
    expect(stack()).toEqual([{ kind: 'page', page: 'settings' }])
  })

  it("pushes each of health's lists as its own page, without the desktop's back row", () => {
    const { container } = render('ios')
    act(() => pushPhonePage('health'))
    act(() => opened.list!('gaps', 'bpm'))
    expect(stack()).toEqual([
      { kind: 'page', page: 'health' },
      { kind: 'page', page: 'worklist:gaps' },
    ])
    expect(shown(container)!.querySelector('header h1')?.textContent).toBe('Metadata gaps')
    expect(container.textContent).toContain('worklist gaps on bpm')
    expect(container.textContent).not.toContain('with its own back')
  })

  it('shows something on the map from a list, leaving the list on its tab', () => {
    const { onShowOnMap } = render('ios')
    act(() => selectPhoneTab('library'))
    act(() => pushPhonePage('you'))
    act(() => pushPhonePage('health'))
    act(() => pushPhonePage('worklist:missing'))
    act(() => opened.focus!(42))
    expect(onShowOnMap).toHaveBeenCalledWith(42)
    expect(stack()).toHaveLength(3)
  })
})

describe('pages under the dock (Legato v4)', () => {
  it("labels You's back with the tab it was opened on", () => {
    const { container } = render('ios')
    act(() => selectPhoneTab('library'))
    act(() => pushPhonePage('you'))
    expect(shown(container)!.getAttribute('aria-label')).toBe('You')
    expect(backButton(container).textContent).toBe('Library')
    expect(container.textContent).toContain('you page')
  })

  it("keeps every tab's pages mounted, showing only the top of the tab showing", async () => {
    const { container } = render('ios')
    act(() => selectPhoneTab('library'))
    act(() => pushPhoneEntry({ kind: 'node', id: 4 }))
    act(() => pushPhoneEntry({ kind: 'node', id: 5 }))
    const switched = popped()
    act(() => selectPhoneTab('collections'))
    await switched
    act(() => pushPhonePage('you'))
    const pages = [...container.querySelectorAll<HTMLElement>('section')]
    expect(
      pages.map((page) => [
        page.textContent?.includes('node 4') ? 4 : page.textContent?.includes('node 5') ? 5 : 'you',
        page.style.visibility,
        page.hasAttribute('inert'),
      ]),
    ).toEqual([
      [4, 'hidden', true],
      [5, 'hidden', true],
      ['you', '', false],
    ])
  })

  it('pads what scrolls by the dock and 21px more, over the bottom inset', () => {
    const { container } = render('ios')
    act(() => pushPhonePage('settings'))
    const scroller = shown(container)!.querySelector<HTMLElement>('[data-tab-scroller]')!
    expect(scroller.style.paddingBottom).toBe('calc(env(safe-area-inset-bottom) + var(--dock-height, 0px) + 21px)')
  })

  it("shows a node on the map from its page's own button", () => {
    const { container, onShowOnMap } = render('ios')
    act(() => pushPhoneEntry({ kind: 'node', id: 7 }))
    act(() => shown(container)!.querySelector<HTMLButtonElement>('button[aria-label="Show on the map"]')!.click())
    expect(onShowOnMap).toHaveBeenCalledWith(7)
  })
})
