// @vitest-environment jsdom
//
// Issue #588: play next and add to queue, for a track or a whole album, from
// a row's menu. queueTracks puts tracks directly after the playing one
// ("play next", ahead of a shuffled remainder too) or after everything
// ("add to queue"), in their own order, and with nothing playing starts
// them, as ⌘↵ in search always has. Both playback paths: the desktop's
// (invoke mocked as in usePlayback.race.spec.ts) and the browser's <audio>.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { invokeMock, runtime, missing } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  runtime: { tauri: true },
  // Ids whose file has gone since the last scan: /queue/resolve answers null.
  missing: new Set<number>(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => runtime.tauri,
  invoke: invokeMock,
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}))

function makeTrack(id: number) {
  return {
    recordingNodeId: id,
    fileId: id * 10,
    filePath: `/music/${id}.flac`,
    format: 'flac',
    bitrate: null,
    durationMs: 200_000,
    replaygainTrackGain: null,
    replaygainAlbumGain: null,
  }
}

// What's playing: an album of four.
const PLAYING = [
  { id: 10, title: 'Like a Rolling Stone' },
  { id: 20, title: 'Tombstone Blues' },
  { id: 30, title: 'It Takes a Lot to Laugh' },
  { id: 40, title: 'From a Buick 6' },
]
// What gets queued: another album's three, and a lone track.
const ALBUM = [
  { id: 51, title: 'Visions of Johanna' },
  { id: 52, title: 'One of Us Must Know' },
  { id: 53, title: 'I Want You' },
]
const TRACK = { id: 60, title: 'Desolation Row' }

beforeEach(() => {
  missing.clear()
  invokeMock.mockReset()
  invokeMock.mockImplementation(async (cmd: string) => (cmd === 'queue_status' ? { volume: 1 } : cmd === 'queue_enqueue' ? [] : undefined))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/queue/resolve')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as { recordingNodeIds: number[] }
        return { json: async () => ({ tracks: body.recordingNodeIds.map((id) => (missing.has(id) ? null : makeTrack(id))) }) } as Response
      }
      const node = url.match(/\/nodes\/(\d+)$/)
      if (node) return { json: async () => ({ id: Number(node[1]), title: `node ${node[1]}`, edges: [] }) } as Response
      throw new Error(`usePlayback.queue.spec: unexpected fetch ${url}`)
    }),
  )
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// IS_TAURI is read once at module load, so each runtime gets a fresh copy.
async function renderPlaybackHook(tauri: boolean) {
  runtime.tauri = tauri
  vi.resetModules()
  const { usePlayback } = await import('./usePlayback')
  const container = document.createElement('div')
  document.body.appendChild(container)
  let root!: Root
  const result: { current: ReturnType<typeof usePlayback> | null } = { current: null }
  function Harness() {
    result.current = usePlayback('track')
    return null
  }
  act(() => {
    root = createRoot(container)
    root.render(createElement(Harness))
  })
  await act(async () => undefined)
  return { result, unmount: () => act(() => root.unmount()) }
}

const upNextIds = (result: { current: { upNext: { recordingNodeId: number }[] } | null }) =>
  result.current!.upNext.map((e) => e.recordingNodeId)

describe.each([
  ['the desktop app', true],
  ['a browser', false],
])('Queueing from a row menu in %s', (_, tauri) => {
  it('puts "play next" second, after the playing track, and "add to queue" last', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 0)
    })

    let next, end
    await act(async () => {
      next = await result.current!.queueTracks([TRACK], 'next')
    })
    await act(async () => {
      end = await result.current!.queueTracks([{ id: 70, title: 'Ballad of a Thin Man' }], 'end')
    })

    expect(next).toEqual({ placed: 'next', count: 1 })
    expect(end).toEqual({ placed: 'end', count: 1 })
    expect(result.current!.currentTitle).toBe('Like a Rolling Stone')
    expect(upNextIds(result)).toEqual([60, 20, 30, 40, 70])
    expect(result.current!.upNext[0].title).toBe('Desolation Row')
    unmount()
  })

  it('keeps an album in its order, played next or added at the end', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 0)
    })
    await act(async () => {
      await result.current!.queueTracks(ALBUM, 'next')
    })
    expect(upNextIds(result)).toEqual([51, 52, 53, 20, 30, 40])
    await act(async () => {
      await result.current!.queueTracks(ALBUM, 'end')
    })
    expect(upNextIds(result)).toEqual([51, 52, 53, 20, 30, 40, 51, 52, 53])
    // The list's own titles: nothing needed looking up.
    expect(result.current!.upNext.slice(0, 3).map((e) => e.title)).toEqual(ALBUM.map((t) => t.title))
    unmount()
  })

  it('plays next ahead of a shuffled remainder', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 0)
    })
    await act(async () => {
      await result.current!.toggleShuffle()
    })
    const shuffled = upNextIds(result)
    await act(async () => {
      await result.current!.queueTracks([TRACK], 'next')
    })
    expect(upNextIds(result)).toEqual([60, ...shuffled])
    unmount()
  })

  it.each(['next', 'end'] as const)('starts the tracks with nothing playing (%s)', async (where) => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    let outcome
    await act(async () => {
      outcome = await result.current!.queueTracks(ALBUM, where)
    })
    expect(outcome).toEqual({ placed: 'playing', count: 3 })
    expect(result.current!.currentTitle).toBe('Visions of Johanna')
    expect(upNextIds(result)).toEqual([52, 53])
    unmount()
  })

  it('leaves out a track whose file is gone, and counts what went in', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 0)
    })
    missing.add(52)
    let outcome
    await act(async () => {
      outcome = await result.current!.queueTracks(ALBUM, 'end')
    })
    expect(outcome).toEqual({ placed: 'end', count: 2 })
    expect(upNextIds(result)).toEqual([20, 30, 40, 51, 53])

    missing.add(60)
    await act(async () => {
      outcome = await result.current!.queueTracks([TRACK], 'next')
    })
    expect(outcome).toEqual({ placed: 'next', count: 0 })
    expect(upNextIds(result)).toEqual([20, 30, 40, 51, 53])
    unmount()
  })

  it('keeps addToQueue and playNext for one track', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 0)
    })
    await act(async () => {
      await result.current!.playNext(60)
    })
    await act(async () => {
      await result.current!.addToQueue(70)
    })
    expect(upNextIds(result)).toEqual([60, 20, 30, 40, 70])
    // Neither came with a title, so each was looked up.
    expect(result.current!.upNext[0].title).toBe('node 60')
    unmount()
  })
})

describe('Queueing an album in the desktop app', () => {
  it('rebuilds the engine queue once for the whole album, not once a track', async () => {
    const { result, unmount } = await renderPlaybackHook(true)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 0)
    })
    invokeMock.mockClear()
    await act(async () => {
      await result.current!.queueTracks(ALBUM, 'next')
    })
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'queue_stop')).toHaveLength(1)
    unmount()
  })
})
