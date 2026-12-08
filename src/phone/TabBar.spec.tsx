// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TabBar } from './TabBar'
import type { PhoneTab } from './navigation'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

function render(tab: PhoneTab, onSelect = vi.fn()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(TabBar, { tab, onSelect })))
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('nav button')]
  return { container, buttons, onSelect }
}

describe("the dock's tab row", () => {
  it('has four equal tabs, each a 22px glyph in a 40 × 28 pill over an 11/14 label, in a 56px row', () => {
    const { container, buttons } = render('map')
    expect((container.querySelector('nav') as HTMLElement).style.height).toBe('56px')
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['map', 'library', 'search', 'collections'])
    for (const button of buttons) {
      expect(button.className).toContain('flex-1')
      expect(button.className).toContain('text-[11px] leading-[14px] font-medium')
      const pill = button.firstElementChild as HTMLElement
      expect(pill.className).toContain('h-[28px] w-[40px]')
      expect((pill.firstElementChild as HTMLElement).style.width).toBe('22px')
    }
  })

  it('marks the selected tab with aria-current, in ink on its wash-2 pill, the rest in ink-2 with none', () => {
    const { buttons } = render('search')
    expect(buttons.map((b) => b.getAttribute('aria-current'))).toEqual([null, null, 'page', null])
    expect(buttons[2].className).toContain('text-[var(--color-ink)]')
    expect((buttons[2].firstElementChild as HTMLElement).className).toContain('bg-[var(--color-wash-2)]')
    expect(buttons[1].className).toContain('text-[var(--color-ink-2)]')
    expect((buttons[1].firstElementChild as HTMLElement).className).not.toContain('bg-[var(--color-wash-2)]')
  })

  it('says which tab was tapped, the selected one too, so a second tap can scroll to the top', () => {
    const { buttons, onSelect } = render('library')
    act(() => buttons[1].click())
    act(() => buttons[3].click())
    expect(onSelect.mock.calls).toEqual([['library'], ['collections']])
  })
})
