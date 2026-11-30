/* The arithmetic behind the frame following a map while it first takes
 * shape (Canvas.tsx's followBuild, which owns when it runs). */

export type BBox = { x: [number, number]; y: [number, number] }

export type CameraState = { x: number; y: number; ratio: number; angle: number }

/* The frame it's heading for is worked out every few ticks, since that sorts
 * every node's coordinates, and each tick closes a share of the distance: a
 * continuous ease rather than a step, for the reason Canvas.tsx's animateBBox
 * gives. At 60 ticks a second this covers half the distance in about 80 ms. */
export const FOLLOW_TARGET_EVERY_TICKS = 6
export const FOLLOW_EASE_PER_TICK = 0.14

/** `from`, moved `share` of the way to `to` on every side. */
export function easeBBoxToward(from: BBox, to: BBox, share: number): BBox {
  const step = (a: number, b: number) => a + (b - a) * share
  return { x: [step(from.x[0], to.x[0]), step(from.x[1], to.x[1])], y: [step(from.y[0], to.y[0]), step(from.y[1], to.y[1])] }
}

/** Whether the camera is anywhere but where the follow began. The follow
 * moves the frame the nodes are measured against, never the camera, so any
 * change is someone else's: a pan, a zoom, a flight to a node, the fit
 * button. */
export function cameraMoved(from: CameraState, now: CameraState): boolean {
  return now.x !== from.x || now.y !== from.y || now.ratio !== from.ratio || now.angle !== from.angle
}
