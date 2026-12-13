// @vitest-environment jsdom
//
// #670: stop. It reports the play in progress, stops the native session or
// the <audio> element, empties the queue, and clears the queue's source at
// the press, telling whoever listens (play outward) then too. It waits its
// turn like every other queue action, so a stop pressed during a rebuild
// lands after that rebuild rather than inside it. Both playback paths:
// invoke() is mocked with a small delay, as in usePlayback.race.spec.ts, so
// a stop that nothing serialized would have every chance to interleave.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (event: { payload: unknown }) => void

const { invokeMock, runtime, events } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  runtime: { tauri: true },
  events: new Map<string, Handler>(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => runtime.tauri,
  invoke: invokeMock,
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((name: string, handler: Handler) => {
    events.set(name, handler)
    return Promise.resolve(() => undefined)
  }),
}))

const INVOKE_DELAY_MS = 5

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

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

const ALBUM = [10, 20, 30, 40].map((id) => ({ id, title: `Track ${id}` }))
const OTHER = [51, 52].map((id) => ({ id, title: `Track ${id}` }))

// What POST /plays was told.
let plays: { fileId: number; msPlayed: number }[] = []
let play: ReturnType<typeof vi.spyOn>
// The web player's <audio>: what play() was last called on.
const audio = () => play.mock.contexts.at(-1) as HTMLMediaElement

beforeEach(() => {
  plays = []
  events.clear()
  invokeMock.mockReset()
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === 'queue_status') return Promise.resolve({ volume: 0.5 })
    if (cmd === 'queue_enqueue') return delay(INVOKE_DELAY_MS).then(() => [])
    return delay(INVOKE_DELAY_MS)
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/queue/resolve')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as { recordingNodeIds: number[] }
        return { json: async () => ({ tracks: body.recordingNodeIds.map(makeTrack) }) } as Response
      }
      if (url.endsWith('/plays')) {
        plays.push(JSON.parse(init!.body as string))
        return { json: async () => ({}) } as Response
      }
      const node = url.match(/\/nodes\/(\d+)$/)
      if (node) return { json: async () => ({ id: Number(node[1]), title: `Track ${node[1]}`, edges: [] }) } as Response
      throw new Error(`usePlayback.stop.spec: unexpected fetch ${url}`)
    }),
  )
  play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// IS_TAURI is read once at module load, so each runtime gets a fresh copy,
// onPlaybackStop with it.
async function renderPlaybackHook(tauri: boolean) {
  runtime.tauri = tauri
  vi.resetModules()
  const { usePlayback, onPlaybackStop } = await import('./usePlayback')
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
  return { result, onPlaybackStop, unmount: () => act(() => root.unmount()) }
}

const commands = () => invokeMock.mock.calls.map(([cmd]) => cmd as string)

