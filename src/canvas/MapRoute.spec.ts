// The queue as a route (#639): stops in order from the playing node, hidden
// tracks skipped with their numbers kept, nine numbered stops and nothing
// after (#669), dots in place of numbers for play outward's queue, a badge
// under the pointer, and a stop played from the map.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BADGE_RADIUS,
  ROUTE_STOPS,
  STOP_DOT_RADIUS,
  badgeAt,
  clipSegment,
  drawRouteLine,
  drawRouteMarks,
  getRouteHover,
  playUpNext,
  routeNumbered,
  routeStops,
  rowLit,
  setRouteHover,
  setRouteShown,
  type DrawnStop,
} from './MapRoute'

const all = () => true

describe('the route through a queue', () => {
  it('runs from the playing node through each queued track in order', () => {
    const { line, stops } = routeStops('p', ['a', 'b', 'c'], all)
    expect(line).toEqual(['p', 'a', 'b', 'c'])
    expect(stops.map((s) => [s.index, s.key])).toEqual([
      [0, 'a'],
      [1, 'b'],
      [2, 'c'],
    ])
  })

  it('skips a track the map isn’t drawing, and the rest keep their places', () => {
    const { line, stops } = routeStops('p', ['a', 'hidden', 'c'], (key) => key !== 'hidden')
    expect(line).toEqual(['p', 'a', 'c'])
    expect(stops.map((s) => s.index)).toEqual([0, 2])
  })

  it('starts at the first stop when the playing node isn’t drawn, or nothing plays', () => {
    expect(routeStops(null, ['a', 'b'], all).line).toEqual(['a', 'b'])
    expect(routeStops('p', ['a', 'b'], (key) => key !== 'p').line).toEqual(['a', 'b'])
  })

  it('numbers the next nine and stops there, line and all (#669)', () => {
    // Shuffle library queues 500.
    const queue = Array.from({ length: 500 }, (_, i) => `t${i}`)
    const { line, stops } = routeStops('p', queue, all)
    expect(stops.map((s) => s.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    expect(stops.every((s) => s.badge)).toBe(true)
    expect(line).toEqual(['p', 't0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'])
    expect(ROUTE_STOPS).toBe(9)
  })

  it('stops at the ninth place even when a hidden track leaves fewer than nine stops', () => {
    const queue = Array.from({ length: 12 }, (_, i) => `t${i}`)
    const { line, stops } = routeStops('p', queue, (key) => key !== 't4')
    expect(stops.map((s) => s.index)).toEqual([0, 1, 2, 3, 5, 6, 7, 8])
    expect(line).not.toContain('t9')
  })

  it('draws a shorter queue whole', () => {
    expect(routeStops('p', ['a', 'b'], all).stops.map((s) => s.index)).toEqual([0, 1])
    expect(routeStops('p', [], all)).toEqual({ line: ['p'], stops: [] })
  })

  it('numbers no stop of play outward’s queue, whose steps carry the numbers', () => {
    const { line, stops } = routeStops('p', ['a', 'b', 'c'], all, false)
    expect(line).toEqual(['p', 'a', 'b', 'c'])
    expect(stops.map((s) => [s.index, s.badge])).toEqual([
      [0, false],
      [1, false],
      [2, false],
    ])
  })
})

describe('whether the route numbers its stops', () => {
  it('does for every queue but play outward’s', () => {
    expect(routeNumbered(null)).toBe(true)
    expect(routeNumbered(undefined)).toBe(true)
    expect(routeNumbered({ kind: 'release', nodeId: 1 })).toBe(true)
    expect(routeNumbered({ kind: 'library' })).toBe(true)
    expect(routeNumbered({ kind: 'outward', nodeId: 1, name: 'Tidewater', reach: 'links' })).toBe(false)
  })
})

const stop = (index: number, x: number, y: number, badge = true): DrawnStop => ({ index, key: `k${index}`, badge, x, y, radius: 1.5 })

describe('a badge under the pointer', () => {
  it('finds the badge within its 16px disc', () => {
    const stops = [stop(0, 100, 100), stop(1, 200, 100)]
    expect(badgeAt({ x: 100 + BADGE_RADIUS - 0.5, y: 100 }, stops)?.index).toBe(0)
    expect(badgeAt({ x: 100 + BADGE_RADIUS + 1, y: 100 }, stops)).toBeNull()
  })

  it('takes the lower number where two overlap', () => {
    expect(badgeAt({ x: 100, y: 100 }, [stop(4, 101, 100), stop(2, 99, 100)])?.index).toBe(2)
  })

  it('isn’t a stop drawn as a dot', () => {
    expect(badgeAt({ x: 100, y: 100 }, [stop(2, 100, 100, false)])).toBeNull()
  })
})

describe('drawing the marks', () => {
  it('draws the lower number on top, and rings the hovered row’s stop', () => {
    const calls: string[] = []
    const ctx = new Proxy(
      {},
      {
        get: (_, name) => (name === 'canvas' ? {} : (...args: unknown[]) => calls.push(`${String(name)}(${args.join(',')})`)),
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D
    drawRouteMarks(ctx, [stop(0, 10, 10), stop(1, 20, 10), stop(8, 30, 10)], { accent: '#a0f', onAccent: '#111' }, 1)
    const texts = calls.filter((c) => c.startsWith('fillText'))
    expect(texts).toEqual(['fillText(9,30,10.5)', 'fillText(2,20,10.5)', 'fillText(1,10,10.5)'])
    // The ring: 8px badge + 3px out, round stop 1.
    expect(calls).toContain(`arc(20,10,${BADGE_RADIUS + 3},0,${Math.PI * 2})`)
  })

  it('draws play outward’s stops as dots with no numbers', () => {
    const calls: string[] = []
    const ctx = new Proxy(
      {},
      {
        get: (_, name) => (name === 'canvas' ? {} : (...args: unknown[]) => calls.push(`${String(name)}(${args.join(',')})`)),
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D
    drawRouteMarks(ctx, [stop(0, 10, 10, false), stop(1, 20, 10, false)], { accent: '#a0f', onAccent: '#111' }, null)
    expect(calls.filter((c) => c.startsWith('fillText'))).toEqual([])
    expect(calls).toContain(`arc(10,10,${STOP_DOT_RADIUS},0,${Math.PI * 2})`)
    expect(calls).toContain(`arc(20,10,${STOP_DOT_RADIUS},0,${Math.PI * 2})`)
  })
})

/** A context that records what's asked of it. */
function recorder() {
  const calls: string[] = []
  const state: Record<string, unknown> = {}
  const ctx = new Proxy(state, {
    get: (target, name) => (name in target ? target[name as string] : (...args: unknown[]) => calls.push(`${String(name)}(${args.map((a) => (typeof a === 'number' ? Math.round(a * 10) / 10 : a)).join(',')})`)),
    set: (target, name, value) => {
      if (name === 'lineDashOffset') calls.push(`offset(${Math.round(value * 10) / 10})`)
      target[name as string] = value
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  return { ctx, calls }
}

describe('the dashed line', () => {
  const view = { width: 100, height: 100 }

  it('clips a segment to the screen', () => {
    expect(clipSegment({ x: -100, y: 50 }, { x: 200, y: 50 }, { left: 0, top: 0, right: 100, bottom: 100 })).toEqual([1 / 3, 2 / 3])
    expect(clipSegment({ x: -100, y: -10 }, { x: 200, y: -10 }, { left: 0, top: 0, right: 100, bottom: 100 })).toBeNull()
  })

  it('draws a route on screen as one dashed path', () => {
    const { ctx, calls } = recorder()
    drawRouteLine(ctx, [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 60 }], { accent: '#a0f', onAccent: '#111' }, view)
    expect(calls.filter((c) => c.startsWith('stroke('))).toHaveLength(1)
    expect(calls).toContain('setLineDash(5,5)')
  })

  it('strokes only what’s on screen, keeping the dashes’ phase along the route', () => {
    const { ctx, calls } = recorder()
    // 1,000px off to the left, back across the screen, then off again.
    drawRouteLine(ctx, [{ x: -1000, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 5000 }], { accent: '#a0f', onAccent: '#111' }, view)
    // It enters the screen 8px before its edge, 992px along.
    expect(calls).toContain('offset(992)')
    expect(calls).toContain('moveTo(-8,50)')
    // And leaves 8px past the bottom.
    expect(calls).toContain('lineTo(50,108)')
    expect(calls.filter((c) => c.startsWith('stroke('))).toHaveLength(1)
  })
})

describe('up next’s badges', () => {
  it('light where the map numbers the stop', () => {
    const shown = new Set([0, 2, 11])
    expect(rowLit(0, shown, true)).toBe(true)
    expect(rowLit(1, shown, true)).toBe(false)
    // Past the ninth, the route has ended.
    expect(rowLit(11, shown, true)).toBe(false)
  })

  it('stay plain for play outward’s queue, whatever the map draws', () => {
    const shown = new Set([0, 1, 2])
    expect([0, 1, 2].map((i) => rowLit(i, shown, false))).toEqual([false, false, false])
  })
})

describe('the hover both ways', () => {
  afterEach(() => setRouteHover(null))
  it('says which stop and from where', () => {
    setRouteHover({ index: 3, from: 'list' })
    expect(getRouteHover()).toEqual({ index: 3, from: 'list' })
    setRouteShown([1, 2])
    setRouteHover(null)
    expect(getRouteHover()).toBeNull()
  })
})

describe('playing a stop', () => {
  it('steps forward to it, one step after another', async () => {
    const order: number[] = []
    let n = 0
    const next = vi.fn(async () => {
      const mine = n++
      await Promise.resolve()
      order.push(mine)
    })
    await playUpNext(next, 3)
    expect(next).toHaveBeenCalledTimes(4)
    expect(order).toEqual([0, 1, 2, 3])
  })
})
