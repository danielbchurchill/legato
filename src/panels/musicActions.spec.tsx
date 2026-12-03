// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContext } from '../ui/toastContext'
import type { MenuAction } from '../ui/useMenu'
import { queueAndSay, queuedWords, targetTracks, useMusicActions, type MusicTarget, type QueueTracks } from './musicActions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The row menu's items for a track or an album (#588), and the toast each
 * queueing shows. */

const TRACK: MusicTarget = { kind: 'track', id: 3, title: "Dylan's Dream" }
const ALBUM: MusicTarget = { kind: 'album', id: 2, title: 'Dylan Moss Live' }
const TRACKLIST = [
  { id: 3, title: "Dylan's Dream", track_no: 1, canonical_duration_ms: 27_000 },
  { id: 4, title: 'Highway Blues', track_no: 2, canonical_duration_ms: 48_000 },
]

let root: Root | null = null

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/nodes/2/tracklist')) return { ok: true, json: async () => TRACKLIST }
      return { ok: false, status: 404, json: async () => null }
    }),
  )
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
})

const fakeQueue = (count?: number) =>
  vi.fn(async (tracks: readonly unknown[], where: 'next' | 'end') => ({
    placed: where,
    count: count ?? tracks.length,
  })) as unknown as QueueTracks & ReturnType<typeof vi.fn>

describe('what a row menu queues', () => {
  it('is the track itself, with its title', async () => {
    expect(await targetTracks(TRACK)).toEqual([{ id: 3, title: "Dylan's Dream" }])
    expect(fetch).not.toHaveBeenCalled()
  })

  it("is an album's whole tracklist, in its order", async () => {
    expect(await targetTracks(ALBUM)).toEqual([
      { id: 3, title: "Dylan's Dream" },
      { id: 4, title: 'Highway Blues' },
    ])
  })
})

describe('the toast a queueing shows', () => {
  it('says where it went and names it', () => {
    expect(queuedWords(TRACK, { placed: 'next', count: 1 })).toEqual({ title: 'playing next', description: "Dylan's Dream" })
    expect(queuedWords(TRACK, { placed: 'end', count: 1 })).toEqual({ title: 'added to the queue', description: "Dylan's Dream" })
    expect(queuedWords(TRACK, { placed: 'playing', count: 1 })).toEqual({ title: 'now playing', description: "Dylan's Dream" })
  })

  it("counts an album's tracks", () => {
    expect(queuedWords(ALBUM, { placed: 'next', count: 9 })).toEqual({ title: 'playing next', description: 'Dylan Moss Live · 9 tracks' })
    expect(queuedWords(ALBUM, { placed: 'end', count: 1 })).toEqual({
      title: 'added to the queue',
      description: 'Dylan Moss Live · 1 track',
    })
  })

  it("says so when nothing had a file to play, or the server didn't answer", () => {
    expect(queuedWords(TRACK, { placed: 'end', count: 0 })).toEqual({
      title: "couldn't queue",
      description: "Dylan's Dream's file couldn't be found.",
    })
    expect(queuedWords(ALBUM, { placed: 'next', count: 0 })).toEqual({
      title: "couldn't queue",
      description: "None of Dylan Moss Live's files could be found.",
    })
    expect(queuedWords(TRACK, null)).toEqual({ title: "couldn't queue", description: "Dylan's Dream: couldn't reach Legato's server." })
  })

  it("says the server didn't answer when an album's tracklist didn't come", async () => {
    const show = vi.fn()
    const queueTracks = fakeQueue()
    const outcome = await queueAndSay({ kind: 'album', id: 99, title: 'Gone' }, 'end', queueTracks, { show })
    expect(outcome).toBeNull()
    expect(queueTracks).not.toHaveBeenCalled()
    expect(show).toHaveBeenCalledWith({ title: "couldn't queue", description: "Gone: couldn't reach Legato's server." })
  })
})

describe("a row menu's items", () => {
  function itemsFor(target: MusicTarget, queueTracks: QueueTracks, show: (toast: unknown) => number) {
    const found: { items: MenuAction[] } = { items: [] }
    function Probe() {
      found.items = useMusicActions(target, queueTracks)
      return null
    }
    const container = document.createElement('div')
    root = createRoot(container)
    act(() => root!.render(createElement(ToastContext.Provider, { value: { show, dismiss: () => undefined } }, createElement(Probe))))
    return found.items
  }

  it('are play next, add to queue and add to playlist, in that order', () => {
    const items = itemsFor(TRACK, fakeQueue(), () => 0)
    expect(items.map((i) => i.label)).toEqual(['play next', 'add to queue', 'add to playlist'])
    // Add to playlist turns the menu into the picker rather than doing something.
    expect(items[2].view).toBeTypeOf('function')
    expect(items[2].onSelect).toBeUndefined()
  })

  it.each([
    ['play next', 'next', 'playing next'],
    ['add to queue', 'end', 'added to the queue'],
  ] as const)('%s queues an album in order at %s, and shows the toast', async (label, where, title) => {
    const show = vi.fn(() => 0)
    const queueTracks = fakeQueue()
    const items = itemsFor(ALBUM, queueTracks, show)
    await act(async () => {
      items.find((i) => i.label === label)!.onSelect!()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(queueTracks).toHaveBeenCalledWith(
      [
        { id: 3, title: "Dylan's Dream" },
        { id: 4, title: 'Highway Blues' },
      ],
      where,
    )
    expect(show).toHaveBeenCalledWith({ title, description: 'Dylan Moss Live · 2 tracks' })
  })
})
