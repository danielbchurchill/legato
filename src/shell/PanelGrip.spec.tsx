// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelSide } from './layout'
import { PanelGrip } from './PanelGrip'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Change = { width: number; live: boolean }

let root: Root
let host: HTMLDivElement
let changes: Change[]

function Harness({ side, start, max }: { side: PanelSide; start: number; max: number }) {
  const [width, setWidth] = useState(start)
  return createElement(PanelGrip, {
    side,
    label: side === 'left' ? 'Resize the left panel' : 'Resize the details panel',
    width,
    min: side === 'left' ? 280 : 320,
    max,
    defaultWidth: side === 'left' ? 320 : 360,
    onResize: (next: number, { live }: { live: boolean }) => {
      changes.push({ width: next, live })
      setWidth(next)
    },
  })
}

function mount(side: PanelSide, start: number, max = side === 'left' ? 480 : 560) {
  act(() => root.render(createElement(Harness, { side, start, max })))
  return host.querySelector<HTMLElement>('[role="separator"]')!
}

function key(grip: HTMLElement, name: string, shiftKey = false) {
  act(() => {
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true }))
  })
}

// jsdom has no PointerEvent; a MouseEvent with the pointer fields React reads
// stands in for one.
function pointer(grip: HTMLElement, type: string, clientX: number) {
  const event = new MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: 1 })
  act(() => {
    grip.dispatchEvent(event)
  })
}

const now = (grip: HTMLElement) => Number(grip.getAttribute('aria-valuenow'))

beforeEach(() => {
  changes = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.documentElement.removeAttribute('style')
})

describe('PanelGrip', () => {
  it('is a named vertical separator with its value and limits, and takes focus', () => {
    const grip = mount('left', 392, 404)
    expect(grip.getAttribute('aria-orientation')).toBe('vertical')
    expect(grip.getAttribute('aria-label')).toBe('Resize the left panel')
    expect(grip.getAttribute('aria-valuenow')).toBe('392')
    expect(grip.getAttribute('aria-valuemin')).toBe('280')
    expect(grip.getAttribute('aria-valuemax')).toBe('404')
    expect(grip.tabIndex).toBe(0)
  })

  it('sits centred on the gap beside the panel edge, its full height', () => {
    // The left panel's edge is at 76 + 392; the gap runs 8px past it, and
    // the 12px strip is centred on that.
    expect(mount('left', 392).style.left).toBe(`${76 + 392 + 4 - 6}px`)
    act(() => root.unmount())
    root = createRoot(host)
    expect(mount('right', 440).style.right).toBe(`${12 + 440 + 4 - 6}px`)
    expect(host.querySelector('[role="separator"]')!.className).toContain('top-[var(--inset)] bottom-[var(--inset)]')
  })

  it('moves 16px on Left and Right, 64 with Shift, toward the stage widening it', () => {
    const left = mount('left', 320)
    key(left, 'ArrowRight')
    expect(now(left)).toBe(336)
    key(left, 'ArrowRight', true)
    expect(now(left)).toBe(400)
    key(left, 'ArrowLeft')
    expect(now(left)).toBe(384)
    key(left, 'ArrowLeft', true)
    expect(now(left)).toBe(320)
    expect(changes.every((c) => !c.live)).toBe(true)

    act(() => root.unmount())
    root = createRoot(host)
    // The details panel's stage is to its left.
    const right = mount('right', 360)
    key(right, 'ArrowLeft')
    expect(now(right)).toBe(376)
    key(right, 'ArrowRight', true)
    expect(now(right)).toBe(320)
  })

  it('stops at the limits, and Home and End go to them', () => {
    const grip = mount('left', 300, 404)
    key(grip, 'ArrowLeft', true)
    expect(now(grip)).toBe(280)
    key(grip, 'End')
    expect(now(grip)).toBe(404)
    key(grip, 'ArrowRight')
    expect(now(grip)).toBe(404)
    key(grip, 'Home')
    expect(now(grip)).toBe(280)
  })

  it('resets to the default on Enter and on a double-click', () => {
    const grip = mount('right', 520)
    key(grip, 'Enter')
    expect(now(grip)).toBe(360)
    key(grip, 'ArrowLeft', true)
    expect(now(grip)).toBe(424)
    act(() => {
      grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(now(grip)).toBe(360)
    expect(changes.at(-1)).toEqual({ width: 360, live: false })
  })

  it('leaves other keys to the page', () => {
    const grip = mount('left', 320)
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => {
      grip.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(changes).toEqual([])
  })

  it('follows a drag exactly, live, and keeps it once when it lets go', () => {
    const grip = mount('left', 320, 404)
    grip.setPointerCapture = vi.fn()
    pointer(grip, 'pointerdown', 400)
    expect(grip.dataset.dragging).toBe('')
    expect(document.documentElement.style.cursor).toBe('col-resize')
    pointer(grip, 'pointermove', 472)
    expect(now(grip)).toBe(392)
    // The readout says the width, with no unit.
    expect(grip.textContent).toBe('392')
    pointer(grip, 'pointermove', 600)
    expect(now(grip)).toBe(404)
    pointer(grip, 'pointermove', 300)
    expect(now(grip)).toBe(280)
    pointer(grip, 'pointermove', 472.4)
    expect(now(grip)).toBe(392)
    pointer(grip, 'pointerup', 472)
    expect(changes).toEqual([
      { width: 392, live: true },
      { width: 404, live: true },
      { width: 280, live: true },
      { width: 392, live: true },
      { width: 392, live: false },
    ])
    expect(grip.dataset.dragging).toBeUndefined()
    expect(grip.textContent).toBe('')
    expect(document.documentElement.style.cursor).toBe('')
  })

  it('drags the details panel wider toward the left', () => {
    const grip = mount('right', 360)
    grip.setPointerCapture = vi.fn()
    pointer(grip, 'pointerdown', 1000)
    pointer(grip, 'pointermove', 920)
    expect(now(grip)).toBe(440)
    pointer(grip, 'pointerup', 920)
    expect(changes.at(-1)).toEqual({ width: 440, live: false })
  })

  it('keeps nothing for a press that never moved', () => {
    const grip = mount('left', 320)
    grip.setPointerCapture = vi.fn()
    pointer(grip, 'pointerdown', 400)
    pointer(grip, 'pointerup', 400)
    expect(changes).toEqual([])
  })
})
