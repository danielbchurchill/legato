// @vitest-environment jsdom
//
// Legato v4 (#635): "What opens what", through the app. The map is a
// stand-in that hands back the props App gives it and says whether its card
// would show; the details panel is a stand-in that says what it shows and
// offers a link and the playing chip. The player is the real one.
import { act, createElement, forwardRef, useContext, useImperativeHandle, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerStatus } from './hooks/useServerReady'
import { MIN_SERVER_SCHEMA_VERSION } from './config/serverVersion'
import type { DetailsPanelState } from './panels/details/useDetailsPanel'

type CanvasProps = { selectedNodeId: number | null; onSelectNode: (id: number | null) => void; onOpenDetails: () => void }

const harness = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    status: null as unknown as ServerStatus,
    listeners,
    canvas: null as unknown as CanvasProps,
    // What the map's card would do: show, with the panel closed.
    cardShows: false,
    flown: [] as number[],
    panel: null as DetailsPanelState | null,
    toggleRail: null as ((item: string) => void) | null,
  }
})

vi.mock('./hooks/useServerReady', () => ({
  useServerReady: () =>
    useSyncExternalStore(
      (listener) => {
        harness.listeners.add(listener)
        return () => harness.listeners.delete(listener)
      },
      () => harness.status,
    ),
}))

vi.mock('./canvas/Canvas', async () => {
  const { DetailsPanelOpenContext } = await import('./panels/details/detailsPanelContext')
  return {
    default: forwardRef((props: CanvasProps, ref) => {
      const panelOpen = useContext(DetailsPanelOpenContext)
      harness.canvas = props
      harness.cardShows = props.selectedNodeId != null && !panelOpen
      useImperativeHandle(ref, () => ({ flyToNode: (id: number) => harness.flown.push(id), focusNodes: () => true }))
      return null
    }),
  }
})

vi.mock('./panels/HistoryPanel', () => ({ HistoryPanel: () => createElement('div', { 'data-history': '' }) }))

vi.mock('./panels/details/DetailsPanel', () => ({
  DetailsPanel: ({ panel, wide, onOpenHistory }: { panel: DetailsPanelState; wide: boolean; onOpenHistory?: () => void }) => {
    harness.panel = panel
    return createElement(
      'div',
      { 'data-details': '', 'data-shown': panel.shownId ?? '', 'data-focus': panel.focus?.kind ?? '', 'data-wide': String(wide) },
      createElement('button', { 'data-link': '', onClick: () => panel.history.visit({ kind: 'node', id: 8 }) }, 'a link'),
      createElement('button', { 'data-chip': '', onClick: () => panel.history.visit({ kind: 'playing' }) }, 'playing'),
      createElement('button', { 'data-all-history': '', onClick: onOpenHistory }, 'all history'),
    )
  },
}))

vi.mock('./shell/Rail', () => ({
  Rail: ({ onToggle }: { onToggle: (item: string) => void }) => {
    harness.toggleRail = onToggle
    return null
  },
}))
vi.mock('./search/SearchPalette', () => ({ SearchPalette: () => null }))

const playbackState = vi.hoisted(() => ({
  currentTitle: 'Tombstone Blues' as string | null,
  status: {
    playing: true,
    positionMs: 0,
    currentRecordingNodeId: 7 as number | null,
    currentFileId: 70,
    currentDurationMs: 361_000,
    streaming: false,
    volume: 1,
  },
  queueBusy: false,
  shuffled: false,
  problem: null,
  upNext: [],
}))

vi.mock('./playback/usePlayback', () => {
  const target = playbackState as unknown as Record<string | symbol, unknown>
  const playback = new Proxy(target, {
    get: (t, key) => {
      if (!(key in t)) t[key] = vi.fn(async () => undefined)
      return t[key]
    },
  })
  return { usePlayback: () => playback, onPlaybackStop: () => () => undefined, NEXT_REPEAT_MODE: { off: 'all', all: 'one', one: 'off' } }
})

import App from './App'
import { PANEL_WIDTHS_KEY, reloadPanelWidths } from './shell/panelWidths'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SIGNED_IN = {
  ownerExists: true,
  setupCodeRequired: false,
  user: { role: 'owner', provider: 'password', displayName: 'Dan', email: null },
  oauth: { google: false, github: false },
}

function json(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response
}

let root: Root | null = null
let container: HTMLDivElement

beforeEach(() => {
  harness.status = {
    ready: true,
    everConnected: true,
    server: { version: '0.4.0', gitSha: 'abc1234', schemaVersion: MIN_SERVER_SCHEMA_VERSION, outOfDate: false, update: null },
    name: 'musicbox',
    outage: null,
    retry: () => undefined,
    retrying: false,
  }
  harness.flown = []
  harness.panel = null
  playbackState.currentTitle = 'Tombstone Blues'
  playbackState.status = { ...playbackState.status, currentRecordingNodeId: 7 }
  localStorage.clear()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      static CLOSED = 3
      readyState = 0
      close() {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/auth/status')) return json(200, SIGNED_IN)
      if (url.endsWith('/library-roots')) return json(200, [{ id: 1, path: '/music' }])
      if (url.endsWith('/settings')) return json(200, { viewMode: 'map' })
      if (url.endsWith('/nodes')) return json(200, [{ id: 7, type: 'recording', title: 'Tombstone Blues', subtitle: 'Bob Dylan' }])
      if (url.endsWith('/edges') || url.endsWith('/scan-jobs')) return json(200, [])
      return json(404, { error: 'not here' })
    }),
  )
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  container.remove()
  vi.unstubAllGlobals()
})

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function mount() {
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(App))
  })
  await settle()
}

