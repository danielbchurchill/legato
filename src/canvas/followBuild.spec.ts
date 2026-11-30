import { describe, expect, it } from 'vitest'
import { FOLLOW_EASE_PER_TICK, cameraMoved, easeBBoxToward, type BBox } from './followBuild'

/* The frame following a map while it first takes shape. Before it, a new
 * library's map sat half off the window for the ten seconds its physics took
 * to settle, framed to seeds it had already left. */

const SEEDS: BBox = { x: [0, 1000], y: [-200, 600] }
const SETTLED: BBox = { x: [300, 700], y: [100, 400] }

describe('following a map while it builds', () => {
  it('closes a share of the distance on every side, each tick', () => {
    expect(easeBBoxToward(SEEDS, SETTLED, 0.5)).toEqual({ x: [150, 850], y: [-50, 500] })
    expect(easeBBoxToward(SEEDS, SETTLED, 0)).toEqual(SEEDS)
    expect(easeBBoxToward(SEEDS, SETTLED, 1)).toEqual(SETTLED)
  })

  it('is within a hundredth of the way there in half a second of ticks', () => {
    let frame = SEEDS
    for (let tick = 0; tick < 30; tick++) frame = easeBBoxToward(frame, SETTLED, FOLLOW_EASE_PER_TICK)
    const left = Math.abs(frame.x[0] - SETTLED.x[0]) / Math.abs(SEEDS.x[0] - SETTLED.x[0])
    expect(left).toBeLessThan(0.02)
  })

  it('never passes the frame it follows, so a map that stops moving stops the frame', () => {
    let frame = SEEDS
    for (let tick = 0; tick < 200; tick++) {
      frame = easeBBoxToward(frame, SETTLED, FOLLOW_EASE_PER_TICK)
      expect(frame.x[0]).toBeLessThanOrEqual(SETTLED.x[0])
      expect(frame.x[1]).toBeGreaterThanOrEqual(SETTLED.x[1])
    }
  })

  it('gives the camera up to anyone who moves it', () => {
    const start = { x: 0.5, y: 0.5, ratio: 1, angle: 0 }
    expect(cameraMoved(start, { ...start })).toBe(false)
    expect(cameraMoved(start, { ...start, x: 0.52 })).toBe(true)
    expect(cameraMoved(start, { ...start, ratio: 0.8 })).toBe(true)
  })
})
