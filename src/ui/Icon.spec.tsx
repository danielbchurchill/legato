// @vitest-environment jsdom
//
// Legato v4's eleven glyphs (#633), vendored from proicons 4.13.7: each
// renders through Icon as the SVG it was written as, a 24 × 24 outline in
// currentColor.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { Icon, type IconName } from './Icon'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const V4_ICONS = [
  'history',
  'location',
  'directions',
  'pulse',
  'branch',
  'square-drag',
  'pin',
  'chevron-left',
  'chevron-right',
  'panel-right-contract',
  'person',
] as const satisfies readonly IconName[]

const roots: Root[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

function render(name: IconName) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(<Icon name={name} />))
  return container
}

describe('the v4 icons', () => {
  it.each(V4_ICONS)('%s renders an svg with a path', (name) => {
    const svg = render(name).querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg!.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg!.querySelector('path')?.getAttribute('d')).toMatch(/^[Mm]/)
  })

  it.each(V4_ICONS)('%s is an outline at 1.5 in currentColor with round joins', (name) => {
    const svg = render(name).querySelector('svg')!
    const shapes = [...svg.querySelectorAll('path, circle')]
    expect(shapes.length).toBeGreaterThan(0)
    // Each attribute is on the shape or on the group around it.
    const attr = (shape: Element, key: string) => shape.getAttribute(key) ?? shape.closest('[' + key + ']')?.getAttribute(key)
    for (const shape of shapes) {
      expect(attr(shape, 'fill')).toBe('none')
      expect(attr(shape, 'stroke')).toBe('currentColor')
      expect(attr(shape, 'stroke-width')).toBe('1.5')
      expect(attr(shape, 'stroke-linejoin')).toBe('round')
    }
  })
})

// Commands in search (#641): the lock layout toggle's and the theme
// commands' glyphs, from the same package.
const COMMAND_ICONS = ['lock', 'moon', 'brightness'] as const satisfies readonly IconName[]

describe('the commands icons', () => {
  it.each(COMMAND_ICONS)('%s renders an svg with a path', (name) => {
    const svg = render(name).querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg!.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg!.querySelector('path')?.getAttribute('d')).toMatch(/^[Mm]/)
  })

  it.each(COMMAND_ICONS)('%s strokes its outline at 1.5 in currentColor', (name) => {
    const svg = render(name).querySelector('svg')!
    const attr = (shape: Element, key: string) => shape.getAttribute(key) ?? shape.closest('[' + key + ']')?.getAttribute(key)
    // Lock's keyhole is a dot filled in currentColor, as proicons draws it.
    const outline = [...svg.querySelectorAll('path, rect, circle')].filter((shape) => attr(shape, 'fill') !== 'currentColor')
    expect(outline.length).toBeGreaterThan(0)
    for (const shape of outline) {
      expect(attr(shape, 'fill')).toBe('none')
      expect(attr(shape, 'stroke')).toBe('currentColor')
      expect(attr(shape, 'stroke-width')).toBe('1.5')
    }
  })

  it("draws lock's keyhole filled", () => {
    const dot = render('lock').querySelector('circle')!
    expect(dot.getAttribute('fill')).toBe('currentColor')
  })
})

// Stop (#670): proicons' Square, the one shape in it, as the package draws it.
describe('the stop icon', () => {
  it('is a 16.5px square with 4px corners, an outline at 1.5 in currentColor', () => {
    const svg = render('square').querySelector('svg')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    const rects = svg.querySelectorAll('rect')
    expect(rects).toHaveLength(1)
    const rect = rects[0]!
    expect([rect.getAttribute('x'), rect.getAttribute('y'), rect.getAttribute('width'), rect.getAttribute('height')]).toEqual([
      '3.75',
      '3.75',
      '16.5',
      '16.5',
    ])
    expect(rect.getAttribute('rx')).toBe('4')
    expect(rect.getAttribute('fill')).toBe('none')
    expect(rect.getAttribute('stroke')).toBe('currentColor')
    expect(rect.getAttribute('stroke-width')).toBe('1.5')
  })

  it('fills, as play and pause do', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<Icon name="square" filled />))
    expect(container.querySelector('rect')!.getAttribute('fill')).toBe('currentColor')
  })
})
