import type { MapMode } from '../shell/panels'
import { TRAVEL_MS, travelEasing, type TravelLeg } from './followTravel'

/* Follow along (Legato v4, #639): the camera keeps the playing node in frame.
 * DESIGN.md, "Legato v4" › Follow along.
 *
 * Three states. Off; following, where every track change brings the
 * playing node to the middle of the free space at the zoom a selection
 * lands at; and paused, where a hand moved the camera and the map holds
 * still until asked. The toolbar's button, F and the command go from off to
 * following, from following to off, and from paused back to following.
 * Any pan, zoom or drag pauses it, and so do selecting a node and "show on
 * the map": following never fights the hand.
 *
 * This is a second place the map moves without a click, after the frame
 * that follows a first scan (followBuild.ts), and it's bounded the same
 * way: the moment the camera is touched, it stops. The camera moves here
 * through its own loop, so every camera update that isn't one of its own
 * is somebody else's, and that is the "user moved the camera" signal.
 *
 * A track change between two tracks the map connects (#676) is a travel:
 * the camera frames the route if it isn't already in view, a dot travels
 * the two lines between them (followTravel.ts) while the camera holds
 * still, and once it lands the camera settles on the new track as any track
 * change does. One thing moves at a time. */

export type FollowState = MapMode['follow']

/** What happens to follow along. */
export type FollowEvent = 'toggle' | 'resume' | 'userMoved'

/** The state machine. A hand on the camera only pauses what's following;
 * resume only resumes what's paused. */
export function followAfter(state: FollowState, event: FollowEvent): FollowState {
  switch (event) {
    case 'toggle':
      return state === 'following' ? 'off' : 'following'
    case 'resume':
      return state === 'paused' ? 'following' : state
    case 'userMoved':
      return state === 'following' ? 'paused' : state
  }
}

export type CameraState = { x: number; y: number; ratio: number; angle: number }

/** The part of sigma's camera this needs. */
export type FollowCamera = {
  getState: () => CameraState
  setState: (state: Partial<CameraState>) => unknown
  on: (event: 'updated', listener: () => void) => unknown
  off: (event: 'updated', listener: () => void) => unknown
}

/** A camera move: at once, a glide within a cluster, or a flight. */
export type FollowMove = { kind: 'jump' | 'glide' | 'fly'; durationMs: number; easing: (t: number) => number }

/** --motion-slow: a track change within the cluster glides this long. */
export const GLIDE_MS = 280

/** --ease-out, cubic-bezier(0.2, 0, 0, 1), closely enough for a camera, as
 * Canvas.tsx's animateScalar approximates it. */
export const easeOut = (t: number) => 1 - (1 - t) ** 3
/** sigma's quadraticInOut, the easing a selection's flight takes. */
export const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t)

/** Why the playing node is being brought into frame. */
export type FollowReason = 'start' | 'track' | 'settle'

/** How the camera goes there. A track change within the playing node's
 * cluster glides over --motion-slow; anywhere else, or starting to follow,
 * flies as a selection does. The layout settling under a following camera
 * glides it back. Under reduced motion it jumps. */
export function planFollowMove({
  reason,
  sameCluster,
  reducedMotion,
  flyMs,
}: {
  reason: FollowReason
  sameCluster: boolean
  reducedMotion: boolean
  /** How long a selection's flight over the same distance takes. */
  flyMs: number
}): FollowMove {
  if (reducedMotion) return { kind: 'jump', durationMs: 0, easing: easeOut }
  if (reason === 'settle' || (reason === 'track' && sameCluster)) return { kind: 'glide', durationMs: GLIDE_MS, easing: easeOut }
  return { kind: 'fly', durationMs: flyMs, easing: easeInOut }
}

type Frames = {
  raf?: (step: () => void) => number
  caf?: (handle: number) => void
  now?: () => number
}

function framesOf(frames: Frames) {
  return {
    raf: frames.raf ?? ((step: () => void) => requestAnimationFrame(step)),
    caf: frames.caf ?? ((handle: number) => cancelAnimationFrame(handle)),
    now: frames.now ?? (() => performance.now()),
  }
}

