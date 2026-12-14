// Follow along's travel (#676): which of the map's lines a dot takes from
// one track to the next, how a skip mid-way turns it, and where on its
// route it is.
import { describe, expect, it } from 'vitest'
import { curvePoints } from './edgeRouting'
import {
  cubicBezier,
  linePoints,
  placeAt,
  pointAlong,
  routePath,
  sliceOf,
  travelEasing,
  travelOnward,
  travelRoute,
  travelVia,
  type Point,
  type TravelLeg,
} from './followTravel'
import { indexGraph } from './outward'
import type { GraphEdge, GraphNode } from './useGraphData'

/* A small library. Bob Dylan (1) has Highway 61 Revisited (10: tracks 101
 * to 103) and Blonde on Blonde (11: 111 and 112, 112 featuring Johnny Cash,
 * 4). Johnny Cash has At Folsom Prison (14: 141). Tom Wilson (50) produced
 * 101, and Nico (5)'s 151 on Chelsea Girl (15). */
function library() {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const node = (id: number, type: string) =>
    nodes.push({
      id,
      type,
      title: String(id),
      mbid: null,
      canonical_duration_ms: null,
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
  for (const artist of [1, 4, 5]) node(artist, 'artist')
  node(50, 'credit')
  const album = (id: number, artist: number, tracks: number[]) => {
    node(id, 'release')
    for (const t of tracks) {
      node(t, 'recording')
      edge(t, id, 'appears_on')
      edge(t, artist, 'performed_by')
    }
  }
  album(10, 1, [101, 102, 103])
  album(11, 1, [111, 112])
  album(14, 4, [141])
  album(15, 5, [151])
  edge(112, 4, 'featured_artist')
  edge(101, 50, 'produced_by')
  edge(151, 50, 'produced_by')
  return indexGraph(nodes, edges)
}

const index = library()
const all = () => true
const except =
  (...hidden: number[]) =>
  (id: number) =>
    !hidden.includes(id)

describe('the node a travel goes through', () => {
  it('prefers the album, then the artist, then a guest artist, then a credited person', () => {
    expect(travelVia(index, 101, 102, all)).toBe(10)
    expect(travelVia(index, 101, 111, all)).toBe(1)
    // 112 is Bob Dylan's, featuring Johnny Cash; 141 is Johnny Cash's.
    expect(travelVia(index, 112, 141, all)).toBe(4)
    expect(travelVia(index, 101, 151, all)).toBe(50)
  })

  it('passes over a node the map hides for the next it draws', () => {
    expect(travelVia(index, 101, 102, except(10))).toBe(1)
    expect(travelVia(index, 101, 102, except(10, 1))).toBeNull()
  })

  it('is none between tracks the map doesn’t connect, or doesn’t draw', () => {
    expect(travelVia(index, 101, 141, all)).toBeNull()
    expect(travelVia(index, 101, 102, except(102))).toBeNull()
    expect(travelVia(index, 101, 102, except(101))).toBeNull()
    expect(travelVia(index, 101, 101, all)).toBeNull()
    // Only between tracks.
    expect(travelVia(index, 10, 102, all)).toBeNull()
  })

  it('is two whole lines, through that node', () => {
    expect(travelRoute(index, 101, 102, all)).toEqual([
      { a: 101, b: 10, from: 0, to: 1 },
      { a: 10, b: 102, from: 0, to: 1 },
    ])
    expect(travelRoute(index, 101, 141, all)).toBeNull()
  })
})

describe('a skip while the dot is on its way', () => {
  const route = travelRoute(index, 101, 102, all)!

  it('turns at the album when the next track is on it, back along the line it’s on', () => {
    expect(travelOnward(index, route, { leg: 1, at: 0.25 }, 103, all)).toEqual([
      { a: 10, b: 102, from: 0.25, to: 0 },
      { a: 10, b: 103, from: 0, to: 1 },
    ])
  })

  it('or ahead, when the album is still to come', () => {
    expect(travelOnward(index, route, { leg: 0, at: 0.5 }, 103, all)).toEqual([
      { a: 101, b: 10, from: 0.5, to: 1 },
      { a: 10, b: 103, from: 0, to: 1 },
    ])
  })

  it('goes on to the track it was heading for, and from there, when nothing on its way joins the next', () => {
    expect(travelOnward(index, route, { leg: 0, at: 0.5 }, 111, all)).toEqual([
      { a: 101, b: 10, from: 0.5, to: 1 },
      { a: 10, b: 102, from: 0, to: 1 },
      { a: 102, b: 1, from: 0, to: 1 },
      { a: 1, b: 111, from: 0, to: 1 },
    ])
  })

  it('sets off afresh from a track it hasn’t left', () => {
    expect(travelOnward(index, route, { leg: 0, at: 0 }, 111, all)).toEqual(travelRoute(index, 101, 111, all))
  })

  it('is none when the next track can’t be reached along lines, or isn’t drawn', () => {
    expect(travelOnward(index, route, { leg: 0, at: 0.5 }, 141, all)).toBeNull()
    expect(travelOnward(index, route, { leg: 1, at: 0.25 }, 103, except(103))).toBeNull()
  })
})

describe('where the dot is', () => {
  const corner: Point[] = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ]

  it('measures along a line by its length', () => {
    expect(pointAlong(corner, 0.75)).toEqual({ x: 10, y: 5 })
    expect(pointAlong(corner, 0)).toEqual({ x: 0, y: 0 })
    expect(pointAlong(corner, 1)).toEqual({ x: 10, y: 10 })
  })

  it('takes a stretch of a line either way', () => {
    expect(sliceOf(corner, 0.25, 0.75)).toEqual([
      { x: 5, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
    ])
    expect(sliceOf(corner, 0.75, 0.25)).toEqual([
      { x: 10, y: 5 },
      { x: 10, y: 0 },
      { x: 5, y: 0 },
    ])
  })

  it('follows a bent line as the map draws it', () => {
    // A line from (0, 0) to (100, 0), bent by 0.2, and on from (100, 0)
    // straight down. Its middle is bowed curvature × length / 2 out.
    const lines: Record<string, Point[]> = {
      '1-2': curvePoints({ x: 0, y: 0 }, { x: 100, y: 0 }, 0.2, 48),
      '2-3': [
        { x: 100, y: 0 },
        { x: 100, y: 60 },
      ],
    }
    const route: TravelLeg[] = [
      { a: 1, b: 2, from: 0, to: 1 },
      { a: 2, b: 3, from: 0, to: 1 },
    ]
    const path = routePath(route, (a, b) => lines[`${a}-${b}`] ?? null)!
    expect(path.lengths[1]).toBe(60)
    const middle = pointAlong(sliceOf(lines['1-2'], 0, 1), 0.5)
    expect(middle.x).toBeCloseTo(50, 3)
    expect(middle.y).toBeCloseTo(-10, 1)
    // The first leg is longer than straight, so halfway is still on it.
    expect(path.lengths[0]).toBeGreaterThan(100)
    expect(placeAt(route, path.lengths, 0.5).leg).toBe(0)
    expect(pointAlong(path.points, 1)).toEqual({ x: 100, y: 60 })
    // A line the map isn't drawing: no route.
    expect(routePath([...route, { a: 3, b: 4, from: 0, to: 1 }], (a, b) => lines[`${a}-${b}`] ?? null)).toBeNull()
  })

  it('travels a bent line from its target along the same curve, the other way', () => {
    const source = { x: 0, y: 0 }
    const target = { x: 100, y: 0 }
    const drawn = linePoints(source, target, 0.2, true)
    const backwards = linePoints(target, source, 0.2, false)
    expect(backwards[0]).toEqual(target)
    expect(backwards[backwards.length - 1]).toEqual(source)
    // The same bow, on the same side: the middle is where the map drew it.
    expect(pointAlong(backwards, 0.5).y).toBeCloseTo(pointAlong(drawn, 0.5).y, 6)
    expect(pointAlong(backwards, 0.5).y).toBeCloseTo(-10, 1)
    const quarter = pointAlong(backwards, 0.25)
    expect(quarter.x).toBeCloseTo(pointAlong(drawn, 0.75).x, 6)
    expect(quarter.y).toBeCloseTo(pointAlong(drawn, 0.75).y, 6)
    // Straight lines are just their ends.
    expect(linePoints(target, source, 0, false)).toEqual([target, source])
  })

  it('places the dot on its leg’s own line, whichever way the leg runs', () => {
    const route: TravelLeg[] = [
      { a: 1, b: 2, from: 0, to: 1 },
      { a: 3, b: 2, from: 0.6, to: 0 },
    ]
    expect(placeAt(route, [100, 50], 0)).toEqual({ leg: 0, at: 0 })
    expect(placeAt(route, [100, 50], 0.5)).toEqual({ leg: 0, at: 0.75 })
    const later = placeAt(route, [100, 50], 0.8)
    expect(later.leg).toBe(1)
    expect(later.at).toBeCloseTo(0.36, 6)
    expect(placeAt(route, [100, 50], 1)).toEqual({ leg: 1, at: 0 })
  })
})

describe('its timing', () => {
  it('eases on --ease-inout, cubic-bezier(0.4, 0, 0.2, 1)', () => {
    expect(travelEasing(0)).toBe(0)
    expect(travelEasing(1)).toBe(1)
    // As a browser draws the same curve.
    expect(travelEasing(0.25)).toBeCloseTo(0.236587, 4)
    expect(travelEasing(0.5)).toBeCloseTo(0.775561, 4)
    expect(travelEasing(0.75)).toBeCloseTo(0.959368, 4)
    let last = 0
    for (let t = 0; t <= 1; t += 0.01) {
      const k = travelEasing(t)
      expect(k).toBeGreaterThanOrEqual(last)
      last = k
    }
  })

  it('is linear for a linear curve', () => {
    const linear = cubicBezier(0, 0, 1, 1)
    for (const t of [0.1, 0.33, 0.9]) expect(linear(t)).toBeCloseTo(t, 5)
  })
})
