// #674: the playing track's cover opens at the panel's full width and
// collapses into the header every other node has, tied to the scroll.
import { describe, expect, it } from 'vitest'
import { HERO_GAP, heroCoverSize, heroFrame, heroRange, type HeroSizes } from './heroCollapse'

// The default panel (360, so 336 inside), a one-line title: a 24px kind
// line, 26px of title and an 18px byline, 2px apart.
const NARROW: HeroSizes = { width: 336, cover: 96, words: 72 }
// The widest panel, a two-line title.
const WIDE: HeroSizes = { width: 536, cover: 120, words: 98 }
// A two-line title beside the narrow cover is taller than the cover.
const TALL: HeroSizes = { width: 336, cover: 96, words: 98 }

const every = (sizes: HeroSizes) => Array.from({ length: heroRange(sizes) + 1 }, (_, s) => s)

describe('the full-width cover', () => {
  it('is 96px beside the words in the narrow panel, and 120 in the wide one', () => {
    expect(heroCoverSize(false)).toBe(96)
    expect(heroCoverSize(true)).toBe(120)
  })

  it('opens at the full content width, the words under it', () => {
    expect(heroFrame(NARROW, 0)).toEqual({ cover: 336, wordsX: 0, wordsY: 336 + HERO_GAP, height: 336 + HERO_GAP + 72 })
    expect(heroFrame(WIDE, 0)).toEqual({ cover: 536, wordsX: 0, wordsY: 536 + HERO_GAP, height: 536 + HERO_GAP + 98 })
  })

  it("collapses into the header's own geometry: the cover, then the words centred beside it", () => {
    // The header's row: the words 12px right of the cover, centred on it.
    expect(heroFrame(NARROW, heroRange(NARROW))).toEqual({ cover: 96, wordsX: 108, wordsY: 12, height: 96 })
    expect(heroFrame(WIDE, heroRange(WIDE))).toEqual({ cover: 120, wordsX: 132, wordsY: 11, height: 120 })
    // Words taller than the cover set the row's height, level with its top.
    expect(heroFrame(TALL, heroRange(TALL))).toEqual({ cover: 96, wordsX: 108, wordsY: 0, height: 98 })
  })

  it('takes as much scrolling as it gives back, so the tab moves with its bottom', () => {
    expect(heroRange(NARROW)).toBe(336 + 12 + 72 - 96)
    for (const sizes of [NARROW, WIDE, TALL]) {
      const open = heroFrame(sizes, 0).height
      for (const s of every(sizes)) expect(heroFrame(sizes, s).height).toBeCloseTo(open - s, 6)
    }
  })

  it('holds outside the range: open above the top, collapsed past the end', () => {
    expect(heroFrame(NARROW, -40)).toEqual(heroFrame(NARROW, 0))
    expect(heroFrame(NARROW, 5000)).toEqual(heroFrame(NARROW, heroRange(NARROW)))
  })

  it('never lays the words over the cover, or below the hero', () => {
    for (const sizes of [NARROW, WIDE, TALL]) {
      for (const s of every(sizes)) {
        const f = heroFrame(sizes, s)
        const clear = f.wordsY >= f.cover + HERO_GAP - 1e-6 || f.wordsX >= f.cover + HERO_GAP - 1e-6
        expect(clear, `at ${s}px`).toBe(true)
        expect(f.wordsY + sizes.words).toBeLessThanOrEqual(f.height + 1e-6)
      }
    }
  })

  it('moves without a jump anywhere along the way', () => {
    for (const sizes of [NARROW, WIDE, TALL]) {
      let last = heroFrame(sizes, 0)
      for (const s of every(sizes).slice(1)) {
        const f = heroFrame(sizes, s)
        expect(Math.abs(f.cover - last.cover), `cover at ${s}px`).toBeLessThanOrEqual(1)
        expect(Math.abs(f.wordsX - last.wordsX), `x at ${s}px`).toBeLessThanOrEqual(1)
        expect(Math.abs(f.wordsY - last.wordsY), `y at ${s}px`).toBeLessThanOrEqual(2)
        last = f
      }
    }
  })
})
