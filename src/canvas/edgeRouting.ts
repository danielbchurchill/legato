/* Lines keep clear, step 2 of 3 (Legato v4, #638): a line the layout
 * couldn't clear bends.
 *
 * Everything here is in viewport pixels at the zoom the map is drawn, since
 * the rule is measured on screen: a line keeps DOT_CLEARANCE_PX clear of an
 * unrelated dot's edge and LABEL_CLEARANCE_PX clear of an unrelated label's
 * box. What's related to a line is its two ends and every node in either
 * end's cluster (edgeClearance.ts says why).
 *
 * A line still blocked is drawn as one quadratic curve, its control point
 * pushed straight out from the line's middle until the curve clears every
 * unrelated dot and label, on whichever side needs the smaller bow. The bow
 * is capped at MAX_BOW of the line's length: a line that would need more
 * stays straight, since a wild curve reads worse than a crossing. The
 * curvature is what @sigma/edge-curve draws: its control point sits at the
 * middle plus curvature × (dy, −dx), for a line from (0, 0) to (dx, dy) on
 * screen, so the curve's furthest point is curvature × length / 2 out.
 *
 * A line that crosses a placed node isn't bent at all. It passes behind the
 * node with a gap, stopping GAP_PX short of the dot on each side, and the
 * labels in its way step aside instead (labelDensity.ts).
 *
 * The map routes once per settle, when a drag ends, and when the zoom has
 * moved by more than REROUTE_ZOOM from where it last routed, never per
 * frame. */

import type Graph from 'graphology'
import type Sigma from 'sigma'
import type { LabelBox } from './labelDensity'

export const DOT_CLEARANCE_PX = 6
export const LABEL_CLEARANCE_PX = 4
export const GAP_PX = 3
/** The furthest a bend may bow out, as a share of the line's length. */
export const MAX_BOW = 0.3
/** How far the zoom may move from where the map last routed before it
 * routes again. */
export const REROUTE_ZOOM = 1.5

export type Point = { x: number; y: number }
export type RouteDot = { key: string; x: number; y: number; radius: number; cluster: number | null; placed: boolean }
export type RouteLabel = { key: string; box: LabelBox }
export type RouteEdge = { key: string; source: string; target: string }

/** How a line is drawn, when it isn't straight and whole: bent by
 * `curvature`, and passing behind the placed nodes in `behind`. */
export type EdgeRoute = { curvature: number; behind: string[] }

type Obstacle =
  | { kind: 'dot'; key: string; cluster: number | null; x: number; y: number; reach: number }
  | { kind: 'label'; key: string; cluster: number | null; box: LabelBox }

/* Related: one of the line's ends, or in either end's cluster. */
function relatedTo(key: string, cluster: number | null, source: RouteDot, target: RouteDot): boolean {
  if (key === source.key || key === target.key) return true
  return cluster != null && (cluster === source.cluster || cluster === target.cluster)
}

