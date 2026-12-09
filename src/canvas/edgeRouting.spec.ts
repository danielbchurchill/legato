import { describe, expect, it } from 'vitest'
import {
  DOT_CLEARANCE_PX,
  GAP_PX,
  LABEL_CLEARANCE_PX,
  LineIndex,
  MAX_BOW,
  curvePoint,
  curvePoints,
  distanceToSegment,
  piecesAround,
  routeEdges,
  segmentHitsBox,
  startRouting,
  unpremultiplied,
  type RouteDot,
  type RouteLabel,
} from './edgeRouting'

// Lines keep clear, step 2 (#638): a line still blocked bends.

const dot = (key: string, x: number, y: number, radius = 3, cluster: number | null = null, placed = false): RouteDot => ({
  key,
  x,
  y,
  radius,
  cluster,
  placed,
})

/* A producer's line from (0, 0) to a track at (300, 0) in cluster 1. */
const producer = dot('p', 0, 0)
const track = dot('t', 300, 0, 2, 1)
const line = [{ key: 'line', source: 'p', target: 't' }]

/* The curve's nearest approach to a point, sampled finely. */
function nearest(curvature: number, p: { x: number; y: number }): number {
  let best = Infinity
  for (let i = 0; i <= 2000; i++) {
    const q = curvePoint(producer, track, curvature, i / 2000)
    best = Math.min(best, Math.hypot(q.x - p.x, q.y - p.y))
  }
  return best
}

describe('routeEdges', () => {
  it('leaves a line straight when nothing is in its way', () => {
    const routes = routeEdges([producer, track, dot('far', 150, 40)], [], line)
    expect(routes.size).toBe(0)
  })

  it('bends round an unrelated dot, clearing its edge by 6px', () => {
    const stranger = dot('s', 150, 2, 4)
    const route = routeEdges([producer, track, stranger], [], line).get('line')!
    expect(route.curvature).not.toBe(0)
    expect(nearest(route.curvature, stranger)).toBeGreaterThanOrEqual(stranger.radius + DOT_CLEARANCE_PX - 0.01)
    // Not much more than it needs, either.
    expect(nearest(route.curvature, stranger)).toBeLessThan(stranger.radius + DOT_CLEARANCE_PX + 2)
  })

  it('bends round an unrelated label, clearing its box by 4px', () => {
    const named = dot('n', 140, -30, 3, 7)
    const label: RouteLabel = { key: 'n', box: { left: 120, top: -6, right: 180, bottom: 6 } }
    const route = routeEdges([producer, track, named], [label], line).get('line')!
    const points = curvePoints(producer, track, route.curvature, 400)
    const grown = {
      left: label.box.left - LABEL_CLEARANCE_PX,
      top: label.box.top - LABEL_CLEARANCE_PX,
      right: label.box.right + LABEL_CLEARANCE_PX,
      bottom: label.box.bottom + LABEL_CLEARANCE_PX,
    }
    for (let i = 0; i + 1 < points.length; i++) expect(segmentHitsBox(points[i], points[i + 1], grown)).toBe(false)
  })

  it('takes the side that needs the smaller bow', () => {
    // Just above the line on screen (negative y), so passing below is short.
    const above = dot('s', 150, -3, 4)
    const route = routeEdges([producer, track, above], [], line).get('line')!
    const middle = curvePoint(producer, track, route.curvature, 0.5)
    expect(middle.y).toBeGreaterThan(0)
    const below = dot('s', 150, 3, 4)
    const other = routeEdges([producer, track, below], [], line).get('line')!
    expect(curvePoint(producer, track, other.curvature, 0.5).y).toBeLessThan(0)
  })

  it('stays straight when clearing would bow past 30% of the line', () => {
    // A wall across the line from far above to far below.
    const wall = Array.from({ length: 61 }, (_, i) => dot(`w${i}`, 150, -300 + i * 10, 4))
    expect(routeEdges([producer, track, ...wall], [], line).size).toBe(0)
    // A bow of 30% is allowed: an obstacle whose clearing needs a little
    // less still bends.
    const reachable = dot('s', 150, 0, 4)
    const route = routeEdges([producer, track, reachable], [], line).get('line')!
    expect(Math.abs(route.curvature * 300) / 2).toBeLessThanOrEqual(MAX_BOW * 300)
  })

  it("crosses its own cluster's dots and labels freely", () => {
    const sibling = dot('s', 150, 1, 4, 1)
    const label: RouteLabel = { key: 's', box: { left: 100, top: -6, right: 200, bottom: 6 } }
    expect(routeEdges([producer, track, sibling], [label], line).size).toBe(0)
  })

  it('passes behind a placed node with a gap instead of bending, whatever else is in the way', () => {
    const placed = dot('b', 120, 1, 5, 4, true)
    const stranger = dot('s', 200, 2, 4)
    const route = routeEdges([producer, track, placed, stranger], [], line).get('line')!
    expect(route).toEqual({ curvature: 0, behind: ['b'] })
  })

  it("isn't stopped by a dot beside one of its ends", () => {
    expect(routeEdges([producer, track, dot('s', -2, 6, 2)], [], line).size).toBe(0)
  })
})

