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

export type Bounds = { left: number; top: number; right: number; bottom: number }

/* The part of the segment a→b inside a box, as [t0, t1] along it, or null
 * (Liang and Barsky). */
function clipToBox(a: Point, b: Point, box: Bounds): [number, number] | null {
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
  if (!(clip(-dx, a.x - box.left) && clip(dx, box.right - a.x) && clip(-dy, a.y - box.top) && clip(dy, box.bottom - a.y))) return null
  return t0 <= t1 ? [t0, t1] : null
}

/* No more cells than this: a grid over a vast stretch gets coarser cells. */
const MAX_CELLS = 1 << 20

/* A uniform grid over a bounded stretch. Each item goes in every cell its
 * box overlaps, or every cell its segment passes through, and the cells
 * are stored flat once filled (a counting sort). A search allocates
 * nothing: it stamps each item it has seen. Routing and the label line
 * index both search it tens of thousands of times. */
class Grid<T> {
  readonly cell: number
  private readonly bounds: Bounds
  private readonly cols: number
  private readonly rows: number
  private readonly items: T[] = []
  private pairCells: number[] = []
  private pairItems: number[] = []
  private start: Int32Array | null = null
  private flat: Int32Array = new Int32Array(0)
  private seen: Int32Array = new Int32Array(0)
  private stamp = 0

  constructor(bounds: Bounds, cell: number) {
    let size = Math.max(cell, 1e-9)
    const width = Math.max(0, bounds.right - bounds.left)
    const height = Math.max(0, bounds.bottom - bounds.top)
    while ((Math.floor(width / size) + 1) * (Math.floor(height / size) + 1) > MAX_CELLS) size *= 2
    this.cell = size
    this.bounds = bounds
    this.cols = Math.floor(width / size) + 1
    this.rows = Math.floor(height / size) + 1
  }

  private col(x: number) {
    return Math.min(this.cols - 1, Math.max(0, Math.floor((x - this.bounds.left) / this.cell)))
  }
  private row(y: number) {
    return Math.min(this.rows - 1, Math.max(0, Math.floor((y - this.bounds.top) / this.cell)))
  }

  /** Puts an item in every cell a box overlaps. */
  add(item: T, box: Bounds): void {
    const b = this.bounds
    if (box.right < b.left || box.left > b.right || box.bottom < b.top || box.top > b.bottom) return
    const index = this.items.push(item) - 1
    for (let cy = this.row(box.top); cy <= this.row(box.bottom); cy++)
      for (let cx = this.col(box.left); cx <= this.col(box.right); cx++) {
        this.pairCells.push(cy * this.cols + cx)
        this.pairItems.push(index)
      }
    this.start = null
  }

  /** Puts an item in every cell a segment passes through. */
  addSegment(item: T, a: Point, b: Point): void {
    let index = -1
    this.walk(a, b, (c) => {
      if (index < 0) index = this.items.push(item) - 1
      this.pairCells.push(c)
      this.pairItems.push(index)
      return false
    })
    this.start = null
  }

  private seal(): void {
    const cells = this.cols * this.rows
    const start = new Int32Array(cells + 1)
    for (const c of this.pairCells) start[c + 1]++
    for (let c = 0; c < cells; c++) start[c + 1] += start[c]
    const flat = new Int32Array(this.pairCells.length)
    const fill = start.slice(0, cells)
    for (let i = 0; i < this.pairCells.length; i++) flat[fill[this.pairCells[i]]++] = this.pairItems[i]
    this.start = start
    this.flat = flat
    this.seen = new Int32Array(this.items.length)
    this.stamp = 0
  }

  private visitCell(c: number, visit: (item: T) => boolean | void): boolean {
    const start = this.start!
    for (let k = start[c]; k < start[c + 1]; k++) {
      const i = this.flat[k]
      if (this.seen[i] === this.stamp) continue
      this.seen[i] = this.stamp
      if (visit(this.items[i]) === true) return true
    }
    return false
  }

  private begin(): void {
    if (!this.start) this.seal()
    this.stamp++
  }

