import { describe, expect, it } from 'vitest'
import serverLinks from '../../server/src/insights/links.ts?raw'
import serverRoles from '../../server/src/creditRoles.ts?raw'
import serverNodes from '../../server/src/routes/nodes.ts?raw'
import { RAIL_ITEMS, railOwner } from '../shell/panels'
import {
  alikeWords,
  cardsWithSomethingToSay,
  hiddenSteps,
  pathFocus,
  peakDecade,
  roleWords,
  stepWords,
  webLine,
  type ReadyInsights,
} from './insightsData'

describe('webLine', () => {
  it('says how much of the library is one web', () => {
    expect(webLine({ artists: 8, connected: 6, largest: 6, groups: 1 })).toBe(
      '6 of your 8 artists connect to each other through the people and tracks they share.',
    )
    expect(webLine({ artists: 8, connected: 8, largest: 8, groups: 1 })).toBe(
      'All 8 of your artists connect to each other through the people and tracks they share.',
    )
    expect(webLine({ artists: 29, connected: 25, largest: 21, groups: 3 })).toBe(
      '25 of your 29 artists connect through the people and tracks they share, in 3 separate webs. The biggest has 21.',
    )
  })

  it('says nothing is joined yet, and nothing for a library of one', () => {
    expect(webLine({ artists: 8, connected: 0, largest: 0, groups: 0 })).toContain('None of your 8 artists share anyone yet')
    expect(webLine({ artists: 1, connected: 0, largest: 0, groups: 0 })).toBeNull()
  })
})

describe('stepWords', () => {
  it('reads each step the way it is walked', () => {
    expect(stepWords({ kind: 'member', artistFirst: true, weight: 1 })).toBe('has as a member')
    expect(stepWords({ kind: 'member', artistFirst: false, weight: 1 })).toBe('is a member of')
    expect(stepWords({ kind: 'group', artistFirst: true, weight: 1 })).toBe('is a member of')
    expect(stepWords({ kind: 'producer', artistFirst: true, weight: 3 })).toBe('was produced by')
    expect(stepWords({ kind: 'producer', artistFirst: false, weight: 3 })).toBe('produced')
    expect(stepWords({ kind: 'with', artistFirst: true, weight: 1 })).toBe('is on a track with')
    expect(stepWords({ kind: 'with', artistFirst: false, weight: 2 })).toBe('is on 2 tracks with')
    expect(stepWords({ kind: 'label', artistFirst: true, weight: 1 })).toBe('is on the label')
    expect(stepWords({ kind: 'label', artistFirst: false, weight: 1 })).toBe('also put out')
  })
})

