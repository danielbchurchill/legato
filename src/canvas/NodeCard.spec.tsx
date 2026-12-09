// @vitest-environment jsdom
//
// Legato v4 (#635): the map's card. Its actions gain play outward and path
// between two, drawn disabled until they work (W07), and "details" with a
// chevron opens the details panel. With the panel open there's no card: the
// panel shows the selection.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeShellLayout } from '../shell/layout'
import { DetailsPanelOpenContext } from '../panels/details/detailsPanelContext'
import type { GraphNode } from './useGraphData'
import { NodeCard } from './NodeCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ALBUM = { id: 2, type: 'release', title: 'Dylan Moss Live', subtitle: 'Dylan Moss' } as unknown as GraphNode
const playback = { playNode: vi.fn(), playAlbum: vi.fn(), playTracks: vi.fn(), queueBusy: false }

let root: Root | null = null
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, json: async () => null })),
  )
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function render(panelOpen: boolean, onOpenDetails = vi.fn()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root!.render(
      createElement(
        DetailsPanelOpenContext.Provider,
        { value: panelOpen },
        createElement(NodeCard, {
          renderer: null,
          node: ALBUM,
          nodeKey: 'n2',
          layout: computeShellLayout(1440, 900, { leftOpen: false, rightOpen: panelOpen }),
          onOpenDetails,
          playback,
        }),
      ),
    ),
  )
  return container
}

describe('the node card', () => {
  it('leads with play, add and favourite, then play outward and path between two, disabled with their tooltips', () => {
    const container = render(false)
    const labels = [...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())
    expect(labels).toEqual([
      'play',
      'Add album to playlist',
      'Add to favourites',
      'Play outward from here',
      'Path from here to another node',
      'details',
    ])
    const outward = container.querySelector<HTMLButtonElement>('[aria-label="Play outward from here"]')!
    const path = container.querySelector<HTMLButtonElement>('[aria-label="Path from here to another node"]')!
    expect(outward.disabled && path.disabled).toBe(true)
    // In a tooltip's wrapper, which takes the pointer while the button can't.
    expect(outward.parentElement!.className).toContain('inline-flex')
  })

  it('opens the details panel from "details", which ends in a chevron', () => {
    const onOpenDetails = vi.fn()
    const container = render(false, onOpenDetails)
    const details = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'details')!
    expect(details.querySelector('svg')).not.toBeNull()
    act(() => details.click())
    expect(onOpenDetails).toHaveBeenCalledOnce()
  })

  it('draws nothing while the details panel is open', () => {
    const container = render(true)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.textContent).toBe('')
  })
})
