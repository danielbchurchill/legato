import { curvePoints } from './edgeRouting'
import type { GraphIndex } from './outward'

/* Follow along's travel (#676). DESIGN.md, "Legato v4" › Follow along.
 *
 * No track is joined straight to another: two tracks that follow each other
 * meet at something both are joined to, an album, an artist or a person
 * credited on both, which is two of the map's lines. While following, a
 * track change between two connected tracks sends an accent dot from the
 * old track to the new one along those two lines, bent ones included, and
 * the playing halo waits for it at the far end.
 *
 * Everything here is plain functions. Which node carries a travel and how a
 * skip mid-travel turns it round read the graph's index (outward.ts). The
 * geometry is in viewport pixels, measured on whatever the map drew last,
 * so the dot stays on its lines while the camera moves under it. When it
 * moves, and what the camera does meanwhile, is followAlong.ts's. */

/** How long the dot takes, end to end: about 800ms, whatever the route. */
export const TRAVEL_MS = 800

/** A CSS cubic-bezier() as a function of time. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const xAt = (s: number) => ((ax * s + bx) * s + cx) * s
  const yAt = (s: number) => ((ay * s + by) * s + cy) * s
  const slopeAt = (s: number) => (3 * ax * s + 2 * bx) * s + cx
  return (t) => {
    if (t <= 0) return 0
    if (t >= 1) return 1
    // Newton's method, and bisection where the slope is too flat for it.
    let s = t
    for (let i = 0; i < 8; i++) {
      const error = xAt(s) - t
      if (Math.abs(error) < 1e-7) return yAt(s)
      const slope = slopeAt(s)
      if (Math.abs(slope) < 1e-6) break
      s -= error / slope
    }
    let lo = 0
    let hi = 1
    s = t
    for (let i = 0; i < 40 && hi - lo > 1e-7; i++) {
      if (xAt(s) < t) lo = s
      else hi = s
      s = (lo + hi) / 2
    }
    return yAt(s)
  }
}

/** --ease-inout, cubic-bezier(0.4, 0, 0.2, 1): the dot leaves and arrives
 * gently, and a skip that turns it round mid-way reads as reversible. */
export const travelEasing = cubicBezier(0.4, 0, 0.2, 1)

/* ---- Which lines it takes ------------------------------------------------------------- */

/** One of the map's lines, or a stretch of it, in the order the dot takes
 * it: the line between `a` and `b`, from `from` to `to` along its length,
 * where 0 is at `a` and 1 is at `b`. A whole line is 0 to 1. */
export type TravelLeg = { a: number; b: number; from: number; to: number }

/** Where the dot is on a route: on leg `leg`, at `at` along that leg's
 * line (0 at its `a`, as TravelLeg measures it). */
export type DotPlace = { leg: number; at: number }

type Drawn = (id: number) => boolean

const NONE: readonly number[] = []
const at = (map: ReadonlyMap<number, number[]>, id: number): readonly number[] => map.get(id) ?? NONE

/** The node two tracks meet at on the map, by the order the travel prefers:
 * an album both are on, then an artist both are by, then an artist either
 * way (one's artist, the other's guest), then a person credited on both.
 * Null when the map draws no such node, or either track. */
export function travelVia(index: GraphIndex, from: number, to: number, drawn: Drawn): number | null {
  if (from === to || index.typeOf.get(from) !== 'recording' || index.typeOf.get(to) !== 'recording') return null
  if (!drawn(from) || !drawn(to)) return null
  const shared = (mine: readonly number[], theirs: readonly number[]): number | null => {
    const set = new Set(theirs)
    return mine.find((id) => set.has(id) && drawn(id)) ?? null
  }
  const artists = (id: number) => [...at(index.performersOf, id), ...at(index.guestsOf, id)]
  return (
    shared(at(index.albumsOf, from), at(index.albumsOf, to)) ??
    shared(at(index.performersOf, from), at(index.performersOf, to)) ??
    shared(artists(from), artists(to)) ??
    shared(at(index.creditsOf, from), at(index.creditsOf, to))
  )
}

/** The two lines from one track to the next, or null when they don't meet
 * at a node the map draws. */
export function travelRoute(index: GraphIndex, from: number, to: number, drawn: Drawn): TravelLeg[] | null {
  const via = travelVia(index, from, to, drawn)
  return via == null
    ? null
    : [
        { a: from, b: via, from: 0, to: 1 },
        { a: via, b: to, from: 0, to: 1 },
      ]
}

const isTrack = (index: GraphIndex, id: number) => index.typeOf.get(id) === 'recording'
// The node a leg ends at, and the one at the other end of its line.
const endOf = (leg: TravelLeg) => (leg.to >= leg.from ? leg.b : leg.a)
const otherEndOf = (leg: TravelLeg) => (leg.to >= leg.from ? leg.a : leg.b)
const atEnd = (leg: TravelLeg) => (leg.to >= leg.from ? 1 : 0)

/** A skip that comes in while the dot is on its way: the route to `to` from
 * wherever the dot is, along the map's lines.
 *
 * - The dot sitting on a track (it hasn't left, or has just arrived) sets
 *   off from that track afresh.
 * - Otherwise, the nearest node on its route that `to` is joined to, ahead
 *   or back along the line it's on, and down that node's line to `to`: a
 *   skip to another track on the same album turns at the album.
 * - Otherwise, on to the end of its route, and from that track to `to`.
 *
 * Null when none of these reaches `to`; the travel stops there and the move
 * is today's. */
