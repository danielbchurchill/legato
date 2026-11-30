// @vitest-environment jsdom
//
// Regression coverage for the queue-operation race described in
// usePlayback.ts's `serialized` lock: next/previous/toggleShuffle/
// reorderQueue/removeFromQueue/addToQueue/playNext each read
// currentIndex.current/playSequence.current, run a chain of sequential
// `await invoke(...)` Tauri calls, and only then write their own update
// back to those refs. Without serialization, a second call fired before
// the first one's chain finishes reads the same stale refs and its Tauri
// invoke sequence can land interleaved with the first call's — producing
// either a queue built from a mix of both calls' tracks, or a later call
// silently no-op'ing against state the first call hasn't written yet.
//
// invoke() is mocked with a real (if small) delay specifically so two
// overlapping calls have every opportunity to actually interleave if
// nothing is serializing them — this is the "no clean harness" case
// AGENTS.md's testing conventions call for skipping if it can't be made to
// work; it can be, and does not depend on tuning that delay to hit a
// timing window (see the ordering argument in each test's comment).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: invokeMock,
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}))

import { usePlayback, type RepeatMode } from './usePlayback'

// A believable IPC round-trip delay — real enough that a second, unguarded
// invoke() call has time to fire before the first one's promise resolves,
// matching the actual Tauri IPC round-trip this stands in for.
const INVOKE_DELAY_MS = 5

type Track = {
  recordingNodeId: number
  fileId: number
  filePath: string
  format: string | null
  bitrate: number | null
  durationMs: number | null
  replaygainTrackGain: number | null
  replaygainAlbumGain: number | null
}