/* A uniform grid of obstacles, each in every cell its reach overlaps. */
class Grid<T> {
  private cells = new Map<number, T[]>()
  readonly cell: number
  constructor(cell: number) {
    this.cell = cell
  }
  private id(cx: number, cy: number) {
    // Cells are counted from the origin and the map's pixels stay well
    // inside ±2^20 cells, so this packs both into one number.
    return (cx + 1048576) * 2097152 + (cy + 1048576)
  }
  add(item: T, left: number, top: number, right: number, bottom: number): void {
    const x0 = Math.floor(left / this.cell)
    const x1 = Math.floor(right / this.cell)
    const y0 = Math.floor(top / this.cell)
    const y1 = Math.floor(bottom / this.cell)
    for (let cy = y0; cy <= y1; cy++)
      for (let cx = x0; cx <= x1; cx++) {
        const id = this.id(cx, cy)
        const list = this.cells.get(id)
        if (list) list.push(item)
        else this.cells.set(id, [item])
      }
  }
  /** Everything in the cells a box overlaps, each once. */
  inBox(left: number, top: number, right: number, bottom: number, visit: (item: T) => void): void {
    const seen = new Set<T>()
    const x0 = Math.floor(left / this.cell)
    const x1 = Math.floor(right / this.cell)
    const y0 = Math.floor(top / this.cell)
    const y1 = Math.floor(bottom / this.cell)
    for (let cy = y0; cy <= y1; cy++)
      for (let cx = x0; cx <= x1; cx++) {
        for (const item of this.cells.get(this.id(cx, cy)) ?? []) {
          if (seen.has(item)) continue
          seen.add(item)
          visit(item)
        }
      }
  }
  /** Everything in the cells a segment passes through, each once. */
  alongSegment(a: Point, b: Point, visit: (item: T) => boolean | void): void {
    const seen = new Set<T>()
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const steps = Math.max(1, Math.ceil(length / (this.cell / 2)))
    let lastId = NaN
    for (let i = 0; i <= steps; i++) {
      const x = a.x + ((b.x - a.x) * i) / steps
      const y = a.y + ((b.y - a.y) * i) / steps
      const cx = Math.floor(x / this.cell)
      const cy = Math.floor(y / this.cell)
      // A half-cell step can cut a cell's corner; its neighbours cover it.
      for (let oy = -1; oy <= 1; oy++)
        for (let ox = -1; ox <= 1; ox++) {
          const id = this.id(cx + ox, cy + oy)
          if (ox === 0 && oy === 0 && id === lastId) continue
          for (const item of this.cells.get(id) ?? []) {
            if (seen.has(item)) continue
            seen.add(item)
            if (visit(item) === true) return
          }
        }
      lastId = this.id(cx, cy)
    }
  }
}

/** Distance from point p to the segment a→b. */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** Whether the segment a→b passes through a box (Liang and Barsky). */
export function segmentHitsBox(a: Point, b: Point, box: LabelBox): boolean {
  let t0 = 0
  let t1 = 1
  const dx = b.x - a.x
  const dy = b.y - a.y
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }
  return clip(-dx, a.x - box.left) && clip(dx, box.right - a.x) && clip(-dy, a.y - box.top) && clip(dy, box.bottom - a.y) && t0 <= t1
}

const grow = (box: LabelBox, by: number): LabelBox => ({ left: box.left - by, top: box.top - by, right: box.right + by, bottom: box.bottom + by })

/** The point at t along the curve from a to b with this curvature (as
 * @sigma/edge-curve draws it). Curvature 0 is the straight line. */
export function curvePoint(a: Point, b: Point, curvature: number, t: number): Point {
  const cx = (a.x + b.x) / 2 + curvature * (b.y - a.y)
  const cy = (a.y + b.y) / 2 - curvature * (b.x - a.x)
  const u = 1 - t
  return { x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y }
}

/** The curve as `segments` straight pieces, ends included. */
export function curvePoints(a: Point, b: Point, curvature: number, segments: number): Point[] {
  if (curvature === 0) return [a, b]
  return Array.from({ length: segments + 1 }, (_, i) => curvePoint(a, b, curvature, i / segments))
}

/* The bend search works in the line's own frame: u along it from the
 * source, v out from it on the side a positive curvature bows to. There a
 * bend of curvature c is the parabola v(u) = c·L·2u(L − u)/L², so a
 * control point h out (h = c·L) puts the curve at h·k(u) with
 * k(u) = 2u(L − u)/L². An obstacle is cut into slices along u, each with the
 * range of v it covers; the curve meets a slice for every h whose curve
 * passes through that range over the slice. */
type Frame = { ax: number; ay: number; ux: number; uy: number; nx: number; ny: number; length: number }

function frameOf(a: Point, b: Point): Frame {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  const ux = (b.x - a.x) / length
  const uy = (b.y - a.y) / length
  // The side a positive curvature bows to: (dy, −dx).
  return { ax: a.x, ay: a.y, ux, uy, nx: uy, ny: -ux, length }
}

const toFrame = (f: Frame, p: Point) => {
  const dx = p.x - f.ax
  const dy = p.y - f.ay
  return { u: dx * f.ux + dy * f.uy, v: dx * f.nx + dy * f.ny }
}

const SLICES = 6

