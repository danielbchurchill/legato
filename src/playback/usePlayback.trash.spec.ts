// @vitest-environment jsdom
//
// Issue #593: a track deleted from the library, on this device or another,
// leaves the queue at once. If it's playing, the queue skips to the next
// track still in the library, or stops when none is left. The server says
// what went in `trash:changed`. Both playback paths: the desktop's (invoke
// mocked as in usePlayback.queue.spec.ts) and the browser's <audio>.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { invokeMock, runtime, sockets } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  runtime: { tauri: true },
  sockets: [] as { onmessage: ((msg: { data: string }) => void) | null }[],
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

const PLAYING = [
  { id: 10, title: 'Harbour Lights' },
  { id: 20, title: 'Tide' },
  { id: 30, title: 'Breakwater' },
  { id: 40, title: 'Night Ferry' },
]

beforeEach(() => {
  sockets.length = 0
  invokeMock.mockReset()
  invokeMock.mockImplementation(async (cmd: string) => (cmd === 'queue_status' ? { volume: 1 } : cmd === 'queue_enqueue' ? [] : undefined))
  vi.stubGlobal(
    'WebSocket',
    class {
      onmessage: ((msg: { data: string }) => void) | null = null
      onopen: (() => void) | null = null
      onclose: (() => void) | null = null
      constructor() {
        sockets.push(this)
      }
      close() {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/queue/resolve')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as { recordingNodeIds: number[] }
        return { json: async () => ({ tracks: body.recordingNodeIds.map(makeTrack) }) } as Response
      }
      throw new Error(`usePlayback.trash.spec: unexpected fetch ${url}`)
    }),
  )
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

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

/** What the server broadcasts after a delete (server/src/routes/trash.ts). */
async function deleted(recordings: number[]) {
  await act(async () => {
    const message = { data: JSON.stringify({ event: 'trash:changed', payload: { deleted: { recordings, releases: [], files: [] } } }) }
    for (const socket of sockets) socket.onmessage?.(message)
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const upNextIds = (result: { current: { upNext: { recordingNodeId: number }[] } | null }) =>
  result.current!.upNext.map((e) => e.recordingNodeId)

describe.each([
  ['the desktop app', true],
  ['a browser', false],
])('A deleted track in %s', (_, tauri) => {
  it('leaves up next, and what plays goes on playing', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 0)
    })
    await deleted([30])
    expect(result.current!.status.currentRecordingNodeId).toBe(10)
    expect(upNextIds(result)).toEqual([20, 40])
    unmount()
  })

  it('that is playing skips to the next one still in the library', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 0)
    })
    await deleted([10, 20])
    expect(result.current!.status.currentRecordingNodeId).toBe(30)
    expect(upNextIds(result)).toEqual([40])
    unmount()
  })

  it('that is playing, with nothing after it left, stops', async () => {
    const { result, unmount } = await renderPlaybackHook(tauri)
    await act(async () => {
      await result.current!.playTracks(PLAYING, 3)
    })
    await deleted([40])
    expect(result.current!.status.currentRecordingNodeId).toBeNull()
    expect(result.current!.status.playing).toBe(false)
    expect(upNextIds(result)).toEqual([])
    unmount()
  })
})