describe('startRouting', () => {
  it('routes a few hundred lines a step, and ends with what routing in one go gives', () => {
    // Six hundred producer lines, every one with a stranger on it.
    const dots: RouteDot[] = []
    const edges = []
    for (let i = 0; i < 600; i++) {
      const y = i * 30
      dots.push(dot(`p${i}`, 0, y), dot(`t${i}`, 300, y, 2, i), dot(`s${i}`, 150, y + (i % 2 ? 2 : -2), 4))
      edges.push({ key: `l${i}`, source: `p${i}`, target: `t${i}` })
    }
    const job = startRouting(dots, [], edges)
    let steps = 0
    // A deadline already past: each step does its least, a few hundred.
    while (!job.step(0)) steps++
    expect(steps).toBeGreaterThan(0)
    expect([...job.routes]).toEqual([...routeEdges(dots, [], edges)])
    expect(job.routes.size).toBe(600)
  })
})

describe('piecesAround', () => {
  it('stops the line 3px short of the placed dot on each side', () => {
    const placed = { x: 100, y: 0, radius: 5 }
    const pieces = piecesAround(
      [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
      ],
      [placed],
    )
    expect(pieces).toHaveLength(2)
    const end = pieces[0].at(-1)!
    const start = pieces[1][0]
    expect(placed.x - end.x).toBeCloseTo(placed.radius + GAP_PX, 0)
    expect(start.x - placed.x).toBeCloseTo(placed.radius + GAP_PX, 0)
    expect(pieces[0][0]).toEqual({ x: 0, y: 0 })
    expect(pieces[1].at(-1)).toEqual({ x: 200, y: 0 })
  })

  it('leaves a line that misses every circle whole', () => {
    expect(
      piecesAround(
        [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
        ],
        [{ x: 100, y: 40, radius: 5 }],
      ),
    ).toHaveLength(1)
  })
})

describe('LineIndex', () => {
  const segment = { a: { x: 0, y: 0 }, b: { x: 500, y: 500 }, source: 'p', target: 't', sourceCluster: null, targetCluster: 1 }
  const index = new LineIndex([segment], 20)

  it("says a label box is blocked by a line it isn't related to", () => {
    expect(index.blocks({ left: 240, top: 245, right: 300, bottom: 258 }, 'x', 3)).toBe(true)
    expect(index.blocks({ left: 300, top: 245, right: 360, bottom: 258 }, 'x', 3)).toBe(false)
  })

  it("lets a line's own ends and their cluster's labels sit on it", () => {
    expect(index.blocks({ left: 240, top: 245, right: 300, bottom: 258 }, 'p', null)).toBe(false)
    expect(index.blocks({ left: 240, top: 245, right: 300, bottom: 258 }, 'other', 1)).toBe(false)
  })
})

describe('the little geometry', () => {
  it('measures to a segment and through a box', () => {
    expect(distanceToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3)
    expect(distanceToSegment({ x: -4, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5)
    expect(segmentHitsBox({ x: 0, y: 0 }, { x: 10, y: 10 }, { left: 4, top: 4, right: 6, bottom: 6 })).toBe(true)
    expect(segmentHitsBox({ x: 0, y: 10 }, { x: 10, y: 10 }, { left: 4, top: 4, right: 6, bottom: 6 })).toBe(false)
  })

  it('turns a premultiplied colour back for a 2D canvas', () => {
    expect(unpremultiplied('rgba(50,25,0,0.5)')).toBe('rgba(100,50,0,0.5)')
  })
})
