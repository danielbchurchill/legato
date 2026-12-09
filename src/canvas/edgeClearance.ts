/* Lines keep clear, step 1 of 3 (Legato v4, #638): the layout moves nodes
 * off lines they don't belong to.
 *
 * A line never passes through a dot of another cluster, or of a person it
 * doesn't connect to (DESIGN.md, "Lines keep clear"). A line's own cluster
 * is exempt: the fan of lines through its own dots is the cluster's shape.
 * So for every line and every unrelated node closer to it than the node's
 * radius plus LINE_CLEARANCE, this force pushes the node straight away from
 * the line, and the line's two ends the other way by a quarter as much each.
 * What it can't clear, the map bends around (edgeRouting.ts), and labels
 * step aside from what's left (labelDensity.ts).
 *
 * It's a d3-force force, run after collide. Like the link and repel forces
 * its push scales with the simulation's alpha, so it settles rather than
 * jitters. A node within reach of more than CROWD_LIMIT unrelated lines is
 * left where it is (see there for why). It runs only while the physics
 * does, so the layout's promises
 * hold as they are: a saved layout that needs no physics runs none of it,
 * Lock layout stops it with everything else, and a node held still by a
 * small scan's local settle (fx/fy, forceSimulation.ts) isn't moved by it.
 * A node someone placed is never moved by it, and lines aren't pushed off
 * one: a line that crosses a placed node passes behind it with a gap.
 *
 * Each tick puts the nodes in a uniform grid, so a line only looks at the
 * nodes in the cells it crosses. A line shorter than the radius of its
 * cluster can't leave the cluster, so it isn't looked at at all. */

import type { SimNode } from './forceSimulation'

/** How far a line keeps from an unrelated dot's edge, in layout units: the
 * 6px of the rule at the zoom where a node's size is its radius in pixels,
 * which is the convention the simulation's collide force uses too.
 * edgeRouting.ts holds the rule on screen at the zoom the map is drawn. */
export const LINE_CLEARANCE = 6
/** The push, per unit of overlap, at alpha 1. */
export const CLEARANCE_STRENGTH = 1
/** What each of a line's two ends takes of the push, the other way. */
export const END_SHARE = 0.25
/** How often the clusters' radii are measured again, in ticks. */
const RADIUS_EVERY_TICKS = 10
/* A node within reach of more than this many unrelated lines isn't pushed,
 * and doesn't push their ends: it can't clear them all. On a dense map,
 * pushing it only moves it onto other lines, and the ends it moves sweep
 * into more dots. On a real library of 2,465 dots and 7,049 lines, pushing
 * every such node added a fifth more lines through unrelated dots at the
 * overview and nearly a third more closer in, before any bend (#638). With
 * the limit, the layout there is about as it is with the switch off, and a
 * sparse map keeps nearly all of what the force clears. */
export const CROWD_LIMIT = 2

export type ClearanceLink = { source: SimNode | string | number; target: SimNode | string | number }

export type ClearanceOptions = {
  /** The cluster a node belongs to (clusters.ts), or null for one in none:
   * a person, who belongs to no cluster and is related only to their own
   * lines. */
  clusterOf: (key: string) => number | null
  /** Nodes someone placed: never moved, and never an obstacle. */
  isPlaced: (key: string) => boolean
}

/** A line and an unrelated node too close to it. */
export type ClearancePair = { link: number; node: SimNode; distance: number }

export type EdgeClearanceForce = {
  (alpha: number): void
  initialize(nodes: SimNode[]): void
  links(links: readonly ClearanceLink[]): EdgeClearanceForce
  options(options: ClearanceOptions): EdgeClearanceForce
}

type Prepared = {
  nodes: SimNode[]
  cluster: Int32Array
  placed: Uint8Array
  radiusOfCluster: Map<number, number>
}

function endOf(end: SimNode | string | number): SimNode | null {
  return typeof end === 'object' ? end : null
}

/** Each cluster's radius: how far its furthest member sits from its
 * artist, who is the cluster's centre (clusters.ts). */
