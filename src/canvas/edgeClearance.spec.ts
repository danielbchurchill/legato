import { describe, expect, it } from 'vitest'
import { forceSimulation } from 'd3-force'
import {
  CROWD_LIMIT,
  LINE_CLEARANCE,
  bruteForcePairs,
  clearancePairs,
  forceEdgeClearance,
  type ClearanceLink,
  type ClearanceOptions,
} from './edgeClearance'
import type { SimNode } from './forceSimulation'

// Lines keep clear, step 1 (#638): the layout moves unrelated nodes off
// lines.

const at = (id: string, x: number, y: number, radius = 2): SimNode => ({ id, x, y, radius, vx: 0, vy: 0 })

function options(clusters: Record<string, number> = {}, placed: string[] = []): ClearanceOptions {
  return { clusterOf: (key) => clusters[key] ?? null, isPlaced: (key) => placed.includes(key) }
}

/* A producer at the left, a track of someone else's far to the right, and a
 * third artist's dot sitting right on the line between them. */
function scene() {
  const producer = at('p', 0, 0)
  const track = at('t', 200, 0)
  const artist = at('9', 200, 20, 4)
  const stranger = at('s', 100, 1)
  return { producer, track, artist, stranger, nodes: [producer, track, artist, stranger], links: [{ source: producer, target: track }] }
}

function run(nodes: SimNode[], links: ClearanceLink[], opts: ClearanceOptions, ticks = 300) {
  const clearance = forceEdgeClearance().options(opts).links(links)
  // Only this force, so what moves is its doing.
  const sim = forceSimulation(nodes).force('clearance', clearance).stop()
  for (let i = 0; i < ticks; i++) sim.tick()
  return clearance
}

describe('forceEdgeClearance', () => {
  it('pushes a node sitting on a line it has nothing to do with off it, by its radius and 6 clear', () => {
    const { nodes, links, stranger, producer, track } = scene()
    run(nodes, links, options({ t: 9, 9: 9 }))
    const fromLine = Math.abs((stranger.y ?? 0) - ((producer.y ?? 0) + (track.y ?? 0)) / 2)
    expect(fromLine).toBeGreaterThanOrEqual(stranger.radius + LINE_CLEARANCE - 0.5)
    // Away from the line, on the side it was already on.
    expect(stranger.y).toBeGreaterThan(0)
    // And the line's ends went the other way, a little.
    expect(producer.y).toBeLessThan(0)
    expect(track.y).toBeLessThan(0)
    expect(Math.abs(producer.y ?? 0)).toBeLessThan(Math.abs((stranger.y ?? 0) - 1))
  })

  it("leaves a node in the line's own cluster where it is", () => {
    const { nodes, links, stranger } = scene()
    // The stranger is a record of the track's artist: the line is its
    // cluster's own.
    run(nodes, links, options({ t: 9, 9: 9, s: 9 }))
    expect(stranger.x).toBe(100)
    expect(stranger.y).toBe(1)
  })

  it('never moves a placed node, and pushes no line off one', () => {
    const { nodes, links, stranger, producer, track } = scene()
    run(nodes, links, options({ t: 9, 9: 9 }, ['s']))
    expect([stranger.x, stranger.y]).toEqual([100, 1])
    expect([producer.x, producer.y, track.x, track.y]).toEqual([0, 0, 200, 0])
  })

  it("doesn't move a line's placed end", () => {
    const { nodes, links, producer } = scene()
    run(nodes, links, options({ t: 9, 9: 9 }, ['p']))
    expect([producer.x, producer.y]).toEqual([0, 0])
  })

  it("leaves a dot beside a line's end alone: collide keeps dots apart, not this", () => {
    const producer = at('p', 0, 0)
    const track = at('t', 200, 0)
    const beside = at('b', -3, 1)
    run([producer, track, beside], [{ source: producer, target: track }], options())
    expect([beside.x, beside.y]).toEqual([-3, 1])
  })

  it('pushes harder early in a settle than late, as alpha cools', () => {
    const early = scene()
    const late = scene()
    const force = (s: ReturnType<typeof scene>) =>
      forceEdgeClearance()
        .options(options({ t: 9, 9: 9 }))
        .links(s.links)
    const fe = force(early)
    fe.initialize(early.nodes)
    fe(1)
    const fl = force(late)
    fl.initialize(late.nodes)
    fl(0.1)
    expect(early.stranger.vy).toBeCloseTo((late.stranger.vy ?? 0) * 10)
  })
})

