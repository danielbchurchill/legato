// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forceSettingsFromSettings, matchPreset } from '../canvas/mapPresets'
import { NODE_TYPES, nodeSizeSettingKey } from '../canvas/nodeTypes'
import type { MapPresetHistory } from '../hooks/useMapPresetHistory'
import type { Settings } from '../hooks/useSettings'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphEdge, GraphNode } from '../canvas/useGraphData'
import { MapOptionsBody, MapOptionsHeader } from './MapOptionsSheet'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

/* The map's graph, for the key: a track by an artist, with a session player
 * on it. */
function graph(): GraphData {
  const nodes = [
    { id: 1, type: 'artist' },
    { id: 11, type: 'recording' },
    { id: 92, type: 'credit' },
  ] as GraphNode[]
  return {
    nodes,
    edges: [
      { id: 1, from_node: 11, to_node: 1, type: 'performed_by' },
      { id: 2, from_node: 11, to_node: 92, type: 'performed_credit' },
    ] as GraphEdge[],
    loading: false,
    refetch: async () => {},
    byId: new Map(nodes.map((node) => [node.id, node])),
  }
}

function render(settings: Settings) {
  const updateSettings = vi.fn(async (_partial: Settings) => undefined)
  const onDone = vi.fn()
  const current = forceSettingsFromSettings(settings)
  const mapPresets: MapPresetHistory = {
    current,
    activePreset: matchPreset(current),
    applyPreset: vi.fn(),
    restoreDefaults: vi.fn(),
    undo: vi.fn(),
    canUndo: false,
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() =>
    root.render(
      createElement(
        GraphDataContext.Provider,
        { value: graph() },
        createElement(
          Fragment,
          null,
          createElement(MapOptionsHeader, { onDone }),
          createElement(MapOptionsBody, { settings, updateSettings, mapPresets }),
        ),
      ),
    ),
  )
  const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!
  const switchFor = (label: string) => container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!
  const slider = (label: string) => container.querySelector<HTMLElement>(`[role="slider"][aria-label="${label}"]`)!
  const press = (el: HTMLElement, key: string) => act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  return { container, updateSettings, onDone, mapPresets, button, switchFor, slider, press }
}