/* Each slice of an obstacle as [u0, u1] × [v0, v1] in the line's frame. */
function slices(f: Frame, o: Obstacle): { u0: number; u1: number; v0: number; v1: number }[] {
  const out: { u0: number; u1: number; v0: number; v1: number }[] = []
  if (o.kind === 'dot') {
    const { u, v } = toFrame(f, o)
    const r = o.reach
    for (let i = 0; i < SLICES; i++) {
      const u0 = u - r + (2 * r * i) / SLICES
      const u1 = u - r + (2 * r * (i + 1)) / SLICES
      const nearest = u0 <= u && u <= u1 ? 0 : Math.min(Math.abs(u0 - u), Math.abs(u1 - u))
      const half = Math.sqrt(Math.max(0, r * r - nearest * nearest))
      out.push({ u0, u1, v0: v - half, v1: v + half })
    }
    return out
  }
  const b = o.box
  const corners = [
    toFrame(f, { x: b.left, y: b.top }),
    toFrame(f, { x: b.right, y: b.top }),
    toFrame(f, { x: b.right, y: b.bottom }),
    toFrame(f, { x: b.left, y: b.bottom }),
  ]
  const uMin = Math.min(...corners.map((c) => c.u))
  const uMax = Math.max(...corners.map((c) => c.u))
  for (let i = 0; i < SLICES; i++) {
    const u0 = uMin + ((uMax - uMin) * i) / SLICES
    const u1 = uMin + ((uMax - uMin) * (i + 1)) / SLICES
    // The box's v over this slab: its corners inside it, and where its
    // edges cross the slab's two sides.
    let v0 = Infinity
    let v1 = -Infinity
    const take = (v: number) => {
      if (v < v0) v0 = v
      if (v > v1) v1 = v
    }
    for (let k = 0; k < 4; k++) {
      const p = corners[k]
      const q = corners[(k + 1) % 4]
      if (p.u >= u0 && p.u <= u1) take(p.v)
      for (const at of [u0, u1]) {
        if ((p.u - at) * (q.u - at) <= 0 && p.u !== q.u) take(p.v + ((q.v - p.v) * (at - p.u)) / (q.u - p.u))
      }
    }
    if (v0 <= v1) out.push({ u0, u1, v0, v1 })
  }
  return out
}

const k = (u: number, length: number) => (2 * u * (length - u)) / (length * length)

/** The smallest bow, as h (the control point's distance out), that clears
 * every obstacle on one side, or null past `maxH`. `side` is 1 for the side
 * a positive curvature bows to, −1 for the other. The span [from, to] along
 * the line is what shows: the rest is under the end dots. */
export function smallestClearH(
  f: Frame,
  obstacles: readonly Obstacle[],
  side: 1 | -1,
  maxH: number,
  from: number,
  to: number,
): number | null {
  const forbidden: [number, number][] = []
  for (const o of obstacles) {
    for (const s of slices(f, o)) {
      const u0 = Math.max(s.u0, from)
      const u1 = Math.min(s.u1, to)
      if (u0 > u1) continue
      // Seen from this side, so the curve is always at +h·k(u).
      const v0 = side === 1 ? s.v0 : -s.v1
      const v1 = side === 1 ? s.v1 : -s.v0
      if (v1 < 0) continue
      const mid = Math.min(Math.max(f.length / 2, u0), u1)
      const kMax = k(mid, f.length)
      const kMin = Math.min(k(u0, f.length), k(u1, f.length))
      const low = v0 <= 0 ? 0 : kMax > 0 ? v0 / kMax : Infinity
      const high = kMin > 0 ? v1 / kMin : Infinity
      if (low <= high && low <= maxH) forbidden.push([low, high])
    }
  }
  forbidden.sort((a, b) => a[0] - b[0])
  let h = 0
  for (const [low, high] of forbidden) {
    if (low > h) break
    if (high > h) h = high
  }
  // Just past the last forbidden stretch, so the curve clears rather than
  // touches.
  h += 0.5
  return h <= maxH ? h : null
}

/* Whether the straight line, over the span that shows, passes too near an
 * unrelated obstacle. A dot beside an end rather than alongside the line
 * isn't crossed by it (collide keeps dots apart), as in edgeClearance.ts. */
function blocks(o: Obstacle, a: Point, b: Point): boolean {
  if (o.kind === 'label') return segmentHitsBox(a, b, o.box)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const t = ((o.x - a.x) * dx + (o.y - a.y) * dy) / (dx * dx + dy * dy)
  return t > 0 && t < 1 && distanceToSegment(o, a, b) < o.reach
}