// #638, measured on a real library: a node within reach of more lines than
// it can clear is left where it is, or pushing it only moves it onto others.
describe('a crowded node', () => {
  /* A stranger at the middle, on `count` lines that cross there, each
   * between two people of no cluster. */
  function crossing(count: number) {
    const stranger = at('s', 0, 0.5)
    const nodes: SimNode[] = [stranger]
    const links: ClearanceLink[] = []
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * i) / count
      const a = at(`a${i}`, -100 * Math.cos(angle), -100 * Math.sin(angle))
      const b = at(`b${i}`, 100 * Math.cos(angle), 100 * Math.sin(angle))
      nodes.push(a, b)
      links.push({ source: a, target: b })
    }
    return { stranger, nodes, links }
  }

  it(`is pushed off up to ${CROWD_LIMIT} unrelated lines`, () => {
    const { stranger, nodes, links } = crossing(CROWD_LIMIT)
    run(nodes, links, options())
    expect(Math.hypot(stranger.x!, stranger.y! - 0.5)).toBeGreaterThan(1)
  })

  it(`is left where it is, and so are the lines' ends, on more than ${CROWD_LIMIT}`, () => {
    const { stranger, nodes, links } = crossing(CROWD_LIMIT + 1)
    // + 0, so a -0 from the trigonometry reads as the 0 a tick leaves.
    const where = () => nodes.map((n) => [n.x! + 0, n.y! + 0])
    const before = where()
    run(nodes, links, options())
    expect([stranger.x, stranger.y]).toEqual([0, 0.5])
    expect(where()).toEqual(before)
  })
})

describe('clearancePairs', () => {
  it('finds the same pairs through the grid as every line against every node does', () => {
    // A seeded scatter: forty clusters of a centre and its members, a few
    // people between them, and lines in and across clusters.
    let seed = 7
    const rand = () => (seed = (seed * 9301 + 49297) % 233280) / 233280
    const nodes: SimNode[] = []
    const clusters: Record<string, number> = {}
    const links: ClearanceLink[] = []
    for (let c = 0; c < 40; c++) {
      const cx = rand() * 600
      const cy = rand() * 600
      const centre = at(String(c), cx, cy, 4 + rand() * 3)
      nodes.push(centre)
      clusters[centre.id] = c
      for (let m = 0; m < 6; m++) {
        const member = at(`${c}.${m}`, cx + (rand() - 0.5) * 80, cy + (rand() - 0.5) * 80, 1.5 + rand() * 2)
        nodes.push(member)
        clusters[member.id] = c
        links.push({ source: member, target: centre })
      }
    }
    for (let p = 0; p < 15; p++) {
      const person = at(`person ${p}`, rand() * 600, rand() * 600, 2.4)
      nodes.push(person)
      for (let k = 0; k < 4; k++) links.push({ source: person, target: nodes[Math.floor(rand() * 280)] })
    }
    const placed = ['3', '7.2', 'person 4']
    const opts = options(clusters, placed)

    const key = (pairs: ReturnType<typeof clearancePairs>) => pairs.map((p) => `${p.link}:${p.node.id}`).sort()
    const viaGrid = key(clearancePairs(nodes, links, opts))
    const brute = key(bruteForcePairs(nodes, links, opts))
    expect(brute.length).toBeGreaterThan(20)
    expect(viaGrid).toEqual(brute)
  })
})
