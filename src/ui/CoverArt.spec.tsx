// @vitest-environment jsdom
//
// Legato v4 (#633): a person without a picture gets no circle at all.
// absent="none" draws nothing while the picture loads and nothing after a
// 404, and the picture once it's there. jsdom loads no images, so the
// load and the 404 are dispatched by hand.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CoverArt } from './CoverArt'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function render(absent?: 'wash' | 'none') {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(<CoverArt nodeId={42} size="thumb" radius="round" className="size-[28px]" absent={absent} />))
  const img = () => container.querySelector('img')
  const load = () => act(() => img()!.dispatchEvent(new Event('load')))
  const notFound = () => act(() => img()!.dispatchEvent(new Event('error')))
  return { container, img, load, notFound }
}

/** Anything a person would see: an element that takes room on the page. */
const drawn = (container: HTMLElement) => [...container.querySelectorAll('*')].filter((el) => !el.closest('.hidden'))

describe('CoverArt absent="none"', () => {
  it('draws nothing while the picture loads, though it asks for it', () => {
    const { container, img } = render('none')
    expect(img()?.getAttribute('src')).toContain('/nodes/42/cover?size=thumb')
    expect(drawn(container)).toEqual([])
    expect(container.querySelector('.rounded-full')).toBeNull()
  })

  it('draws nothing after a 404, and looks no further into it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const { container, notFound } = render('none')
    notFound()
    expect(container.innerHTML).toBe('')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('draws the round picture, at its size, once it has loaded', () => {
    const { container, img, load } = render('none')
    load()
    const frame = img()!.parentElement!
    expect(frame.className).toContain('rounded-full')
    expect(frame.className).toContain('size-[28px]')
    expect(frame.classList.contains('hidden')).toBe(false)
    expect(img()!.className).toContain('opacity-100')
    expect(drawn(container).length).toBeGreaterThan(0)
  })
})

describe('CoverArt by default', () => {
  it('still draws the quiet wash for a 404', () => {
    const { container, notFound } = render()
    notFound()
    const wash = container.firstElementChild as HTMLElement
    expect(wash.className).toContain('bg-[var(--color-wash-2)]')
    expect(wash.className).toContain('rounded-full')
  })

  it('draws its frame while the picture loads', () => {
    const { img } = render()
    expect(img()!.parentElement!.className).toContain('rounded-full')
  })
})
