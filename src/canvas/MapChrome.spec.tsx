// @vitest-environment jsdom
//
// The map options popover closes on a press outside it. A modal dialog it
// opens, like Tidy map's confirmation (#638), is drawn on <body>, outside the
// popover, and closing the popover under it took the dialog with it: a real
// press on its "Tidy map" closed everything and tidied nothing.
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MapToolbar } from './MapChrome'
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

function Toolbar() {
  const [open, setOpen] = useState(true)
  return createElement(MapToolbar, {
    onZoomIn: () => undefined,
    onZoomOut: () => undefined,
    onFit: () => undefined,
    options: createElement(TidyMapButton),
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

  it('still closes on a press anywhere else', () => {
    render()
    press(document.body)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(popover()).toBeNull()
  })
})