describe('hiddenSteps', () => {
  const ref = (id: number, title: string, type = 'artist') => ({ id, title, type })
  // Harbour Lights was conducted by Leo Park, who remixed Velvet Signals.
  const harbour = ref(71, 'Harbour Lights')
  const park = ref(92, 'Leo Park', 'credit')
  const velvet = ref(78, 'Velvet Signals')
  const path = {
    nodes: [harbour, park, velvet],
    links: [
      { kind: 'conductor' as const, artistFirst: true, weight: 1 },
      { kind: 'remixer' as const, artistFirst: false, weight: 1 },
    ],
    focus: [71, 92, 78],
  }

  // #592: the map has a line for every role, these included.
  it('names nothing on a way whose every node the map draws, a conductor and a remixer included', () => {
    expect(hiddenSteps(path, () => true)).toEqual([])
  })

  it('names a node the map leaves out once, by everything it is on the way', () => {
    expect(hiddenSteps(path, (id) => id !== 92)).toEqual([{ node: park, role: 'conductor, remixer' }])
    expect(hiddenSteps(path, (id) => id !== 78)).toEqual([{ node: velvet, role: 'artist' }])
  })

  it('lights a step through a conductor like any other', () => {
    // Track 1 is conducted by Leo Park and by Harbour Lights; track 2 was
    // remixed by him and is Velvet Signals'.
    const edges = [
      { from_node: 1, to_node: 71 },
      { from_node: 1, to_node: 92 },
      { from_node: 2, to_node: 92 },
      { from_node: 2, to_node: 78 },
    ]
    expect(pathFocus({ ...path, focus: [71, 92, 78, 1, 2] }, () => true, edges)).toEqual([71, 92, 78, 1, 2])
  })

  it("has a line on the map for every credit a step can come from", () => {
    // The map's edge types (server/src/routes/nodes.ts, with every role in
    // server/src/creditRoles.ts) and the credit edge each kind of step comes
    // from (server/src/insights/links.ts), read from the server's source so
    // the two can't drift apart.
    const listed = (source: string) => [...source.matchAll(/"(\w+)"/g)].map((m) => m[1])
    const drawn = new Set([...listed(serverNodes.match(/const EDGE_TYPES = \[([\s\S]*?)\];/)![1]!), ...listed(serverRoles)])
    expect(serverNodes).toContain('...CREDIT_ROLE_EDGES')
    const credits = [...serverLinks.match(/export const CREDIT_KINDS[^{]*\{([\s\S]*?)\};/)![1]!.matchAll(/(\w+): "(\w+)"/g)]
    expect(credits.length).toBeGreaterThan(0)
    expect(credits.filter(([, edge]) => !drawn.has(edge!)).map(([, , kind]) => kind)).toEqual([])
  })
})

describe('roleWords', () => {
  it('names roles in plain words', () => {
    expect(roleWords(['member', 'producer', 'performer'])).toBe('member, producer, session player')
  })
})

describe('peakDecade', () => {
  it('finds the decade with the most albums, and its share', () => {
    expect(
      peakDecade([
        { decade: 1960, albums: 2 },
        { decade: 1970, albums: 6 },
        { decade: 1990, albums: 2 },
      ]),
    ).toEqual({ decade: 1970, share: 0.6 })
    expect(peakDecade([])).toBeNull()
  })
})

describe('cardsWithSomethingToSay', () => {
  const empty: ReadyInsights = {
    state: 'ready',
    web: { artists: 0, connected: 0, largest: 0, groups: 0 },
    bridges: [],
    sharedPeople: [],
    sharedLabels: [],
    bandFamilies: [],
    mostConnected: [],
    islands: null,
    recordedTogether: [],
    soundsAlike: [],
    pathSuggestion: null,
    rediscover: [],
    waiting: { albums: [], total: 0 },
    shape: { decades: [{ decade: 1970, albums: 3 }], undated: 0, labels: [] },
    careers: [],
  }

  it('leaves out every card with nothing to say, a shape of one decade included', () => {
    expect(cardsWithSomethingToSay(empty)).toEqual([])
  })

  it('keeps the panel order', () => {
    const ref = { id: 1, title: 'A', type: 'artist' }
    const cards = cardsWithSomethingToSay({
      ...empty,
      islands: { artists: [ref], total: 1 },
      pathSuggestion: { from: ref, to: ref },
      bridges: [{ person: ref, roles: ['producer'], artists: [ref, ref], total: 2, ownRecords: false, focus: [1] }],
    })
    expect(cards).toEqual(['bridges', 'path', 'islands'])
  })

  it('draws Sounds alike from three good pairs, and not with fewer (#678)', () => {
    const pair = (a: number, b: number): ReadyInsights['soundsAlike'][number] => ({
      artists: [
        { id: a, title: `A${a}`, type: 'artist' },
        { id: b, title: `A${b}`, type: 'artist' },
      ],
      score: 0.5,
      genres: ['post-punk'],
      years: null,
      shared: ['post-punk'],
      focus: [a, b],
    })
    expect(cardsWithSomethingToSay({ ...empty, soundsAlike: [pair(1, 2), pair(3, 4)] })).toEqual([])
    expect(cardsWithSomethingToSay({ ...empty, soundsAlike: [pair(1, 2), pair(3, 4), pair(5, 6)] })).toEqual(['soundsAlike'])
  })
})

describe('alikeWords (#678)', () => {
  const row = { artists: [] as never, score: 0.5, shared: [], focus: [] }

  it('says the genres two artists share and the years both are from', () => {
    expect(alikeWords({ ...row, genres: ['post-punk', 'darkwave'], years: [1979, 1984] })).toBe('both post-punk and darkwave · both 1979–84')
    expect(alikeWords({ ...row, genres: ['folk'], years: [1970, 1970] })).toBe('both folk · both 1970')
    expect(alikeWords({ ...row, genres: ['folk'], years: [1970, 1979] })).toBe('both folk · both 1970s')
    expect(alikeWords({ ...row, genres: ['trip hop'], years: [1998, 2003] })).toBe('both trip hop · both 1998–2003')
    expect(alikeWords({ ...row, genres: ['modal jazz', 'jazz'], years: null })).toBe('both modal jazz and jazz')
  })

  it("says a server from before #678's list as it did", () => {
    expect(alikeWords({ ...row, shared: ['folk', '1970s'] })).toBe('both folk, 1970s')
    expect(alikeWords(row)).toBeUndefined()
  })
})

describe('the rail', () => {
  it('has Insights directly under Library health', () => {
    const ids = RAIL_ITEMS.map((item) => item.id)
    expect(ids.indexOf('insights')).toBe(ids.indexOf('health') + 1)
    expect(RAIL_ITEMS.find((item) => item.id === 'insights')).toEqual({ id: 'insights', icon: 'lightbulb', label: 'Insights' })
    expect(railOwner({ kind: 'insights' })).toBe('insights')
  })
})
