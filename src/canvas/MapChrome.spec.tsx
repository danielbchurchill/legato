// @vitest-environment jsdom
//
// The map options popover closes on a press outside it. A modal dialog it
// opens, like Tidy map's confirmation (#638), is drawn on <body>, outside the
// popover, and closing the popover under it took the dialog with it: a real
// press on its "Tidy map" closed everything and tidied nothing.
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MapPills, MapToolbar } from './MapChrome'
import { PILL_TOP, mapChromeGroup, type ChromeGroup, type MiniMapSource } from './mapChromeGeometry'
import { ShellLayoutContext, computeShellLayout, type ShellLayout } from '../shell/layout'
import type { MapMode } from '../shell/panels'
import { GraphDataContext, type GraphData } from './graphContext'
import { resetPlacementsForTest } from './placed'
import type { GraphNode } from './useGraphData'
import { TidyMapButton } from '../panels/MapOptions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const nodes = [{ id: 1, type: 'artist', title: 'Dylan Moss', placed: 1 }] as unknown as GraphNode[]
const graph: GraphData = { nodes, edges: [], loading: false, refetch: async () => {}, byId: new Map(nodes.map((n) => [n.id, n])) }

let root: Root | null = null
let fetch: ReturnType<typeof vi.fn>
beforeEach(() => {
  resetPlacementsForTest()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0))
  // The trail pill's segmented control measures itself.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  fetch = vi.fn(async () => new Response('{"released":1}', { status: 200 }))
  vi.stubGlobal('fetch', fetch)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  resetPlacementsForTest()
})

const onOpenChange = vi.fn()

const groupAt = (layout: ShellLayout, miniMap = false, row: 'player' | 'idle' | 'none' = 'player') =>
  mapChromeGroup(layout, { miniMap, row, modes: true })
const fallbackGroup = groupAt(computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: false }))

function Toolbar() {
  const [open, setOpen] = useState(true)
  return createElement(MapToolbar, {
    onZoomIn: () => undefined,
    onZoomOut: () => undefined,
    onFit: () => undefined,
    options: createElement(TidyMapButton),
    group: fallbackGroup,
    open,
    onOpenChange: (next: boolean) => {
      onOpenChange(next)
      setOpen(next)
    },
  })
}

function render() {
  onOpenChange.mockClear()
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(createElement(GraphDataContext.Provider, { value: graph }, createElement(Toolbar))))
  return container
}

/* A real press: pointerdown first, which is what the popover listens for,
 * then the click. */
function press(el: Element) {
  act(() => {
    el.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    ;(el as HTMLElement).click()
  })
}

const button = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!
const popover = () => document.querySelector('[role="dialog"][aria-label="Map options"]')

describe('the map options popover', () => {
  it("stays open under a dialog it opened, so Tidy map's confirmation goes through", async () => {
    const container = render()
    press(button(container, 'Tidy map'))
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog).not.toBeNull()

    await act(async () => press(button(dialog, 'Tidy map')))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(popover()).not.toBeNull()
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/layout\/tidy$/), expect.objectContaining({ method: 'POST' }))
  })

  it('closes on Escape and hands the focus back to "Map options" (#675)', () => {
    const container = render()
    const slider = popover()!.querySelector<HTMLElement>('button') ?? popover()! as HTMLElement
    slider.focus()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(popover()).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('button[aria-label="Map options"]'))
  })

  it('still closes on a press anywhere else', () => {
    render()
    press(document.body)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(popover()).toBeNull()
  })
})

/* ---- The map modes (#639) ------------------------------------------------------------ */

const mode = (patch: Partial<MapMode> = {}): MapMode => ({ follow: 'following', route: false, trail: null, selecting: false, ...patch })

function renderChrome(element: ReturnType<typeof createElement>, layout = computeShellLayout(1440, 900, { leftOpen: false, rightOpen: false })) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root!.render(
      createElement(ShellLayoutContext.Provider, { value: layout }, createElement(GraphDataContext.Provider, { value: graph }, element)),
    ),
  )
  return container
}

const toolbarOf = (
  current: MapMode,
  onModeChange = vi.fn(),
  { group = fallbackGroup, open = false, miniMap }: { group?: ChromeGroup; open?: boolean; miniMap?: { source: MiniMapSource; shown: boolean } } = {},
) =>
  createElement(MapToolbar, {
    onZoomIn: () => undefined,
    onZoomOut: () => undefined,
    onFit: () => undefined,
    options: null,
    open,
    onOpenChange: () => undefined,
    mode: current,
    onModeChange,
    group,
    miniMap: miniMap && { ...miniMap, playingKey: null, theme: 'dark', onUserMove: () => undefined },
  })

const byLabel = (scope: ParentNode, label: string) => scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