  /** Everything in the cells a box overlaps, each once, until `visit`
   * says stop. */
  inBox(box: Bounds, visit: (item: T) => boolean | void): void {
    const b = this.bounds
    if (box.right < b.left || box.left > b.right || box.bottom < b.top || box.top > b.bottom) return
    this.begin()
    for (let cy = this.row(box.top); cy <= this.row(box.bottom); cy++)
      for (let cx = this.col(box.left); cx <= this.col(box.right); cx++) if (this.visitCell(cy * this.cols + cx, visit)) return
  }

  /** Everything in the cells a segment passes through, each once, until
   * `visit` says stop. */
  alongSegment(a: Point, b: Point, visit: (item: T) => boolean | void): void {
    this.begin()
    this.walk(a, b, (c) => this.visitCell(c, visit))
  }

  /* Every cell the part of a→b inside the grid passes through, in order
   * (Amanatides and Woo's walk), until `visit` says stop. */
  private walk(a: Point, b: Point, visit: (cell: number) => boolean): void {
    const span = clipToBox(a, b, this.bounds)
    if (!span) return
    const dx = b.x - a.x
    const dy = b.y - a.y
    const x0 = a.x + dx * span[0]
    const y0 = a.y + dy * span[0]
    const x1 = a.x + dx * span[1]
    const y1 = a.y + dy * span[1]
    let cx = this.col(x0)
    let cy = this.row(y0)
    const ex = this.col(x1)
    const ey = this.row(y1)
    const stepX = dx > 0 ? 1 : -1
    const stepY = dy > 0 ? 1 : -1
    const deltaX = dx !== 0 ? Math.abs(this.cell / dx) : Infinity
    const deltaY = dy !== 0 ? Math.abs(this.cell / dy) : Infinity
    let tMaxX = dx !== 0 ? (this.bounds.left + (cx + (stepX > 0 ? 1 : 0)) * this.cell - x0) / dx : Infinity
    let tMaxY = dy !== 0 ? (this.bounds.top + (cy + (stepY > 0 ? 1 : 0)) * this.cell - y0) / dy : Infinity
    const limit = Math.abs(ex - cx) + Math.abs(ey - cy) + 1
    for (let steps = 0; steps < limit; steps++) {
      if (visit(cy * this.cols + cx)) return
      if (cx === ex && cy === ey) return
      if (tMaxX < tMaxY) {
        cx += stepX
        tMaxX += deltaX
      } else {
        cy += stepY
        tMaxY += deltaY
      }
      if (cx < 0 || cy < 0 || cx >= this.cols || cy >= this.rows) return
    }
  }
}

/* The box around some points and boxes, grown by `by`. */
function boundsOf(points: readonly Point[], boxes: readonly Bounds[], by: number): Bounds {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const p of points) {
    if (p.x < left) left = p.x
    if (p.x > right) right = p.x
    if (p.y < top) top = p.y
    if (p.y > bottom) bottom = p.y
  }
  for (const b of boxes) {
    if (b.left < left) left = b.left
    if (b.right > right) right = b.right
    if (b.top < top) top = b.top
    if (b.bottom > bottom) bottom = b.bottom
  }
  if (!Number.isFinite(left)) return { left: 0, top: 0, right: 0, bottom: 0 }
  return { left: left - by, top: top - by, right: right + by, bottom: bottom + by }
}

/** Distance from point p to the segment a→b. */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** Whether the segment a→b passes through a box. */
export function segmentHitsBox(a: Point, b: Point, box: LabelBox): boolean {
  return clipToBox(a, b, box) != null
}

const grow = (box: LabelBox, by: number): LabelBox => ({
  left: box.left - by,
  top: box.top - by,
  right: box.right + by,
  bottom: box.bottom + by,
})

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

/* Each slice of an obstacle as [u0, u1] × [v0, v1] in the line's frame,
 * written into `out` four numbers a slice. Returns how many. Routing cuts
 * up tens of thousands of obstacles, so nothing here allocates. */
const sliceBuffer = new Float64Array(SLICES * 4)
const cornersU = new Float64Array(4)
const cornersV = new Float64Array(4)

