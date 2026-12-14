import { describe, expect, it } from 'vitest'
import serverRoles from '../../server/src/creditRoles.ts?raw'
import { inGraph } from '../canvas/drawnNodes'
import { PEOPLE, ROLE_OF, SHOW, drawsPerson, isOn, mapDraws, personRoles, shownInGraph, shownRoles } from './mapShow'

// #592: which people the map shows, by role.

const edge = (from: number, to: number, type: string) => ({ from_node: from, to_node: to, type })

describe('the show chips (#592)', () => {
  it('starts a new map on artists, albums and tracks, with labels and every role off', () => {
    for (const kind of SHOW) expect(isOn({}, kind.key, kind.defaultOn), kind.key).toBe(kind.key !== 'showLabels')
    expect(SHOW.map((kind) => kind.label)).toEqual(['artists', 'albums', 'tracks', 'labels'])
    for (const role of PEOPLE) expect(isOn({}, role.key, role.defaultOn), role.key).toBe(false)
    expect(shownRoles({})).toEqual(new Set())
    expect(PEOPLE.map((role) => role.label)).toEqual(['producers', 'engineers', 'mixers', 'mastering', 'players', 'others'])
  })

  it('keeps each role its own saved setting', () => {
    expect(new Set(PEOPLE.map((role) => role.key)).size).toBe(6)
    expect(shownRoles({ showMixers: 'true', showPlayers: 'true', showProducers: 'false' })).toEqual(new Set(['showMixers', 'showPlayers']))
  })

  it('has a chip for every role the server credits people with, and each in one chip', () => {
    const credited = [...serverRoles.matchAll(/"(\w+)"/g)].map((m) => m[1]!)
    expect(credited.length).toBe(9)
    expect(new Set(ROLE_OF.keys())).toEqual(new Set(credited))
    expect(PEOPLE.flatMap((role) => role.edges)).toHaveLength(credited.length)
    expect(ROLE_OF.get('arranged_by')).toBe('showOtherPeople')
    expect(ROLE_OF.get('dj_mixed_by')).toBe('showOtherPeople')
    expect(ROLE_OF.get('performed_credit')).toBe('showPlayers')
  })
})

describe("each person's roles, from the graph's lines (#592)", () => {
  // Mara Quinn (75) produced track 11 and mixed track 12. Leo Park (92) only
  // plays. Harbour Lights (71) is an artist of yours who also produced 12.
  const edges = [
    edge(11, 71, 'performed_by'),
    edge(11, 75, 'produced_by'),
    edge(12, 75, 'mixed_by'),
    edge(12, 92, 'performed_credit'),
    edge(13, 75, 'produced_by'),
    edge(12, 71, 'produced_by'),
    edge(11, 21, 'appears_on'),
  ]
  const quinn = { id: 75, type: 'credit' }
  const park = { id: 92, type: 'credit' }
  const harbour = { id: 71, type: 'artist' }

  it('reads every role a person holds, once each, and nothing for a line that credits no one', () => {
    const roles = personRoles(edges)
    expect(roles.get(75)).toEqual(new Set(['showProducers', 'showMixers']))
    expect(roles.get(92)).toEqual(new Set(['showPlayers']))
    expect(roles.has(21)).toBe(false)
  })

  it('works them out once per fetch of the graph', () => {
    expect(personRoles(edges)).toBe(personRoles(edges))
    expect(personRoles([...edges])).not.toBe(personRoles(edges))
  })

  it('draws a person with two roles while either is on, and hides them only with both off', () => {
    const roles = personRoles(edges)
    expect(mapDraws({ showProducers: 'true' }, quinn, roles)).toBe(true)
    expect(mapDraws({ showMixers: 'true', showProducers: 'false' }, quinn, roles)).toBe(true)
    expect(mapDraws({ showProducers: 'false', showMixers: 'false', showPlayers: 'true' }, quinn, roles)).toBe(false)
    expect(mapDraws({}, quinn, roles)).toBe(false)
    expect(mapDraws({ showPlayers: 'true' }, park, roles)).toBe(true)
  })

  // #273: someone who is also an artist of yours is one artist node.
  it('draws an artist of yours who also produced by the artists chip, whatever the roles say', () => {
    const roles = personRoles(edges)
    expect(mapDraws({}, harbour, roles)).toBe(true)
    expect(mapDraws({ showProducers: 'true', showArtists: 'false' }, harbour, roles)).toBe(false)
  })

  it('never draws a person no line credits', () => {
    expect(drawsPerson(undefined, new Set(PEOPLE.map((role) => role.key)))).toBe(false)
  })

  // A hidden person is left out of the map's graph, and so out of its
  // physics, as hiding people always did.
  it("keeps a hidden person out of the map's graph, and every other node in", () => {
    const roles = personRoles(edges)
    const draws = (settings: Record<string, string>) => (id: number) => drawsPerson(roles.get(id), shownRoles(settings))
    expect(inGraph(quinn, draws({}))).toBe(false)
    expect(inGraph(quinn, draws({ showMixers: 'true' }))).toBe(true)
    expect(inGraph(park, draws({ showMixers: 'true' }))).toBe(false)
    expect(inGraph(harbour, draws({}))).toBe(true)
    expect(inGraph({ id: 11, type: 'recording' }, draws({}))).toBe(true)
  })
})

// #679: record labels are a kind the map can show, behind a chip of their
// own, and like a person a hidden one is out of the graph and its physics.
describe('record labels on the map (#679)', () => {
  const label = { id: 300, type: 'label' }

  it('draws a label while its chip is on, and only then', () => {
    const roles = personRoles([])
    expect(mapDraws({}, label, roles)).toBe(false)
    expect(mapDraws({ showLabels: 'true' }, label, roles)).toBe(true)
    expect(mapDraws({ showLabels: 'false' }, label, roles)).toBe(false)
  })

  it('takes a label into the graph only while its chip is on, apart from the roles', () => {
    expect(shownInGraph({})).toEqual(new Set())
    expect(shownInGraph({ showLabels: 'true', showMixers: 'true' })).toEqual(new Set(['showLabels', 'showMixers']))
    // The roles alone are still the roles: a label's chip draws no person.
    expect(shownRoles({ showLabels: 'true' })).toEqual(new Set())
    expect(drawsPerson(new Set(['showProducers']), shownInGraph({ showLabels: 'true' }))).toBe(false)
    const none = () => false
    expect(inGraph(label, none)).toBe(false)
    expect(inGraph(label, none, true)).toBe(true)
    expect(inGraph({ id: 1, type: 'artist' }, none, false)).toBe(true)
  })
})