describe("the phone's map options sheet (#467)", () => {
  it('heads the sheet with its name and a Done that closes it', () => {
    const { container, button, onDone } = render({})
    expect(container.querySelector('h2')?.textContent).toBe('Map options')
    act(() => button('Done').click())
    expect(onDone).toHaveBeenCalledOnce()
    // Narrower than 44px as drawn, so it takes taps across 44 (#643).
    expect(button('Done').className).toContain('touch-target')
  })

  it("picks a layout from the desktop's presets, in the phone's 40px segmented control", () => {
    const { container, mapPresets } = render({})
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="layout"] [role="tab"]')]
    expect(tabs.map((t) => t.textContent)).toEqual(['clusters', 'balanced', 'sprawl'])
    expect(tabs[1].getAttribute('aria-selected')).toBe('true')
    expect(tabs[0].className).toContain('touch-target')
    act(() => tabs[2].click())
    expect(mapPresets.applyPreset).toHaveBeenCalledWith('sprawl')
  })

  it('shows and hides the same kinds of node and roles as the chips over the map, each chip a 44px target', () => {
    const { container, button, updateSettings } = render({ showProducers: 'true' })
    // #668: credits, as the desktop's popover calls them.
    const credits = [...container.querySelectorAll('section')].find((section) => section.firstElementChild?.textContent === 'credits')!
    expect([...credits.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'producers',
      'engineers',
      'mixers',
      'mastering',
      'players',
      'others',
    ])
    expect(button('producers').getAttribute('aria-pressed')).toBe('true')
    expect(button('players').getAttribute('aria-pressed')).toBe('false')
    expect(button('albums').className).toContain('touch-target')
    expect(button('others').className).toContain('touch-target')
    act(() => button('producers').click())
    act(() => button('players').click())
    expect(updateSettings.mock.calls).toEqual([[{ showProducers: 'false' }], [{ showPlayers: 'true' }]])
  })

  // #592: as the desktop's popover does.
  it("keys only the lines the map draws, a player's once players are shown", () => {
    const key = (settings: Settings) => [...render(settings).container.querySelectorAll('ul li')].map((li) => li.textContent)
    expect(key({})).toEqual(['artist'])
    expect(key({ showPlayers: 'true' })).toEqual(['artist', 'player'])
  })

  it("has the desktop's five switches at the phone's size, credit names beside artist names", () => {
    const { container, switchFor, updateSettings } = render({ colourEdgesByType: 'true' })
    const labels = [...container.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-label'))
    // Legato v4 (#633) adds Keep lines clear, after Colour lines by type.
    expect(labels).toEqual(['Artist names', 'Credit names', 'Colour lines by type', 'Keep lines clear', 'Lock layout'])
    expect(switchFor('Colour lines by type').getAttribute('aria-checked')).toBe('true')
    expect(switchFor('Keep lines clear').getAttribute('aria-checked')).toBe('true')
    expect(switchFor('Lock layout').innerHTML).toContain('h-[31px]')
    act(() => switchFor('Credit names').click())
    act(() => switchFor('Keep lines clear').click())
    act(() => switchFor('Lock layout').click())
    expect(updateSettings.mock.calls).toEqual([
      [{ showCreditLabels: 'false' }],
      [{ keepLinesClear: 'false' }],
      [{ nodePositionsLocked: 'true' }],
    ])
  })

  // #668: "labels" on the screen only ever means record labels (#679), so
  // the group with the name switches is "names and lines".
  it('heads its groups without "people" or "labels"', () => {
    const { container } = render({})
    const headings = [...container.querySelectorAll('section')].map((section) => section.firstElementChild?.textContent)
    expect(headings).toEqual(['layout', 'show', 'credits', 'names and lines', "a track's lines lead to its", 'forces and sizes'])
  })

  it('has every slider, each taking a touch 44px tall', () => {
    const { container, slider, press, updateSettings } = render({})
    const sliders = [...container.querySelectorAll('[role="slider"]')].map((s) => s.getAttribute('aria-label'))
    expect(sliders).toEqual(['spacing', 'pull of related music', 'gravity', 'dot size', 'line width'])
    expect(slider('gravity').parentElement!.className).toContain('h-[44px]')
    press(slider('gravity'), 'ArrowRight')
    press(slider('dot size'), 'ArrowLeft')
    press(slider('line width'), 'ArrowRight')
    expect(updateSettings.mock.calls).toEqual([
      [{ forceCenterStrength: '0.04' }],
      [Object.fromEntries(NODE_TYPES.map(({ type }) => [nodeSizeSettingKey(type), '0.95']))],
      [{ edgeWidthScale: '1.05' }],
    ])
  })

  it('restores the defaults, all four new options with the rest', () => {
    const { button, updateSettings } = render({ forceCenterStrength: '0.15', edgeWidthScale: '2.50', showCreditLabels: 'false' })
    act(() => button('Restore defaults').click())
    expect(updateSettings).toHaveBeenCalledOnce()
    expect(updateSettings.mock.calls[0][0]).toMatchObject({
      forceCenterStrength: '0.03',
      edgeWidthScale: '1.00',
      showCreditLabels: 'true',
      [nodeSizeSettingKey('recording')]: '1.00',
    })
    expect(button('Restore defaults').className).toContain('touch-target')
  })
})

// Legato v4 (#638): "Tidy map", as the desktop's popover has it.
describe("Tidy map on the phone's sheet (#638)", () => {
  it('sits beside Restore defaults, sized for a finger, and is off while nothing is placed', () => {
    const { button } = render({})
    expect(button('Tidy map').parentElement).toBe(button('Restore defaults').parentElement)
    expect(button('Tidy map').className).toContain('touch-target')
    expect(button('Tidy map').disabled).toBe(true)
  })
})
