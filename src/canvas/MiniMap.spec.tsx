// @vitest-environment jsdom
//
// The mini-map (#639): when it isn't drawn, the maths of a click and of the
// view's rectangle, that its gestures centre the map, zoom it and pause
// follow along, and (#675) that it draws its whole 176 × 124 and fades out
// in place. Where it sits is mapChromeGeometry.spec.ts's.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeShellLayout } from '../shell/layout'
import { MiniMap } from './MiniMap'
import {
  MINI_MAP_HEIGHT,
  MINI_MAP_WIDTH,
  miniFrame,
  miniMapShown,
  miniViewRect,
  useMiniMapFits,
  wheelFactor,
  type MiniMapSource,
} from './mapChromeGeometry'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('when it isn’t drawn', () => {
  const base = { enabled: true, phone: false, free: 1000, fits: false }
  it('shows on a desktop map that doesn’t fit, with room', () => {
    expect(miniMapShown(base)).toBe(true)
  })
  it('hides when the whole map already fits in the view', () => {
    expect(miniMapShown({ ...base, fits: true })).toBe(false)
  })
  it('hides when the free space is under 520px', () => {
    expect(miniMapShown({ ...base, free: 519 })).toBe(false)
    expect(miniMapShown({ ...base, free: 520 })).toBe(true)
  })
  it('hides when "show the mini-map" is off, and on a phone', () => {
    expect(miniMapShown({ ...base, enabled: false })).toBe(false)
    expect(miniMapShown({ ...base, phone: true })).toBe(false)
  })
})

describe('its frame', () => {
  const bounds = { x: [0, 160] as [number, number], y: [0, 100] as [number, number] }

  it('fits the map inside the card, 10px in, centred', () => {
    const frame = miniFrame(bounds, 176, 124, false)
    // 156 / 160 against 104 / 100: the width decides.
    expect(frame.scale).toBeCloseTo(156 / 160)
    expect(frame.toMini({ x: 0, y: 0 })).toEqual({ x: 10, y: (124 - 100 * frame.scale) / 2 })
    expect(frame.toMini({ x: 160, y: 50 }).x).toBeCloseTo(166)
  })

  it('turns a click back into the point on the map, either way up', () => {
    for (const flip of [false, true]) {
      const frame = miniFrame(bounds, 176, 124, flip)
      const click = { x: 60, y: 40 }
      const graph = frame.toGraph(click)
      const back = frame.toMini(graph)
      expect(back.x).toBeCloseTo(click.x)
      expect(back.y).toBeCloseTo(click.y)
    }
    // Flipped, the top of the card is the map's largest y.
    expect(miniFrame(bounds, 176, 124, true).toGraph({ x: 88, y: 0 }).y).toBeGreaterThan(100)
  })

  it('draws the view for a known camera, kept 1px inside the card', () => {
    const frame = miniFrame(bounds, 176, 124, false)
    // A view of the map's middle quarter.
    const rect = miniViewRect(frame, { x: [40, 120], y: [25, 75] }, 176, 124)
    expect(rect.x).toBeCloseTo(frame.toMini({ x: 40, y: 25 }).x)
    expect(rect.w).toBeCloseTo(80 * frame.scale)
    expect(rect.h).toBeCloseTo(50 * frame.scale)
    // A view wider than the map shows its edges at the card's.
    expect(miniViewRect(frame, { x: [-1000, 1000], y: [-1000, 1000] }, 176, 124)).toEqual({ x: 1, y: 1, w: 174, h: 122 })
  })

  it('zooms in for a wheel up and out for a wheel down, a line at a time like pixels', () => {
    expect(wheelFactor(-100, 0)).toBeLessThan(1)
    expect(wheelFactor(100, 0)).toBeGreaterThan(1)
    expect(wheelFactor(3, 1)).toBeCloseTo(wheelFactor(48, 0))
  })
})

/* ---- The card, with its gestures --------------------------------------------------- */

let root: Root | null = null
beforeEach(() => {
  // jsdom draws nothing: a context that takes every call.
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never)
  vi.stubGlobal(
    'Path2D',
    class {
      moveTo() {}
      arc() {}
    },
  )
  HTMLCanvasElement.prototype.setPointerCapture = () => undefined
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function fakeSource(overrides: Partial<MiniMapSource> = {}): MiniMapSource & { centreOn: ReturnType<typeof vi.fn>; zoomAbout: ReturnType<typeof vi.fn> } {
  return {
    forEachDot: (draw: Parameters<MiniMapSource['forEachDot']>[0]) => draw(10, 10, 'artist'),
    glows: () => [],
    bounds: () => ({ x: [0, 160], y: [0, 100] }),
    // The view is the map's left half.
    view: () => ({ x: [0, 80], y: [0, 100] }),
    flipY: () => false,
    playing: () => null,
    fits: () => false,
    centreOn: vi.fn(),
    zoomAbout: vi.fn(),
    onRest: () => () => undefined,
    ...overrides,
  } as never
}

function render(source: MiniMapSource, props: Partial<Parameters<typeof MiniMap>[0]> = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const onUserMove = vi.fn()
  const layout = computeShellLayout(1440, 900, { leftOpen: false, rightOpen: false })
  act(() =>
    root!.render(
      createElement(MiniMap, { source, layout, shown: true, playingKey: null, theme: 'dark', onUserMove, ...props }),
    ),
  )
  const canvas = container.querySelector('canvas')
  if (canvas) canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: MINI_MAP_WIDTH, height: MINI_MAP_HEIGHT }) as DOMRect
  return { container, canvas, onUserMove }
}