describe('the toolbar', () => {
  it('puts the four modes over a hairline, over the map’s own four', () => {
    const container = renderChrome(toolbarOf(mode()))
    const labels = [...container.querySelectorAll('[role="toolbar"] button')].map((b) => b.getAttribute('aria-label'))
    expect(labels).toEqual([
      'Follow along',
      'Show the queue as a route',
      'Show the listening trail',
      'Select several',
      'Zoom in',
      'Zoom out',
      'Fit the map',
      'Map options',
    ])
    expect(byLabel(container, 'Select several').disabled).toBe(false)
  })

  it('lights following in the accent, paused in ink on the wash, and off plain', () => {
    let container = renderChrome(toolbarOf(mode()))
    const following = byLabel(container, 'Follow along')
    expect(following.className).toContain('text-[var(--color-accent)]!')
    expect(following.className).toContain('bg-[var(--color-wash-2)]')
    expect(following.getAttribute('aria-pressed')).toBe('true')
    act(() => root!.unmount())

    container = renderChrome(toolbarOf(mode({ follow: 'paused' })))
    const paused = byLabel(container, 'Resume follow along')
    expect(paused.className).not.toContain('color-accent')
    expect(paused.className).toContain('bg-[var(--color-wash-2)]')
    act(() => root!.unmount())

    container = renderChrome(toolbarOf(mode({ follow: 'off', route: true })))
    expect(byLabel(container, 'Follow along').className).not.toContain('bg-[var(--color-wash-2)]')
    expect(byLabel(container, 'Show the queue as a route').getAttribute('aria-pressed')).toBe('true')
  })

  it('toggles each mode', () => {
    const onModeChange = vi.fn()
    const container = renderChrome(toolbarOf(mode({ follow: 'paused' }), onModeChange))
    act(() => byLabel(container, 'Resume follow along').click())
    act(() => byLabel(container, 'Show the queue as a route').click())
    act(() => byLabel(container, 'Show the listening trail').click())
    act(() => byLabel(container, 'Select several').click())
    expect(onModeChange.mock.calls.map(([m]) => m)).toEqual([
      mode(),
      mode({ follow: 'paused', route: true }),
      mode({ follow: 'paused', trail: 'session' }),
      mode({ follow: 'paused', selecting: true }),
    ])
  })

  it('shows "Select several" pressed, ink on the wash, while it is on (#640)', () => {
    const container = renderChrome(toolbarOf(mode({ selecting: true })))
    const select = byLabel(container, 'Select several')
    expect(select.getAttribute('aria-pressed')).toBe('true')
    expect(select.className).toContain('bg-[var(--color-wash-2)]')
    expect(select.className).not.toContain('color-accent')
  })
})

/* ---- One group with the mini-map (#675) ------------------------------------------------ */

const miniSource = {
  forEachDot: () => undefined,
  glows: () => [],
  bounds: () => ({ x: [0, 160], y: [0, 100] }),
  view: () => ({ x: [0, 80], y: [0, 100] }),
  flipY: () => false,
  playing: () => null,
  fits: () => false,
  centreOn: () => undefined,
  zoomAbout: () => undefined,
  onRest: () => () => undefined,
} as MiniMapSource

