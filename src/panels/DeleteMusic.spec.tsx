// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountContext, type AccountUser } from '../auth/accountContext'
import { ToastProvider } from '../ui/Toast'
import { ToastContext } from '../ui/toastContext'
import type { MenuAction } from '../ui/useMenu'
import { DeleteMusicHost } from './DeleteMusic'
import { DeleteNodeButton } from './DeleteNodeButton'
import { useMusicActions, type MusicTarget, type QueueTracks } from './musicActions'
import { closeDeleteRequest, requestDelete, type DeletePreview } from './trashApi'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* Deleting a track or an album (#593): the row menu's item and the details'
 * button, only for the owner; the confirmation that names what goes; and
 * the toast after it, with undo. */

const OWNER: AccountUser = { role: 'owner', provider: 'local', displayName: null, email: null }
const LEGACY: AccountUser = { role: 'legacy', provider: 'github', displayName: 'Sam', email: null }
const ALBUM: MusicTarget = { kind: 'album', id: 2, title: 'Night Ferry' }
const TRACK: MusicTarget = { kind: 'track', id: 7, title: 'Harbour Lights' }

const ALBUM_PREVIEW: DeletePreview = {
  kind: 'album',
  nodeId: 2,
  title: 'Night Ferry',
  artist: 'The Crossing',
  files: [
    { path: 'The Crossing/Night Ferry/01 Harbour Lights.flac', bytes: 30_000_000, present: true },
    { path: 'The Crossing/Night Ferry/02 Tide.flac', bytes: 28_000_000, present: true },
  ],
  folders: ['The Crossing/Night Ferry'],
  otherFiles: 1,
  fileCount: 3,
  bytes: 58_400_000,
  refusal: null,
}

const TRACK_PREVIEW: DeletePreview = {
  kind: 'track',
  nodeId: 7,
  title: 'Harbour Lights',
  artist: 'The Crossing',
  files: [
    { path: 'The Crossing/Night Ferry/01 Harbour Lights.flac', bytes: 30_000_000, present: true },
    { path: 'Downloads/01 Harbour Lights.mp3', bytes: 9_000_000, present: true },
  ],
  folders: [],
  otherFiles: 0,
  fileCount: 2,
  bytes: 39_000_000,
  refusal: null,
}

const ITEM = {
  id: 11,
  kind: 'album',
  title: 'Night Ferry',
  artist: 'The Crossing',
  deletedAt: '2026-12-03 10:00:00',
  expiresAt: '2027-01-02 10:00:00',
  fileCount: 3,
  bytes: 58_400_000,
  from: ['The Crossing/Night Ferry'],
}

let root: Root | null = null
let previews: Record<number, DeletePreview>
let requests: { method: string; path: string; body?: unknown }[]

beforeEach(() => {
  previews = { 2: ALBUM_PREVIEW, 7: TRACK_PREVIEW }
  requests = []
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname.replace('/api/v1', '')
      const method = init?.method ?? 'GET'
      requests.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      const plan = path.match(/^\/trash\/plan\/(\d+)$/)
      if (plan) return { ok: true, status: 200, json: async () => previews[Number(plan[1])] }
      if (path === '/trash' && method === 'POST') {
        return { ok: true, status: 201, json: async () => ({ item: ITEM, deleted: { recordings: [7, 8], releases: [2], files: [70, 80] } }) }
      }
      if (path === '/trash/11/restore') return { ok: true, status: 200, json: async () => ({ restored: {} }) }
      return { ok: false, status: 404, json: async () => null }
    }),
  )
})

afterEach(() => {
  act(() => closeDeleteRequest())
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function mount(user: AccountUser | null, children: ReactNode) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(createElement(AccountContext.Provider, { value: user }, createElement(ToastProvider, null, children))))
  return container
}

function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent)?.trim() === name)
  if (!found) throw new Error(`no button "${name}" in: ${document.body.textContent}`)
  return found as HTMLButtonElement
}

