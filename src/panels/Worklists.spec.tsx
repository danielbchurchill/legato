// @vitest-environment jsdom
//
// #667: Lookups to confirm searches MusicBrainz for each track and links each
// candidate's recording.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphNode } from '../canvas/useGraphData'
import { Worklist } from './Worklists'
import { DEFAULT_GAP_VIEW, type WorklistItem } from './healthData'
import type { WorklistKind } from '../shell/panels'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Call = { path: string; method: string; body: unknown }

const STUDIO = 'b84ee12a-09ef-421b-82de-0441a926375b'
const LIVE = '5b11f4ce-a62d-471e-81fc-a69a8278c7da'

let root: Root | null = null
let container: HTMLDivElement
let calls: Call[]
let worklist: WorklistItem[]
let candidates: unknown[]
let manualMatch: { status: number; body: unknown }
let graphNodes: GraphNode[]

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response

function flag(over: Partial<Extract<WorklistItem, { type: 'enrichment_flag' }>> = {}): WorklistItem {
  return {
    type: 'enrichment_flag',
    nodeId: 11,
    nodeTitle: 'Come Together',
    artist: 'The Beatles',
    album: 'Abbey Road',
    albumId: 5,
    note: 'ambiguous',
    updatedAt: '',
    ...over,
  }
}

beforeEach(() => {
  calls = []
  worklist = [flag()]
  candidates = []
  manualMatch = { status: 200, body: { nodeId: 11, mbid: STUDIO, merged: false } }
  graphNodes = []
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname, search } = new URL(url)
      const path = pathname.replace('/api/v1', '') + search
      const method = init?.method ?? 'GET'
      calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (path === '/hygiene/worklist') return json(worklist)
      if (path.startsWith('/hygiene/match-candidates/') && method === 'GET') return json(candidates)
      if (path.startsWith('/hygiene/manual-match/')) {
        return manualMatch.status === 204
          ? ({ ok: true, status: 204, json: async () => Promise.reject(new Error('no body')) } as unknown as Response)
          : json(manualMatch.body, manualMatch.status)
      }
      return json({})
    }),
  )
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  container.remove()
  vi.unstubAllGlobals()
})

const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)))

async function render(kind: WorklistKind, onFocusNode = vi.fn()) {
  const graph: GraphData = {
    nodes: graphNodes,
    edges: [],
    loading: false,
    refetch: async () => undefined,
    byId: new Map(graphNodes.map((n) => [n.id, n])),
  }
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <GraphDataContext.Provider value={graph}>
        <Worklist kind={kind} gapView={DEFAULT_GAP_VIEW} onGapViewChange={() => undefined} onFocusNode={onFocusNode} />
      </GraphDataContext.Provider>,
    ),
  )
  await settle()
  await settle()
  return { onFocusNode }
}

function button(name: string | RegExp): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) =>
    typeof name === 'string' ? b.textContent?.trim() === name : name.test(b.textContent ?? ''),
  )
  if (!found) throw new Error(`no button ${name}`)
  return found as HTMLButtonElement
}

const links = () => [...container.querySelectorAll('a')].map((a) => ({ text: a.textContent, href: a.getAttribute('href') }))

async function type(label: string, value: string) {
  const input = container.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('Lookups to confirm (#667)', () => {
  it("names the track's artist and album, and searches MusicBrainz's recordings for its title and artist", async () => {
    await render('enrichment')
    expect(container.textContent).toContain('The Beatles · Abbey Road')
    const search = links().find((l) => l.text === 'Search MusicBrainz')!
    const url = new URL(search.href!)
    expect(url.origin + url.pathname).toBe('https://musicbrainz.org/search')
    expect(url.searchParams.get('query')).toBe('recording:"Come Together" AND artist:"The Beatles"')
    expect(url.searchParams.get('type')).toBe('recording')
    for (const a of container.querySelectorAll('a')) expect(a.getAttribute('target')).toBe('_blank')
  })

  it("links each candidate that has an ID to its recording's page, beside its radio rather than in it", async () => {
    candidates = [
      { id: 1, mbid: STUDIO, release_title: 'Abbey Road', release_date: '1969-09-26', score: 0.9, duration_delta_ms: 1000 },
      { id: 2, mbid: LIVE, release_title: 'Live at the BBC', release_date: '1994', score: 0.6, duration_delta_ms: null },
      { id: 3, mbid: 'not-an-id', release_title: 'Bootleg', release_date: null, score: 0.4, duration_delta_ms: null },
    ]
    await render('enrichment')
    const pages = [...container.querySelectorAll('a')].filter((a) => a.textContent === 'MusicBrainz')
    expect(pages.map((a) => a.getAttribute('href'))).toEqual([
      `https://musicbrainz.org/recording/${STUDIO}`,
      `https://musicbrainz.org/recording/${LIVE}`,
    ])
    expect(pages.map((a) => a.getAttribute('aria-label'))).toEqual(['Open Abbey Road on MusicBrainz', 'Open Live at the BBC on MusicBrainz'])
    for (const radio of container.querySelectorAll('[role="radio"]')) expect(radio.querySelector('a')).toBeNull()
  })

  it("searches by the map's artist on a server from before #667", async () => {
    worklist = [flag({ artist: undefined, album: undefined, albumId: undefined, note: 'no MusicBrainz match found' })]
    graphNodes = [{ id: 11, type: 'recording', title: 'Come Together', subtitle: 'The Beatles' } as GraphNode]
    await render('enrichment')
    const search = links().find((l) => l.text === 'Search MusicBrainz')!
    expect(new URL(search.href!).searchParams.get('query')).toBe('recording:"Come Together" AND artist:"The Beatles"')
  })

  it('takes a pasted link when none of the candidates is it, and the row leaves once matched', async () => {
    candidates = [{ id: 1, mbid: STUDIO, release_title: 'Abbey Road', release_date: null, score: 0.9, duration_delta_ms: null }]
    await render('enrichment')
    await act(async () => button('paste its link').click())
    expect(container.querySelector('[role="radiogroup"]')).toBeNull()
    await act(async () => button('Back').click())
    expect(container.querySelector('[role="radiogroup"]')).not.toBeNull()

    await act(async () => button('paste its link').click())
    await type('MusicBrainz recording link or ID', `https://musicbrainz.org/recording/${LIVE}`)
    await act(async () => button('Match').click())
    await settle()
    expect(calls).toContainEqual({
      path: '/hygiene/manual-match/11',
      method: 'POST',
      body: { reference: `https://musicbrainz.org/recording/${LIVE}` },
    })
    expect(container.textContent).toContain('Nothing left to confirm.')
  })

  it("takes a server's 204 from before #667 as matched too", async () => {
    manualMatch = { status: 204, body: null }
    await render('enrichment')
    await type('MusicBrainz recording link or ID', STUDIO)
    await act(async () => button('Match').click())
    await settle()
    expect(container.textContent).toContain('Nothing left to confirm.')
  })

  it("shows the server's reason when a link doesn't match", async () => {
    manualMatch = { status: 422, body: { error: "That's a release link. Open the track on that release and paste its recording link." } }
    await render('enrichment')
    await type('MusicBrainz recording link or ID', `https://musicbrainz.org/release/${STUDIO}`)
    await act(async () => button('Match').click())
    await settle()
    expect(container.textContent).toContain("That's a release link.")
    expect(container.textContent).toContain('Come Together')
  })
})
