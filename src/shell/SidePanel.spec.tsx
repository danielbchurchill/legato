// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellLayoutContext, computeShellLayout } from './layout'
import { panelWidthsSnapshot, reloadPanelWidths } from './panelWidths'
import { LeftPanel, RightPanel } from './SidePanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  // jsdom has no ResizeObserver; the panels' ScrollArea measures with one.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  localStorage.clear()
  reloadPanelWidths()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
})

function render(panelWidths: { left: number; right: number }, width = 1440) {
  const layout = computeShellLayout(width, 900, { leftOpen: true, rightOpen: true, panelWidths })
  act(() =>
    root.render(
      createElement(
        ShellLayoutContext.Provider,
        { value: layout },
        createElement(LeftPanel, { label: 'Collections', children: 'left' }),
        createElement(RightPanel, { label: 'Details', children: 'right' }),
      ),
    ),
  )
  return layout
}

const panel = (name: string) => host.querySelector<HTMLElement>(`[role="complementary"][aria-label="${name}"]`)!
const grip = (name: string) => host.querySelector<HTMLElement>(`[role="separator"][aria-label="${name}"]`)!

describe('the side panels', () => {
  it('draw at 320 and 360 for someone who never drags', () => {
    render({ left: 320, right: 360 })
    expect(panel('Collections').style.width).toBe('320px')
    expect(panel('Details').style.width).toBe('360px')
  })

  it('draw at the widths the layout gives them, each with its grip', () => {
    render({ left: 392, right: 440 })
    expect(panel('Collections').style.width).toBe('392px')
    expect(panel('Details').style.width).toBe('440px')
    expect(grip('Resize the left panel').getAttribute('aria-valuenow')).toBe('392')
    expect(grip('Resize the details panel').getAttribute('aria-valuenow')).toBe('440')
  })

  it('draw narrower than stored in a window without room, and drag no wider than it has', () => {
    const layout = render({ left: 480, right: 360 }, 1280)
    expect(layout.leftPanelWidth).toBe(404)
    expect(panel('Collections').style.width).toBe('404px')
    expect(grip('Resize the left panel').getAttribute('aria-valuemax')).toBe('404')
    expect(grip('Resize the details panel').getAttribute('aria-valuemax')).toBe(String(1280 - (76 + 404) - 20 - 420))
  })

  it('store what a key on the grip sets, as this device’s', () => {
    render({ left: 320, right: 360 })
    act(() => {
      grip('Resize the left panel').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(panelWidthsSnapshot()).toEqual({ left: 336, right: 360 })
    expect(localStorage.getItem('legato.panelWidths')).toBe('{"left":336,"right":360}')
  })
})
