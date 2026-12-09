// @vitest-environment jsdom
//
// The map's modes (#639): what the device keeps, what the toolbar's
// buttons, F, R and T do, that the keys leave a text field alone, and the
// commands search lists for them.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matchCommands, type CommandContext } from '../search/commands'
import type { MapMode } from '../shell/panels'
import {
  FOLLOW_ALONG_KEY,
  LISTENING_TRAIL_KEY,
  MINI_MAP_KEY,
  QUEUE_ROUTE_KEY,
  getMapModes,
  readMapModes,
  resetMapModesForTest,
  setFollowAlongAtStart,
  setMapMode,
  setMiniMapShown,
  toggleFollow,
  toggleRoute,
  toggleTrail,
  useMapModeKeys,
  writeMapModes,
} from './mapModes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mode = (patch: Partial<MapMode> = {}): MapMode => ({ follow: 'following', route: false, trail: null, selecting: false, ...patch })

beforeEach(() => {
  localStorage.clear()
  resetMapModesForTest()
})

describe('what the device keeps', () => {
  it('starts following, with the route and the trail off and the mini-map on', () => {
    expect(readMapModes()).toEqual({ prefs: { followAlong: true, miniMap: true }, mode: mode() })
  })

  it('stores nothing at the defaults', () => {
    writeMapModes(readMapModes())
    expect(localStorage.length).toBe(0)
  })

  it('keeps the route, the trail’s scope, and the two settings', () => {
    setMapMode(mode({ route: true, trail: 'today' }))
    setMiniMapShown(false)
    setFollowAlongAtStart(false)
    expect(localStorage.getItem(QUEUE_ROUTE_KEY)).toBe('on')
    expect(localStorage.getItem(LISTENING_TRAIL_KEY)).toBe('today')
    expect(localStorage.getItem(MINI_MAP_KEY)).toBe('off')
    expect(localStorage.getItem(FOLLOW_ALONG_KEY)).toBe('off')
    // A new session starts where the device left off, not following.
    expect(readMapModes()).toEqual({ prefs: { followAlong: false, miniMap: false }, mode: mode({ follow: 'off', route: true, trail: 'today' }) })
  })

  it('never keeps the follow state itself: a pause is the session’s', () => {
    setMapMode(mode({ follow: 'paused' }))
    expect(localStorage.getItem(FOLLOW_ALONG_KEY)).toBeNull()
    expect(readMapModes().mode.follow).toBe('following')
  })

  it('reads anything unreadable as the default', () => {
    localStorage.setItem(LISTENING_TRAIL_KEY, 'forever')
    localStorage.setItem(QUEUE_ROUTE_KEY, 'yes')
    expect(readMapModes().mode).toEqual(mode())
  })

  it('moves what’s happening with the "follow along when playback starts" setting', () => {
    setFollowAlongAtStart(false)
    expect(getMapModes().mode.follow).toBe('off')
    setFollowAlongAtStart(true)
    expect(getMapModes().mode.follow).toBe('following')
  })
})

describe('the toggles', () => {
  it('follow along: off follows, following stops, paused resumes', () => {
    expect(toggleFollow(mode({ follow: 'off' })).follow).toBe('following')
    expect(toggleFollow(mode({ follow: 'following' })).follow).toBe('off')
    expect(toggleFollow(mode({ follow: 'paused' })).follow).toBe('following')
  })
  it('the route flips; the trail comes back on this session, and goes', () => {
    expect(toggleRoute(mode()).route).toBe(true)
    expect(toggleTrail(mode()).trail).toBe('session')
    expect(toggleTrail(mode({ trail: 'week' })).trail).toBeNull()
  })
})

describe('F, R and T', () => {
  let root: Root | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
  })

  function mount(enabled = true) {
    const setMode = vi.fn()
    function Keys() {
      useMapModeKeys(mode({ follow: 'off' }), setMode, enabled)
      return createElement('div', null, createElement('input', { 'aria-label': 'field' }), createElement('button', null, 'a button'))
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root!.render(createElement(Keys)))
    return { setMode, container }
  }

  const press = (key: string, target: EventTarget = window, init: KeyboardEventInit = {}) =>
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
    })

  it('toggle their modes', () => {
    const { setMode } = mount()
    press('f')
    press('R')
    press('t')
    expect(setMode.mock.calls.map(([m]) => m)).toEqual([mode({ follow: 'following' }), mode({ follow: 'off', route: true }), mode({ follow: 'off', trail: 'session' })])
  })

  it('don’t fire while a text field has the focus', () => {
    const { setMode, container } = mount()
    const input = container.querySelector('input')!
    input.focus()
    press('f', input)
    press('t', input)
    expect(setMode).not.toHaveBeenCalled()
  })

  it('still fire with a button focused, but not with a modifier held or a dialog up', () => {
    const { setMode, container } = mount()
    const button = container.querySelector('button')!
    button.focus()
    press('f', button)
    expect(setMode).toHaveBeenCalledTimes(1)
    press('f', window, { metaKey: true })
    press('r', window, { ctrlKey: true })
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'alertdialog')
    document.body.appendChild(dialog)
    press('t')
    expect(setMode).toHaveBeenCalledTimes(1)
  })

  it('do nothing off the map', () => {
    const { setMode } = mount(false)
    press('f')
    expect(setMode).not.toHaveBeenCalled()
  })
})

describe('the commands', () => {
  const context = (patch: Partial<CommandContext> = {}): CommandContext => ({
    viewMode: 'map',
    playingNode: null,
    selectedNode: null,
    topResult: null,
    theme: 'dark',
    layoutLocked: false,
    mapMode: mode({ follow: 'paused', route: true }),
    actions: {
      setViewMode: vi.fn(),
      openLeft: vi.fn(),
      shuffleLibrary: vi.fn(),
      fitMap: vi.fn(),
      openMapOptions: vi.fn(),
      setTheme: vi.fn(),
      setLayoutLocked: vi.fn(),
      setMapMode: vi.fn(),
    },
    ...patch,
  })

  it('list the three with their state and key', () => {
    const rows = matchCommands('', context(), { recency: new Map() }).filter((r) => r.command.id.startsWith('map.') && r.command.shortcut)
    expect(rows.map((r) => [r.title, r.state, r.command.shortcut])).toEqual([
      ['Follow along', 'off', 'F'],
      ['Show the queue as a route', 'on', 'R'],
      ['Show the listening trail', 'off', 'T'],
    ])
  })

  it('run as the toolbar does', () => {
    const ctx = context()
    const [follow] = matchCommands('follow along', ctx, { recency: new Map() })
    follow!.command.run(ctx)
    expect(ctx.actions.setMapMode).toHaveBeenCalledWith(mode({ follow: 'following', route: true }))
  })

  it('hide where the map has no modes: the library, and a context without them', () => {
    const ids = (ctx: CommandContext) => matchCommands('', ctx, { recency: new Map() }).map((r) => r.command.id)
    expect(ids(context({ viewMode: 'library' }))).not.toContain('map.follow')
    expect(ids(context({ mapMode: undefined }))).not.toContain('map.trail')
  })
})