function makeTrack(id: number): Track {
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

const TRACKS: Record<number, Track> = { 10: makeTrack(10), 20: makeTrack(20), 30: makeTrack(30), 40: makeTrack(40) }

// What playTracks is handed: each track with its title (#444).
const titled = (...ids: number[]) => ids.map((id) => ({ id, title: `Track ${id}` }))

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

beforeEach(() => {
  invokeMock.mockReset()
  invokeMock.mockImplementation((cmd: string) => {
    // Resolved on the mount effect's queue_status call — not part of any
    // call sequence under test, so it doesn't need the artificial delay.
    if (cmd === 'queue_status') return Promise.resolve({ volume: 1 })
    // Every track opened: nothing left out.
    if (cmd === 'queue_enqueue') return delay(INVOKE_DELAY_MS).then(() => [])
    return delay(INVOKE_DELAY_MS)
  })

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/queue/resolve')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as { recordingNodeIds: number[] }
        const tracks = body.recordingNodeIds.map((id) => TRACKS[id]).filter(Boolean)
        return { json: async () => ({ tracks }) } as Response
      }
      throw new Error(`usePlayback.race.spec: unexpected fetch ${url}`)
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderPlaybackHook() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  let root!: Root
  const result: { current: ReturnType<typeof usePlayback> | null } = { current: null }

  // Repeat mode arrives as a prop (App.tsx owns the persisted setting), so
  // changing it means re-rendering with a new one, same as the dock's
  // repeat button does.
  function Harness({ repeatMode }: { repeatMode: RepeatMode }) {
    result.current = usePlayback('track', repeatMode)
    return null
  }

  act(() => {
    root = createRoot(container)
    root.render(createElement(Harness, { repeatMode: 'off' }))
  })

  return {
    result,
    setRepeatMode: (repeatMode: RepeatMode) => root.render(createElement(Harness, { repeatMode })),
    unmount: () => act(() => root.unmount()),
  }
}

// Reduces an invoke() call log to just what these tests care about —
// command name, and (for queue_enqueue) which recording nodes it enqueued,
// one entry each, in order (#270 made it one call for the whole queue) —
// so the ordering assertions below aren't tangled up with file paths and
// ReplayGain values that are already covered by reading the source.
function summarizeCalls(calls: unknown[][]): { cmd: string; recordingNodeId?: number }[] {
  return calls.flatMap(([cmd, args]) => {
    const tracks = (args as { tracks?: { recording_node_id: number }[] } | undefined)?.tracks
    return tracks ? tracks.map((t) => ({ cmd: cmd as string, recordingNodeId: t.recording_node_id })) : [{ cmd: cmd as string }]
  })
}

describe('usePlayback Tauri queue-operation serialization', () => {
  it('runs a second previous() call strictly after the first completes, instead of interleaving their invoke sequences', async () => {
    const { result, unmount } = renderPlaybackHook()
    await act(async () => {
      await delay(0)
    })

    // Seed a 4-track queue starting on the last track (index 3) so
    // previous() has two full steps to walk back through.
    await act(async () => {
      await result.current!.playTracks(titled(10, 20, 30, 40), 3)
    })
    expect(result.current!.status.currentRecordingNodeId).toBe(40)

    invokeMock.mockClear()

    // Two rapid clicks — exactly what a real double-click on TransportDock's
    // "previous" button produces: the second call fires before the first
    // one's promise has resolved.
    let p1: Promise<void> = Promise.resolve()
    let p2: Promise<void> = Promise.resolve()
    act(() => {
      p1 = result.current!.previous()
      p2 = result.current!.previous()
    })
    await act(async () => {
      await Promise.all([p1, p2])
    })

    expect(summarizeCalls(invokeMock.mock.calls)).toEqual([
      // First previous(): index 3 -> 2 (track 30), re-enqueues [30, 40].
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 30 },
      { cmd: 'queue_enqueue', recordingNodeId: 40 },
      { cmd: 'queue_play' },
      // Second previous(), queued behind the first rather than racing it:
      // index 2 -> 1 (track 20), re-enqueues [20, 30, 40]. Without the fix
      // this read currentIndex while it was still 3 (the first call hadn't
      // written 2 back yet), so both calls targeted index 2 and one whole
      // decrement was lost.
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 20 },
      { cmd: 'queue_enqueue', recordingNodeId: 30 },
      { cmd: 'queue_enqueue', recordingNodeId: 40 },
      { cmd: 'queue_play' },
    ])
    // Two full previous() steps landed — not one, and not an interleaved
    // mix of both calls' target tracks.
    expect(result.current!.status.currentRecordingNodeId).toBe(20)

    unmount()
  })

  it('runs a queued reorderQueue() only after an in-flight previous() has updated currentIndex, rather than bouncing off a stale bounds check', async () => {
    const { result, unmount } = renderPlaybackHook()
    await act(async () => {
      await delay(0)
    })

    // Start on index 1 (track 20). reorderQueue(1, 2)'s own guard
    // (`fromIndex <= currentIndex.current`) is only satisfied — i.e. only
    // actually runs — once previous() has moved currentIndex down to 0.
    // Read against the pre-previous() value (1), it silently no-ops
    // (1 <= 1), which is exactly the "second click does nothing" symptom.
    await act(async () => {
      await result.current!.playTracks(titled(10, 20, 30, 40), 1)
    })
    expect(result.current!.status.currentRecordingNodeId).toBe(20)

    invokeMock.mockClear()

    let p1: Promise<void> = Promise.resolve()
    let p2: Promise<void> = Promise.resolve()
    act(() => {
      p1 = result.current!.previous()
      p2 = result.current!.reorderQueue(1, 2)
    })
    await act(async () => {
      await Promise.all([p1, p2])
    })

    const calls = summarizeCalls(invokeMock.mock.calls)

    // previous()'s full sequence (index 1 -> 0, re-enqueues all four
    // tracks) lands first, uninterrupted by the queued reorder.
    expect(calls.slice(0, 6)).toEqual([
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 10 },
      { cmd: 'queue_enqueue', recordingNodeId: 20 },
      { cmd: 'queue_enqueue', recordingNodeId: 30 },
      { cmd: 'queue_enqueue', recordingNodeId: 40 },
      { cmd: 'queue_play' },
    ])

    // reorderQueue(1, 2) only actually ran — rather than silently no-op'ing
    // against the stale currentIndex it would have read without the lock —
    // if a second rebuild sequence follows, moving track 30 (index 1 once
    // previous() lands) ahead of track 20 (index 2).
    expect(calls[6]).toEqual({ cmd: 'queue_stop' })
    const secondRunEnqueues = calls.slice(7).filter((c) => c.cmd === 'queue_enqueue')
    expect(secondRunEnqueues.map((c) => c.recordingNodeId)).toEqual([10, 30, 20, 40])

    unmount()
  })

  // #81: pause() used to run outside this lock entirely, so a pause fired
  // while a previous()/next()/toggleShuffle() rebuild was mid-flight could
  // land its lone queue_pause invoke() before that rebuild's own trailing
  // queue_play — getting silently overwritten by it, the exact "play/pause
  // needs several clicks" symptom filed as #81.
  it('runs a queued pause() strictly after an in-flight previous() rebuild, instead of letting the rebuild silently overwrite it', async () => {
    const { result, unmount } = renderPlaybackHook()
    await act(async () => {
      await delay(0)
    })

    await act(async () => {
      await result.current!.playTracks(titled(10, 20, 30, 40), 3)
    })
    expect(result.current!.status.currentRecordingNodeId).toBe(40)
    expect(result.current!.status.playing).toBe(true)

    invokeMock.mockClear()

    // Same shape as a real "hit pause right as a previous-track click is
    // still resolving": previous()'s rebuild (queue_stop -> enqueue -> its
    // own queue_play) is still in flight when pause() fires.
    let p1: Promise<void> = Promise.resolve()
    let p2: Promise<void> = Promise.resolve()
    act(() => {
      p1 = result.current!.previous()
      p2 = result.current!.pause()
    })
    await act(async () => {
      await Promise.all([p1, p2])
    })

    // pause()'s queue_pause lands after previous()'s whole rebuild sequence,
    // not interleaved somewhere inside it — without the fix this could show
    // up anywhere in the middle, including before the rebuild's own
    // queue_play, which would undo it.
    expect(summarizeCalls(invokeMock.mock.calls)).toEqual([
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 30 },
      { cmd: 'queue_enqueue', recordingNodeId: 40 },
      { cmd: 'queue_play' },
      { cmd: 'queue_pause' },
    ])
    expect(result.current!.status.playing).toBe(false)

    unmount()
  })

  // #81 persisted past PR #94 because that PR only put pause/resume behind
  // `serialized` — playTracks (what every "click a track/album to play it"
  // button in the app actually calls, via playNode/playAlbum/playRandom/
  // playPlaylist) ran its own queue_stop -> queue_enqueue... -> queue_play
  // sequence completely unguarded. Two rapid clicks on a play button —
  // ordinary double-click, or the reflex of clicking one track then
  // immediately another — could interleave two such sequences exactly like
  // the original bug.
  it('runs a second playTracks() call strictly after the first completes, instead of interleaving their invoke sequences', async () => {
    const { result, unmount } = renderPlaybackHook()
    await act(async () => {
      await delay(0)
    })

    invokeMock.mockClear()

    let p1: Promise<void> = Promise.resolve()
    let p2: Promise<void> = Promise.resolve()
    act(() => {
      p1 = result.current!.playTracks(titled(10, 20), 0)
      p2 = result.current!.playTracks(titled(30, 40), 0)
    })
    await act(async () => {
      await Promise.all([p1, p2])
    })

    expect(summarizeCalls(invokeMock.mock.calls)).toEqual([
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 10 },
      { cmd: 'queue_enqueue', recordingNodeId: 20 },
      { cmd: 'queue_play' },
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 30 },
      { cmd: 'queue_enqueue', recordingNodeId: 40 },
      { cmd: 'queue_play' },
    ])
    // The second click's queue is what's actually live — not a mix of both.
    expect(result.current!.status.currentRecordingNodeId).toBe(30)

    unmount()
  })

  it('runs a queued playTracks() strictly after an in-flight previous() rebuild, instead of interleaving a fresh queue into the middle of it', async () => {
    const { result, unmount } = renderPlaybackHook()
    await act(async () => {
      await delay(0)
    })

    await act(async () => {
      await result.current!.playTracks(titled(10, 20, 30, 40), 3)
    })
    expect(result.current!.status.currentRecordingNodeId).toBe(40)

    invokeMock.mockClear()

    // Same shape as a real "click a different track to play right as
    // previous is still resolving": previous()'s rebuild is mid-flight when
    // a play button for an unrelated track fires playTracks().
    let p1: Promise<void> = Promise.resolve()
    let p2: Promise<void> = Promise.resolve()
    act(() => {
      p1 = result.current!.previous()
      p2 = result.current!.playTracks(titled(20), 0)
    })
    await act(async () => {
      await Promise.all([p1, p2])
    })

    // previous()'s whole rebuild lands first, uninterrupted; playTracks()'s
    // fresh single-track queue follows as its own complete sequence.
    expect(summarizeCalls(invokeMock.mock.calls)).toEqual([
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 30 },
      { cmd: 'queue_enqueue', recordingNodeId: 40 },
      { cmd: 'queue_play' },
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 20 },
      { cmd: 'queue_play' },
    ])
    expect(result.current!.status.currentRecordingNodeId).toBe(20)

    unmount()
  })

  // #186: the repeat-mode effect used to call queue_set_repeat bare, the
  // one queue invoke outside this lock. Cycling repeat while a rebuild was
  // mid-enqueue could land it between that rebuild's queue_stop and
  // queue_play, telling Rust's reconcile_repeat about a mode the queue
  // being built wasn't shaped for yet.
  it('runs a repeat change issued mid-enqueue after the in-flight previous() rebuild, not between its steps', async () => {
    const { result, setRepeatMode, unmount } = renderPlaybackHook()
    await act(async () => {
      await delay(0)
    })

    await act(async () => {
      await result.current!.playTracks(titled(10, 20, 30, 40), 3)
    })
    invokeMock.mockClear()

    // Hold previous()'s queue_enqueue open until the repeat change
    // has been issued, so "mid-enqueue" is a fact of the test rather than
    // a timing window it hopes to hit.
    let enqueueStarted!: () => void
    const enqueueInFlight = new Promise<void>((resolve) => (enqueueStarted = resolve))
    let releaseEnqueue!: () => void
    const enqueueGate = new Promise<void>((resolve) => (releaseEnqueue = resolve))
    const defaultInvoke = invokeMock.getMockImplementation()!
    invokeMock.mockImplementationOnce((cmd: string) => defaultInvoke(cmd))
    invokeMock.mockImplementationOnce(() => {
      enqueueStarted()
      return enqueueGate.then(() => [])
    })

    let p1: Promise<void> = Promise.resolve()
    act(() => {
      p1 = result.current!.previous()
    })
    await enqueueInFlight
    act(() => {
      setRepeatMode('all')
    })
    // The effect's rebuild isn't a promise the test can hold, but it always
    // ends on queue_seek, with or without the fix.
    await act(async () => {
      releaseEnqueue()
      await p1
      await vi.waitFor(() => expect(invokeMock.mock.calls.some(([cmd]) => cmd === 'queue_seek')).toBe(true), {
        interval: 1,
      })
      await delay(INVOKE_DELAY_MS)
    })

    expect(summarizeCalls(invokeMock.mock.calls)).toEqual([
      // previous(): index 3 -> 2, uninterrupted.
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 30 },
      { cmd: 'queue_enqueue', recordingNodeId: 40 },
      { cmd: 'queue_play' },
      // The repeat change, queued behind it. Without the fix this showed up
      // right after the first queue_enqueue above.
      { cmd: 'queue_set_repeat' },
      // The effect's own rebuild for the new mode follows as one sequence.
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 30 },
      { cmd: 'queue_enqueue', recordingNodeId: 40 },
      { cmd: 'queue_play' },
      { cmd: 'queue_seek' },
    ])
    expect(invokeMock).toHaveBeenCalledWith('queue_set_repeat', { mode: 'all' })

    unmount()
  })

  // playTracks is split into an unserialized playTracksCore plus a
  // serialized wrapper specifically so addToQueue/playNext can call the
  // core directly from their own "nothing queued yet" branch — calling the
  // serialized playTracks from inside an already-running serialized
  // callback would wait on a promise chain that can't resolve until that
  // very callback returns. This guards the refactor: addToQueue on an
  // empty queue must still resolve, not hang.
  it('resolves addToQueue() called against an empty queue instead of deadlocking on its own serialized lock', async () => {
    const { result, unmount } = renderPlaybackHook()
    await act(async () => {
      await delay(0)
    })

    invokeMock.mockClear()
    expect(result.current!.status.currentRecordingNodeId).toBeNull()

    await act(async () => {
      await result.current!.addToQueue(10)
    })

    expect(summarizeCalls(invokeMock.mock.calls)).toEqual([
      { cmd: 'queue_stop' },
      { cmd: 'queue_enqueue', recordingNodeId: 10 },
      { cmd: 'queue_play' },
    ])
    expect(result.current!.status.currentRecordingNodeId).toBe(10)

    unmount()
  })
})
