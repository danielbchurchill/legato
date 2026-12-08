// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { TextField } from './TextField'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

function render(size: 'md' | 'lg') {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(TextField, { value: '', onChange: () => undefined, label: 'Your name', size, prose: true })))
  const input = container.querySelector('input')!
  return { well: input.parentElement!, input }
}

describe('TextField', () => {
  // #643: the input sits inside the well's 1px border, so on its own it's
  // 42px tall. As the input's label, the well takes the tap on its border
  // too, and the phone's field is a 44px target.
  it("makes lg's 44px well the input's label, so a tap anywhere on it lands in the field", () => {
    const { well, input } = render('lg')
    expect(well.tagName).toBe('LABEL')
    expect(well.className).toContain('h-[44px]')
    expect(input.className).toContain('text-[16px]')
    // A browser focuses a label's control when the label is tapped.
    expect((well as HTMLLabelElement).control).toBe(input)
    // Its name is still the field's own, not the empty label's.
    expect(input.getAttribute('aria-label')).toBe('Your name')
  })

  it("leaves md's well as it was on the desktop: 34px, a div, 16px text only under a coarse pointer", () => {
    const { well, input } = render('md')
    expect(well.tagName).toBe('DIV')
    expect(well.className).toContain('h-[34px]')
    expect(input.className).toContain('pointer-coarse:text-[16px]')
  })
})
