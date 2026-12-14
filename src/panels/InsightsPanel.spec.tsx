// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { GraphEdge, GraphNode } from '../canvas/useGraphData'
import { TouchLayoutContext } from '../ui/touchLayout'
import { InsightsPanel } from './InsightsPanel'
import type { Insights, ReadyInsights } from './insightsData'
import { mapDraws, personRoles } from './mapShow'
import { getPath, resetPathForTest } from '../canvas/pathBetween'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ref = (id: number, title: string, type = 'artist') => ({ id, title, type })
const beatles = ref(1, 'The Beatles')
const wilburys = ref(2, 'Traveling Wilburys')
const harrison = ref(3, 'George Harrison')
const petty = ref(5, 'Tom Petty')

/** A library with Bridges, a path and an artist to rediscover to say, and
 * nothing for every other card. */
function ready(overrides: Partial<ReadyInsights> = {}): ReadyInsights {
  return {
    state: 'ready',
    web: { artists: 5, connected: 4, largest: 4, groups: 1 },
    bridges: [
      { person: harrison, roles: ['member', 'producer'], artists: [beatles, wilburys], total: 2, ownRecords: true, focus: [3, 1, 2, 99] },
    ],
    sharedPeople: [],
    sharedLabels: [],
    bandFamilies: [],
    mostConnected: [],
    islands: null,
    recordedTogether: [],
    soundsAlike: [],
    pathSuggestion: null,
    rediscover: [{ artist: wilburys, plays: 7, lastPlayed: '2026-01-10T20:00:00Z', focus: [2] }],
    waiting: { albums: [], total: 0 },
    shape: { decades: [], undated: 0, labels: [] },
    careers: [],
    ...overrides,
  }
}

let answer: Insights
let path: unknown
const roots: Root[] = []

