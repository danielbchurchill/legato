// Follow along (#639): the state machine, how the camera gets to the playing
// node, and that it never moves the camera unless following, nor fights a
// hand on it.
import { describe, expect, it, vi } from 'vitest'
import { GLIDE_MS, createFollowAlong, followAfter, planFollowMove, type CameraState, type FollowState } from './followAlong'

describe('the state machine', () => {
  it.each<[FollowState, Parameters<typeof followAfter>[1], FollowState]>([
    ['off', 'toggle', 'following'],
    ['following', 'toggle', 'off'],
    // The button, F and the command resume what's paused.
    ['paused', 'toggle', 'following'],
    ['paused', 'resume', 'following'],
    ['off', 'resume', 'off'],
    ['following', 'resume', 'following'],
    // A hand on the camera pauses what's following, and nothing else.
    ['following', 'userMoved', 'paused'],
    ['paused', 'userMoved', 'paused'],
    ['off', 'userMoved', 'off'],
  ])('%s, then %s, is %s', (state, event, after) => {
    expect(followAfter(state, event)).toBe(after)
  })
})

describe('how the camera goes there', () => {
  it('glides within a cluster over --motion-slow', () => {
    expect(planFollowMove({ reason: 'track', sameCluster: true, reducedMotion: false, flyMs: 400 })).toMatchObject({
      kind: 'glide',
      durationMs: GLIDE_MS,
    })
  })

  it('flies to another cluster, and when it starts, as a selection does', () => {
    expect(planFollowMove({ reason: 'track', sameCluster: false, reducedMotion: false, flyMs: 377 })).toMatchObject({ kind: 'fly', durationMs: 377 })
    expect(planFollowMove({ reason: 'start', sameCluster: true, reducedMotion: false, flyMs: 210 })).toMatchObject({ kind: 'fly', durationMs: 210 })
  })

  it('glides back after the layout settles under it', () => {
    expect(planFollowMove({ reason: 'settle', sameCluster: false, reducedMotion: false, flyMs: 400 })).toMatchObject({ kind: 'glide' })
  })

  it('jumps under reduced motion', () => {
    for (const reason of ['start', 'track', 'settle'] as const) {
      expect(planFollowMove({ reason, sameCluster: true, reducedMotion: true, flyMs: 400 })).toMatchObject({ kind: 'jump', durationMs: 0 })
    }
  })
})

/* A camera that keeps its state and says when it changes, as sigma's does,
 * and frames that run when the spec says. */
function fakeCamera(start: CameraState = { x: 0.5, y: 0.5, ratio: 1, angle: 0 }) {
  let state = { ...start }
  const listeners = new Set<() => void>()
  const camera = {
    getState: () => ({ ...state }),
    setState: vi.fn((next: Partial<CameraState>) => {
      state = { ...state, ...next }
      for (const listener of listeners) listener()
    }),
    on: (_: 'updated', listener: () => void) => listeners.add(listener),
    off: (_: 'updated', listener: () => void) => listeners.delete(listener),
  }
  return camera
}

function harness({ reduced = false, clusters = new Map([[1, 100], [2, 100], [3, 200]]) } = {}) {
  const camera = fakeCamera()
  let time = 0
  let queued: (() => void)[] = []
  const targets = new Map<number, CameraState>([
    [1, { x: 0.1, y: 0.1, ratio: 0.3, angle: 0 }],
    [2, { x: 0.2, y: 0.1, ratio: 0.3, angle: 0 }],
    [3, { x: 0.9, y: 0.8, ratio: 0.5, angle: 0 }],
  ])
  const onUserMove = vi.fn()
  const follow = createFollowAlong({
    camera,
    target: (id) => (targets.has(id) ? { state: targets.get(id)!, distancePx: 500 } : null),
    clusterOf: (id) => clusters.get(id) ?? null,
    reducedMotion: () => reduced,
    flyDuration: () => 300,
    onUserMove,
    frames: {
      raf: (step) => {
        queued.push(step)
        return queued.length
      },
      caf: () => {
        queued = []
      },
      now: () => time,
    },
  })
  /** Runs frames until the move ends, `ms` apart. */
  const run = (ms = 16) => {
    for (let i = 0; i < 200 && queued.length > 0; i++) {
      time += ms
      const steps = queued
      queued = []
      for (const step of steps) step()
    }
  }
  return { camera, follow, run, onUserMove, targets, frames: () => queued.length, advance: (ms: number) => (time += ms) }
}