/** Moves the camera with a loop of its own, so it can tell its own moves
 * from everyone else's: a camera update it didn't make, which actually
 * moved the camera, stops whatever it was doing and calls `onUserMove`.
 * sigma's mouse captor sets the same state again on a click that didn't
 * pan, so an update that moved nothing isn't anyone's. */
export function createFollowCamera(camera: FollowCamera, onUserMove: () => void, frames: Frames = {}) {
  const { raf, caf, now } = framesOf(frames)
  let own = false
  let frame: number | null = null
  let last = camera.getState()

  const set = (state: Partial<CameraState>) => {
    own = true
    try {
      camera.setState(state)
    } finally {
      own = false
    }
    last = camera.getState()
  }

  const cancel = () => {
    if (frame != null) caf(frame)
    frame = null
  }

  const onUpdated = () => {
    if (own) return
    const state = camera.getState()
    const moved = state.x !== last.x || state.y !== last.y || state.ratio !== last.ratio || state.angle !== last.angle
    last = state
    if (!moved) return
    cancel()
    onUserMove()
  }
  camera.on('updated', onUpdated)

  return {
    /** Moves the camera, then calls `done` once it's there. A move that's
     * stopped never calls it. */
    moveTo(target: CameraState, move: FollowMove, done?: () => void) {
      cancel()
      if (move.durationMs <= 0) {
        set(target)
        done?.()
        return
      }
      const from = camera.getState()
      const start = now()
      const step = () => {
        const t = Math.min(1, (now() - start) / move.durationMs)
        const k = move.easing(t)
        // The last frame lands exactly, whatever rounding the steps took.
        set(
          t < 1
            ? {
                x: from.x + (target.x - from.x) * k,
                y: from.y + (target.y - from.y) * k,
                ratio: from.ratio + (target.ratio - from.ratio) * k,
                angle: from.angle + (target.angle - from.angle) * k,
              }
            : target,
        )
        frame = t < 1 ? raf(step) : null
        if (t >= 1) done?.()
      }
      frame = raf(step)
    },
    /** Whether a move of its own is under way. */
    moving: () => frame != null,
    cancel,
    kill() {
      cancel()
      camera.off('updated', onUpdated)
    },
  }
}

export type FollowCameraHandle = ReturnType<typeof createFollowCamera>

/** Where the camera has to be to show a node following, and how far on
 * screen the node is from there now. Null when the map isn't drawing it. */
export type FollowTarget = { state: CameraState; distancePx: number }

/** A travel under way (#676): the route the dot takes, the tracks it goes
 * from and to, and how far along the route it is, eased (0 while the camera
 * frames the route, 1 as it lands). */
export type FollowTravel = { route: TravelLeg[]; from: number; to: number; progress: number }

/** What a travel needs from the map. */
export type FollowTravelDeps = {
  /** The route from the track last followed to the one playing now, or,
   * while a travel is under way, from wherever its dot is. Null when the map
   * doesn't connect them, and the move is a plain one. */
  route: (from: number, to: number, under: FollowTravel | null) => TravelLeg[] | null
  /** Where the camera has to be to show the whole route, or null when it
   * already does. */
  frame: (route: TravelLeg[]) => FollowTarget | null
  /** Called as a travel starts, on each frame of it, and with null once it
   * lands or stops. */
  onChange: (travel: FollowTravel | null) => void
}

/** Follow along's camera calls, driven by playback, the mode, and the
 * layout coming to rest. */