describe('the group', () => {
  beforeEach(() => {
    const ctx = new Proxy({}, { get: () => () => undefined, set: () => true })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never)
    vi.stubGlobal(
      'Path2D',
      class {
        moveTo() {}
        arc() {}
      },
    )
  })
  afterEach(() => vi.restoreAllMocks())

  const chrome = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-map-chrome]')!

  it('puts the mini-map immediately left of the toolbar, bottoms aligned, where the group says', () => {
    // The details panel open at 1440, a track playing: lifted 12px over it.
    const layout = computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: true })
    const group = groupAt(layout, true)
    const container = renderChrome(toolbarOf(mode(), vi.fn(), { group, miniMap: { source: miniSource, shown: true } }), layout)
    const box = chrome(container)
    expect([box.style.right, box.style.bottom]).toEqual([`${group.right}px`, '96px'])
    expect(box.className).toContain('items-end')
    expect(box.style.gap).toBe('8px')
    const [mini, toolbar] = [...box.children] as HTMLElement[]
    expect(mini.hasAttribute('data-mini-map')).toBe(true)
    // The group lets the map have the pointer; its parts take it back.
    expect(box.className).toContain('pointer-events-none')
    expect(mini.style.pointerEvents).toBe('auto')
    expect(toolbar.className).toContain('pointer-events-auto')
    expect(toolbar.getAttribute('role')).toBe('toolbar')
    expect((toolbar as HTMLElement).style.width).toBe('46px')
  })

  it('opens the map options beside the toolbar, its bottom on the group’s baseline, over the player', () => {
    const layout = computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: false })
    const group = groupAt(layout, true)
    const container = renderChrome(toolbarOf(mode(), vi.fn(), { group, open: true }), layout)
    const popover = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Map options"]')!
    expect(popover.style.bottom).toBe(`${group.bottom}px`)
    expect(popover.style.right).toBe(`${group.right + 46 + 8}px`)
    // Up to 12px under the capsule.
    expect(popover.style.maxHeight).toBe(`calc(${-(group.bottom + 72)}px + 100vh)`)
    expect(popover.className).toContain('z-40')
  })

  it('moves over --motion-slow on --ease-out, but follows the details panel’s edge as it’s resized', () => {
    const narrow = computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: true })
    const container = renderChrome(toolbarOf(mode(), vi.fn(), { group: groupAt(narrow) }), narrow)
    expect(chrome(container).style.transition).toBe('right var(--motion-slow) var(--ease-out), bottom var(--motion-slow) var(--ease-out)')
    // The grip dragged: the panel's drawn width changes and the group keeps to its edge.
    const wider = computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: true, panelWidths: { left: 320, right: 420 } })
    act(() =>
      root!.render(
        createElement(
          ShellLayoutContext.Provider,
          { value: wider },
          createElement(GraphDataContext.Provider, { value: graph }, toolbarOf(mode(), vi.fn(), { group: groupAt(wider) })),
        ),
      ),
    )
    expect(chrome(container).style.right).toBe(`${12 + 420 + 12}px`)
    expect(chrome(container).style.transition).toBe('bottom var(--motion-slow) var(--ease-out)')
  })

  it('jumps under reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }))
    const container = renderChrome(toolbarOf(mode()))
    expect(chrome(container).style.transition).toBe('none')
  })
})

describe('the pills', () => {
  const pills = (current: MapMode, { playing = true, onModeChange = vi.fn(), trail = { name: 'Tonight’s trail', count: '10 tracks · 44:18' } } = {}) =>
    createElement(MapPills, { mode: current, onModeChange, playing, trail })

  it('says follow along is paused, 72px down, and resumes it', () => {
    const onModeChange = vi.fn()
    const container = renderChrome(pills(mode({ follow: 'paused' }), { onModeChange }))
    const pill = container.querySelector('[role="status"]')!
    expect(pill.textContent).toContain('Follow along is paused')
    expect(container.querySelector<HTMLElement>('[role="status"]')!.parentElement!.style.top).toBe(`${PILL_TOP}px`)
    expect(PILL_TOP).toBe(72)
    act(() => button(pill, 'resume').click())
    expect(onModeChange).toHaveBeenCalledWith(mode())
  })

  it('says nothing with nothing playing, or while following', () => {
    expect(renderChrome(pills(mode({ follow: 'paused' }), { playing: false })).textContent).toBe('')
    act(() => root!.unmount())
    expect(renderChrome(pills(mode())).textContent).toBe('')
  })

  it('names the trail with its count, changes its scope and hides it', () => {
    const onModeChange = vi.fn()
    const container = renderChrome(pills(mode({ trail: 'session' }), { onModeChange }))
    const pill = container.querySelector('[aria-label="Listening trail"]')!
    expect(pill.textContent).toContain('Tonight’s trail')
    expect(pill.textContent).toContain('10 tracks · 44:18')
    act(() => [...pill.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent === '7 days')!.click())
    expect(onModeChange).toHaveBeenLastCalledWith(mode({ trail: 'week' }))
    act(() => byLabel(pill, 'Hide the trail').click())
    expect(onModeChange).toHaveBeenLastCalledWith(mode({ trail: null }))
  })

  it('stacks the trail under the paused pill', () => {
    const container = renderChrome(pills(mode({ follow: 'paused', trail: 'today' })))
    const column = container.querySelector('[role="status"]')!.parentElement!
    expect([...column.children].map((c) => c.getAttribute('role'))).toEqual(['status', 'group'])
    expect(column.className).toContain('gap-[8px]')
  })

  it("stacks another mode's pill under them, and shows it alone (#640)", () => {
    const extra = createElement('div', { role: 'group', 'aria-label': 'Path between two' })
    let container = renderChrome(createElement(MapPills, { mode: mode({ follow: 'paused', trail: 'today' }), onModeChange: vi.fn(), playing: true, trail: null, extra }))
    const column = container.querySelector('[role="status"]')!.parentElement!
    expect([...column.children].map((c) => c.getAttribute('aria-label'))).toEqual([null, 'Listening trail', 'Path between two'])
    act(() => root!.unmount())
    container = renderChrome(createElement(MapPills, { mode: mode(), onModeChange: vi.fn(), playing: true, trail: null, extra }))
    expect(container.querySelector('[aria-label="Path between two"]')!.parentElement!.style.top).toBe(`${PILL_TOP}px`)
  })
})
