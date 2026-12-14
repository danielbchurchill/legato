// @vitest-environment jsdom
//
// Legato v4 (#635): the map's card. Its actions gain play outward and path
// between two (#640), and "details" with a chevron opens the details panel.
// With the panel open there's no card: the panel shows the selection.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeShellLayout } from '../shell/layout'
import { DetailsPanelOpenContext } from '../panels/details/detailsPanelContext'
import type { GraphNode } from './useGraphData'
import { NodeCard } from './NodeCard'
import { GraphDataContext, type GraphData } from './graphContext'
import { resetPlacementsForTest } from './placed'
import { getPathPick, resetPathForTest } from './pathBetween'
import { startOutward } from './outward'

vi.mock('./outward', async (original) => ({ ...(await original<typeof import('./outward')>()), startOutward: vi.fn(async () => true) }))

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

function render(panelOpen: boolean, onOpenDetails = vi.fn(), graph?: GraphData, node: GraphNode = ALBUM) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const card = createElement(
    DetailsPanelOpenContext.Provider,
    { value: panelOpen },
    createElement(NodeCard, {
      renderer: null,
      node,
      nodeKey: `n${node.id}`,
      layout: computeShellLayout(1440, 900, { leftOpen: false, rightOpen: panelOpen }),
      onOpenDetails,
      playback,
    }),
  )
  act(() => root!.render(graph ? createElement(GraphDataContext.Provider, { value: graph }, card) : card))
  return container
}

/* The library's graph, with the album dropped into place by hand or not. */
function graph(placed: boolean): GraphData {
  const nodes = [{ ...ALBUM, placed: placed ? 1 : 0 }]
  return { nodes, edges: [], loading: false, refetch: async () => {}, byId: new Map(nodes.map((n) => [n.id, n])) }
}

// #668: a credit, and the map's lines that credit them: two tracks
// produced, one played on.
const CREDIT = { id: 5, type: 'credit', title: 'Mara Quill', subtitle: null, cover_hash: null } as unknown as GraphNode
const line = (id: number, from: number, type: string) => ({
  id,
  from_node: from,
  to_node: 5,
  type,
  source: 'tags',
  label: null,
  note: null,
})
function creditGraph(): GraphData {
  const nodes = [CREDIT]
  const edges = [line(1, 3, 'produced_by'), line(2, 4, 'produced_by'), line(3, 3, 'performed_credit'), line(4, 3, 'performed_by')]
  return { nodes, edges, loading: false, refetch: async () => {}, byId: new Map(nodes.map((n) => [n.id, n])) } as unknown as GraphData
}
const kindOf = (container: HTMLElement) => container.querySelector('[role="dialog"] .text-small')?.textContent

describe("a credit's kind line (#668)", () => {
  it('names their roles from the lines the map holds, most tracks first', () => {
    const container = render(false, vi.fn(), creditGraph(), CREDIT)
    expect(kindOf(container)).toBe('producer · player')
  })

  it('says "credit" where no line names a role, never "producer"', () => {
    const container = render(false, vi.fn(), undefined, CREDIT)
    expect(kindOf(container)).toBe('credit')
  })
})

// #668: the card draws no picture for a credit without one of their own,
// rather than a wash where a 404 was.
describe("a credit's picture (#668)", () => {
  const cover = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="dialog"] .size-\\[96px\\]')

  it('has none for a credit with no picture', () => {
    const container = render(false, vi.fn(), creditGraph(), CREDIT)
    expect(cover(container)).toBeNull()
    expect(container.querySelector('[role="dialog"] img')).toBeNull()
    expect(container.textContent).toContain('Mara Quill')
  })

  it('draws a round one for a credit with a picture of their own', () => {
    const container = render(false, vi.fn(), creditGraph(), { ...CREDIT, cover_hash: 'abc123' } as GraphNode)
    expect(cover(container)!.className).toContain('rounded-full')
  })

  // #679: a record label never has art, so its card has no picture.
  it('has none for a record label', () => {
    const label = { id: 9, type: 'label', title: 'Iron Coast Records', subtitle: null, cover_hash: null } as unknown as GraphNode
    const container = render(false, vi.fn(), creditGraph(), label)
    expect(cover(container)).toBeNull()
    expect(container.textContent).toContain('Iron Coast Records')
    // Play outward can't start from a label (the server answers 422
    // cannot_start), so the card doesn't offer it.
    expect(container.querySelector('button[aria-label="Play outward from here"]')).toBeNull()
  })

  it("still draws an album's cover", () => {
    const container = render(false, vi.fn(), undefined, { ...ALBUM, cover_hash: null } as GraphNode)
    expect(cover(container)).not.toBeNull()
  })
})

describe('the node card', () => {
  it('leads with play, add and favourite, then play outward and path between two', () => {
    const container = render(false)
    const labels = [...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())
    expect(labels).toEqual([
      'play',
      'Add album to playlist',
      'Add to favourites',
      'Play outward from here',
      'Path from here to another dot',
      'details',
    ])
    const outward = container.querySelector<HTMLButtonElement>('[aria-label="Play outward from here"]')!
    const path = container.querySelector<HTMLButtonElement>('[aria-label="Path from here to another dot"]')!
    expect(outward.disabled || path.disabled).toBe(false)
  })

  it('plays outward from here (#640)', async () => {
    const container = render(false)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Play outward from here"]')!.click())
    expect(startOutward).toHaveBeenCalledWith(2)
  })

  it('waits for a second dot after the branch, saying so in place of the summary, until pressed again (#640)', () => {
    resetPathForTest()
    const container = render(false)
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Path from here to another dot"]')!.click())
    expect(getPathPick()).toBe(2)
    expect(container.querySelector('[role="status"]')!.textContent).toBe('pick another dot')
    const stop = container.querySelector<HTMLButtonElement>('[aria-label="Stop picking a second dot"]')!
    expect(stop.getAttribute('aria-pressed')).toBe('true')
    act(() => stop.click())
    expect(getPathPick()).toBeNull()
    expect(container.querySelector('[role="status"]')).toBeNull()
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

  // #638: a node someone dragged into place gives it back to the layout
  // from here, the card having no menu.
  it("offers no pin for a node that isn't placed", () => {
    const container = render(false, vi.fn(), graph(false))
    expect(container.querySelector('[aria-label="Release placement"]')).toBeNull()
  })

  it('ends the actions with a pin that releases a placed node, before "details"', async () => {
    resetPlacementsForTest()
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, json: async () => null }))
    vi.stubGlobal('fetch', fetch)
    const container = render(false, vi.fn(), graph(true))
    const labels = [...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())
    expect(labels.slice(-3)).toEqual(['Path from here to another dot', 'Release placement', 'details'])
    const pin = container.querySelector<HTMLButtonElement>('[aria-label="Release placement"]')!
    expect(pin.querySelector('svg')).not.toBeNull()

    await act(async () => pin.click())
    const release = fetch.mock.calls.find(([url]) => url.endsWith('/layout/release'))!
    expect(release[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ ids: [2] }) })
    // Released here at once, so the pin goes.
    expect(container.querySelector('[aria-label="Release placement"]')).toBeNull()
    resetPlacementsForTest()
  })
})