function slices(f: Frame, o: Obstacle, out: Float64Array): number {
  let n = 0
  if (o.kind === 'dot') {
    const dx = o.x - f.ax
    const dy = o.y - f.ay
    const u = dx * f.ux + dy * f.uy
    const v = dx * f.nx + dy * f.ny
    const r = o.reach
    for (let i = 0; i < SLICES; i++) {
      const u0 = u - r + (2 * r * i) / SLICES
      const u1 = u - r + (2 * r * (i + 1)) / SLICES
      const nearest = u0 <= u && u <= u1 ? 0 : Math.min(Math.abs(u0 - u), Math.abs(u1 - u))
      const half = Math.sqrt(Math.max(0, r * r - nearest * nearest))
      out[n++] = u0
      out[n++] = u1
      out[n++] = v - half
      out[n++] = v + half
    }
    return SLICES
  }
  const b = o.box
  const xs = [b.left, b.right, b.right, b.left]
  const ys = [b.top, b.top, b.bottom, b.bottom]
  let uMin = Infinity
  let uMax = -Infinity
  for (let c = 0; c < 4; c++) {
    const dx = xs[c] - f.ax
    const dy = ys[c] - f.ay
    cornersU[c] = dx * f.ux + dy * f.uy
    cornersV[c] = dx * f.nx + dy * f.ny
    if (cornersU[c] < uMin) uMin = cornersU[c]
    if (cornersU[c] > uMax) uMax = cornersU[c]
  }
  let count = 0
  for (let i = 0; i < SLICES; i++) {
    const u0 = uMin + ((uMax - uMin) * i) / SLICES
    const u1 = uMin + ((uMax - uMin) * (i + 1)) / SLICES
    // The box's v over this slab: its corners inside it, and where its
    // edges cross the slab's two sides.
    let v0 = Infinity
    let v1 = -Infinity
    for (let c = 0; c < 4; c++) {
      const pu = cornersU[c]
      const pv = cornersV[c]
      const qu = cornersU[(c + 1) % 4]
      const qv = cornersV[(c + 1) % 4]
      if (pu >= u0 && pu <= u1) {
        if (pv < v0) v0 = pv
        if (pv > v1) v1 = pv
      }
      if (pu === qu) continue
      for (let side = 0; side < 2; side++) {
        const at = side === 0 ? u0 : u1
        if ((pu - at) * (qu - at) > 0) continue
        const v = pv + ((qv - pv) * (at - pu)) / (qu - pu)
        if (v < v0) v0 = v
        if (v > v1) v1 = v
      }
    }
    if (v0 > v1) continue
    out[n++] = u0
    out[n++] = u1
    out[n++] = v0
    out[n++] = v1
    count++
  }
  return count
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
    const count = slices(f, o, sliceBuffer)
    for (let i = 0; i < count; i++) {
      const u0 = Math.max(sliceBuffer[i * 4], from)
      const u1 = Math.min(sliceBuffer[i * 4 + 1], to)
      if (u0 > u1) continue
      // Seen from this side, so the curve is always at +h·k(u).
      const v0 = side === 1 ? sliceBuffer[i * 4 + 2] : -sliceBuffer[i * 4 + 3]
      const v1 = side === 1 ? sliceBuffer[i * 4 + 3] : -sliceBuffer[i * 4 + 2]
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

/* A bow no curve on this side can clear the obstacles with less than: the
 * curve must pass beyond every point of each, and at a point (u, v) it is
 * h·k(u) out. A dot's furthest point that way, and a box's corners, give
 * one each. Cheaper than smallestClearH and never more than it. */
function leastH(f: Frame, obstacles: readonly Obstacle[], side: 1 | -1, from: number, to: number): number {
  let least = 0
  const need = (u: number, v: number) => {
    if (u <= from || u >= to) return
    const h = (side * v) / k(u, f.length)
    if (h > least) least = h
  }
  for (const o of obstacles) {
    if (o.kind === 'dot') {
      const { u, v } = toFrame(f, o)
      need(u, v + side * o.reach)
    } else {
      for (const x of [o.box.left, o.box.right])
        for (const y of [o.box.top, o.box.bottom]) {
          const { u, v } = toFrame(f, { x, y })
          need(u, v)
        }
    }
  }
  return least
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
 * Only lines that aren't drawn straight and whole are in the answer.
 * `area`, when given, is the stretch of the screen that matters: nothing
 * outside it is in the way, and a line is only followed across it. */
export function routeEdges(
  dots: readonly RouteDot[],
  labels: readonly RouteLabel[],
  edges: readonly RouteEdge[],
  area?: Bounds,
): Map<string, EdgeRoute> {
  const job = startRouting(dots, labels, edges, area)
  while (!job.step(Infinity));
  return job.routes
}

/** Routing a few hundred lines at a time: `step` works until `deadline`
 * (performance.now()) and says whether every line is done. A map seen
 * whole can have tens of thousands of lines, and the map shouldn't stop
 * answering while they're routed. */
export type RoutingJob = { routes: Map<string, EdgeRoute>; step(deadline: number): boolean }

export function startRouting(
  dots: readonly RouteDot[],
  labels: readonly RouteLabel[],
  edges: readonly RouteEdge[],
  area?: Bounds,
): RoutingJob {
  const routes = new Map<string, EdgeRoute>()
  const byKey = new Map(dots.map((dot) => [dot.key, dot]))
  let widest = 0
  for (const dot of dots) widest = Math.max(widest, dot.radius + DOT_CLEARANCE_PX)
  const bounds =
    area ??
    boundsOf(
      dots,
      labels.map((label) => label.box),
      widest + LABEL_CLEARANCE_PX,
    )
  const cell = Math.max(32, 2 * widest)
  const grid = new Grid<Obstacle>(bounds, cell)
  const placed = new Grid<RouteDot>(bounds, cell)
  for (const dot of dots) {
    if (dot.placed) {
      const r = dot.radius + GAP_PX
      placed.add(dot, { left: dot.x - r, top: dot.y - r, right: dot.x + r, bottom: dot.y + r })
      continue
    }
    const reach = dot.radius + DOT_CLEARANCE_PX
    grid.add(
      { kind: 'dot', key: dot.key, cluster: dot.cluster, x: dot.x, y: dot.y, reach },
      { left: dot.x - reach, top: dot.y - reach, right: dot.x + reach, bottom: dot.y + reach },
    )
  }
  for (const label of labels) {
    const owner = byKey.get(label.key)
    // A placed node's label is still in the way: lines don't bend round
    // the placed node itself, but its name is still its name.
    const box = grow(label.box, LABEL_CLEARANCE_PX)
    grid.add({ kind: 'label', key: label.key, cluster: owner?.cluster ?? null, box }, box)
  }

  const routeOne = (edge: RouteEdge): void => {
    const source = byKey.get(edge.source)
    const target = byKey.get(edge.target)
    if (!source || !target) return
    const length = Math.hypot(target.x - source.x, target.y - source.y)
    // The stretch that shows, between the end dots.
    if (length <= source.radius + target.radius) return
    const f = frameOf(source, target)
    const from = source.radius
    const to = length - target.radius
    const a = { x: source.x + f.ux * from, y: source.y + f.uy * from }
    const b = { x: source.x + f.ux * to, y: source.y + f.uy * to }

    // Behind a placed node: never bent.
    const behind = passesBehind(placed, source, target, 0, a, b)
    if (behind.length > 0) {
      routes.set(edge.key, { curvature: 0, behind })
      return
    }

    // What's in the straight line's way.
    const blockers: Obstacle[] = []
    grid.alongSegment(a, b, (o) => {
      if (!relatedTo(o.key, o.cluster, source, target) && blocks(o, a, b)) blockers.push(o)
    })
    if (blockers.length === 0) return

    // Those alone already rule out every bow too small to pass beyond them,
    // so a side they push past the cap is past it whatever else is there.
    // On a dense map seen whole most lines are blocked and few can be
    // cleared; this finds which without looking round each one.
    const maxH = 2 * MAX_BOW * length
    const sides = ([1, -1] as const).filter(
      (side) => leastH(f, blockers, side, from, to) <= maxH && smallestClearH(f, blockers, side, maxH, from, to) != null,
    )
    if (sides.length === 0) return

    // Everything the curve could meet, bowing out to the cap.
    const near: Obstacle[] = []
    const pad = maxH / 2
    grid.inBox(
      {
        left: Math.min(source.x, target.x) - pad,
        top: Math.min(source.y, target.y) - pad,
        right: Math.max(source.x, target.x) + pad,
        bottom: Math.max(source.y, target.y) + pad,
      },
      (o) => {
        if (!relatedTo(o.key, o.cluster, source, target)) near.push(o)
      },
    )
    const plus = sides.includes(1) ? smallestClearH(f, near, 1, maxH, from, to) : null
    const minus = sides.includes(-1) ? smallestClearH(f, near, -1, maxH, from, to) : null
    if (plus == null && minus == null) return
    const h = minus == null || (plus != null && plus <= minus) ? plus! : -minus
    const curvature = h / length
    routes.set(edge.key, { curvature, behind: passesBehind(placed, source, target, curvature) })
  }

  let next = 0
  return {
    routes,
    step(deadline) {
      while (next < edges.length) {
        routeOne(edges[next++])
        if ((next & 255) === 0 && performance.now() > deadline) return false
      }
      return true
    },
  }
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
    const ends: Point[] = []
    for (const segment of segments) ends.push(segment.a, segment.b)
    this.grid = new Grid<LineSegment>(boundsOf(ends, [], cell), cell)
    for (const segment of segments) this.grid.addSegment(segment, segment.a, segment.b)
  }
  /** Whether a line unrelated to `key` (of `cluster`) passes through `box`,
   * given in the same coordinates as the segments. */
  blocks(box: LabelBox, key: string, cluster: number | null): boolean {
    let hit = false
    this.grid.inBox(box, (s) => {
      if (s.source === key || s.target === key) return
      if (cluster != null && (cluster === s.sourceCluster || cluster === s.targetCluster)) return
      if (segmentHitsBox(s.a, s.b, box)) {
        hit = true
        return true
      }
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
  /** How a line is drawn bent just now (0 when straight), as
   * @sigma/edge-curve takes it from its source to its target: what follow
   * along's travel (#676) follows. Also for a line passing behind a placed
   * node, which sigma doesn't draw and whose display data has no curvature. */
  curvature(edge: string): number
  /** Whether labels step aside from lines just now. */
  stepsAside(): boolean
  /** Whether a line unrelated to the node `key` passes through `box`
   * (viewport pixels). */
  labelBlocked(key: string, box: LabelBox): boolean
  setEnabled(on: boolean): void
  /** What the last routing did and cost, for measuring. */
  stats(): { ms: number; edges: number; bent: number; behind: number; wallMs: number }
  kill(): void
}

const SCHEDULE_MS = 250
/** How long one slice of routing may hold the page. */
const STEP_MS = 8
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
  let lastStats = { ms: 0, edges: 0, bent: 0, behind: 0, wallMs: 0 }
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

  // The routing under way, if any: a newer one replaces it.
  let job = 0
  let jobTimer: ReturnType<typeof setTimeout> | null = null

  function route(): void {
    job++
    if (jobTimer != null) clearTimeout(jobTimer)
    jobTimer = null
    if (!enabled()) {
      if (routes.size > 0 || index) {
        clear()
        renderer.refresh()
      }
      return
    }
    const started = performance.now()
    let working = 0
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

    // Everything is measured as the map stands now, and the routes are put
    // on the map only once every line is done.
    affine = null
    const t = toGraph()
    const scaleNow = scale()
    const margin = 64
    const routing = startRouting(dots, labels, edges, {
      left: area.left - margin,
      top: area.top - margin,
      right: area.right + margin,
      bottom: area.bottom + margin,
    })
    const mine = job
    const work = () => {
      jobTimer = null
      if (mine !== job) return
      const from = performance.now()
      const done = routing.step(from + STEP_MS)
      working += performance.now() - from
      if (!done) {
        jobTimer = setTimeout(work, 0)
        return
      }
      finish(routing.routes)
    }
    const finish = (next: Map<string, EdgeRoute>) => {
      const from = performance.now()
      routes = next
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
      routedScale = scaleNow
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
      working += performance.now() - from
      lastStats = { ms: working, edges: edges.length, bent, behind, wallMs: performance.now() - started }
      renderer.refresh()
    }

    working += performance.now() - started
    work()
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
    curvature: (edge) => (enabled() ? (routes.get(edge)?.curvature ?? 0) : 0),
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
      job++
      if (jobTimer != null) clearTimeout(jobTimer)
      if (scheduleTimer != null) clearTimeout(scheduleTimer)
      if (cameraTimer != null) clearTimeout(cameraTimer)
      renderer.getCamera().off('updated', onCamera)
      renderer.off('resize', onCamera)
      renderer.off('beforeRender', forgetAffine)
      renderer.off('afterRender', drawGaps)
    },
  }
}
