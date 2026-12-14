import { describe, expect, it } from 'vitest'
import { createTrailingRedraw, crossfadeColor, crossfadeWidth, type FrameClock } from './focusFade'

const alpha = (color: string) => Number(color.match(/[\d.]+/g)![3])

describe('crossfadeColor', () => {
  // The ink theme's resting hairline (7.5% white) and a lit producer line
  // (85%), both premultiplied, as the edge reducer hands them on.
  const rest = 'rgba(19,19,19,0.075)'
  const lit = 'rgba(184,117,61,0.85)'

  it('is the resting colour at rest and the lit colour lit', () => {
    expect(crossfadeColor(rest, lit, 0)).toBe(rest)
    expect(crossfadeColor(rest, lit, 1)).toBe(lit)
    expect(crossfadeColor(rest, lit, -0.2)).toBe(rest)
    expect(crossfadeColor(rest, lit, 1.4)).toBe(lit)
  })

  it('mixes the premultiplied channels', () => {
    expect(crossfadeColor('rgba(0,0,0,0)', 'rgba(200,100,50,1)', 0.5)).toBe('rgba(100,50,25,0.5)')
  })

  // #671: the frame before a fade-out's last drew a lit line at almost
  // nothing, and WebKitGTK kept that frame on screen.
  it('never draws a line fainter than its resting self on the way out', () => {
    for (const progress of [0.001, 0.01, 0.05, 0.2, 0.5, 0.8, 0.99]) {
      expect(alpha(crossfadeColor(rest, lit, progress))).toBeGreaterThanOrEqual(0.075)
      expect(alpha(crossfadeColor(rest, lit, progress))).toBeLessThanOrEqual(0.85)
    }
  })

  it('takes rgb() without an alpha as opaque', () => {
    expect(crossfadeColor('rgb(0,0,0)', 'rgba(100,100,100,1)', 0.5)).toBe('rgba(50,50,50,1)')
  })
})

describe('crossfadeWidth', () => {
  it('goes from the resting width to the lit one', () => {
    expect(crossfadeWidth(0.6, 0.8, 0)).toBe(0.6)
    expect(crossfadeWidth(0.6, 0.8, 1)).toBe(0.8)
    expect(crossfadeWidth(0.6, 0.8, 0.5)).toBeCloseTo(0.7)
  })
})

/* A clock run by hand: `tick` runs one animation frame's callbacks, then
 * what was asked for after them, as a browser does. */
function manualClock() {
  let frames: (() => void)[] = []
  let afters: (() => void)[] = []
  const clock: FrameClock = {
    frame(run) {
      frames.push(run)
      return () => {
        frames = frames.filter((f) => f !== run)
      }
    },
    later(run) {
      afters.push(run)
      return () => {
        afters = afters.filter((f) => f !== run)
      }
    },
  }
  const tick = (during?: () => void) => {
    const now = frames
    frames = []
    for (const run of now) run()
    during?.()
    const then = afters
    afters = []
    for (const run of then) run()
  }
  return { clock, tick, pending: () => frames.length + afters.length }
}

describe('createTrailingRedraw', () => {
  it('draws once more after a lone draw, a frame later', () => {
    const { clock, tick } = manualClock()
    let draws = 0
    const trailing = createTrailingRedraw(() => draws++, clock)
    trailing.rendered()
    expect(draws).toBe(0)
    tick()
    expect(draws).toBe(1)
    tick()
    tick()
    expect(draws).toBe(1)
  })

  it('waits for a burst to end, then draws once', () => {
    const { clock, tick } = manualClock()
    let draws = 0
    const trailing = createTrailingRedraw(() => draws++, clock)
    // A fade drawing on each of five frames, after this frame's callbacks.
    trailing.rendered()
    for (let frame = 0; frame < 5; frame++) tick(() => trailing.rendered())
    expect(draws).toBe(0)
    tick()
    expect(draws).toBe(1)
    tick()
    expect(draws).toBe(1)
  })

  it('never chains: the draw it makes arms nothing', () => {
    const { clock, tick, pending } = manualClock()
    let draws = 0
    // As in Canvas.tsx: the draw is sigma's render, whose afterRender
    // reports back.
    const trailing = createTrailingRedraw(() => {
      draws++
      trailing.rendered()
    }, clock)
    trailing.rendered()
    tick()
    expect(draws).toBe(1)
    expect(pending()).toBe(0)
    for (let i = 0; i < 5; i++) tick()
    expect(draws).toBe(1)
  })

  it('arms again for the next change', () => {
    const { clock, tick } = manualClock()
    let draws = 0
    const trailing = createTrailingRedraw(() => draws++, clock)
    trailing.rendered()
    tick()
    trailing.rendered()
    tick()
    expect(draws).toBe(2)
  })

  it('draws nothing once killed', () => {
    const { clock, tick, pending } = manualClock()
    let draws = 0
    const trailing = createTrailingRedraw(() => draws++, clock)
    trailing.rendered()
    trailing.kill()
    expect(pending()).toBe(0)
    tick()
    expect(draws).toBe(0)
  })
})