describe('the delete item', () => {
  function labels(user: AccountUser | null, target: MusicTarget): string[] {
    const found: { items: MenuAction[] } = { items: [] }
    function Probe() {
      found.items = useMusicActions(target, vi.fn() as unknown as QueueTracks, { extra: [{ label: 'go to album' }] })
      return null
    }
    root = createRoot(document.createElement('div'))
    act(() =>
      root!.render(
        createElement(
          AccountContext.Provider,
          { value: user },
          createElement(ToastContext.Provider, { value: { show: () => 0, dismiss: () => undefined } }, createElement(Probe)),
        ),
      ),
    )
    const result = found.items.map((i) => i.label)
    act(() => root!.unmount())
    root = null
    return result
  }

  it("is on a track's and an album's menu for the owner, after the place's own items", () => {
    expect(labels(OWNER, TRACK)).toEqual(['play next', 'add to queue', 'add to playlist', 'go to album', 'delete'])
    expect(labels(OWNER, ALBUM)).toContain('delete')
  })

  it('is offered to no other account', () => {
    expect(labels(LEGACY, TRACK)).not.toContain('delete')
    expect(labels(null, ALBUM)).not.toContain('delete')
  })

  it("is a button on a track's and an album's details, for the owner only", () => {
    mount(OWNER, [
      createElement(DeleteNodeButton, { key: 'a', node: { id: 2, type: 'release', title: 'Night Ferry' } }),
      createElement(DeleteNodeButton, { key: 't', node: { id: 7, type: 'recording', title: 'Harbour Lights' } }),
      createElement(DeleteNodeButton, { key: 'r', node: { id: 9, type: 'artist', title: 'The Crossing' } }),
    ])
    expect([...document.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Delete this album',
      'Delete this track',
    ])
    act(() => root!.unmount())
    mount(LEGACY, createElement(DeleteNodeButton, { node: { id: 2, type: 'release', title: 'Night Ferry' } }))
    expect(document.querySelectorAll('button[aria-label^="Delete"]')).toHaveLength(0)
  })
})

describe('the confirmation', () => {
  it("names an album's folder, how many files and how much space, before anything is deleted", async () => {
    mount(OWNER, createElement(DeleteMusicHost))
    act(() => requestDelete(ALBUM))
    await settle()
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Delete Night Ferry?')
    expect(dialog.textContent).toContain('3 files (58.4 MB) move to the trash')
    expect(dialog.textContent).toContain('30 days')
    expect(dialog.textContent).toContain('The Crossing/Night Ferry/')
    expect(dialog.textContent).toContain("with 1 file that isn't music")
    expect(requests.filter((r) => r.method !== 'GET')).toEqual([])
    // Cancel takes the focus, as an alert's does.
    expect(document.activeElement?.textContent).toBe('cancel')
  })

  it('lists each file of a track the library shows once, with its size', async () => {
    mount(OWNER, createElement(DeleteMusicHost))
    act(() => requestDelete(TRACK))
    await settle()
    const files = [...document.querySelectorAll('[aria-label="Files"] li')].map((li) => li.textContent)
    expect(files).toEqual(['The Crossing/Night Ferry/01 Harbour Lights.flac30.0 MB', 'Downloads/01 Harbour Lights.mp39.0 MB'])
    expect(document.body.textContent).toContain('2 files (39.0 MB)')
  })

  it("says why a library folder that can't be written refuses, and offers no delete", async () => {
    previews[2] = {
      ...ALBUM_PREVIEW,
      refusal: { reason: 'read_only', error: '/music/The Crossing is on a read-only drive or mount, so nothing was moved to the trash.' },
    }
    mount(OWNER, createElement(DeleteMusicHost))
    act(() => requestDelete(ALBUM))
    await settle()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('read-only drive or mount')
    expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe("Can't delete Night Ferry")
    expect(document.body.textContent).not.toContain('move to the trash')
    expect([...document.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['close'])
  })

  it('cancels without deleting anything', async () => {
    mount(OWNER, createElement(DeleteMusicHost))
    act(() => requestDelete(ALBUM))
    await settle()
    act(() => button('cancel').click())
    await settle()
    expect(requests.some((r) => r.method === 'POST')).toBe(false)
  })

  it('deletes, closes, says what went in a toast, and undo puts it back', async () => {
    const onDeleted = vi.fn()
    mount(OWNER, createElement(DeleteMusicHost, { onDeleted }))
    act(() => requestDelete(ALBUM))
    await settle()
    await act(async () => button('delete').click())
    await settle()

    expect(requests.find((r) => r.method === 'POST')).toEqual({ method: 'POST', path: '/trash', body: { nodeId: 2 } })
    expect(onDeleted).toHaveBeenCalledWith({ recordings: [7, 8], releases: [2], files: [70, 80] })
    const toast = document.querySelector('[role="status"]')!
    expect(toast.textContent).toContain('moved to the trash')
    expect(toast.textContent).toContain('Night Ferry · 3 files · 58.4 MB')

    await act(async () => button('undo').click())
    await settle()
    expect(requests.at(-1)).toMatchObject({ method: 'POST', path: '/trash/11/restore' })
    expect(document.body.textContent).toContain('put back')
  })

  it('is never drawn for another account, even if something asks', async () => {
    mount(LEGACY, createElement(DeleteMusicHost))
    act(() => requestDelete(ALBUM))
    await settle()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(requests).toEqual([])
  })
})
