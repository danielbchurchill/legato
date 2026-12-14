// @vitest-environment jsdom
//
// The selection bar's place (#640, #675): centred in the free space at the
// player's row's top while that leaves the map's toolbar and mini-map alone,
// slid left of them where it doesn't, and stepped up over them where it
// can't fit beside them. It measures itself: its mono line truncates to
// nothing, and nothing else in it shrinks.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShellLayoutContext, computeShellLayout, type ShellLayout } from '../shell/layout'
import { ToastContext } from '../ui/toastContext'
import { GraphDataContext, type GraphData } from './graphContext'
import { SelectionBar } from './MapSelection'
import { mapChromeGroup, type ChromeGroup } from './mapChromeGeometry'
import type { GraphNode } from './useGraphData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const nodes = [{ id: 1, type: 'recording', title: 'Low Tide', durationMs: 180000 }] as unknown as GraphNode[]
const graph: GraphData = { nodes, edges: [], loading: false, refetch: async () => {}, byId: new Map(nodes.map((n) => [n.id, n])) }
const playback = { playTracks: vi.fn(), queueTracks: vi.fn(), status: { currentRecordingNodeId: null }, queueBusy: false } as never

/* jsdom lays nothing out. Every part of the bar but its mono line is 60px
 * wide, the mono line 300px of text, and the bar 44px tall: with its 14px
 * and 8px padding, 2px of border and six 10px gaps, 444px at its narrowest
 * and 744px whole. */
const PART = 60
const TEXT = 300
const LEAST = 14 + 8 + 2 + 6 * PART + 6 * 10
const NATURAL = LEAST + TEXT

let root: Root | null = null
const restores: (() => void)[] = []
function stub<K extends keyof HTMLElement>(key: K, get: (this: HTMLElement) => unknown) {
  const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)
  Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get })
  restores.push(() => (before ? Object.defineProperty(HTMLElement.prototype, key, before) : delete (HTMLElement.prototype as never)[key]))
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  const isBar = (el: HTMLElement) => el.getAttribute('aria-label') === 'Selection'
  const isLine = (el: HTMLElement) => el.classList.contains('mono') && el.parentElement?.getAttribute('aria-label') === 'Selection'
  stub('offsetWidth', function () {
    return isBar(this) ? 0 : isLine(this) ? 0 : PART
  })
  stub('offsetHeight', function () {
    return isBar(this) ? 44 : 0
  })
  stub('scrollWidth', function () {
    return isLine(this) ? TEXT : 0
  })
  const real = window.getComputedStyle
  vi.stubGlobal('getComputedStyle', (el: Element) => {
    const style = real(el)
    if (!(el instanceof HTMLElement) || el.getAttribute('aria-label') !== 'Selection') return style
    return { ...style, position: 'absolute', paddingLeft: '14px', paddingRight: '8px', borderLeftWidth: '1px', borderRightWidth: '1px', columnGap: '10px' }
  })
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  restores.splice(0).forEach((restore) => restore())
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function render(layout: ShellLayout, group: ChromeGroup | null) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root!.render(
      createElement(
        ShellLayoutContext.Provider,
        { value: layout },
        createElement(
          ToastContext.Provider,
          { value: { show: () => 0, dismiss: () => undefined } },
          createElement(GraphDataContext.Provider, { value: graph }, createElement(SelectionBar, { ids: [1], playback, onClear: () => {}, group })),
        ),
      ),
    ),
  )
  return container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Selection"]')!
}

const px = (value: string) => Number.parseFloat(value)
const group = (layout: ShellLayout, miniMap: boolean) => mapChromeGroup(layout, { miniMap, row: 'player', modes: true })

describe('the selection bar', () => {
  it('centres in the free space at the player’s row’s top while that leaves the group alone', () => {
    const layout = computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: false })
    const bar = render(layout, group(layout, true))
    expect(px(bar.style.left)).toBeCloseTo(layout.cx - NATURAL / 2)
    expect(bar.style.bottom).toBe('96px')
    expect(bar.style.visibility).toBe('')
  })

  it('slides left of the mini-map only as far as it has to', () => {
    // 1200 with nothing open: centred on 634 it would reach 1006, and the
    // mini-map starts at 956, so it ends 12px short of that instead.
    const layout = computeShellLayout(1200, 1024, { leftOpen: false, rightOpen: false })
    const chrome = group(layout, true)
    const bar = render(layout, chrome)
    expect(layout.cx + NATURAL / 2).toBeGreaterThan(chrome.miniMap!.left)
    expect(bar.style.bottom).toBe('96px')
    expect(px(bar.style.left) + NATURAL).toBe(chrome.miniMap!.left - 12)
    expect(px(bar.style.left)).toBeGreaterThan(layout.leftOccupancy + 24)
  })

  it('fills the room beside the group, its mono line short, where it isn’t whole there', () => {
    // The details panel open at 1440: 720 between 24px in and 12px short of
    // the mini-map, under the bar's 744.
    const layout = computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: true })
    const chrome = group(layout, true)
    const bar = render(layout, chrome)
    expect(bar.style.bottom).toBe('96px')
    expect(px(bar.style.left)).toBe(layout.leftOccupancy + 24)
    expect(px(bar.style.left) + px(bar.style.maxWidth)).toBe(chrome.miniMap!.left - 12)
    expect(px(bar.style.maxWidth)).toBeLessThan(NATURAL)
  })

  it('steps up over the mini-map where its own row has no room, and squeezes its mono line to fit', () => {
    // Both panels open at 1440: 664 free, and the group takes 232 of it.
    const layout = computeShellLayout(1440, 1024, { leftOpen: true, rightOpen: true })
    const chrome = group(layout, true)
    const bar = render(layout, chrome)
    expect(bar.style.bottom).toBe(`${1024 - chrome.miniMap!.top + 12}px`)
    expect(px(bar.style.left)).toBe(layout.leftOccupancy + 24)
    expect(px(bar.style.maxWidth)).toBe(chrome.toolbar.left - 12 - (layout.leftOccupancy + 24))
    expect(px(bar.style.maxWidth)).toBeGreaterThanOrEqual(LEAST)
  })
})
