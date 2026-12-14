// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forceSettingsFromSettings, matchPreset } from '../canvas/mapPresets'
import { NODE_TYPES, nodeSizeSettingKey } from '../canvas/nodeTypes'
import type { MapPresetHistory } from '../hooks/useMapPresetHistory'
import type { Settings } from '../hooks/useSettings'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphEdge, GraphNode } from '../canvas/useGraphData'
import { MapOptions } from './MapOptions'
import { resetPlacementsForTest } from '../canvas/placed'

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

function fakePresets(settings: Settings): MapPresetHistory {
  const current = forceSettingsFromSettings(settings)
  return { current, activePreset: matchPreset(current), applyPreset: vi.fn(), restoreDefaults: vi.fn(), undo: vi.fn(), canUndo: false }
}

/* The map's graph, for the key: an artist's track on an album, produced by
 * a person who also mixed another of its tracks. */
const NODES = [
  [1, 'artist'],
  [11, 'recording'],
  [12, 'recording'],
  [21, 'release'],
  [75, 'credit'],
] as const
const EDGES = [
  [11, 1, 'performed_by'],
  [12, 1, 'performed_by'],
  [11, 21, 'appears_on'],
  [11, 75, 'produced_by'],
  [12, 75, 'mixed_by'],
] as const

function graph(placed: number[] = []): GraphData {
  const nodes = NODES.map(([id, type]) => ({ id, type, placed: placed.includes(id) ? 1 : 0 }) as GraphNode)
  return {
    nodes,
    edges: EDGES.map(([from, to, type], i) => ({ id: i + 1, from_node: from, to_node: to, type }) as GraphEdge),
    loading: false,
    refetch: async () => {},
    byId: new Map(nodes.map((node) => [node.id, node])),
  }
}

function render(settings: Settings, placed: number[] = []) {
  const updateSettings = vi.fn(async (_partial: Settings) => undefined)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() =>
    root.render(
      createElement(
        GraphDataContext.Provider,
        { value: graph(placed) },
        createElement(MapOptions, { settings, updateSettings, mapPresets: fakePresets(settings) }),
      ),
    ),
  )
  const switchFor = (label: string) => container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!
  const slider = (label: string) => container.querySelector<HTMLElement>(`[role="slider"][aria-label="${label}"]`)!
  const press = (el: HTMLElement, key: string) => act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  const chip = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!
  const key = () => [...container.querySelectorAll('ul li')].map((li) => li.textContent)
  return { container, updateSettings, switchFor, slider, press, chip, key }
}