export function clusterRadii(nodes: readonly SimNode[], cluster: Int32Array): Map<number, number> {
  const centre = new Map<number, SimNode>()
  for (let i = 0; i < nodes.length; i++) if (cluster[i] >= 0 && String(cluster[i]) === nodes[i].id) centre.set(cluster[i], nodes[i])
  const radii = new Map<number, number>()
  for (let i = 0; i < nodes.length; i++) {
    const c = cluster[i]
    if (c < 0) continue
    const middle = centre.get(c)
    if (!middle) continue
    const d = Math.hypot((nodes[i].x ?? 0) - (middle.x ?? 0), (nodes[i].y ?? 0) - (middle.y ?? 0))
    if (d > (radii.get(c) ?? 0)) radii.set(c, d)
  }
  return radii
}

/* Below this a line can't leave its cluster, and isn't looked at: the
 * smaller of its ends' clusters' radii. A line with no end in a cluster is
 * always looked at. */
function skipBelow(prepared: Prepared, a: number, b: number): number {
  const ca = prepared.cluster[a]
  const cb = prepared.cluster[b]
  const ra = ca >= 0 ? (prepared.radiusOfCluster.get(ca) ?? 0) : Infinity
  const rb = cb >= 0 ? (prepared.radiusOfCluster.get(cb) ?? 0) : Infinity
  const r = Math.min(ra, rb)
  return r === Infinity ? 0 : r
}

/* Whether node n is related to the line from a to b: one of its ends, or
 * in either end's cluster. */
function related(prepared: Prepared, n: number, a: number, b: number): boolean {
  if (n === a || n === b) return true
  const c = prepared.cluster[n]
  return c >= 0 && (c === prepared.cluster[a] || c === prepared.cluster[b])
}

/* How close node n sits to the line a→b, if it's within the stretch of the
 * line that isn't under either end's dot. */
function distanceToLine(node: SimNode, a: SimNode, b: SimNode): { distance: number; px: number; py: number } | null {
  const ax = a.x ?? 0
  const ay = a.y ?? 0
  const dx = (b.x ?? 0) - ax
  const dy = (b.y ?? 0) - ay
  const lengthSq = dx * dx + dy * dy
  if (lengthSq === 0) return null
  const t = (((node.x ?? 0) - ax) * dx + ((node.y ?? 0) - ay) * dy) / lengthSq
  const length = Math.sqrt(lengthSq)
  // Beyond an end, or under its dot: that's a dot beside a dot, which
  // collide keeps apart. The rule is about a line passing through.
  if (t * length <= a.radius || (1 - t) * length <= b.radius) return null
  const px = ax + t * dx
  const py = ay + t * dy
  return { distance: Math.hypot((node.x ?? 0) - px, (node.y ?? 0) - py), px, py }
}

function prepare(nodes: SimNode[], options: ClearanceOptions): Prepared {
  const cluster = new Int32Array(nodes.length)
  const placed = new Uint8Array(nodes.length)
  for (let i = 0; i < nodes.length; i++) {
    nodes[i].index = i
    const c = options.clusterOf(nodes[i].id)
    cluster[i] = c == null ? -1 : c
    placed[i] = options.isPlaced(nodes[i].id) ? 1 : 0
  }
  const prepared: Prepared = { nodes, cluster, placed, radiusOfCluster: new Map() }
  prepared.radiusOfCluster = clusterRadii(nodes, cluster)
  return prepared
}

/* The uniform grid: every node that can be an obstacle, in each cell its
 * reach (radius plus clearance) overlaps. A cell is at least twice the
 * widest reach, so that's at most four cells. Stored as one flat list per
 * cell (counting sort), rebuilt each tick. */
type Grid = { minX: number; minY: number; cell: number; cols: number; rows: number; start: Int32Array; items: Int32Array }

const MAX_CELLS = 1 << 22