const details = () => container.querySelector<HTMLElement>('[data-details]')
const shown = () => details() && { focus: details()!.dataset.focus, id: details()!.dataset.shown }
const info = () => container.querySelector<HTMLButtonElement>(`button[aria-label="The playing track's details"]`)!
const cover = () => container.querySelector<HTMLButtonElement>(`button[aria-label="Show the playing track's details"]`)!
const titleLink = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Tombstone Blues')!
const press = async (el: HTMLElement) => {
  await act(async () => el.click())
  await settle()
}
const escape = async () => {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await settle()
}

describe('what opens the details panel, through the app', () => {
  it("opens on the playing track from the player's info, cover and title, and closes from there", async () => {
    await mount()
    expect(details()).toBeNull()
    await press(info())
    expect(shown()).toEqual({ focus: 'playing', id: '7' })
    expect(info().getAttribute('aria-pressed')).toBe('true')
    await press(info())
    expect(details()).toBeNull()
    await press(cover())
    expect(shown()).toEqual({ focus: 'playing', id: '7' })
    await press(titleLink())
    expect(details()).toBeNull()
  })

  it('leaves a selection to the card while closed, and its details link opens the panel on it', async () => {
    await mount()
    await act(async () => harness.canvas.onSelectNode(5))
    await settle()
    expect(details()).toBeNull()
    expect(harness.cardShows).toBe(true)
    await act(async () => harness.canvas.onOpenDetails())
    await settle()
    expect(shown()).toEqual({ focus: 'node', id: '5' })
    // No card for a node the panel is showing.
    expect(harness.cardShows).toBe(false)
  })

  it('shows a selection at once while open, and switches back to the playing track from the player', async () => {
    await mount()
    await press(info())
    await act(async () => harness.canvas.onSelectNode(6))
    await settle()
    expect(shown()).toEqual({ focus: 'node', id: '6' })
    expect(harness.cardShows).toBe(false)
    expect(info().getAttribute('aria-pressed')).toBe('false')
    await press(info())
    expect(shown()).toEqual({ focus: 'playing', id: '7' })
  })

  it('moves to a link inside the panel, and back to the playing track from the chip', async () => {
    await mount()
    await press(info())
    await press(container.querySelector<HTMLElement>('[data-link]')!)
    expect(shown()).toEqual({ focus: 'node', id: '8' })
    expect(harness.panel!.history.canBack).toBe(true)
    await press(container.querySelector<HTMLElement>('[data-chip]')!)
    expect(shown()).toEqual({ focus: 'playing', id: '7' })
  })

  it("opens History in the left panel from a track's all history, keeping the details panel", async () => {
    await mount()
    await press(info())
    await press(container.querySelector<HTMLElement>('[data-all-history]')!)
    expect(container.querySelector('[role="complementary"][aria-label="History"] [data-history]')).not.toBeNull()
    expect(shown()).toEqual({ focus: 'playing', id: '7' })
  })

  it('keeps a pinned node when the selection is cleared', async () => {
    await mount()
    await act(async () => harness.canvas.onSelectNode(5))
    await act(async () => harness.canvas.onOpenDetails())
    await act(async () => harness.canvas.onSelectNode(null))
    await settle()
    expect(shown()).toEqual({ focus: 'node', id: '5' })
  })

  it('closes the panel on Escape, then clears the selection, then closes the left panel', async () => {
    await mount()
    await act(async () => harness.toggleRail!('account'))
    await act(async () => harness.canvas.onSelectNode(5))
    await act(async () => harness.canvas.onOpenDetails())
    await settle()
    expect(details()).not.toBeNull()
    expect(container.querySelector('[role="complementary"][aria-label="Account"]')).not.toBeNull()

    await escape()
    expect(details()).toBeNull()
    expect(harness.canvas.selectedNodeId).toBe(5)
    await escape()
    expect(harness.canvas.selectedNodeId).toBeNull()
    expect(container.querySelector('[role="complementary"][aria-label="Account"]')).not.toBeNull()
    await escape()
    expect(container.querySelector('[role="complementary"][aria-label="Account"]')).toBeNull()
  })

  it('takes its wide layout from the width the panel is drawn at (#634)', async () => {
    const width = window.innerWidth
    try {
      window.innerWidth = 1600
      await mount()
      await press(info())
      expect(details()!.dataset.wide).toBe('false')
      localStorage.setItem(PANEL_WIDTHS_KEY, JSON.stringify({ right: 480 }))
      await act(async () => reloadPanelWidths())
      await settle()
      expect(details()!.dataset.wide).toBe('true')
    } finally {
      window.innerWidth = width
      localStorage.removeItem(PANEL_WIDTHS_KEY)
      reloadPanelWidths()
    }
  })

  it('stays closed with nothing playing and nothing selected, and closes on the playing track when playback ends', async () => {
    await mount()
    await press(info())
    expect(details()).not.toBeNull()
    playbackState.currentTitle = null
    playbackState.status = { ...playbackState.status, currentRecordingNodeId: null }
    // Something else re-renders the workspace: the left panel opening.
    await act(async () => harness.toggleRail!('account'))
    await settle()
    expect(details()).toBeNull()
  })
})
