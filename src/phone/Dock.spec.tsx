// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { DOCK_ALONE, DOCK_INSET, DOCK_WITH_PLAYER, Dock } from './Dock'
import { MINI_PLAYER_HEIGHT, PROGRESS_HEIGHT } from './MiniPlayer'
import { TAB_ROW_HEIGHT } from './TabBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

function render(withMiniPlayer: boolean) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() =>
    root.render(
      createElement(Dock, {
        miniPlayer: withMiniPlayer ? createElement('p', null, 'the mini player') : null,
        tabBar: createElement('nav', null, 'the tabs'),
      }),
    ),
  )
  return container.querySelector<HTMLElement>('[data-phone-dock]')!
}

describe('the dock', () => {
  it('is 116px with the mini player and 58px without', () => {
    // The hairline at the glass's top and bottom, and the rows between.
    expect(DOCK_WITH_PLAYER).toBe(116)
    expect(DOCK_WITH_PLAYER).toBe(2 + MINI_PLAYER_HEIGHT + PROGRESS_HEIGHT + TAB_ROW_HEIGHT)
    expect(DOCK_ALONE).toBe(58)
    expect(DOCK_ALONE).toBe(2 + TAB_ROW_HEIGHT)
    expect(render(true).style.height).toBe('116px')
    expect(render(false).style.height).toBe('58px')
  })

  it('floats 8px in from the sides and the bottom safe-area inset, glass with --dock-radius corners', () => {
    const dock = render(true)
    expect(DOCK_INSET).toBe(8)
    expect([dock.style.left, dock.style.right]).toEqual(['8px', '8px'])
    expect(dock.style.bottom).toBe('calc(env(safe-area-inset-bottom) + 8px)')
    expect(dock.className).toContain('glass')
    expect(dock.className).toContain('rounded-[var(--dock-radius)]')
  })

  it('holds the mini player over the tabs, and the tabs alone without it', () => {
    expect(render(true).textContent).toBe('the mini playerthe tabs')
    expect(render(false).textContent).toBe('the tabs')
  })
})