/** Routes every line: which bend, and which placed nodes it passes behind.
 * Only lines that aren't drawn straight and whole are in the answer. */
export function routeEdges(dots: readonly RouteDot[], labels: readonly RouteLabel[], edges: readonly RouteEdge[]): Map<string, EdgeRoute> {
  const routes = new Map<string, EdgeRoute>()
  const byKey = new Map(dots.map((dot) => [dot.key, dot]))
  let widest = 0
  for (const dot of dots) widest = Math.max(widest, dot.radius + DOT_CLEARANCE_PX)
  const grid = new Grid<Obstacle>(Math.max(32, 2 * widest))
  const placed = new Grid<RouteDot>(Math.max(32, 2 * widest))
  for (const dot of dots) {
    if (dot.placed) {
      const r = dot.radius + GAP_PX
      placed.add(dot, dot.x - r, dot.y - r, dot.x + r, dot.y + r)
      continue
    }
    const reach = dot.radius + DOT_CLEARANCE_PX
    grid.add({ kind: 'dot', key: dot.key, cluster: dot.cluster, x: dot.x, y: dot.y, reach }, dot.x - reach, dot.y - reach, dot.x + reach, dot.y + reach)
  }
  for (const label of labels) {
    const owner = byKey.get(label.key)
    // A placed node's label is still in the way: lines don't bend round
    // the placed node itself, but its name is still its name.
    const box = grow(label.box, LABEL_CLEARANCE_PX)
    grid.add({ kind: 'label', key: label.key, cluster: owner?.cluster ?? null, box }, box.left, box.top, box.right, box.bottom)
  }

  for (const edge of edges) {
    const source = byKey.get(edge.source)
    const target = byKey.get(edge.target)
    if (!source || !target) continue
    const length = Math.hypot(target.x - source.x, target.y - source.y)
    // The stretch that shows, between the end dots.
    if (length <= source.radius + target.radius) continue
    const f = frameOf(source, target)
    const from = source.radius
    const to = length - target.radius
    const a = { x: source.x + f.ux * from, y: source.y + f.uy * from }
    const b = { x: source.x + f.ux * to, y: source.y + f.uy * to }

    // Behind a placed node: never bent.
    const behind = passesBehind(placed, source, target, 0, a, b)
    if (behind.length > 0) {
      routes.set(edge.key, { curvature: 0, behind })
      continue
    }

    let blocked = false
    grid.alongSegment(a, b, (o) => {
      if (relatedTo(o.key, o.cluster, source, target)) return
      if (blocks(o, a, b)) {
        blocked = true
        return true
      }
    })
    if (!blocked) continue

    // Everything the curve could meet, bowing out to the cap on either side.
    const maxH = 2 * MAX_BOW * length
    const near: Obstacle[] = []
    const pad = maxH / 2
    grid.inBox(
      Math.min(source.x, target.x) - pad,
      Math.min(source.y, target.y) - pad,
      Math.max(source.x, target.x) + pad,
      Math.max(source.y, target.y) + pad,
      (o) => {
        if (!relatedTo(o.key, o.cluster, source, target)) near.push(o)
      },
    )
    const plus = smallestClearH(f, near, 1, maxH, from, to)
    const minus = smallestClearH(f, near, -1, maxH, from, to)
    if (plus == null && minus == null) continue
    const h = minus == null || (plus != null && plus <= minus) ? plus! : -minus
    const curvature = h / length
    routes.set(edge.key, { curvature, behind: passesBehind(placed, source, target, curvature) })
  }
  return routes
}

/* The unrelated placed nodes the line passes within GAP_PX of. */
function passesBehind(placed: Grid<RouteDot>, source: RouteDot, target: RouteDot, curvature: number, a?: Point, b?: Point): string[] {
  const behind: string[] = []
  const points = curvature === 0 ? [a ?? source, b ?? target] : curvePoints(source, target, curvature, 24)
  for (let i = 0; i + 1 < points.length; i++) {
    placed.alongSegment(points[i], points[i + 1], (dot) => {
      if (behind.includes(dot.key) || relatedTo(dot.key, dot.cluster, source, target)) return
      if (distanceToSegment(dot, points[i], points[i + 1]) < dot.radius + GAP_PX) behind.push(dot.key)
    })
  }
  return behind
}

