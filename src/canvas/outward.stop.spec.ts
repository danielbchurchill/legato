// @vitest-environment jsdom
//
// #670: stop during play outward. Before it, a stop emptied the queue but
// left its outward source, so the station saw an empty up next and queued
// more, which started the music again. Here the real player (the browser's,
// usePlayback) runs with the real station: a stop ends the station at the
// press, empties the queue and its source, and nothing starts again on its
// own, including a start or a reach change still in flight.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePlayback } from '../playback/usePlayback'
import { GraphDataContext, type GraphData } from './graphContext'
import type { GraphEdge, GraphNode } from './useGraphData'
import { QUEUE_AHEAD, getOutwardStation, resetOutwardForTest, setOutwardReach, startOutward, useOutwardStation } from './outward'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* One artist (1) with a 30-track album (10: tracks 100 to 129), so the walk
 * has more than 20 to queue and the station has something to top up. */
function library(): GraphData {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const node = (id: number, type: string, title: string) =>
    nodes.push({
      id,
      type,
      title,
      mbid: null,
      canonical_duration_ms: type === 'recording' ? 200_000 : null,
      seed_x: null,
      seed_y: null,
      user_x: null,
      user_y: null,
      settled_x: null,
      settled_y: null,
      cover_hash: null,
      subtitle: null,
    })
  const edge = (from: number, to: number, type: string) =>
    edges.push({ id: edges.length + 1, from_node: from, to_node: to, type, source: 'local', label: null, note: null })
  node(1, 'artist', 'Bob Dylan')
  node(10, 'release', 'The Bootleg Series')
  for (let t = 100; t < 130; t++) {
    node(t, 'recording', `Take ${t}`)
    edge(t, 10, 'appears_on')
    edge(t, 1, 'performed_by')
  }
  return { nodes, edges, loading: false, refetch: async () => {}, byId: new Map(nodes.map((n) => [n.id, n])) }
}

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

// Holds POST /outward until released, for a start still waiting on it.
let serverHeld: Promise<void> | null = null
let play: ReturnType<typeof vi.spyOn>
let root: Root
const result: { current: ReturnType<typeof usePlayback> | null } = { current: null }

function Harness() {
  const playback = usePlayback('track')
  useOutwardStation(playback)
  result.current = playback
  return null
}

beforeEach(() => {
  serverHeld = null
  resetOutwardForTest()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      // The server's station: the album's 30 tracks, less what's named.
      if (url.endsWith('/outward')) {
        if (serverHeld) await serverHeld
        const body = JSON.parse((init?.body as string) ?? '{}') as { nodeId: number; reach: string; exclude?: number[] }
        const exclude = new Set(body.exclude ?? [])
        const tracks = Array.from({ length: 30 }, (_, i) => 100 + i).filter((id) => !exclude.has(id))
        return {
          ok: true,
          json: async () => ({
            origin: body.nodeId,
            name: 'The Bootleg Series',
            reach: body.reach,
            lead: null,
            circles: [],
            tracks: tracks.map((id) => ({ id, title: `Take ${id}`, circle: 1, score: 0.5 })),
            more: false,
          }),
        } as Response
      }
      if (url.includes('/queue/resolve')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as { recordingNodeIds: number[] }
        return { json: async () => ({ tracks: body.recordingNodeIds.map(makeTrack) }) } as Response
      }
      if (url.endsWith('/plays')) return { json: async () => ({}) } as Response
      throw new Error(`outward.stop.spec: unexpected fetch ${url}`)
    }),
  )
  play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(createElement(GraphDataContext.Provider, { value: library() }, createElement(Harness))))
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetOutwardForTest()
})

// Long enough for anything a stop left behind to queue and start.
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  })

function expectNothingPlaying() {
  const playback = result.current!
  expect(playback.currentTitle).toBeNull()
  expect(playback.status.currentRecordingNodeId).toBeNull()
  expect(playback.upNext).toEqual([])
  expect(playback.queueSource).toBeNull()
  expect(getOutwardStation()).toBeNull()
}

describe('Stop during play outward', () => {
  it('ends the station at the press, and nothing tops the empty queue up again', async () => {
    await act(async () => {
      expect(await startOutward(10)).toBe(true)
    })
    await settle()
    expect(result.current!.queueSource).toMatchObject({ kind: 'outward', nodeId: 10 })
    expect(result.current!.upNext).toHaveLength(QUEUE_AHEAD)
    const plays = play.mock.calls.length

    let stop: Promise<void> = Promise.resolve()
    act(() => {
      stop = result.current!.stop()
    })
    // At the press: the map's pill and rings go, before the stop's turn.
    expect(getOutwardStation()).toBeNull()
    await act(async () => {
      await stop
    })
    await settle()

    expectNothingPlaying()
    expect(play.mock.calls.length).toBe(plays)
  })

  it('stops a start still waiting on the server from starting afterwards', async () => {
    let release!: () => void
    serverHeld = new Promise((resolve) => {
      release = resolve
    })
    let started: Promise<boolean> = Promise.resolve(true)
    act(() => {
      started = startOutward(10)
    })
    await act(async () => {
      await result.current!.stop()
    })
    release()
    await act(async () => {
      expect(await started).toBe(false)
    })
    await settle()

    expectNothingPlaying()
    expect(play).not.toHaveBeenCalled()
  })

  it('stops a reach change in flight from queueing onto the emptied queue', async () => {
    await act(async () => {
      await startOutward(10)
    })
    await settle()
    const plays = play.mock.calls.length

    let reach: Promise<void> = Promise.resolve()
    let stop: Promise<void> = Promise.resolve()
    act(() => {
      reach = setOutwardReach('everything')
      stop = result.current!.stop()
    })
    await act(async () => {
      await Promise.all([reach, stop])
    })
    await settle()

    expectNothingPlaying()
    expect(play.mock.calls.length).toBe(plays)
  })
})
