// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountContext, type AccountUser } from '../auth/accountContext'
import { ToastProvider } from '../ui/Toast'
import { TouchLayoutContext } from '../ui/touchLayout'
import { TrashPage, TrashSettingsRow } from '../phone/TrashPage'
import { TrashSettings } from './TrashSettings'
import { deletedWhen, emptiedWords, emptySentence, expiresWhen, type Emptied, type TrashItem, type TrashList } from './trashApi'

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

/* #615: an item whose row names a place outside its library folder's trash,
 * which the server won't empty or put back, in the server's words. */
const REFUSED: TrashItem = {
  id: 9,
  kind: 'album',
  title: 'Low Tide',
  artist: 'Paper Lanterns',
  deletedAt: '2026-11-20 10:00:00',
  expiresAt: '2026-12-20 10:00:00',
  fileCount: 3,
  bytes: 90_000_000,
  from: ['Paper Lanterns/Low Tide'],
  refused: {
    reason: 'outside_trash',
    error: "Legato's record puts it outside the trash, so Legato won't remove anything there or put it back.",
    path: '/music/Paper Lanterns/Low Tide',
  },
}

const WITH_REFUSED: TrashList = { items: [...LIST.items, REFUSED], fileCount: 18, bytes: 630_000_000 }

let root: Root | null = null
let list: TrashList
let emptied: Emptied
let requests: { method: string; path: string }[]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  list = LIST
  emptied = { items: 2, fileCount: 15, bytes: 540_000_000, waiting: 0 }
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
      if (path === '/trash' && method === 'DELETE') return { ok: true, status: 200, json: async () => emptied }
      if (path.endsWith('/restore')) return { ok: true, status: 200, json: async () => ({ restored: {} }) }
      if (path.endsWith('/forget')) return { ok: true, status: 200, json: async () => ({ forgotten: Number(path.split('/')[2]) }) }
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