/** The pieces of a line (as points) that show around the placed nodes it
 * passes behind: everything outside a circle GAP_PX wider than each dot. */
export function piecesAround(points: readonly Point[], circles: readonly { x: number; y: number; radius: number }[]): Point[][] {
  const inside = (p: Point) => circles.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < c.radius + GAP_PX)
  // Where the boundary between p (in or out) and q lies, to within a pixel.
  const edge = (p: Point, q: Point): Point => {
    let lo = p
    let hi = q
    const pIn = inside(p)
    for (let i = 0; i < 12 && Math.hypot(hi.x - lo.x, hi.y - lo.y) > 0.25; i++) {
      const mid = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2 }
      if (inside(mid) === pIn) lo = mid
      else hi = mid
    }
    return pIn ? hi : lo
  }
  // Fine enough that a 3px gap round a small dot isn't stepped over.
  const fine: Point[] = []
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]
    const b = points[i + 1]
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2))
    for (let s = 0; s < steps; s++) fine.push({ x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps })
  }
  fine.push(points[points.length - 1])
  const pieces: Point[][] = []
  let current: Point[] | null = null
  for (let i = 0; i < fine.length; i++) {
    const p = fine[i]
    if (inside(p)) {
      if (current) {
        current.push(edge(fine[i - 1], p))
        pieces.push(current)
        current = null
      }
      continue
    }
    if (!current) current = i > 0 ? [edge(fine[i - 1], p), p] : [p]
    else current.push(p)
  }
  if (current && current.length > 1) pieces.push(current)
  return pieces
}

/** A colour sigma was handed premultiplied, as a 2D canvas wants it. */
export function unpremultiplied(color: string): string {
  const nums = color.match(/[\d.]+/g)
  if (!nums || nums.length < 4) return color
  const [r, g, b, a] = nums.map(Number)
  if (a <= 0) return `rgba(${r},${g},${b},0)`
  return `rgba(${Math.min(255, Math.round(r / a))},${Math.min(255, Math.round(g / a))},${Math.min(255, Math.round(b / a))},${a})`
}

/* What labels step aside from (labelDensity.ts): the lines as they're
 * drawn, as segments, in the map's own coordinates so a pan or a zoom
 * doesn't make them stale. Built when the map routes. */
export type LineSegment = { a: Point; b: Point; source: string; target: string; sourceCluster: number | null; targetCluster: number | null }

export class LineIndex {
  private grid: Grid<LineSegment>
  constructor(segments: readonly LineSegment[], cell: number) {
    this.grid = new Grid<LineSegment>(cell)
    for (const s of segments) {
      // Long lines go in every cell along them, not their whole box.
      const length = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y)
      const steps = Math.max(1, Math.ceil(length / (cell / 2)))
      let last = ''
      for (let i = 0; i <= steps; i++) {
        const x = s.a.x + ((s.b.x - s.a.x) * i) / steps
        const y = s.a.y + ((s.b.y - s.a.y) * i) / steps
        const id = `${Math.floor(x / cell)},${Math.floor(y / cell)}`
        if (id === last) continue
        last = id
        this.grid.add(s, x, y, x, y)
      }
    }
  }
  /** Whether a line unrelated to `key` (of `cluster`) passes through `box`,
   * given in the same coordinates as the segments. */
  blocks(box: LabelBox, key: string, cluster: number | null): boolean {
    let hit = false
    // A line between two cells can pass a box in neither; widen by a cell.
    const pad = this.grid.cell
    this.grid.inBox(box.left - pad, box.top - pad, box.right + pad, box.bottom + pad, (s) => {
      if (hit) return
      if (s.source === key || s.target === key) return
      if (cluster != null && (cluster === s.sourceCluster || cluster === s.targetCluster)) return
      if (segmentHitsBox(s.a, s.b, box)) hit = true
    })
    return hit
  }
}

/* The map's side of it: when to route, the edge reducer's last step, the
 * layer that draws lines passing behind placed nodes, and the lines labels
 * step aside from. Canvas.tsx creates one with its renderer. */