describe('follow along', () => {
  it('brings the playing node into frame when it starts following', () => {
    const h = harness()
    h.follow.update('following', 1)
    h.run()
    expect(h.camera.getState()).toEqual(h.targets.get(1))
    expect(h.onUserMove).not.toHaveBeenCalled()
  })

  it('glides to a track in the same cluster and flies to another', () => {
    const h = harness()
    h.follow.update('following', 1)
    h.run()
    h.camera.setState.mockClear()
    h.follow.update('following', 2)
    // A glide is --motion-slow: done in under 300ms of frames.
    h.run(20)
    const glideFrames = h.camera.setState.mock.calls.length
    expect(h.camera.getState()).toEqual(h.targets.get(2))
    expect(glideFrames).toBeLessThanOrEqual(Math.ceil(GLIDE_MS / 20) + 1)
    h.camera.setState.mockClear()
    h.follow.update('following', 3)
    h.run(20)
    expect(h.camera.getState()).toEqual(h.targets.get(3))
  })

  it("doesn't move the camera for a track change while paused, and flies back on resume", () => {
    const h = harness()
    h.follow.update('following', 1)
    h.run()
    h.follow.update('paused', 1)
    h.camera.setState.mockClear()
    h.follow.update('paused', 3)
    h.run()
    expect(h.camera.setState).not.toHaveBeenCalled()
    h.follow.update('following', 3)
    h.run()
    expect(h.camera.getState()).toEqual(h.targets.get(3))
  })

  it('never moves the camera while off, or with nothing playing', () => {
    const h = harness()
    h.follow.update('off', 1)
    h.follow.update('following', null)
    h.run()
    expect(h.camera.setState).not.toHaveBeenCalled()
  })

  it('jumps under reduced motion', () => {
    const h = harness({ reduced: true })
    h.follow.update('following', 3)
    expect(h.camera.setState).toHaveBeenCalledTimes(1)
    expect(h.frames()).toBe(0)
    expect(h.camera.getState()).toEqual(h.targets.get(3))
  })

  it('takes any camera move it didn’t make as a hand on the camera, and stops its own', () => {
    const h = harness()
    h.follow.update('following', 3)
    // Mid-flight, a pan.
    h.advance(16)
    h.camera.setState({ x: 0.33 })
    expect(h.onUserMove).toHaveBeenCalledTimes(1)
    expect(h.frames()).toBe(0)
    expect(h.camera.getState().x).toBe(0.33)
  })

  it('ignores a camera update that moved nothing, as a click that didn’t pan sends', () => {
    const h = harness()
    const { x, y } = h.camera.getState()
    h.camera.setState({ x, y })
    expect(h.onUserMove).not.toHaveBeenCalled()
  })

  it('waits for a playing node the map isn’t drawing yet', () => {
    const h = harness()
    h.follow.update('following', 4)
    expect(h.camera.setState).not.toHaveBeenCalled()
    h.targets.set(4, { x: 0.4, y: 0.4, ratio: 0.2, angle: 0 })
    h.follow.update('following', 4)
    h.run()
    expect(h.camera.getState()).toEqual(h.targets.get(4))
  })

  it('stays put when nothing changed, and glides back after a settle', () => {
    const h = harness()
    h.follow.update('following', 1)
    h.run()
    h.camera.setState.mockClear()
    h.follow.update('following', 1)
    expect(h.camera.setState).not.toHaveBeenCalled()
    h.targets.set(1, { x: 0.15, y: 0.12, ratio: 0.3, angle: 0 })
    h.follow.update('following', 1, 'settle')
    h.run()
    expect(h.camera.getState()).toEqual(h.targets.get(1))
  })
})