function buildGrid(prepared: Prepared, clearance: number): Grid | null {
  const { nodes, placed } = prepared
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let reach = 0
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    const x = n.x ?? 0
    const y = n.y ?? 0
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (n.radius + clearance > reach) reach = n.radius + clearance
  }
  if (!Number.isFinite(minX)) return null
  let cell = Math.max(2 * reach, 1)
  // An outlier far out (a node dragged miles away) mustn't make the grid
  // enormous: coarser cells instead.
  while (((maxX - minX) / cell + 1) * ((maxY - minY) / cell + 1) > MAX_CELLS) cell *= 2
  const cols = Math.floor((maxX - minX) / cell) + 1
  const rows = Math.floor((maxY - minY) / cell) + 1
  const counts = new Int32Array(cols * rows + 1)
  const each = (i: number, visit: (c: number) => void) => {
    const n = nodes[i]
    const r = n.radius + clearance
    const x0 = Math.max(0, Math.floor(((n.x ?? 0) - r - minX) / cell))
    const x1 = Math.min(cols - 1, Math.floor(((n.x ?? 0) + r - minX) / cell))
    const y0 = Math.max(0, Math.floor(((n.y ?? 0) - r - minY) / cell))
    const y1 = Math.min(rows - 1, Math.floor(((n.y ?? 0) + r - minY) / cell))
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) visit(cy * cols + cx)
  }
  for (let i = 0; i < nodes.length; i++) if (!placed[i]) each(i, (c) => counts[c + 1]++)
  for (let c = 0; c < cols * rows; c++) counts[c + 1] += counts[c]
  const items = new Int32Array(counts[cols * rows])
  const fill = counts.slice(0, cols * rows)
  for (let i = 0; i < nodes.length; i++) if (!placed[i]) each(i, (c) => (items[fill[c]++] = i))
  return { minX, minY, cell, cols, rows, start: counts, items }
}

/* Every cell the segment from (x0, y0) to (x1, y1) passes through, in
 * order (Amanatides and Woo's walk). */
function walkCells(grid: Grid, x0: number, y0: number, x1: number, y1: number, visit: (cell: number) => void): void {
  const { minX, minY, cell, cols, rows } = grid
  let cx = Math.min(cols - 1, Math.max(0, Math.floor((x0 - minX) / cell)))
  let cy = Math.min(rows - 1, Math.max(0, Math.floor((y0 - minY) / cell)))
  const ex = Math.min(cols - 1, Math.max(0, Math.floor((x1 - minX) / cell)))
  const ey = Math.min(rows - 1, Math.max(0, Math.floor((y1 - minY) / cell)))
  const dx = x1 - x0
  const dy = y1 - y0
  const stepX = dx > 0 ? 1 : -1
  const stepY = dy > 0 ? 1 : -1
  const deltaX = dx !== 0 ? Math.abs(cell / dx) : Infinity
  const deltaY = dy !== 0 ? Math.abs(cell / dy) : Infinity
  const edgeX = minX + (cx + (stepX > 0 ? 1 : 0)) * cell
  const edgeY = minY + (cy + (stepY > 0 ? 1 : 0)) * cell
  let tMaxX = dx !== 0 ? (edgeX - x0) / dx : Infinity
  let tMaxY = dy !== 0 ? (edgeY - y0) / dy : Infinity
  const limit = Math.abs(ex - cx) + Math.abs(ey - cy) + 1
  for (let steps = 0; steps < limit; steps++) {
    visit(cy * cols + cx)
    if (cx === ex && cy === ey) return
    if (tMaxX < tMaxY) {
      cx += stepX
      tMaxX += deltaX
    } else {
      cy += stepY
      tMaxY += deltaY
    }
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return
  }
}

/** Every line and unrelated node too close to it, found through the grid.
 * Exported for the spec, which checks it against bruteForcePairs. */
export function clearancePairs(
  nodes: SimNode[],
  links: readonly ClearanceLink[],
  options: ClearanceOptions,
  clearance = LINE_CLEARANCE,
  prepared: Prepared = prepare(nodes, options),
): ClearancePair[] {
  const pairs: ClearancePair[] = []
  const grid = buildGrid(prepared, clearance)
  if (!grid) return pairs
  const seen = new Int32Array(nodes.length).fill(-1)
  for (let l = 0; l < links.length; l++) {
    const a = endOf(links[l].source)
    const b = endOf(links[l].target)
    if (!a || !b || a.index == null || b.index == null) continue
    const length = Math.hypot((b.x ?? 0) - (a.x ?? 0), (b.y ?? 0) - (a.y ?? 0))
    if (length < skipBelow(prepared, a.index, b.index)) continue
    walkCells(grid, a.x ?? 0, a.y ?? 0, b.x ?? 0, b.y ?? 0, (c) => {
      for (let k = grid.start[c]; k < grid.start[c + 1]; k++) {
        const n = grid.items[k]
        if (seen[n] === l) continue
        seen[n] = l
        if (related(prepared, n, a.index!, b.index!)) continue
        const node = nodes[n]
        const hit = distanceToLine(node, a, b)
        if (hit && hit.distance < node.radius + clearance) pairs.push({ link: l, node, distance: hit.distance })
      }
    })
  }
  return pairs
}