export type EdgeRouterOptions = {
  renderer: Sigma
  graph: Graph
  /** "Keep lines clear". */
  enabled: () => boolean
  clusterOf: (key: string) => number | null
  isPlaced: (key: string) => boolean
  /** The labels the last frame drew, each with its box in its first spot,
   * in viewport pixels. */
  labelBoxes: () => ReadonlyMap<string, LabelBox>
}

export type EdgeRouter = {
  /** Routes once the map has been still a moment. Coalesced. */
  schedule(): void
  /** Called on each physics tick: routing waits for the layout to rest. */
  layoutMoved(): void
  /** The edge reducer's last step: a bent line's program and curvature,
   * or, for one passing behind a placed node, hidden from sigma and drawn
   * by the gap layer instead. */
  style<T extends { color?: unknown; size?: unknown }>(edge: string, data: T): T
  /** Whether labels step aside from lines just now. */
  stepsAside(): boolean
  /** Whether a line unrelated to the node `key` passes through `box`
   * (viewport pixels). */
  labelBlocked(key: string, box: LabelBox): boolean
  setEnabled(on: boolean): void
  /** What the last routing did and cost, for measuring. */
  stats(): { ms: number; edges: number; bent: number; behind: number }
  kill(): void
}

const SCHEDULE_MS = 250
const CAMERA_REST_MS = 200
const MOVING_MS = 200
/** The cells of the label line index, on screen when it was built. */
const INDEX_CELL_PX = 32

type Affine = { ax: number; bx: number; ay: number; by: number; px: number }

