import { describe, expect, it } from 'vitest'
import { crossfadeColor, crossfadeWidth } from './focusFade'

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