export function travelOnward(
  index: GraphIndex,
  route: readonly TravelLeg[],
  place: DotPlace,
  to: number,
  drawn: Drawn,
): TravelLeg[] | null {
  const current = route[place.leg]
  if (!current || !drawn(to)) return null
  const q = place.at
  const lineEnd = q <= 0 ? current.a : q >= 1 ? current.b : null
  if (lineEnd != null && isTrack(index, lineEnd)) return travelRoute(index, lineEnd, to, drawn)

  const joins = (hub: number) => !isTrack(index, hub) && drawn(hub) && (index.neighbours.get(hub)?.has(to) ?? false)
  const down = (hub: number): TravelLeg => ({ a: hub, b: to, from: 0, to: 1 })
  const ahead = atEnd(current)
  const first: TravelLeg = { ...current, from: q, to: ahead }

  // How far each candidate is, in lines: back along the line the dot is on,
  // or ahead along the route.
  let best: { legs: TravelLeg[]; distance: number } | null = null
  const behind = otherEndOf(current)
  if (joins(behind)) best = { legs: [{ ...current, from: q, to: 1 - ahead }, down(behind)], distance: Math.abs(q - (1 - ahead)) }
  let distance = Math.abs(ahead - q)
  for (let i = place.leg; i < route.length; i++) {
    if (i > place.leg) distance += Math.abs(route[i].to - route[i].from)
    if (best && best.distance < distance) break
    const hub = endOf(route[i])
    if (joins(hub)) {
      best = { legs: [first, ...route.slice(place.leg + 1, i + 1), down(hub)], distance }
      break
    }
  }
  if (best) return withoutEmpty(best.legs)

  const end = endOf(route[route.length - 1])
  const onward = isTrack(index, end) ? travelRoute(index, end, to, drawn) : null
  return onward ? withoutEmpty([first, ...route.slice(place.leg + 1), ...onward]) : null
}

const withoutEmpty = (legs: TravelLeg[]) => legs.filter((leg) => leg.from !== leg.to)

/* ---- Where the dot is ----------------------------------------------------------------- */

export type Point = { x: number; y: number }

/** A line drawn as straight pieces, from `a` to `b`. */
export type LineOf = (a: number, b: number) => readonly Point[] | null

/** One of the map's lines as straight pieces from `from` to `to`, bent by
 * `curvature` as @sigma/edge-curve draws it from the line's source: taken
 * from its target, it's the same curve the other way round. */
export function linePoints(from: Point, to: Point, curvature: number, fromIsSource: boolean): Point[] {
  return fromIsSource ? curvePoints(from, to, curvature, 24) : curvePoints(to, from, curvature, 24).reverse()
}

export function lengthOf(points: readonly Point[]): number {
  let length = 0
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  return length
}

/** The point `fraction` of the way along a line, by length. */
export function pointAlong(points: readonly Point[], fraction: number): Point {
  if (points.length === 0) return { x: 0, y: 0 }
  const total = lengthOf(points)
  let left = Math.min(1, Math.max(0, fraction)) * total
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const piece = Math.hypot(b.x - a.x, b.y - a.y)
    if (left <= piece && piece > 0) {
      const k = left / piece
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }
    }
    left -= piece
  }
  return points[points.length - 1]
}

/** The stretch of a line from `from` to `to` of its length, reversed when
 * `to` comes first. */
export function sliceOf(points: readonly Point[], from: number, to: number): Point[] {
  if (to < from) return sliceOf(points, to, from).reverse()
  const total = lengthOf(points)
  const start = from * total
  const end = to * total
  const out: Point[] = [pointAlong(points, from)]
  let walked = 0
  for (let i = 1; i < points.length; i++) {
    walked += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
    if (walked > start && walked < end) out.push(points[i])
  }
  out.push(pointAlong(points, to))
  return out
}

/** A route as the map draws it now: one line of points, and each leg's
 * length. Null when the map isn't drawing one of its lines. */
export function routePath(route: readonly TravelLeg[], lineOf: LineOf): { points: Point[]; lengths: number[] } | null {
  const points: Point[] = []
  const lengths: number[] = []
  for (const leg of route) {
    const line = lineOf(leg.a, leg.b)
    if (!line || line.length < 2) return null
    const piece = sliceOf(line, leg.from, leg.to)
    lengths.push(lengthOf(piece))
    points.push(...(points.length > 0 ? piece.slice(1) : piece))
  }
  return { points, lengths }
}

/** Which leg the dot is on `progress` of the way along a route, and where
 * on that leg's line, from the legs' lengths. */
export function placeAt(route: readonly TravelLeg[], lengths: readonly number[], progress: number): DotPlace {
  const total = lengths.reduce((sum, length) => sum + length, 0)
  let left = Math.min(1, Math.max(0, progress)) * total
  for (let i = 0; i < route.length; i++) {
    const leg = route[i]
    const length = lengths[i] ?? 0
    if (left <= length || i === route.length - 1) {
      const k = length > 0 ? Math.min(1, left / length) : 1
      return { leg: i, at: leg.from + (leg.to - leg.from) * k }
    }
    left -= length
  }
  return { leg: 0, at: route[0]?.from ?? 0 }
}

/* ---- How it's drawn ------------------------------------------------------------------- */

/** The halo's clearance around its dot (NodePlayingHalo): the travelling
 * dot is the halo's size, so it reads as the halo on its way. */
export const HALO_CLEARANCE_PX = 7

/** An accent dot, on the modes layer over the map's dots, with the halo's
 * own glow. */
export function drawTravelDot(ctx: CanvasRenderingContext2D, at: Point, radius: number, accent: string, glow: string): void {
  ctx.save()
  ctx.fillStyle = accent
  ctx.shadowColor = glow
  ctx.shadowBlur = 14
  ctx.beginPath()
  ctx.arc(at.x, at.y, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}