export function createEdgeRouter({ renderer, graph, enabled, clusterOf, isPlaced, labelBoxes }: EdgeRouterOptions): EdgeRouter {
  let routes = new Map<string, EdgeRoute>()
  let index: LineIndex | null = null
  let routedScale: number | null = null
  // The stretch of the map routed, in graph coordinates: everything within a
  // screen of the view. A camera that leaves it routes again.
  let routedWindow: { left: number; top: number; right: number; bottom: number } | null = null
  let lastTick = -Infinity
  let scheduleTimer: ReturnType<typeof setTimeout> | null = null
  let cameraTimer: ReturnType<typeof setTimeout> | null = null
  let lastStats = { ms: 0, edges: 0, bent: 0, behind: 0 }
  // Viewport to graph, worked out once a frame.
  let affine: Affine | null = null

  const settling = () => performance.now() - lastTick < MOVING_MS

  // Pixels per graph unit, as drawn: what a zoom or a resize changes.
  const scale = () => {
    const a = renderer.graphToViewport({ x: 0, y: 0 })
    const b = renderer.graphToViewport({ x: 1, y: 0 })
    return Math.hypot(b.x - a.x, b.y - a.y)
  }

  const toGraph = (): Affine => {
    if (affine) return affine
    const o = renderer.viewportToGraph({ x: 0, y: 0 })
    const x1 = renderer.viewportToGraph({ x: 1, y: 0 })
    const y1 = renderer.viewportToGraph({ x: 0, y: 1 })
    affine = { ax: x1.x - o.x, bx: o.x, ay: y1.y - o.y, by: o.y, px: Math.abs(x1.x - o.x) }
    return affine
  }
  const boxToGraph = (box: LabelBox, grow: number): LabelBox => {
    const t = toGraph()
    const x0 = t.ax * box.left + t.bx
    const x1 = t.ax * box.right + t.bx
    const y0 = t.ay * box.top + t.by
    const y1 = t.ay * box.bottom + t.by
    const g = grow * t.px
    return { left: Math.min(x0, x1) - g, right: Math.max(x0, x1) + g, top: Math.min(y0, y1) - g, bottom: Math.max(y0, y1) + g }
  }

  function clear(): void {
    routes = new Map()
    index = null
    routedScale = null
    routedWindow = null
  }

  function route(): void {
    if (!enabled()) {
      if (routes.size > 0 || index) {
        clear()
        renderer.refresh()
      }
      return
    }
    const started = performance.now()
    const { width, height } = renderer.getDimensions()
    if (width === 0 || height === 0 || graph.order === 0) return
    const area = { left: -width, top: -height, right: 2 * width, bottom: 2 * height }

    const dots: RouteDot[] = []
    const at = new Map<string, Point>()
    graph.forEachNode((key) => {
      const display = renderer.getNodeDisplayData(key)
      if (!display || display.hidden) return
      const p = renderer.framedGraphToViewport(display)
      at.set(key, p)
      dots.push({ key, x: p.x, y: p.y, radius: renderer.scaleSize(display.size), cluster: clusterOf(key), placed: isPlaced(key) })
    })
    const edges: RouteEdge[] = []
    graph.forEachEdge((edge, _attrs, source, target) => {
      const display = renderer.getEdgeDisplayData(edge) as ({ hidden?: boolean; gapColor?: string } & object) | undefined
      if (!display || (display.hidden && !display.gapColor)) return
      const a = at.get(source)
      const b = at.get(target)
      if (!a || !b) return
      if (Math.max(a.x, b.x) < area.left || Math.min(a.x, b.x) > area.right) return
      if (Math.max(a.y, b.y) < area.top || Math.min(a.y, b.y) > area.bottom) return
      edges.push({ key: edge, source, target })
    })
    const labels: RouteLabel[] = []
    for (const [key, box] of labelBoxes()) labels.push({ key, box })

    routes = routeEdges(dots, labels, edges)

    // What labels step aside from: every routed line, as drawn, in graph
    // coordinates.
    affine = null
    const t = toGraph()
    const graphPoint = (p: Point): Point => ({ x: t.ax * p.x + t.bx, y: t.ay * p.y + t.by })
    const segments: LineSegment[] = []
    for (const edge of edges) {
      const curvature = routes.get(edge.key)?.curvature ?? 0
      const points = curvePoints(at.get(edge.source)!, at.get(edge.target)!, curvature, 12).map(graphPoint)
      const sourceCluster = clusterOf(edge.source)
      const targetCluster = clusterOf(edge.target)
      for (let i = 0; i + 1 < points.length; i++) {
        segments.push({ a: points[i], b: points[i + 1], source: edge.source, target: edge.target, sourceCluster, targetCluster })
      }
    }
    index = new LineIndex(segments, INDEX_CELL_PX * t.px)
    routedScale = scale()
    const corners = [graphPoint({ x: area.left, y: area.top }), graphPoint({ x: area.right, y: area.bottom })]
    routedWindow = {
      left: Math.min(corners[0].x, corners[1].x),
      right: Math.max(corners[0].x, corners[1].x),
      top: Math.min(corners[0].y, corners[1].y),
      bottom: Math.max(corners[0].y, corners[1].y),
    }
    let bent = 0
    let behind = 0
    for (const r of routes.values()) {
      if (r.curvature !== 0) bent++
      if (r.behind.length > 0) behind++
    }
    lastStats = { ms: performance.now() - started, edges: edges.length, bent, behind }
    renderer.refresh()
  }

  function schedule(): void {
    if (scheduleTimer != null) clearTimeout(scheduleTimer)
    scheduleTimer = setTimeout(() => {
      scheduleTimer = null
      // Still moving: the settle's end schedules it again.
      if (settling()) return
      route()
    }, SCHEDULE_MS)
  }

  // A zoom past REROUTE_ZOOM, a resize, or a pan out of what was routed,
  // once the camera rests.
  const onCamera = () => {
    affine = null
    if (cameraTimer != null) clearTimeout(cameraTimer)
    cameraTimer = setTimeout(() => {
      cameraTimer = null
      if (!enabled() || routedScale == null || !routedWindow) return
      const ratio = scale() / routedScale
      const t = toGraph()
      const { width, height } = renderer.getDimensions()
      const xs = [t.bx, t.ax * width + t.bx]
      const ys = [t.by, t.ay * height + t.by]
      const outside =
        Math.min(...xs) < routedWindow.left ||
        Math.max(...xs) > routedWindow.right ||
        Math.min(...ys) < routedWindow.top ||
        Math.max(...ys) > routedWindow.bottom
      if (ratio > REROUTE_ZOOM || ratio < 1 / REROUTE_ZOOM || outside) schedule()
    }, CAMERA_REST_MS)
  }
  renderer.getCamera().on('updated', onCamera)
  renderer.on('resize', onCamera)
  const forgetAffine = () => {
    affine = null
  }
  renderer.on('beforeRender', forgetAffine)

  /* Lines that pass behind placed nodes, drawn on a layer of their own
   * between sigma's edges and its dots, in the colour and width the edge
   * reducer gave them. */
  const gapCanvas = renderer.createCanvas('edgeGaps', { afterLayer: 'edges' })
  gapCanvas.style.position = 'absolute'
  gapCanvas.style.inset = '0'
  gapCanvas.style.pointerEvents = 'none'
  const gapContext = gapCanvas.getContext('2d')
  const drawGaps = () => {
    if (!gapContext) return
    const { width, height } = renderer.getDimensions()
    const dpr = window.devicePixelRatio || 1
    if (gapCanvas.width !== Math.round(width * dpr) || gapCanvas.height !== Math.round(height * dpr)) {
      gapCanvas.width = Math.round(width * dpr)
      gapCanvas.height = Math.round(height * dpr)
      gapCanvas.style.width = `${width}px`
      gapCanvas.style.height = `${height}px`
    }
    gapContext.setTransform(dpr, 0, 0, dpr, 0, 0)
    gapContext.clearRect(0, 0, width, height)
    if (!enabled()) return
    gapContext.lineCap = 'butt'
    for (const [edge, r] of routes) {
      if (r.behind.length === 0 || !graph.hasEdge(edge)) continue
      const display = renderer.getEdgeDisplayData(edge) as { gapColor?: string; gapWidth?: number } | undefined
      if (!display?.gapColor) continue
      const [source, target] = graph.extremities(edge)
      const sd = renderer.getNodeDisplayData(source)
      const td = renderer.getNodeDisplayData(target)
      if (!sd || !td) continue
      const circles: { x: number; y: number; radius: number }[] = []
      for (const key of r.behind) {
        const d = renderer.getNodeDisplayData(key)
        if (!d || d.hidden) continue
        circles.push({ ...renderer.framedGraphToViewport(d), radius: renderer.scaleSize(d.size) })
      }
      const points = curvePoints(renderer.framedGraphToViewport(sd), renderer.framedGraphToViewport(td), r.curvature, 32)
      gapContext.strokeStyle = display.gapColor
      gapContext.lineWidth = display.gapWidth ?? 1
      for (const piece of piecesAround(points, circles)) {
        gapContext.beginPath()
        gapContext.moveTo(piece[0].x, piece[0].y)
        for (let i = 1; i < piece.length; i++) gapContext.lineTo(piece[i].x, piece[i].y)
        gapContext.stroke()
      }
    }
  }
  renderer.on('afterRender', drawGaps)

  return {
    schedule,
    layoutMoved: () => {
      lastTick = performance.now()
    },
    style(edge, data) {
      if (!enabled()) return data
      const r = routes.get(edge)
      if (!r) return data
      if (r.behind.length > 0 && typeof data.color === 'string' && typeof data.size === 'number') {
        // sigma draws an edge size / sqrt(ratio) pixels wide.
        const gapWidth = data.size / Math.sqrt(renderer.getCamera().ratio)
        return { ...data, hidden: true, gapColor: unpremultiplied(data.color), gapWidth }
      }
      return r.curvature === 0 ? data : { ...data, type: 'curved', curvature: r.curvature }
    },
    stepsAside: () => enabled() && index != null && !settling(),
    labelBlocked(key, box) {
      if (!index) return false
      // Label boxes come padded by 3px; the rule keeps lines 4px off.
      return index.blocks(boxToGraph(box, LABEL_CLEARANCE_PX - 3), key, clusterOf(key))
    },
    setEnabled(on) {
      if (on) schedule()
      else route()
    },
    stats: () => lastStats,
    kill() {
      if (scheduleTimer != null) clearTimeout(scheduleTimer)
      if (cameraTimer != null) clearTimeout(cameraTimer)
      renderer.getCamera().off('updated', onCamera)
      renderer.off('resize', onCamera)
      renderer.off('beforeRender', forgetAffine)
      renderer.off('afterRender', drawGaps)
    },
  }
}
