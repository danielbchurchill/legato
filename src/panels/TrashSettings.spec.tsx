// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountContext, type AccountUser } from '../auth/accountContext'
import { ToastProvider } from '../ui/Toast'
import { TouchLayoutContext } from '../ui/touchLayout'
import { TrashPage, TrashSettingsRow } from '../phone/TrashPage'
import { TrashSettings } from './TrashSettings'
import { deletedWhen, expiresWhen, type TrashList } from './trashApi'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* Settings' trash (#593), on the desktop and the phone: what's in it, when,
 * and how much space, restore on each, the total, and "empty trash now",
 * which asks first and says it can't be undone. */

const OWNER: AccountUser = { role: 'owner', provider: 'local', displayName: null, email: null }
const LEGACY: AccountUser = { role: 'legacy', provider: 'github', displayName: 'Sam', email: null }

const NOW = Date.parse('2026-12-03T12:00:00Z')

const LIST: TrashList = {
  items: [
    {
      id: 12,
      kind: 'track',
      title: 'Tide',
      artist: 'The Crossing',
      deletedAt: '2026-12-03 09:00:00',
      expiresAt: '2027-01-02 09:00:00',
      fileCount: 1,
      bytes: 28_000_000,
      from: ['The Crossing/Night Ferry/02 Tide.flac'],
    },
    {
      id: 11,
      kind: 'album',
      title: 'Night Ferry',
      artist: 'The Crossing',
      deletedAt: '2026-11-30 10:00:00',
      expiresAt: '2026-12-30 10:00:00',
      fileCount: 14,
      bytes: 512_000_000,
      from: ['The Crossing/Night Ferry'],
    },
  ],
  fileCount: 15,
  bytes: 540_000_000,
}

let root: Root | null = null
let list: TrashList
let requests: { method: string; path: string }[]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  list = LIST
  requests = []
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      addEventListener() {}
      removeEventListener() {}
      readyState = 0
      close() {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname.replace('/api/v1', '')
      const method = init?.method ?? 'GET'
      requests.push({ method, path })
      if (path === '/trash' && method === 'GET') return { ok: true, status: 200, json: async () => list }
      if (path === '/trash' && method === 'DELETE') {
        return { ok: true, status: 200, json: async () => ({ items: 2, fileCount: 15, bytes: 540_000_000, waiting: 0 }) }
      }
      if (path.endsWith('/restore')) return { ok: true, status: 200, json: async () => ({ restored: {} }) }
      return { ok: false, status: 404, json: async () => null }
    }),
  )
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function mount(user: AccountUser | null, children: ReactNode, touch = false) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root!.render(
      createElement(
        AccountContext.Provider,
        { value: user },
        createElement(TouchLayoutContext.Provider, { value: touch }, createElement(ToastProvider, null, children)),
      ),
    ),
  )
  await settle()
  return container
}

function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent)?.trim() === name)
  if (!found) throw new Error(`no button "${name}" in: ${document.body.textContent}`)
  return found as HTMLButtonElement
}

describe('the words', () => {
  it('say when each was deleted and when it goes for good', () => {
    expect(deletedWhen(LIST.items[0], NOW)).toBe('deleted today')
    expect(deletedWhen(LIST.items[1], NOW)).toBe('deleted 3 days ago')
    expect(expiresWhen(LIST.items[1], NOW)).toBe('goes for good in 27 days')
    expect(expiresWhen({ expiresAt: '2026-12-03 11:00:00' }, NOW)).toBe('goes for good today')
  })
})

describe('Settings → library on the desktop', () => {
  it("lists what's in the trash, newest first, with when, files and space, and the total", async () => {
    const container = await mount(OWNER, createElement(TrashSettings))
    const section = container.querySelector('[aria-label="Trash"]')!
    expect(section.textContent).toContain('2 items · 540 MB')
    const rows = [...section.querySelectorAll('li')].map((li) => li.textContent)
    expect(rows[0]).toContain('Tide')
    expect(rows[0]).toContain('track by The Crossing · deleted today')
    expect(rows[0]).toContain('1 file · 28.0 MB')
    expect(rows[1]).toContain('Night Ferry')
    expect(rows[1]).toContain('14 files · 512 MB')
    expect(rows[1]).toContain('goes for good in 27 days')
    expect(section.textContent).toContain('.legato-trash folder at the top of their library folder')
    expect(section.textContent).toContain('30 days')
  })

  it('restores one', async () => {
    await mount(OWNER, createElement(TrashSettings))
    await act(async () => button('Restore Night Ferry').click())
    await settle()
    expect(requests).toContainEqual({ method: 'POST', path: '/trash/11/restore' })
    expect(document.body.textContent).toContain('put back')
  })

  it('asks before emptying, says how many files and how much space, and that it can\'t be undone', async () => {
    await mount(OWNER, createElement(TrashSettings))
    act(() => button('empty trash now').click())
    await settle()
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Empty the trash?')
    expect(dialog.textContent).toContain('15 files · 540 MB will be removed from the disk for good.')
    expect(dialog.textContent).toContain("This can't be undone.")
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false)
    // Cancel has the focus; empty trash is the no-undo pill.
    expect(document.activeElement?.textContent).toBe('cancel')

    await act(async () => button('empty trash').click())
    await settle()
    expect(requests).toContainEqual({ method: 'DELETE', path: '/trash' })
    expect(document.body.textContent).toContain('trash emptied')
  })

  it('offers no emptying when there is nothing in it', async () => {
    list = { items: [], fileCount: 0, bytes: 0 }
    const container = await mount(OWNER, createElement(TrashSettings))
    expect(container.textContent).toContain('empty')
    expect([...document.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('empty trash now')
  })

  it('is the owner\'s alone', async () => {
    const container = await mount(LEGACY, createElement(TrashSettings))
    expect(container.textContent).toBe('')
    expect(requests).toEqual([])
  })
})

describe("the phone's Settings", () => {
  it('has a Trash row with the total, for the owner', async () => {
    const container = await mount(OWNER, createElement(TrashSettingsRow), true)
    expect(container.textContent).toContain('Trash')
    expect(container.textContent).toContain('2 items · 540 MB')
    act(() => root!.unmount())
    root = null
    const other = await mount(LEGACY, createElement(TrashSettingsRow), true)
    expect(other.textContent).toBe('')
  })

  it('lists the same with restore on each, and empties after asking', async () => {
    const container = await mount(OWNER, createElement(TrashPage), true)
    expect(container.textContent).toContain('in the trash · 15 files · 540 MB')
    expect(container.textContent).toContain('The Crossing · deleted 3 days ago14 files · 512 MBgoes for good in 27 days')
    await act(async () => button('Restore Tide').click())
    await settle()
    expect(requests).toContainEqual({ method: 'POST', path: '/trash/12/restore' })

    act(() => button('Empty trash now, for good').click())
    await settle()
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("This can't be undone.")
    await act(async () => button('empty trash').click())
    await settle()
    expect(requests).toContainEqual({ method: 'DELETE', path: '/trash' })
  })
})