describe('the map options popover (#467)', () => {
  // #668: "names", so that "labels" only ever means record labels (#679).
  it('has a credit names switch beside artist names, on until it is turned off', () => {
    const { container, switchFor, updateSettings } = render({ showProducers: 'true' })
    const switches = [...container.querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-label'))
    expect(switches.indexOf('Credit names')).toBe(switches.indexOf('Artist names') + 1)
    expect(switchFor('Credit names').getAttribute('aria-checked')).toBe('true')
    act(() => switchFor('Credit names').click())
    expect(updateSettings).toHaveBeenLastCalledWith({ showCreditLabels: 'false' })
  })

  it('reads a saved credit names setting', () => {
    const { switchFor } = render({ showCreditLabels: 'false' })
    expect(switchFor('Credit names').getAttribute('aria-checked')).toBe('false')
  })

  it('moves gravity, the center force, a step at a time', () => {
    const { slider, press, updateSettings } = render({ forceCenterStrength: '0.05' })
    expect(slider('gravity').getAttribute('aria-valuenow')).toBe('0.05')
    press(slider('gravity'), 'ArrowRight')
    expect(updateSettings).toHaveBeenLastCalledWith({ forceCenterStrength: '0.06' })
  })

  it('sizes every kind of node with one slider', () => {
    const { slider, press, updateSettings } = render({})
    expect(slider('dot size').getAttribute('aria-valuetext')).toBe('1.00×')
    press(slider('dot size'), 'ArrowRight')
    expect(updateSettings).toHaveBeenLastCalledWith(Object.fromEntries(NODE_TYPES.map(({ type }) => [nodeSizeSettingKey(type), '1.05'])))
  })

  it('scales the line width', () => {
    const { slider, press, updateSettings } = render({ edgeWidthScale: '2.00' })
    expect(slider('line width').getAttribute('aria-valuenow')).toBe('2')
    press(slider('line width'), 'ArrowLeft')
    expect(updateSettings).toHaveBeenLastCalledWith({ edgeWidthScale: '1.95' })
  })

  it('restores the defaults of gravity, node size, line width and credit names in one write', () => {
    const { container, updateSettings } = render({
      forceCenterStrength: '0.15',
      [nodeSizeSettingKey('artist')]: '1.80',
      edgeWidthScale: '2.50',
      showCreditLabels: 'false',
    })
    const restore = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Restore defaults')!
    act(() => restore.click())
    expect(updateSettings).toHaveBeenCalledOnce()
    expect(updateSettings.mock.calls[0][0]).toMatchObject({
      forceCenterStrength: '0.03',
      [nodeSizeSettingKey('artist')]: '1.00',
      edgeWidthScale: '1.00',
      showCreditLabels: 'true',
      forceRepelStrength: '150',
      showArtistLabels: 'true',
    })
  })

  // #592: credits by role, under "credits" (#668).
  it('shows the kinds, labels last and off, then a chip per role under credits, every role off on a new map', () => {
    const { container, chip } = render({})
    const labels = [...container.querySelectorAll('button[aria-pressed]')].map((b) => b.textContent)
    expect(labels).toEqual(['artists', 'albums', 'tracks', 'labels', 'producers', 'engineers', 'mixers', 'mastering', 'players', 'others'])
    expect(chip('artists').getAttribute('aria-pressed')).toBe('true')
    expect(chip('labels').getAttribute('aria-pressed')).toBe('false')
    for (const role of ['producers', 'engineers', 'mixers', 'mastering', 'players', 'others']) {
      expect(chip(role).getAttribute('aria-pressed'), role).toBe('false')
    }
    expect(container.textContent).toContain('credits')
    expect(container.textContent).not.toContain('people')
  })

  // #679: record labels are a kind the map can show, off until turned on.
  it('turns labels on with their own setting', () => {
    const { chip, updateSettings } = render({})
    act(() => chip('labels').click())
    expect(updateSettings.mock.calls).toEqual([[{ showLabels: 'true' }]])
  })

  it('saves each role on its own', () => {
    const { chip, updateSettings } = render({ showMixers: 'true' })
    act(() => chip('players').click())
    act(() => chip('mixers').click())
    expect(updateSettings.mock.calls).toEqual([[{ showPlayers: 'true' }], [{ showMixers: 'false' }]])
  })

  it("keys only the lines the map draws: no person's on a new map", () => {
    expect(render({}).key()).toEqual(['artist', 'album'])
    // A producer who also mixed draws both lines.
    expect(render({ showProducers: 'true' }).key()).toEqual(['artist', 'album', 'producer', 'mixer'])
  })

  it('restores every role to off with the rest', () => {
    const { chip, updateSettings } = render({ showProducers: 'true', showOtherPeople: 'true' })
    act(() => chip('Restore defaults').click())
    expect(updateSettings.mock.calls[0][0]).toMatchObject({
      showProducers: 'false',
      showEngineers: 'false',
      showMixers: 'false',
      showMastering: 'false',
      showPlayers: 'false',
      showOtherPeople: 'false',
      showTracks: 'true',
    })
  })
})

// Legato v4 (#638): "Tidy map" releases every dot someone placed, beside
// Restore defaults.
describe('Tidy map (#638)', () => {
  it('sits beside Restore defaults, and is off while nothing is placed', () => {
    const { chip } = render({})
    expect(chip('Tidy map').disabled).toBe(true)
    expect(chip('Tidy map').parentElement).toBe(chip('Restore defaults').parentElement)
  })

  it('asks first, saying how many it releases, with cancel focused, and tidies when told to', async () => {
    resetPlacementsForTest()
    const fetch = vi.fn(async () => new Response('{"released":2}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0))
    const { chip } = render({}, [1, 75])
    expect(chip('Tidy map').disabled).toBe(false)

    act(() => chip('Tidy map').click())
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Release 2 placed dots?')
    expect(document.activeElement?.textContent).toBe('cancel')
    expect(fetch).not.toHaveBeenCalled()

    const confirm = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Tidy map')!
    await act(async () => confirm.click())
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/layout\/tidy$/), expect.objectContaining({ method: 'POST' }))
    // Nothing left to tidy.
    expect(chip('Tidy map').disabled).toBe(true)
    resetPlacementsForTest()
  })
})