const pointer = (canvas: Element, type: string, x: number, y: number) =>
  act(() => {
    canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }))
  })

describe('the card', () => {
  it('draws the whole 176 × 124 inside its 1px border', () => {
    const { container, canvas } = render(fakeSource())
    const card = container.querySelector<HTMLElement>('[data-mini-map]')!
    expect(card.className).toContain('glass')
    expect([card.style.width, card.style.height]).toEqual(['178px', '126px'])
    expect([canvas!.style.width, canvas!.style.height]).toEqual(['176px', '124px'])
    expect(card.style.visibility).toBe('visible')
  })

  it('fades out where it stands when it isn’t drawn, and takes no pointer', () => {
    const { container } = render(fakeSource(), { shown: false })
    const card = container.querySelector<HTMLElement>('[data-mini-map]')!
    expect(card.style.opacity).toBe('0')
    expect(card.style.visibility).toBe('hidden')
    expect(card.style.pointerEvents).toBe('none')
    expect(card.getAttribute('aria-hidden')).toBe('true')
    expect(card.style.transition).toBe('opacity var(--motion-slow) var(--ease-out), visibility var(--motion-slow)')
  })

  it('draws nothing at all before the map does', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const layout = computeShellLayout(1440, 900, { leftOpen: false, rightOpen: false })
    act(() => root!.render(createElement(MiniMap, { source: null, layout, shown: true, playingKey: null, theme: 'dark', onUserMove: () => {} })))
    expect(container.innerHTML).toBe('')
  })

  it('centres the view where it’s clicked, and pauses follow along', () => {
    const source = fakeSource()
    const { canvas, onUserMove } = render(source)
    const frame = miniFrame({ x: [0, 160], y: [0, 100] }, MINI_MAP_WIDTH, MINI_MAP_HEIGHT, false)
    // Right of the view's rectangle.
    pointer(canvas!, 'pointerdown', 140, 60)
    pointer(canvas!, 'pointerup', 140, 60)
    expect(onUserMove).toHaveBeenCalled()
    const [point] = source.centreOn.mock.calls[0]!
    expect(point.x).toBeCloseTo(frame.toGraph({ x: 140, y: 60 }).x)
    expect(point.y).toBeCloseTo(frame.toGraph({ x: 140, y: 60 }).y)
  })

  it('pans by a drag on the rectangle, holding it where it was taken', () => {
    const source = fakeSource()
    const { canvas } = render(source)
    const frame = miniFrame({ x: [0, 160], y: [0, 100] }, MINI_MAP_WIDTH, MINI_MAP_HEIGHT, false)
    const rect = miniViewRect(frame, { x: [0, 80], y: [0, 100] }, MINI_MAP_WIDTH, MINI_MAP_HEIGHT)
    const grab = { x: rect.x + 10, y: rect.y + 10 }
    pointer(canvas!, 'pointerdown', grab.x, grab.y)
    expect(source.centreOn).not.toHaveBeenCalled()
    pointer(canvas!, 'pointermove', grab.x + 20, grab.y)
    const [point] = source.centreOn.mock.calls.at(-1)!
    // The rectangle's middle moved 20px with the pointer.
    expect(point.x).toBeCloseTo(frame.toGraph({ x: rect.x + rect.w / 2 + 20, y: 0 }).x)
    pointer(canvas!, 'pointerup', grab.x + 20, grab.y)
  })

  it('zooms about the pointer with the wheel', () => {
    const source = fakeSource()
    const { canvas, onUserMove } = render(source)
    act(() => {
      canvas!.dispatchEvent(new WheelEvent('wheel', { clientX: 50, clientY: 40, deltaY: -100, bubbles: true, cancelable: true }))
    })
    expect(onUserMove).toHaveBeenCalled()
    const [, factor] = source.zoomAbout.mock.calls[0]!
    expect(factor).toBeLessThan(1)
  })
})

describe('whether the whole map fits', () => {
  function Probe({ source, active }: { source: MiniMapSource; active: boolean }) {
    const fits = useMiniMapFits(source, active, computeShellLayout(1440, 900, { leftOpen: false, rightOpen: false }), 'player')
    return createElement('span', null, String(fits))
  }

  function renderProbe(source: MiniMapSource, active = true) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root!.render(createElement(Probe, { source, active })))
    return container
  }

  it('asks before the first paint, and again each time the map comes to rest', () => {
    let fits = false
    let rest = () => {}
    const container = renderProbe(
      fakeSource({
        fits: () => fits,
        onRest: (onRest) => {
          rest = onRest
          return () => undefined
        },
      }),
    )
    expect(container.textContent).toBe('false')
    fits = true
    act(() => rest())
    expect(container.textContent).toBe('true')
  })

  it('counts as fitting until it may ask, so the card never shows for a frame', () => {
    const fits = vi.fn(() => false)
    const container = renderProbe(fakeSource({ fits }), false)
    expect(container.textContent).toBe('true')
    expect(fits).not.toHaveBeenCalled()
  })
})
