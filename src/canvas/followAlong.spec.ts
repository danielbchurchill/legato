// Follow along (#639): the state machine, how the camera gets to the playing
// node, and that it never moves the camera unless following, nor fights a
// hand on it.
import { describe, expect, it, vi } from 'vitest'
import {
  GLIDE_MS,
  createFollowAlong,
  followAfter,
  planFollowMove,
  type CameraState,
  type FollowState,
  type FollowTarget,
  type FollowTravel,
  type FollowTravelDeps,
} from './followAlong'
import { TRAVEL_MS, type TravelLeg } from './followTravel'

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

function harness({
  reduced = false,
  clusters = new Map([
    [1, 100],
    [2, 100],
    [3, 200],
  ]),
  travel,
}: { reduced?: boolean; clusters?: Map<number, number>; travel?: FollowTravelDeps } = {}) {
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
    travel,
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
  /** Runs `count` frames, `ms` apart. */
  const step = (count: number, ms = 16) => {
    for (let i = 0; i < count && queued.length > 0; i++) {
      time += ms
      const steps = queued
      queued = []
      for (const s of steps) s()
    }
  }
  return { camera, follow, run, step, onUserMove, targets, frames: () => queued.length, advance: (ms: number) => (time += ms) }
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

/* #676: tracks 1 and 2 are connected (an album, 10), 3 isn't connected to
 * either. A travel's changes are kept in order, null for "landed or
 * stopped". */
function traveller({ frame = null as FollowTarget | null, connected = (a: number, b: number) => a !== 3 && b !== 3 } = {}) {
  const changes: (FollowTravel | null)[] = []
  const routes: { from: number; to: number; under: FollowTravel | null }[] = []
  const deps: FollowTravelDeps = {
    route: (from, to, under) => {
      routes.push({ from, to, under: under && { ...under } })
      if (!connected(from, to)) return null
      return [
        { a: from, b: 10, from: under ? under.progress : 0, to: 1 },
        { a: 10, b: to, from: 0, to: 1 },
      ] satisfies TravelLeg[]
    },
    frame: vi.fn(() => frame),
    onChange: (travel) => changes.push(travel && { ...travel }),
  }
  return { deps, changes, routes }
}

describe('travelling between connected tracks (#676)', () => {
  it('sends the dot along the route over about 800ms while the camera holds still, then settles on the new track', () => {
    const t = traveller()
    const h = harness({ travel: t.deps })
    h.follow.update('following', 1)
    h.run()
    h.camera.setState.mockClear()
    h.follow.update('following', 2)
    // It starts at once, at the old track.
    expect(t.changes[0]).toMatchObject({ from: 1, to: 2, progress: 0 })
    expect(h.follow.travel()).not.toBeNull()
    // Halfway through, the dot is on its way and the camera hasn't moved.
    h.step(Math.round(TRAVEL_MS / 2 / 16), 16)
    const halfway = t.changes[t.changes.length - 1]!
    expect(halfway.progress).toBeGreaterThan(0.5)
    expect(halfway.progress).toBeLessThan(1)
    expect(h.camera.setState).not.toHaveBeenCalled()
    // It lands after about 800ms: the halo's turn, then the camera's.
    h.step(Math.round(TRAVEL_MS / 2 / 16) + 2, 16)
    expect(t.changes[t.changes.length - 1]).toBeNull()
    expect(h.follow.travel()).toBeNull()
    const travelFrames = t.changes.filter((c) => c != null).length
    expect(travelFrames).toBeGreaterThanOrEqual(Math.floor(TRAVEL_MS / 16) - 1)
    expect(travelFrames).toBeLessThanOrEqual(Math.ceil(TRAVEL_MS / 16) + 1)
    h.run(20)
    expect(h.camera.getState()).toEqual(h.targets.get(2))
    // Eased: progress only ever grows.
    const progress = t.changes.filter((c) => c != null).map((c) => c!.progress)
    expect([...progress].sort((a, b) => a - b)).toEqual(progress)
  })

  it('frames the route first when it isn’t in view, and the dot waits for the camera', () => {
    const framed = { x: 0.15, y: 0.1, ratio: 0.6, angle: 0 }
    const t = traveller({ frame: { state: framed, distancePx: 200 } })
    const h = harness({ travel: t.deps })
    h.follow.update('following', 1)
    h.run()
    h.follow.update('following', 2)
    // The camera moves (a glide: same cluster) while the dot sits still.
    h.step(Math.ceil(GLIDE_MS / 20), 20)
    expect(h.camera.getState()).toEqual(framed)
    expect(t.changes.every((c) => c?.progress === 0)).toBe(true)
    // Then the dot, then the camera settles on the new track.
    h.run(20)
    expect(t.changes.some((c) => c != null && c.progress > 0.5)).toBe(true)
    expect(t.changes[t.changes.length - 1]).toBeNull()
    expect(h.camera.getState()).toEqual(h.targets.get(2))
  })

  it('keeps today’s move between tracks that aren’t connected', () => {
    const t = traveller()
    const h = harness({ travel: t.deps })
    h.follow.update('following', 1)
    h.run()
    h.follow.update('following', 3)
    expect(t.routes).toHaveLength(1)
    expect(t.changes).toEqual([])
    h.run()
    expect(h.camera.getState()).toEqual(h.targets.get(3))
  })

  it('doesn’t travel when following starts, while paused, with nothing playing before, or under reduced motion', () => {
    const t = traveller()
    const h = harness({ travel: t.deps })
    h.follow.update('following', 1)
    h.run()
    h.follow.update('paused', 1)
    h.follow.update('paused', 2)
    h.follow.update('following', 2)
    h.run()
    h.follow.update('following', null)
    h.follow.update('following', 1)
    h.run()
    expect(t.routes).toEqual([])
    expect(t.changes).toEqual([])

    const r = traveller()
    const reduced = harness({ reduced: true, travel: r.deps })
    reduced.follow.update('following', 1)
    reduced.follow.update('following', 2)
    expect(r.changes).toEqual([])
    expect(reduced.camera.getState()).toEqual(reduced.targets.get(2))
  })

  it('doesn’t travel to a track the map isn’t drawing', () => {
    const t = traveller()
    const h = harness({ travel: t.deps })
    h.follow.update('following', 1)
    h.run()
    h.follow.update('following', 4)
    expect(t.routes).toEqual([])
    expect(t.changes).toEqual([])
  })

  it('starts a skip’s travel from wherever the dot is, with no gap for the halo', () => {
    const t = traveller({ connected: () => true })
    const h = harness({ travel: t.deps })
    h.targets.set(5, { x: 0.3, y: 0.2, ratio: 0.3, angle: 0 })
    h.follow.update('following', 1)
    h.run()
    h.follow.update('following', 2)
    h.step(20, 16)
    const where = t.changes[t.changes.length - 1]!.progress
    h.follow.update('following', 5)
    const skip = t.routes[t.routes.length - 1]
    expect(skip).toMatchObject({ from: 2, to: 5 })
    expect(skip.under?.progress).toBe(where)
    // The next travel takes over the dot: no null between them.
    const after = t.changes.slice(t.changes.indexOf(t.changes.find((c) => c?.to === 5)!) - 1)
    expect(after[0]).not.toBeNull()
    expect(after[1]).toMatchObject({ to: 5, progress: 0 })
    expect(h.follow.travel()!.route[0].from).toBe(where)
    h.run(20)
    expect(t.changes[t.changes.length - 1]).toBeNull()
    expect(h.camera.getState()).toEqual(h.targets.get(5))
  })

  it('stops when the camera is touched, or follow along is paused, and the halo comes back', () => {
    const t = traveller()
    const h = harness({ travel: t.deps })
    h.follow.update('following', 1)
    h.run()
    h.follow.update('following', 2)
    h.step(5)
    h.camera.setState({ x: 0.42 })
    expect(h.onUserMove).toHaveBeenCalledTimes(1)
    expect(t.changes[t.changes.length - 1]).toBeNull()
    expect(h.frames()).toBe(0)

    const p = traveller()
    const paused = harness({ travel: p.deps })
    paused.follow.update('following', 1)
    paused.run()
    paused.follow.update('following', 2)
    paused.step(5)
    paused.follow.update('paused', 2)
    expect(p.changes[p.changes.length - 1]).toBeNull()
    expect(paused.frames()).toBe(0)
  })

  it('lets the layout settle under the dot, and settles the camera once it lands', () => {
    const t = traveller()
    const h = harness({ travel: t.deps })
    h.follow.update('following', 1)
    h.run()
    h.follow.update('following', 2)
    h.step(5)
    h.camera.setState.mockClear()
    h.targets.set(2, { x: 0.25, y: 0.15, ratio: 0.3, angle: 0 })
    h.follow.update('following', 2, 'settle')
    h.step(2)
    expect(h.camera.setState).not.toHaveBeenCalled()
    h.run(20)
    expect(h.camera.getState()).toEqual(h.targets.get(2))
  })
})
