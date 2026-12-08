// @vitest-environment jsdom
//
// Legato v4 (#633): synced lyrics scroll all the time, so a thumb that shows
// on scroll never went away. With reveal="hover" it shows only under a
// mouse or pen, while dragged, or with keyboard focus on the viewport.
// jsdom does no layout, so the viewport is given a 300px window onto 1200px
// of content.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScrollArea } from './ScrollArea'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1200)
  // jsdom has no pointer capture.
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.hasPointerCapture = () => true
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function render(props: { reveal?: 'scroll' | 'hover'; viewportClassName?: string }) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() =>
    root.render(
      <ScrollArea {...props}>
        <p>lyrics</p>
      </ScrollArea>,
    ),
  )
  const area = container.firstElementChild as HTMLElement
  const viewport = area.firstElementChild as HTMLElement
  const rail = () => area.querySelector<HTMLElement>('[aria-hidden="true"]')!
  const thumb = () => rail().firstElementChild as HTMLElement
  return { area, viewport, rail, thumb }
}

function pointer(el: Element, type: string, pointerType: string, relatedTarget: Element | null = null) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, relatedTarget })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  Object.defineProperty(event, 'pointerType', { value: pointerType })
  act(() => el.dispatchEvent(event))
}

/** The pointer arriving over `el` from outside the page, and leaving it for
 * the page's body: React makes enter and leave out of these. */
const enter = (el: Element, pointerType = 'mouse') => pointer(el, 'pointerover', pointerType)
const leave = (el: Element, pointerType = 'mouse') => pointer(el, 'pointerout', pointerType, document.body)

function scroll(viewport: HTMLElement, top: number) {
  act(() => {
    viewport.scrollTop = top
    viewport.dispatchEvent(new Event('scroll'))
  })
}

describe('ScrollArea', () => {
  it('shows the thumb on a scroll by default, as it always has', () => {
    const { viewport, rail } = render({})
    expect(rail().style.opacity).toBe('0')
    scroll(viewport, 200)
    expect(rail().style.opacity).toBe('1')
  })

  describe('reveal="hover"', () => {
    it('leaves the thumb hidden through a scroll it did not ask for', () => {
      vi.useFakeTimers()
      const { viewport, rail } = render({ reveal: 'hover' })
      expect(rail().style.opacity).toBe('0')
      scroll(viewport, 200)
      scroll(viewport, 400)
      expect(rail().style.opacity).toBe('0')
      act(() => vi.advanceTimersByTime(5000))
      expect(rail().style.opacity).toBe('0')
      expect(rail().style.pointerEvents).toBe('none')
    })

    it('shows the thumb while the pointer is over the area, and hides it when it leaves', () => {
      const { viewport, rail } = render({ reveal: 'hover' })
      enter(viewport)
      expect(rail().style.opacity).toBe('1')
      expect(rail().style.pointerEvents).toBe('auto')
      scroll(viewport, 200)
      expect(rail().style.opacity).toBe('1')
      leave(viewport)
      expect(rail().style.opacity).toBe('0')
    })

    it('never shows it for a touch', () => {
      const { viewport, rail } = render({ reveal: 'hover' })
      enter(viewport, 'touch')
      scroll(viewport, 200)
      expect(rail().style.opacity).toBe('0')
    })

    it('keeps it while the thumb is dragged, even with the pointer gone', () => {
      const { viewport, rail, thumb } = render({ reveal: 'hover' })
      enter(viewport)
      pointer(thumb(), 'pointerdown', 'mouse')
      leave(viewport)
      expect(rail().style.opacity).toBe('1')
      pointer(thumb(), 'pointerup', 'mouse')
      expect(rail().style.opacity).toBe('0')
    })

    it('shows it while the viewport has keyboard focus', () => {
      const { viewport, rail } = render({ reveal: 'hover' })
      vi.spyOn(viewport, 'matches').mockImplementation((selector) => selector === ':focus-visible')
      act(() => viewport.dispatchEvent(new FocusEvent('focusin', { bubbles: true })))
      expect(rail().style.opacity).toBe('1')
      act(() => viewport.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
      expect(rail().style.opacity).toBe('0')
    })

    it('leaves the thumb hidden for focus that did not come from the keyboard', () => {
      const { viewport, rail } = render({ reveal: 'hover' })
      vi.spyOn(viewport, 'matches').mockReturnValue(false)
      act(() => viewport.dispatchEvent(new FocusEvent('focusin', { bubbles: true })))
      expect(rail().style.opacity).toBe('0')
    })

    it("keeps the thumb's geometry", () => {
      const { viewport, thumb } = render({ reveal: 'hover' })
      enter(viewport)
      expect(thumb().className).toContain('w-[6px]')
      expect(thumb().className).toContain('right-[4px]')
      // 300 / 1200 of a 292px track, never under 48.
      expect(thumb().style.height).toBe('73px')
      expect(thumb().style.top).toBe('4px')
    })
  })

  it('puts viewportClassName on the element that scrolls', () => {
    const { viewport } = render({ viewportClassName: 'fade-ends' })
    expect(viewport.className).toContain('fade-ends')
    expect(viewport.className).toContain('overflow-y-auto')
  })
})