describe.each([
  ['the desktop app', true],
  ['a browser', false],
])('Stop in %s', (_, tauri) => {
  it('reports the play, stops the audio and empties the queue and its source', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(ALBUM, 0, { kind: 'release', nodeId: 1 })
    })
    // 42 seconds into the first track.
    if (tauri) {
      act(() => events.get('playback://track-changed')!({ payload: { recording_node_id: 10, streaming: false } }))
      act(() => events.get('playback://position')!({ payload: { position_ms: 42_000, recording_node_id: 10, streaming: false } }))
    } else {
      vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'get').mockReturnValue(42)
      act(() => void audio().dispatchEvent(new Event('timeupdate')))
    }
    const volume = result.current!.status.volume
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause')
    invokeMock.mockClear()

    await act(async () => {
      await result.current!.stop()
    })

    expect(plays).toEqual([expect.objectContaining({ fileId: 100, msPlayed: 42_000 })])
    if (tauri) {
      expect(commands()).toEqual(['queue_stop'])
    } else {
      expect(pause).toHaveBeenCalled()
      expect(audio().hasAttribute('src')).toBe(false)
    }
    const playback = result.current!
    expect(playback.currentTitle).toBeNull()
    expect(playback.status).toEqual({
      playing: false,
      positionMs: 0,
      currentRecordingNodeId: null,
      currentFileId: null,
      currentDurationMs: null,
      streaming: false,
      volume,
    })
    expect(playback.upNext).toEqual([])
    expect(playback.queueSource).toBeNull()
    expect(playback.shuffled).toBe(false)
    unmount()
  })

  it('tells whoever listens, and clears the source, at the press rather than at its turn', async () => {
    const { result, onPlaybackStop, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(ALBUM, 0, { kind: 'release', nodeId: 1 })
    })
    const heard = vi.fn()
    const stopListening = onPlaybackStop(heard)

    let stopped = false
    act(() => {
      void result.current!.stop().then(() => {
        stopped = true
      })
    })
    expect(heard).toHaveBeenCalledOnce()
    expect(result.current!.queueSource).toBeNull()
    if (tauri) expect(stopped).toBe(false)

    await act(async () => {
      await delay(INVOKE_DELAY_MS * 4)
    })
    expect(stopped).toBe(true)
    stopListening()
    unmount()
  })

  it('wins over a start still in flight', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    let start: Promise<void> = Promise.resolve()
    let stop: Promise<void> = Promise.resolve()
    act(() => {
      start = result.current!.playTracks(ALBUM, 0, { kind: 'release', nodeId: 1 })
      stop = result.current!.stop()
    })
    await act(async () => {
      await Promise.all([start, stop])
    })
    expect(result.current!.currentTitle).toBeNull()
    expect(result.current!.upNext).toEqual([])
    expect(result.current!.queueSource).toBeNull()
    // The stop's queue_stop is the last word: nothing played after it.
    if (tauri) expect(commands().at(-1)).toBe('queue_stop')
    unmount()
  })

  it('lets a play pressed after it run after it, with its own source', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(ALBUM, 0, { kind: 'release', nodeId: 1 })
    })
    let stop: Promise<void> = Promise.resolve()
    let play: Promise<void> = Promise.resolve()
    act(() => {
      stop = result.current!.stop()
      play = result.current!.playTracks(OTHER, 0, { kind: 'release', nodeId: 2 })
    })
    await act(async () => {
      await Promise.all([stop, play])
    })
    expect(result.current!.status.currentRecordingNodeId).toBe(51)
    expect(result.current!.upNext.map((e) => e.recordingNodeId)).toEqual([52])
    expect(result.current!.queueSource).toEqual({ kind: 'release', nodeId: 2 })
    unmount()
  })
})

// The issue's race: a stop pressed during a queue rebuild ran its queue_stop
// in the middle of the rebuild's queue_stop -> queue_enqueue -> queue_play,
// and the rebuild then started the music again on a queue the stop had
// emptied.
describe('Stop during a rebuild in the desktop app', () => {
  it('lands after the rebuild, never inside it, and leaves nothing playing', async () => {
    const { result, unmount } = await renderPlaybackHook(true)
    await act(async () => {
      await result.current!.playTracks(ALBUM, 0, { kind: 'release', nodeId: 1 })
    })
    invokeMock.mockClear()

    let shuffle: Promise<void> = Promise.resolve()
    let stop: Promise<void> = Promise.resolve()
    act(() => {
      shuffle = result.current!.toggleShuffle()
      stop = result.current!.stop()
    })
    expect(result.current!.queueBusy).toBe(true)
    await act(async () => {
      await Promise.all([shuffle, stop])
    })

    // The rebuild whole, then the stop.
    expect(commands()).toEqual(['queue_stop', 'queue_enqueue', 'queue_play', 'queue_seek', 'queue_stop'])
    expect(result.current!.queueBusy).toBe(false)
    expect(result.current!.currentTitle).toBeNull()
    expect(result.current!.status.playing).toBe(false)
    expect(result.current!.upNext).toEqual([])
    expect(result.current!.shuffled).toBe(false)
    unmount()
  })

  it("empties what a top-up queued just before it, rather than playing it", async () => {
    const { result, unmount } = await renderPlaybackHook(true)
    await act(async () => {
      await result.current!.playTracks(ALBUM, 0, { kind: 'release', nodeId: 1 })
    })
    invokeMock.mockClear()

    let topUp: Promise<unknown> = Promise.resolve()
    let stop: Promise<void> = Promise.resolve()
    act(() => {
      topUp = result.current!.queueTracks(OTHER, 'end')
      stop = result.current!.stop()
    })
    await act(async () => {
      await Promise.all([topUp, stop])
    })

    expect(commands().at(-1)).toBe('queue_stop')
    expect(commands().filter((cmd) => cmd === 'queue_play')).toHaveLength(1)
    expect(result.current!.currentTitle).toBeNull()
    expect(result.current!.upNext).toEqual([])
    unmount()
  })
})