beforeEach(() => {
  // Tooltips ask about reduced motion.
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      static CLOSED = 3
      readyState = 0
      close() {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const { pathname } = new URL(url)
      const body = pathname.endsWith('/insights') ? answer : pathname.endsWith('/insights/artists') ? [beatles, petty, harrison] : { path }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

/** The panel, with the nodes in `onMap` on the map, or `nodes` and
 * `edges` as the map's graph, and the map options in `settings`. */
// The map draws a person while a role of theirs is shown, and every role
// starts off (#592, mapShow.ts), so a case about a hidden producer says so
// only to be plain about it.
const producersHidden = { showProducers: 'false' }
const producersShown = { showProducers: 'true' }

async function render(
  options: {
    onMap?: number[]
    nodes?: { id: number; type: string }[]
    edges?: [from: number, to: number, type?: string][]
    settings?: Record<string, string>
    phone?: boolean
  } = {},
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  const onOpenNode = vi.fn()
  const onShowOnMap = vi.fn()
  const nodes = options.nodes ?? (options.onMap ?? [1, 2, 3, 10]).map((id) => ({ id, type: 'artist' }))
  const graph: GraphData = {
    nodes: [],
    edges: (options.edges ?? []).map(([from, to, type], i) => ({ id: i + 1, from_node: from, to_node: to, type: type ?? 'performed_by' }) as GraphEdge),
    loading: false,
    refetch: async () => {},
    byId: new Map(nodes.map((node) => [node.id, node as unknown as GraphNode])),
  }
  const drawsNode = (node: { id: number; type: string }) => mapDraws(options.settings ?? {}, node, personRoles(graph.edges))
  const wrap = (child: ReactNode) =>
    createElement(
      GraphDataContext.Provider,
      { value: graph },
      createElement(TouchLayoutContext.Provider, { value: options.phone ?? false }, child),
    )
  await act(async () => root.render(wrap(createElement(InsightsPanel, { onOpenNode, onShowOnMap, drawsNode, phone: options.phone }))))
  // The fetches and what they set.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return { container, onOpenNode, onShowOnMap }
}

const section = (container: HTMLElement, title: string) => container.querySelector<HTMLElement>(`section[aria-label="${title}"]`)
const button = (scope: HTMLElement, text: string) => [...scope.querySelectorAll('button')].find((b) => b.textContent === text)!

describe('InsightsPanel', () => {
  it('says one plain line, and nothing else, for a library with nothing scanned', async () => {
    answer = { state: 'empty' }
    const { container } = await render()
    expect(container.textContent).toContain('Insights appear here once your library is scanned')
    expect(container.querySelectorAll('section')).toHaveLength(0)
  })

  it('draws the cards with something to say, and leaves out the rest', async () => {
    answer = ready()
    const { container } = await render()
    expect(section(container, 'Bridges')).not.toBeNull()
    expect(section(container, 'Rediscover')).not.toBeNull()
    for (const empty of ['Shared labels', 'Band families', 'Islands', 'Sounds alike', 'Waiting for you', 'How are these connected?']) {
      expect(section(container, empty)).toBeNull()
    }
  })

  it('says why each pair sounds alike: the genres they share and the years both are from (#678)', async () => {
    const pair = (a: ReturnType<typeof ref>, b: ReturnType<typeof ref>, genres: string[], years: [number, number] | null) => ({
      artists: [a, b] as [typeof a, typeof b],
      score: 0.5,
      genres,
      years,
      shared: genres,
      focus: [a.id, b.id],
    })
    answer = ready({
      soundsAlike: [
        pair(ref(20, 'Joy Division'), ref(21, 'Bauhaus'), ['post-punk', 'gothic rock'], [1979, 1983]),
        pair(ref(22, 'Nick Drake'), ref(23, 'Vashti Bunyan'), ['folk'], [1970, 1979]),
        pair(ref(24, 'Miles Davis'), ref(25, 'John Coltrane'), ['jazz', 'modal jazz'], null),
      ],
    })
    const { container } = await render()
    const alike = section(container, 'Sounds alike')!
    const rows = [...alike.querySelectorAll('li')].map((li) => li.textContent)
    expect(rows[0]).toContain('Joy Division and Bauhaus')
    expect(rows[0]).toContain('both post-punk and gothic rock · both 1979–83')
    expect(rows[1]).toContain('both folk · both 1970s')
    expect(rows[2]).toContain('both jazz and modal jazz')
    expect(rows[2]).not.toContain('·')
    // The years never break across a line, as "1979–" over "83".
    const years = [...alike.querySelectorAll('li')][0]!.querySelector('span.whitespace-nowrap')
    expect(years?.textContent).toBe('both 1979–83')
  })

  it('says each bridge in a sentence, with what the person is to them', async () => {
    answer = ready()
    const { container } = await render()
    const bridges = section(container, 'Bridges')!
    expect(bridges.textContent).toContain('George Harrison links The Beatles and Traveling Wilburys')
    expect(bridges.textContent).toContain('member, producer · has records of their own')
  })

  it('opens a name in the details panel', async () => {
    answer = ready()
    const { container, onOpenNode } = await render()
    act(() => button(section(container, 'Bridges')!, 'Traveling Wilburys').click())
    expect(onOpenNode).toHaveBeenCalledWith(2)
  })

  it("lights a row's nodes on the map, leaving out what the map doesn't draw", async () => {
    answer = ready()
    const { container, onShowOnMap } = await render({ onMap: [1, 2, 3] })
    act(() => section(container, 'Bridges')!.querySelector<HTMLButtonElement>('button[aria-label="Show on map"]')!.click())
    expect(onShowOnMap).toHaveBeenCalledWith([3, 1, 2])
  })

  it('has no map button for a row with nothing on the map', async () => {
    answer = ready()
    const { container } = await render({ onMap: [] })
    expect(section(container, 'Bridges')!.querySelector('button[aria-label="Show on map"]')).toBeNull()
  })

  it('opens with how much of the library is one web', async () => {
    answer = ready()
    const { container } = await render()
    expect(container.textContent).toContain('4 of your 5 artists connect to each other through the people and tracks they share.')
  })

  it('says it is still working while the first recompute runs', async () => {
    answer = ready({ state: 'pending', bridges: [] })
    const { container } = await render()
    expect(container.textContent).toContain('Working out how your library connects')
    expect(section(container, 'Rediscover')).not.toBeNull()
  })

  // #672: they're History's now, where they follow plays as they land.
  it('has no Most played or On repeat, even from a server that still sends them', async () => {
    answer = ready({
      mostPlayed: { artists: [], albums: [], tracks: [{ node: ref(10, 'Handle with Care', 'recording'), plays: 7, by: wilburys, focus: [10] }] },
      onRepeat: [{ node: ref(10, 'Handle with Care', 'recording'), plays: 4, by: wilburys, focus: [10] }],
    } as Partial<ReadyInsights>)
    const { container } = await render()
    expect(section(container, 'Most played')).toBeNull()
    expect(section(container, 'On repeat')).toBeNull()
  })

  it('walks the suggested path, each step named, and lights it on the phone’s map', async () => {
    answer = ready({ pathSuggestion: { from: petty, to: beatles } })
    path = {
      nodes: [petty, wilburys, harrison, beatles],
      links: [
        { kind: 'group', artistFirst: true, weight: 1 },
        { kind: 'member', artistFirst: true, weight: 1 },
        { kind: 'group', artistFirst: true, weight: 1 },
      ],
      focus: [5, 2, 3, 1],
    }
    const { container, onShowOnMap } = await render({ phone: true })
    const card = section(container, 'How are these connected?')!
    expect(card.querySelector('ol')!.textContent).toBe(
      'Tom Pettyis a member ofTraveling Wilburyshas as a memberGeorge Harrisonis a member ofThe Beatles',
    )
    act(() => card.querySelector<HTMLButtonElement>('button[aria-label="Show the way on the map"]')!.click())
    expect(onShowOnMap).toHaveBeenCalledWith([2, 3, 1])
    expect(getPath()).toBeNull()
  })

  it("draws the map's own path between the two on the desktop (#640)", async () => {
    resetPathForTest()
    answer = ready({ pathSuggestion: { from: petty, to: beatles } })
    path = {
      nodes: [petty, wilburys, harrison, beatles],
      links: [
        { kind: 'group', artistFirst: true, weight: 1 },
        { kind: 'member', artistFirst: true, weight: 1 },
        { kind: 'group', artistFirst: true, weight: 1 },
      ],
      focus: [5, 2, 3, 1],
    }
    const { container, onShowOnMap } = await render()
    const card = section(container, 'How are these connected?')!
    act(() => card.querySelector<HTMLButtonElement>('button[aria-label="Show the way on the map"]')!.click())
    // The map's path, asked for by its ends, which "show on map" carries
    // so the map knows the set for its path and frames that instead.
    expect(getPath()).toMatchObject({ from: petty.id, to: beatles.id })
    expect(onShowOnMap).toHaveBeenCalledWith([petty.id, beatles.id, 2, 3])
    resetPathForTest()
  })

  // The path card's map button lights the way on the phone; on the
  // desktop it draws the map's own path between two (#640), below.
  describe('a path through a node the map leaves out (#482)', () => {
    // Harbour Lights was produced by Mara Quinn, who produced Velvet
    // Signals, on the label Iron Coast Records with Paper Towers. Tracks 11
    // and 12 tie each artist to the producer; albums 21 and 22 put each
    // record on the label.
    const harbour = ref(71, 'Harbour Lights')
    const quinn = ref(75, 'Mara Quinn', 'credit')
    const velvet = ref(78, 'Velvet Signals')
    const ironCoast = ref(81, 'Iron Coast Records', 'label')
    const towers = ref(84, 'Paper Towers')
    const throughBoth = {
      nodes: [harbour, quinn, velvet, ironCoast, towers],
      links: [
        { kind: 'producer', artistFirst: true, weight: 7 },
        { kind: 'producer', artistFirst: false, weight: 7 },
        { kind: 'label', artistFirst: true, weight: 2 },
        { kind: 'label', artistFirst: false, weight: 2 },
      ],
      focus: [71, 75, 78, 81, 84, 11, 12, 21, 22],
    }
    // The map's graph: no label has a place on it, and Mara Quinn has one,
    // drawn while producers are shown.
    const map = {
      nodes: [
        { id: 71, type: 'artist' },
        { id: 75, type: 'credit' },
        { id: 78, type: 'artist' },
        { id: 84, type: 'artist' },
        { id: 11, type: 'recording' },
        { id: 12, type: 'recording' },
        { id: 13, type: 'recording' },
        { id: 21, type: 'release' },
        { id: 22, type: 'release' },
      ],
      edges: [
        [11, 71],
        [11, 75, 'produced_by'],
        [12, 78],
        [12, 75, 'produced_by'],
        [12, 21, 'appears_on'],
        [13, 84],
        [13, 22, 'appears_on'],
      ] as [number, number, string?][],
    }
    const card = (container: HTMLElement) => section(container, 'How are these connected?')!
    const show = (container: HTMLElement) =>
      act(() => card(container).querySelector<HTMLButtonElement>('button[aria-label="Show the way on the map"]')!.click())

    it('leaves the steps through a hidden producer and a label unlit, and says which', async () => {
      answer = ready({ pathSuggestion: { from: harbour, to: towers } })
      path = throughBoth
      const { container, onShowOnMap } = await render({ ...map, settings: producersHidden, phone: true })
      expect(card(container).textContent).toContain(
        "The map doesn't draw Mara Quinn, producer, or Iron Coast Records, label, so those parts of the way aren't lit.",
      )
      show(container)
      // The three artists, with neither producer track nor either album:
      // each would end at a step the map doesn't draw.
      expect(onShowOnMap).toHaveBeenCalledWith([71, 78, 84])
    })

    it('leaves a step through a label unlit, and names it', async () => {
      answer = ready({ pathSuggestion: { from: velvet, to: towers } })
      path = {
        nodes: [velvet, ironCoast, towers],
        links: throughBoth.links.slice(2),
        focus: [78, 81, 84, 21, 22],
      }
      const { container, onShowOnMap } = await render({ ...map, settings: producersShown, phone: true })
      expect(card(container).textContent).toContain("The map doesn't draw Iron Coast Records, label, so that part of the way isn't lit.")
      // The label opens its details like any other name.
      act(() => button(card(container), 'Iron Coast Records').click())
      show(container)
      expect(onShowOnMap).toHaveBeenCalledWith([78, 84])
    })

    it('lights the producer step like any other once producers are shown', async () => {
      answer = ready({ pathSuggestion: { from: harbour, to: velvet } })
      path = { nodes: [harbour, quinn, velvet], links: throughBoth.links.slice(0, 2), focus: [71, 75, 78, 11, 12] }
      const { container, onShowOnMap } = await render({ ...map, settings: producersShown, phone: true })
      expect(card(container).textContent).not.toContain("The map doesn't draw")
      show(container)
      // Each step's track: the one joined to both of its ends.
      expect(onShowOnMap).toHaveBeenCalledWith([71, 75, 78, 11, 12])
    })

    // #592: a person is drawn while any role they hold is shown.
    it('lights a person with two roles while one of them is shown, and names them hidden with both off', async () => {
      answer = ready({ pathSuggestion: { from: harbour, to: velvet } })
      path = {
        nodes: [harbour, quinn, velvet],
        links: [
          { kind: 'producer', artistFirst: true, weight: 1 },
          { kind: 'engineer', artistFirst: false, weight: 1 },
        ],
        focus: [71, 75, 78, 11, 12],
      }
      const twoRoles = {
        ...map,
        edges: map.edges.map(([from, to, type]): [number, number, string?] =>
          from === 12 && to === 75 ? [from, to, 'engineered_by'] : [from, to, type],
        ),
      }
      const engineersOnly = await render({ ...twoRoles, settings: { showProducers: 'false', showEngineers: 'true' }, phone: true })
      expect(card(engineersOnly.container).textContent).not.toContain("The map doesn't draw")
      show(engineersOnly.container)
      expect(engineersOnly.onShowOnMap).toHaveBeenCalledWith([71, 75, 78, 11, 12])

      const neither = await render({ ...twoRoles, settings: { showMixers: 'true' }, phone: true })
      expect(card(neither.container).textContent).toContain("The map doesn't draw Mara Quinn, producer, engineer, so that part of the way isn't lit.")
      show(neither.container)
      expect(neither.onShowOnMap).toHaveBeenCalledWith([71, 78])
    })

    it('names a hidden producer on the phone too, as a pill', async () => {
      answer = ready({ pathSuggestion: { from: harbour, to: velvet } })
      path = { nodes: [harbour, quinn, velvet], links: throughBoth.links.slice(0, 2), focus: [71, 75, 78, 11, 12] }
      const { container } = await render({ ...map, settings: producersHidden, phone: true })
      expect(card(container).textContent).toContain("The map doesn't draw Mara Quinn, producer, so that part of the way isn't lit.")
      const names = [...card(container).querySelectorAll('p button')].filter((b) => b.textContent === 'Mara Quinn')
      expect(names).toHaveLength(1)
      expect(names[0]!.className).toContain('touch-target')
    })
  })

  describe('rows with witness tracks (#504)', () => {
    // Mara Quinn produced Harbour Lights (track 11) and Velvet Signals
    // (track 12). Ana Ruiz produced Paper Towers (track 13) and arranged
    // Static Birds (track 14): the map has a line for an arranger since
    // #592, as for every role.
    // Harbour Lights and Velvet Signals are on track 15 together, and Iron
    // Coast Records put out an album each by Velvet Signals (21) and Paper
    // Towers (22).
    const harbour = ref(71, 'Harbour Lights')
    const quinn = ref(75, 'Mara Quinn', 'credit')
    const velvet = ref(78, 'Velvet Signals')
    const ironCoast = ref(81, 'Iron Coast Records', 'label')
    const towers = ref(84, 'Paper Towers')
    const statics = ref(86, 'Static Birds')
    const ruiz = ref(90, 'Ana Ruiz', 'credit')
    const map = {
      nodes: [
        ...[71, 78, 84, 86].map((id) => ({ id, type: 'artist' })),
        ...[75, 90].map((id) => ({ id, type: 'credit' })),
        ...[11, 12, 13, 14, 15].map((id) => ({ id, type: 'recording' })),
        ...[21, 22].map((id) => ({ id, type: 'release' })),
      ],
      edges: [
        [11, 71],
        [11, 75, 'produced_by'],
        [12, 78],
        [12, 75, 'produced_by'],
        [12, 21, 'appears_on'],
        [13, 84],
        [13, 90, 'produced_by'],
        [13, 22, 'appears_on'],
        [14, 86],
        [14, 90, 'arranged_by'],
        [15, 71],
        [15, 78],
      ] as [number, number, string?][],
    }
    const rows = ready({
      bridges: [
        { person: quinn, roles: ['producer'], artists: [harbour, velvet], total: 2, ownRecords: false, focus: [75, 71, 78, 11, 12] },
        {
          person: ruiz,
          roles: ['producer', 'arranger'],
          artists: [towers, statics],
          total: 2,
          ownRecords: false,
          focus: [90, 84, 86, 13, 14],
        },
      ],
      sharedPeople: [{ artists: [harbour, velvet], people: [{ person: quinn, roles: ['producer'] }], focus: [71, 78, 75, 11, 12] }],
      sharedLabels: [{ label: ironCoast, artists: [velvet, towers], total: 2, albums: 2, focus: [78, 84, 21, 22] }],
      recordedTogether: [{ artists: [harbour, velvet], tracks: 1, focus: [71, 78, 15] }],
    })
    const rowMapButton = (container: HTMLElement, title: string, text: string) =>
      [...section(container, title)!.querySelectorAll('li')]
        .find((li) => li.textContent!.includes(text))!
        .querySelector<HTMLButtonElement>('button[aria-label="Show on map"]')
    const showRow = (container: HTMLElement, title: string, text: string) => act(() => rowMapButton(container, title, text)!.click())

    it('lights a bridge through a hidden producer as its artists, with no track hanging off either', async () => {
      answer = rows
      const { container, onShowOnMap } = await render({ ...map, settings: producersHidden })
      showRow(container, 'Bridges', 'Mara Quinn links')
      expect(onShowOnMap).toHaveBeenLastCalledWith([71, 78])
      showRow(container, 'Bridges', 'Ana Ruiz links')
      expect(onShowOnMap).toHaveBeenLastCalledWith([84, 86])
    })

    it("lights a bridge's tracks once producers are shown, an arranger's with them", async () => {
      answer = rows
      const { container, onShowOnMap } = await render({ ...map, settings: producersShown })
      showRow(container, 'Bridges', 'Mara Quinn links')
      expect(onShowOnMap).toHaveBeenLastCalledWith([75, 71, 78, 11, 12])
      // Track 13 ties Ana Ruiz to Paper Towers, and track 14, which she
      // arranged, ties her to Static Birds.
      showRow(container, 'Bridges', 'Ana Ruiz links')
      expect(onShowOnMap).toHaveBeenLastCalledWith([90, 84, 86, 13, 14])
    })

    it('lights shared producers by the same rule', async () => {
      answer = rows
      const hidden = await render({ ...map, settings: producersHidden })
      showRow(hidden.container, 'Shared producers', 'share Mara Quinn')
      expect(hidden.onShowOnMap).toHaveBeenLastCalledWith([71, 78])
      const shown = await render({ ...map, settings: producersShown })
      showRow(shown.container, 'Shared producers', 'share Mara Quinn')
      expect(shown.onShowOnMap).toHaveBeenLastCalledWith([71, 78, 75, 11, 12])
    })

    it("lights a shared label's artists, and neither album, since the map never draws a label", async () => {
      answer = rows
      const { container, onShowOnMap } = await render({ ...map, settings: producersShown })
      showRow(container, 'Shared labels', 'Iron Coast Records')
      expect(onShowOnMap).toHaveBeenLastCalledWith([78, 84])
    })

    it('lights the track two artists are on together, and nothing once artists are hidden', async () => {
      answer = rows
      const shown = await render(map)
      showRow(shown.container, 'Recorded together', 'are on a track together')
      expect(shown.onShowOnMap).toHaveBeenLastCalledWith([71, 78, 15])
      // The track alone would tie nothing the map draws.
      const hidden = await render({ ...map, settings: { showArtists: 'false' } })
      expect(rowMapButton(hidden.container, 'Recorded together', 'are on a track together')).toBeNull()
    })

    const throughArranger = {
      nodes: [statics, ruiz, towers],
      links: [
        { kind: 'arranger', artistFirst: true, weight: 1 },
        { kind: 'producer', artistFirst: false, weight: 1 },
      ],
      focus: [86, 90, 84, 14, 13],
    }
    const card = (container: HTMLElement) => section(container, 'How are these connected?')!
    const show = (container: HTMLElement) =>
      act(() => card(container).querySelector<HTMLButtonElement>('button[aria-label="Show the way on the map"]')!.click())

    it('lights a step through an arranger the map draws like any other, and names nothing', async () => {
      answer = ready({ pathSuggestion: { from: statics, to: towers } })
      path = throughArranger
      const { container, onShowOnMap } = await render({ ...map, settings: producersShown, phone: true })
      expect(card(container).textContent).not.toContain("The map doesn't draw")
      show(container)
      // Every node of the way, and each step's track.
      expect(onShowOnMap).toHaveBeenCalledWith([86, 90, 84, 14, 13])
    })

    it('names only the node the map leaves out on a way through an arranger', async () => {
      answer = ready({ pathSuggestion: { from: statics, to: velvet } })
      path = {
        nodes: [statics, ruiz, towers, ironCoast, velvet],
        links: [
          ...throughArranger.links,
          { kind: 'label', artistFirst: true, weight: 1 },
          { kind: 'label', artistFirst: false, weight: 1 },
        ],
        focus: [86, 90, 84, 81, 78, 14, 13, 22, 21],
      }
      const { container, onShowOnMap } = await render({ ...map, settings: producersShown, phone: true })
      expect(card(container).textContent).toContain("The map doesn't draw Iron Coast Records, label, so that part of the way isn't lit.")
      show(container)
      expect(onShowOnMap).toHaveBeenCalledWith([86, 90, 84, 78, 14, 13])
    })

    // #592: Ana Ruiz is a producer and an arranger, and "others" covers
    // arrangers.
    it('draws a producer who also arranged while either role is shown', async () => {
      answer = ready({ pathSuggestion: { from: statics, to: towers } })
      path = throughArranger
      const { container, onShowOnMap } = await render({ ...map, settings: { showProducers: 'false', showOtherPeople: 'true' }, phone: true })
      expect(card(container).textContent).not.toContain("The map doesn't draw")
      show(container)
      expect(onShowOnMap).toHaveBeenCalledWith([86, 90, 84, 14, 13])
    })

    it('names an arranger the map hides by every role on the way', async () => {
      answer = ready({ pathSuggestion: { from: statics, to: towers } })
      path = throughArranger
      const { container, onShowOnMap } = await render({ ...map, settings: producersHidden, phone: true })
      const text = card(container).textContent
      expect(text).toContain("The map doesn't draw Ana Ruiz, arranger, producer, so that part of the way isn't lit.")
      show(container)
      expect(onShowOnMap).toHaveBeenCalledWith([86, 84])
    })
  })

  it('says so when nothing joins the two', async () => {
    answer = ready({ pathSuggestion: { from: petty, to: beatles } })
    path = null
    const { container } = await render()
    expect(section(container, 'How are these connected?')!.textContent).toContain('Nothing joins Tom Petty and The Beatles yet.')
  })

  it('draws each name as a pill a finger can take on the phone', async () => {
    answer = ready()
    const { container } = await render({ phone: true })
    expect(container.querySelector('h2')).toBeNull()
    expect(button(section(container, 'Bridges')!, 'George Harrison').className).toContain('touch-target')
  })
})
