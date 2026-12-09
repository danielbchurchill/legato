// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// A phone's browser asks the server for its folders, never the system.
vi.mock('../library/folderPicker', () => ({ FOLDER_PICKER: 'server' }))
vi.mock('../library/ServerFolderPicker', () => ({
  ServerFolderPicker: ({ open, onChoose }: { open: boolean; onChoose: (path: string) => void }) =>
    open ? createElement('button', { onClick: () => onChoose('/music/new') }, 'choose /music/new') : null,
}))
vi.mock('../hooks/useWs', () => ({ useWsEvent: () => undefined }))

import { FoldersPage } from './FoldersPage'

const roots: Root[] = []
let roots_: { id: number; path: string; label: string | null; watch_status: string }[] = []
const calls: { method: string; path: string; body?: unknown }[] = []

beforeEach(() => {
  roots_ = [{ id: 1, path: '/music/library', label: null, watch_status: 'watching' }]
  calls.length = 0
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://test').pathname.replace(/^\/api\/v1/, '')
      const method = init?.method ?? 'GET'
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      let body: unknown = []
      if (path === '/library-roots' && method === 'POST') {
        roots_ = [...roots_, { id: 2, path: '/music/new', label: null, watch_status: 'watching' }]
        body = roots_[1]
      } else if (path === '/library-roots/1' && method === 'DELETE') {
        roots_ = roots_.filter((r) => r.id !== 1)
        body = {}
      } else if (path === '/library-roots') body = roots_
      else if (path === '/tag-writes') body = [{ status: 'pending_review' }, { status: 'pending_review' }, { status: 'written' }]
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function render() {
  const onOpenWorklist = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(FoldersPage, { onOpenWorklist })))
  await vi.waitFor(() => expect(container.textContent).toContain('/music/library'))
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim())?.startsWith(name))
  return { container, button, onOpenWorklist }
}

describe('Folders and tags on the phone', () => {
  it("lists the library's folders in the touch layout, each with rescan and remove", async () => {
    const { container, button } = await render()
    expect(container.querySelector('h1')!.textContent).toBe('Folders and tags')
    expect(button('Remove /music/library')!.style.width).toBe('44px')
    act(() => button('rescan')!.click())
    expect(calls).toContainEqual({ method: 'POST', path: '/scan', body: { libraryRootId: 1 } })
  })

  it("adds a folder through the server's own folder listing", async () => {
    const { container, button } = await render()
    await act(async () => button('add folder')!.click())
    await act(async () => button('choose /music/new')!.click())
    expect(calls).toContainEqual({ method: 'POST', path: '/library-roots', body: { path: '/music/new' } })
    await vi.waitFor(() => expect(container.textContent).toContain('/music/new'))
  })

  it('asks before removing a folder, as the desktop does', async () => {
    const { container, button } = await render()
    act(() => button('Remove /music/library')!.click())
    expect(document.body.textContent).toContain('Legato stops watching it')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === 'remove')!.click())
    expect(calls).toContainEqual({ method: 'DELETE', path: '/library-roots/1', body: undefined })
    await vi.waitFor(() => expect(container.textContent).toContain('No music folders yet'))
  })

  it('pushes the tag writes and the metadata gaps, counting the writes waiting', async () => {
    const { button, onOpenWorklist } = await render()
    await vi.waitFor(() => expect(button('Tag writes')!.textContent).toContain('2'))
    expect(button('Tag writes')!.textContent).toContain('1 written, which can be reverted')
    act(() => button('Tag writes')!.click())
    act(() => button('Metadata gaps')!.click())
    expect(onOpenWorklist.mock.calls).toEqual([['tag-writes'], ['gaps']])
  })
})