export function createFollowAlong(deps: {
  camera: FollowCamera
  target: (nodeId: number) => FollowTarget | null
  clusterOf: (nodeId: number) => number | null
  reducedMotion: () => boolean
  flyDuration: (distancePx: number) => number
  onUserMove: () => void
  /** #676: travels between connected tracks. Without it, every track change
   * is a plain move. */
  travel?: FollowTravelDeps
  frames?: Frames
}) {
  const { raf, caf, now } = framesOf(deps.frames ?? {})
  // A hand on the camera stops a travel as it stops the camera.
  const camera = createFollowCamera(
    deps.camera,
    () => {
      stopTravel()
      deps.onUserMove()
    },
    deps.frames,
  )
  // The node last brought into frame while following, so a track change
  // knows where it came from; null when following has to start afresh.
  let followed: number | null = null
  // Following, with a playing node the map isn't drawing yet.
  let waiting = false
  // Following with nothing playing: the next track starts, it doesn't
  // travel from the last one.
  let idle = false
  // The travel under way, its dot's frame loop, and which travel that loop
  // belongs to.
  let travel: FollowTravel | null = null
  let travelFrame: number | null = null
  let travels = 0

  function stopTravel(): void {
    travels++
    if (travelFrame != null) caf(travelFrame)
    travelFrame = null
    if (!travel) return
    travel = null
    deps.travel?.onChange(null)
  }

  const sameClusterAs = (from: number | null, to: number) =>
    from != null && deps.clusterOf(from) != null && deps.clusterOf(from) === deps.clusterOf(to)

  /* The camera frames the route if it has to, holding still otherwise; the
   * dot travels; once it lands, the camera settles on the new track. */
  function startTravel(travelDeps: FollowTravelDeps, from: number, to: number, route: TravelLeg[]): void {
    // A travel replacing one under way takes over its dot without a frame
    // of the halo between them.
    travels++
    if (travelFrame != null) caf(travelFrame)
    travelFrame = null
    camera.cancel()
    const mine = travels
    const sameCluster = sameClusterAs(from, to)
    travel = { route, from, to, progress: 0 }
    travelDeps.onChange(travel)

    const land = () => {
      travelFrame = null
      travel = null
      travelDeps.onChange(null)
      const target = deps.target(to)
      if (!target) return
      camera.moveTo(
        target.state,
        planFollowMove({ reason: 'track', sameCluster, reducedMotion: deps.reducedMotion(), flyMs: deps.flyDuration(target.distancePx) }),
      )
    }
    const go = () => {
      if (mine !== travels) return
      const start = now()
      const step = () => {
        if (mine !== travels) return
        const t = Math.min(1, (now() - start) / TRAVEL_MS)
        if (t >= 1) return land()
        travel = { route, from, to, progress: travelEasing(t) }
        travelDeps.onChange(travel)
        travelFrame = raf(step)
      }
      travelFrame = raf(step)
    }

    const frame = travelDeps.frame(route)
    if (!frame) return go()
    camera.moveTo(
      frame.state,
      planFollowMove({ reason: 'track', sameCluster, reducedMotion: false, flyMs: deps.flyDuration(frame.distancePx) }),
      go,
    )
  }

  return {
    /** Brings the playing node into frame if following and it's needed:
     * following just started, the track changed, the node only now
     * reached the map, or (`settle`) the layout moved it. A track change
     * between two connected tracks travels (#676). */
    update(state: FollowState, playing: number | null, reason?: 'settle') {
      if (state !== 'following' || playing == null) {
        stopTravel()
        if (state !== 'following') {
          camera.cancel()
          followed = null
        }
        if (playing == null) idle = true
        waiting = false
        return
      }
      // The camera settles once the dot lands, wherever the layout went.
      if (travel && reason === 'settle') return
      if (playing === followed && !waiting && reason !== 'settle') return
      const target = deps.target(playing)
      if (!target) {
        stopTravel()
        waiting = true
        return
      }
      const from = followed
      const fromNothing = idle
      idle = false
      if (deps.travel && reason !== 'settle' && from != null && from !== playing && !fromNothing && !deps.reducedMotion()) {
        const route = deps.travel.route(from, playing, travel)
        if (route) {
          followed = playing
          waiting = false
          startTravel(deps.travel, from, playing, route)
          return
        }
      }
      stopTravel()
      const move = planFollowMove({
        reason: reason === 'settle' && from === playing ? 'settle' : from == null ? 'start' : 'track',
        sameCluster: sameClusterAs(from, playing),
        reducedMotion: deps.reducedMotion(),
        flyMs: deps.flyDuration(target.distancePx),
      })
      camera.moveTo(target.state, move)
      followed = playing
      waiting = false
    },
    /** The travel under way, if any. */
    travel: () => travel,
    kill() {
      stopTravel()
      camera.kill()
    },
  }
}