/** The same pairs, the slow way: every line against every node. */
export function bruteForcePairs(
  nodes: SimNode[],
  links: readonly ClearanceLink[],
  options: ClearanceOptions,
  clearance = LINE_CLEARANCE,
): ClearancePair[] {
  const prepared = prepare(nodes, options)
  const pairs: ClearancePair[] = []
  links.forEach((link, l) => {
    const a = endOf(link.source)
    const b = endOf(link.target)
    if (!a || !b) return
    const length = Math.hypot((b.x ?? 0) - (a.x ?? 0), (b.y ?? 0) - (a.y ?? 0))
    if (length < skipBelow(prepared, a.index!, b.index!)) return
    nodes.forEach((node, n) => {
      if (prepared.placed[n] || related(prepared, n, a.index!, b.index!)) return
      const hit = distanceToLine(node, a, b)
      if (hit && hit.distance < node.radius + clearance) pairs.push({ link: l, node, distance: hit.distance })
    })
  })
  return pairs
}

export function forceEdgeClearance(clearance = LINE_CLEARANCE, strength = CLEARANCE_STRENGTH): EdgeClearanceForce {
  let nodes: SimNode[] = []
  let links: readonly ClearanceLink[] = []
  let options: ClearanceOptions = { clusterOf: () => null, isPlaced: () => false }
  let prepared: Prepared | null = null
  let ticks = 0

  const force = ((alpha: number) => {
    if (nodes.length === 0 || links.length === 0) return
    if (!prepared) prepared = prepare(nodes, options)
    if (ticks++ % RADIUS_EVERY_TICKS === 0) prepared.radiusOfCluster = clusterRadii(nodes, prepared.cluster)
    const k = strength * alpha
    const pairs = clearancePairs(nodes, links, options, clearance, prepared)
    const near = new Map<SimNode, number>()
    for (const pair of pairs) near.set(pair.node, (near.get(pair.node) ?? 0) + 1)
    for (const { link, node, distance } of pairs) {
      if (near.get(node)! > CROWD_LIMIT) continue
      const a = endOf(links[link].source)!
      const b = endOf(links[link].target)!
      const hit = distanceToLine(node, a, b)!
      let nx = (node.x ?? 0) - hit.px
      let ny = (node.y ?? 0) - hit.py
      if (distance > 1e-9) {
        nx /= distance
        ny /= distance
      } else {
        // Right on the line: off it to one side, the same side every time.
        const dx = (b.x ?? 0) - (a.x ?? 0)
        const dy = (b.y ?? 0) - (a.y ?? 0)
        const length = Math.hypot(dx, dy)
        const side = (node.index ?? 0) % 2 === 0 ? 1 : -1
        nx = (-dy / length) * side
        ny = (dx / length) * side
      }
      const push = (node.radius + clearance - distance) * k
      node.vx = (node.vx ?? 0) + nx * push
      node.vy = (node.vy ?? 0) + ny * push
      for (const end of [a, b]) {
        if (prepared.placed[end.index!]) continue
        end.vx = (end.vx ?? 0) - nx * push * END_SHARE
        end.vy = (end.vy ?? 0) - ny * push * END_SHARE
      }
    }
  }) as EdgeClearanceForce

  force.initialize = (next: SimNode[]) => {
    nodes = next
    prepared = null
    ticks = 0
  }
  force.links = (next: readonly ClearanceLink[]) => {
    links = next
    return force
  }
  force.options = (next: ClearanceOptions) => {
    options = next
    prepared = null
    return force
  }
  return force
}
