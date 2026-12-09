// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { usePlayback } from '../playback/usePlayback'
import type { AttentionRow } from './libraryHealth'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const health = vi.hoisted(() => ({ rows: null as AttentionRow[] | null }))
// The newest session GET /plays/history?scope=session sends.
const history = vi.hoisted(() => ({ sessions: [] as { startedAt: string; plays: unknown[] }[] }))
vi.mock('./libraryHealth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./libraryHealth')>()),
  useAttention: () => ({ rows: health.rows, fixes: null, written: null }),
}))
vi.mock('../playback/useStreamQuality', () => ({
  useStreamQuality: () => ({ path: 'home', label: 'original', sentence: 'Streams each file as it is.' }),
}))

import { AccountContext, type AccountUser } from '../auth/accountContext'
import { YouPage } from './YouPage'

const roots: Root[] = []

beforeEach(() => {
  health.rows = null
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
  history.sessions = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ sessions: history.sessions }), { status: 200, headers: { 'Content-Type': 'application/json' } })),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const OWNER = { role: 'owner', provider: 'password', displayName: 'Robin', email: null } as AccountUser

function render() {
  const handlers = {
    onOpenAccount: vi.fn(),
    onOpenHealth: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenHistory: vi.fn(),
    onOpenInsights: vi.fn(),
    onOpenFolders: vi.fn(),
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  const playback = { status: { currentFileId: null, streaming: false } } as unknown as ReturnType<typeof usePlayback>
  act(() => root.render(createElement(AccountContext.Provider, { value: OWNER }, createElement(YouPage, { playback, ...handlers }))))
  const button = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      (b.getAttribute('aria-label') ?? b.textContent?.trim())?.startsWith(name),
    )!
  return { container, button, ...handlers }
}

describe('You', () => {
  it('holds the account, the connection, and the rail\'s places, under "You"', () => {
    const { container, button, onOpenAccount, onOpenHealth, onOpenSettings, onOpenHistory, onOpenInsights, onOpenFolders } = render()
    expect(container.querySelector('h1')?.textContent).toBe('You')
    expect(container.querySelector('h1')?.className).toContain('text-display')
    const account = button('Account: Robin')
    expect(account.className).toContain('min-h-[72px]')
    expect(account.textContent).toContain('owner ·')
    act(() => account.click())
    act(() => button('Library health').click())
    act(() => button('Settings').click())
    expect(onOpenAccount).toHaveBeenCalledOnce()
    expect(onOpenHealth).toHaveBeenCalledOnce()
    expect(onOpenSettings).toHaveBeenCalledOnce()
    // #644: History, Insights and Folders and tags, in the board's order.
    const places = [...container.querySelectorAll('button')].map((b) => b.textContent?.trim()).slice(2)
    expect(places.map((p) => p?.replace(/\d.*$/, ''))).toEqual(['History', 'Library health', 'Insights', 'Folders and tags', 'Settings'])
    act(() => button('History').click())
    act(() => button('Insights').click())
    act(() => button('Folders and tags').click())
    expect(onOpenHistory).toHaveBeenCalledOnce()
    expect(onOpenInsights).toHaveBeenCalledOnce()
    expect(onOpenFolders).toHaveBeenCalledOnce()
    // What stays on the desktop, as DESIGN.md lists it.
    expect(container.textContent).toContain('Only what belongs to a computer stays there')
    expect(container.textContent).toContain('the mini-map and volume levelling')
  })

  it("says how many tracks the newest session has had while it's from today or yesterday", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 8, 22, 0), toFake: ['Date'] })
    history.sessions = [{ startedAt: new Date(2026, 11, 8, 20, 58).toISOString(), plays: new Array(10).fill({}) }]
    const { button } = render()
    await vi.waitFor(() => expect(button('History').textContent).toBe('History10 tracks tonight'))
    vi.useRealTimers()
  })

  it('names where this device reaches the server, and opens the explanation', () => {
    const { button } = render()
    const connection = button('Home network · original')
    expect(connection.textContent).toContain('Home network')
    expect(connection.querySelector('.mono')?.textContent).toBe('original')
    act(() => connection.click())
    expect(document.body.textContent).toContain('Streams each file as it is.')
  })

  it("says how many of health's lists need a look, with a dot, and nothing when all is clear", () => {
    health.rows = []
    expect(render().button('Library health').textContent?.trim()).toBe('Library health')
    health.rows = [{ status: 'warn' } as AttentionRow, { status: 'bad' } as AttentionRow]
    expect(render().button('Library health').textContent?.trim()).toBe('Library health2 need a look')
  })

  it('makes every row at least 52px', () => {
    const { container } = render()
    for (const row of container.querySelectorAll('button')) expect(row.className).toMatch(/min-h-\[(52|72)px\]/)
  })
})
