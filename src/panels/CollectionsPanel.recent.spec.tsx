// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { usePlayback } from '../playback/usePlayback'
import { CollectionsPanel } from './CollectionsPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// #642: Collections' "recently played", under its playlists.

type Playback = ReturnType<typeof usePlayback>

const play = (id: number, recordingNodeId: number, title: string, playCount: number) => ({
  id,
  recordingNodeId,
  fileId: recordingNodeId,
  title,
  artistTitle: 'Bob Dylan',
  releaseNodeId: 50,
  coverHash: null,
  startedAt: new Date(Date.now() - id * 60_000).toISOString(),
  playCount,
})

let playlists: unknown[]
let sessions: unknown[]
const roots: Root[] = []

beforeEach(() => {
  playlists = [{ id: 1, name: 'Sunday morning', track_count: 0, cover_ids: [] }]
  sessions = [
    {
      id: 'a',
      startedAt: 'a',
      endedAt: 'a',
      durationMs: 0,
      plays: [
        play(1, 1, 'Tombstone Blues', 31),
        play(2, 2, 'Like a Rolling Stone', 58),
        play(3, 3, 'Idiot Wind', 12),
        play(4, 4, 'Desolation Row', 2),
      ],
    },
  ]
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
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
      const { pathname } = new URL(url)
      const body = pathname.endsWith('/plays/history')
        ? { sessions }
        : pathname.endsWith('/playlists')
          ? playlists
          : pathname.endsWith('/favourites')
            ? []
            : pathname.endsWith('/tracks')
              ? []
              : {}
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
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  const onNavigate = vi.fn()
  const playback = {
    queueBusy: false,
    status: { currentRecordingNodeId: null },
    playNode: vi.fn(async () => undefined),
    playPlaylist: vi.fn(async () => undefined),
    queueTracks: vi.fn(async () => undefined),
  } as unknown as Playback
  act(() =>
    root.render(createElement(CollectionsPanel, { view: { kind: 'collections' }, onNavigate, onFocusNode: () => undefined, playback })),
  )
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  return { container, onNavigate }
}

const recentSection = (container: HTMLElement) =>
  [...container.querySelectorAll('section')].find((s) => s.querySelector('h3')?.textContent === 'recently played')

describe("Collections' recently played", () => {
  it('lists the three newest plays with their counts, and "history" opens History', async () => {
    const { container, onNavigate } = await render()
    const section = recentSection(container)!
    expect([...section.querySelectorAll('li')].map((li) => li.querySelector('button[title]')!.textContent)).toEqual([
      'Tombstone Blues',
      'Like a Rolling Stone',
      'Idiot Wind',
    ])
    const link = [...section.querySelectorAll('button')].find((b) => b.textContent === 'history')!
    await act(async () => link.click())
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'history' })
  })

  it('shows under the empty state when there are no playlists yet', async () => {
    playlists = []
    const { container } = await render()
    expect(container.textContent).toContain('No playlists yet')
    expect(recentSection(container)).toBeDefined()
  })

  it('is left out when nothing has been played', async () => {
    sessions = []
    const { container } = await render()
    expect(recentSection(container)).toBeUndefined()
  })
})
