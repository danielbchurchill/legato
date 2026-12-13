// @vitest-environment jsdom
import { act, createElement, useEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountContext, type AccountUser } from '../auth/accountContext'
import { ToastProvider } from '../ui/Toast'
import { DEFAULT_GAP_VIEW, libraryFolderOf, type WorklistItem } from './healthData'
import { Worklist } from './Worklists'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* Missing files (#666): a rescan says when it fails, of the folder the
 * file is really in. */

const ws = vi.hoisted(() => ({ handlers: new Map<string, Set<(payload?: unknown) => void>>() }))

vi.mock('../hooks/useWs', () => ({
  useWsEvent: (names: string[], onEvent: (payload?: unknown) => void) => {
    const latest = useRef(onEvent)
    latest.current = onEvent
    const key = names.join(',')
    useEffect(() => {
      const handler = (payload?: unknown) => latest.current(payload)
      for (const name of key.split(',')) {
        if (!ws.handlers.has(name)) ws.handlers.set(name, new Set())
        ws.handlers.get(name)!.add(handler)
      }
      return () => {
        for (const name of key.split(',')) ws.handlers.get(name)?.delete(handler)
      }
    }, [key])
  },
}))

const OWNER: AccountUser = { role: 'owner', provider: 'local', displayName: null, email: null }

const missing = (fileId: number, nodeId: number, nodeTitle: string, filePath: string): WorklistItem => ({
  type: 'missing_file',
  fileId,
  filePath,
  nodeId,
  nodeTitle,
  missingSince: '2026-12-01 10:00:00',
})

let worklist: WorklistItem[]
let requests: { method: string; path: string }[]
let answers: Record<string, { status: number; body: unknown }>
let root: Root | null = null

beforeEach(() => {
  worklist = [
    missing(1, 10, 'Harbour Lights', '/music/Night Ferry/01 Harbour Lights.mp3'),
    missing(2, 11, 'Tide', '/music/Night Ferry/02 Tide.mp3'),
    missing(3, 12, 'Lantern', '/music/Night Ferry/03 Lantern.flac'),
  ]
  requests = []
  answers = {}
  ws.handlers.clear()
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname.replace('/api/v1', '')
      const method = init?.method ?? 'GET'
      requests.push({ method, path })
      const answer = answers[`${method} ${path}`]
      if (answer) return Response.json(answer.body, { status: answer.status })
      if (path === '/hygiene/worklist') return Response.json(worklist)
      if (path === '/library-roots') {
        return Response.json([
          { id: 1, path: '/music' },
          { id: 2, path: '/music old' },
        ])
      }
      return Response.json({ error: 'not found' }, { status: 404 })
    }),
  )
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function mount(user: AccountUser | null) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root!.render(
      createElement(
        AccountContext.Provider,
        { value: user },
        createElement(
          ToastProvider,
          null,
          createElement(Worklist, { kind: 'missing', gapView: DEFAULT_GAP_VIEW, onGapViewChange: () => undefined, onFocusNode: () => undefined }),
        ),
      ),
    ),
  )
  await settle()
  return container
}

function buttons(): string[] {
  return [...document.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '')
}

function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
  if (!found) throw new Error(`no button "${name}" in: ${buttons().join(' | ')}`)
  return found
}

async function click(name: string) {
  await act(async () => button(name).click())
  await settle()
}

function emit(name: string, payload: unknown) {
  act(() => {
    for (const handler of ws.handlers.get(name) ?? []) handler(payload)
  })
}

describe('rescanning', () => {
  it('rescans only the folder a file is in, and comes back from "Rescanning…" when the scan ends or fails', async () => {
    worklist = [missing(1, 10, 'Old Song', '/music old/old.mp3')]
    answers['POST /scan'] = { status: 200, body: { jobIds: [5] } }
    await mount(OWNER)
    expect(buttons()).toContain('Rescan /music old')
    expect(buttons()).not.toContain('Rescan /music')

    await click('Rescan /music old')
    expect(button('Rescanning…').disabled).toBe(true)
    emit('scan:done', { jobId: 9, libraryRootId: 1 })
    expect(buttons()).toContain('Rescanning…')
    emit('scan:done', { jobId: 5, libraryRootId: 2 })
    expect(buttons()).toContain('Rescan /music old')

    await click('Rescan /music old')
    emit('scan:error', { jobId: 6, libraryRootId: 2, error: "/music old isn't reachable." })
    expect(buttons()).toContain('Rescan /music old')
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Couldn't rescan /music old. /music old isn't reachable.")
  })

  it('says so when the rescan is refused', async () => {
    answers['POST /scan'] = { status: 400, body: { error: 'no matching enabled library root' } }
    await mount(OWNER)
    await click('Rescan /music')
    expect(buttons()).toContain('Rescan /music')
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Couldn't rescan /music. no matching enabled library root")
  })
})

describe('the words and the folder match', () => {
  it('finds the deepest library folder a file is in, a whole folder at a time', () => {
    const folders = [
      { id: 1, path: '/Music' },
      { id: 2, path: '/Music Old' },
      { id: 3, path: '/Music/Classical/' },
      { id: 4, path: 'C:\\Music' },
    ]
    expect(libraryFolderOf('/Music Old/a.flac', folders)?.id).toBe(2)
    expect(libraryFolderOf('/Music/b.flac', folders)?.id).toBe(1)
    expect(libraryFolderOf('/Music/Classical/c.flac', folders)?.id).toBe(3)
    expect(libraryFolderOf('C:\\Music\\d.flac', folders)?.id).toBe(4)
    expect(libraryFolderOf('C:/Music/e.flac', folders)?.id).toBe(4)
    expect(libraryFolderOf('/Musical/f.flac', folders)).toBeNull()
    expect(libraryFolderOf('/Music', folders)).toBeNull()
    expect(libraryFolderOf('/x.flac', [{ id: 5, path: '/' }])?.id).toBe(5)
  })
})
