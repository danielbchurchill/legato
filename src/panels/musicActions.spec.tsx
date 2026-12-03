// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContext } from '../ui/toastContext'
import type { MenuAction } from '../ui/useMenu'
import { copiedWords, queueAndSay, queuedWords, targetTracks, useMusicActions, type MusicTarget, type QueueTracks } from './musicActions'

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
// GET /nodes/:id/metadata's mbid, by node: a track's recording ID, an
// album's release ID (server/src/nodeMetadata.ts).
let mbids: Record<number, string | null>

beforeEach(() => {
  mbids = {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/nodes/2/tracklist')) return { ok: true, json: async () => TRACKLIST }
      const metadata = url.match(/\/nodes\/(\d+)\/metadata$/)
      if (metadata) {
        const mbid = mbids[Number(metadata[1])]
        return {
          ok: true,
          json: async () => ({
            releaseDate: null,
            releaseType: null,
            label: null,
            mbid: mbid ? { value: mbid, source: 'musicbrainz' } : null,
          }),
        }
      }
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

// #589: copy MusicBrainz ID, for a track or an album that has one.
describe("a row menu's copy MusicBrainz ID", () => {
  const RECORDING = 'b1a9c0e9-d987-4042-ae91-78d6a3267d69'
  const RELEASE = '5c5b6c9e-4b9b-4d1b-9a8f-6d0e3a0f2c11'

  async function itemsFor(target: MusicTarget, show = vi.fn(() => 0), extra: MenuAction[] = []) {
    const found: { items: MenuAction[] } = { items: [] }
    function Probe() {
      found.items = useMusicActions(target, fakeQueue(), { extra })
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => {
      root!.render(createElement(ToastContext.Provider, { value: { show, dismiss: () => undefined } }, createElement(Probe)))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    return { items: () => found.items, show }
  }

  beforeEach(() => {
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  })
  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('is last for a track with a recording ID, and copies it', async () => {
    mbids[3] = RECORDING
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { items, show } = await itemsFor(TRACK)
    expect(items().map((i) => i.label)).toEqual(['play next', 'add to queue', 'add to playlist', 'copy MusicBrainz ID'])
    await act(async () => {
      items()[3].onSelect!()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(RECORDING)
    expect(show).toHaveBeenCalledWith(copiedWords(RECORDING, true))
  })

  it("copies an album's release ID", async () => {
    mbids[2] = RELEASE
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { items } = await itemsFor(ALBUM)
    await act(async () => {
      items().find((i) => i.label === 'copy MusicBrainz ID')!.onSelect!()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(RELEASE)
  })

  it('is left out of a row with no ID: an unmatched track, or an album matched only to a release group', async () => {
    const { items } = await itemsFor(TRACK)
    expect(items().map((i) => i.label)).toEqual(['play next', 'add to queue', 'add to playlist'])
    root!.unmount()
    root = null
    const album = await itemsFor(ALBUM)
    expect(album.items().map((i) => i.label)).not.toContain('copy MusicBrainz ID')
  })

  it("comes after a place's own items, so arriving it moves none of them", async () => {
    mbids[3] = RECORDING
    const { items } = await itemsFor(
      TRACK,
      vi.fn(() => 0),
      [{ label: 'go to album', onSelect: () => undefined }],
    )
    expect(items().map((i) => i.label)).toEqual(['play next', 'add to queue', 'add to playlist', 'go to album', 'copy MusicBrainz ID'])
  })

  it("says so when the copy didn't happen", () => {
    expect(copiedWords(RECORDING, false)).toEqual({
      title: "couldn't copy",
      description: 'Select the ID in the metadata tab of its details, and copy it from there.',
    })
    expect(copiedWords(RECORDING, true).title).toBe('MusicBrainz ID copied')
  })
})