/** Waits out a closing dialog's exit (Dialog.tsx's EXIT_MS), after which it unmounts. */
async function dialogGone() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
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

  // #615: an item the server refused had been counted as waiting for a drive.
  it('tell an item the server refused apart from one waiting for a drive', () => {
    const refusedOnly = emptiedWords({ items: 0, fileCount: 0, bytes: 0, waiting: 0, refused: 1 })
    expect(refusedOnly.title).toBe('nothing removed')
    expect(refusedOnly.description).toBe(
      "1 item was left on the disk: it isn't safely inside the trash, so Legato won't remove it. It's marked in the list.",
    )
    expect(refusedOnly.description).not.toContain("isn't connected")

    const both = emptiedWords({ items: 2, fileCount: 15, bytes: 540_000_000, waiting: 1, refused: 2 })
    expect(both.title).toBe('trash emptied')
    expect(both.description).toBe(
      '15 files · 540 MB removed for good. ' +
        "1 item on a drive that isn't connected waits for it. " +
        "2 items were left on the disk: they aren't safely inside the trash, so Legato won't remove them. They're marked in the list.",
    )

    expect(emptiedWords({ items: 0, fileCount: 0, bytes: 0, waiting: 2, refused: 0 }).description).toBe(
      "2 items on a drive that isn't connected wait for it.",
    )
    expect(emptiedWords({ items: 0, fileCount: 0, bytes: 0, waiting: 0, refused: 0 }).description).toBe('The trash was already empty.')
    // A server older than #615 sends no refused count.
    expect(emptiedWords({ items: 1, fileCount: 1, bytes: 28_000_000, waiting: 0 }).description).toBe('1 file · 28.0 MB removed for good.')
  })

  it("leave a refused item out of what emptying says it removes, and say it stays", () => {
    expect(emptySentence(WITH_REFUSED)).toBe(
      "15 files · 540 MB will be removed from the disk for good. This can't be undone. The item marked in the list stays where it is.",
    )
    expect(emptySentence(LIST)).toBe("15 files · 540 MB will be removed from the disk for good. This can't be undone.")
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

  it("says when emptying was refused for an item, rather than that a drive isn't connected", async () => {
    list = WITH_REFUSED
    emptied = { items: 2, fileCount: 15, bytes: 540_000_000, waiting: 0, refused: 1 }
    await mount(OWNER, createElement(TrashSettings))
    act(() => button('empty trash now').click())
    await settle()
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('The item marked in the list stays where it is.')
    await act(async () => button('empty trash').click())
    await settle()
    const toast = document.body.textContent!
    expect(toast).toContain('trash emptied')
    expect(toast).toContain("1 item was left on the disk: it isn't safely inside the trash, so Legato won't remove it.")
    expect(toast).not.toContain("isn't connected")
  })

  it('marks an item the server refused, with its reason, and offers to take it out of the list in place of restore', async () => {
    list = WITH_REFUSED
    const container = await mount(OWNER, createElement(TrashSettings))
    const row = [...container.querySelectorAll('li')].find((li) => li.textContent!.includes('Low Tide'))!
    // Under the item: the warn dot beside the reason, the place on the disk
    // in mono, and the one thing to do. No date for going for good, which it
    // never will, and no restore, which the server refuses.
    const mark = row.querySelector('[data-refused]')!
    const dot = mark.querySelector('[aria-hidden="true"].rounded-full')!
    expect(dot.className).toContain('--color-warn')
    expect(dot.parentElement!.textContent).toBe(REFUSED.refused!.error)
    const place = [...mark.querySelectorAll('.mono')].map((el) => el.textContent)
    expect(place).toEqual(['/music/Paper Lanterns/Low Tide'])
    expect(row.textContent).not.toContain('goes for good')
    expect([...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Take Low Tide out of the list'])
    expect(row.textContent).not.toContain('restore')
    // The others keep restore and their date.
    expect(container.textContent).toContain('goes for good in 27 days')
    expect(button('Restore Night Ferry')).toBeTruthy()
  })

  it('asks before taking a refused item out of the list, and says its files stay where they are', async () => {
    list = WITH_REFUSED
    await mount(OWNER, createElement(TrashSettings))
    act(() => button('Take Low Tide out of the list').click())
    await settle()
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Take Low Tide out of the list?')
    expect(dialog.textContent).toContain('Its files stay where they are: nothing on the disk is removed or moved.')
    expect(requests.some((r) => r.path.endsWith('/forget'))).toBe(false)
    expect(document.activeElement?.textContent).toBe('cancel')

    // cancel asks nothing of the server.
    act(() => button('cancel').click())
    await dialogGone()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(requests.some((r) => r.path.endsWith('/forget'))).toBe(false)

    act(() => button('Take Low Tide out of the list').click())
    await settle()
    await act(async () => button('take out of list').click())
    await settle()
    expect(requests).toContainEqual({ method: 'POST', path: '/trash/9/forget' })
    expect(requests.some((r) => r.method === 'DELETE' || r.path.endsWith('/restore'))).toBe(false)
    expect(document.body.textContent).toContain('taken out of the list')
    expect(document.body.textContent).toContain('Low Tide · its files stay where they are')
  })

  it('offers no emptying when the only items are ones the server refused', async () => {
    list = { items: [REFUSED], fileCount: 3, bytes: 90_000_000 }
    await mount(OWNER, createElement(TrashSettings))
    expect([...document.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('empty trash now')
    expect(button('Take Low Tide out of the list')).toBeTruthy()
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

  it('marks a refused item with its reason, says so after emptying, and takes it out of the list after asking', async () => {
    list = WITH_REFUSED
    emptied = { items: 2, fileCount: 15, bytes: 540_000_000, waiting: 0, refused: 1 }
    const container = await mount(OWNER, createElement(TrashPage), true)
    expect(container.textContent).toContain(
      `Paper Lanterns · deleted 13 days ago3 files · 90.0 MB${REFUSED.refused!.error}/music/Paper Lanterns/Low Tidetake out of list`,
    )
    expect(container.textContent).not.toContain('goes for good in 17 days')
    expect(document.querySelector('button[aria-label="Restore Low Tide"]')).toBeNull()

    act(() => button('Empty trash now, for good').click())
    await settle()
    await act(async () => button('empty trash').click())
    await settle()
    expect(document.body.textContent).toContain("1 item was left on the disk: it isn't safely inside the trash, so Legato won't remove it.")
    expect(document.body.textContent).not.toContain("isn't connected")
    await dialogGone()

    act(() => button('Take Low Tide out of the list').click())
    await settle()
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain(
      'Its files stay where they are: nothing on the disk is removed or moved.',
    )
    await act(async () => button('take out of list').click())
    await settle()
    expect(requests).toContainEqual({ method: 'POST', path: '/trash/9/forget' })
    expect(document.body.textContent).toContain('taken out of the list')
  })

  it('offers no emptying when only refused items are left', async () => {
    list = { items: [REFUSED], fileCount: 3, bytes: 90_000_000 }
    const container = await mount(OWNER, createElement(TrashPage), true)
    expect(document.querySelector('button[aria-label="Empty trash now, for good"]')).toBeNull()
    expect(container.textContent).toContain('.legato-trash')
  })
})
