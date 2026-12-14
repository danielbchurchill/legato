import { describe, expect, it } from 'vitest'
import { GROUP_LIMIT, GROUP_ORDER, groupResults, paletteGroups, type Item } from './searchData'

const item = (kind: Item['kind'], id: number): Item => ({
  key: `${kind === 'playlist' ? 'p' : 'n'}${id}`,
  kind,
  id,
  title: `${kind} ${id}`,
})

// In the server's rank order (#463): artists, albums, tracks, producers,
// record labels (#679); then the playlists matched by name.
const ranked: Item[] = [
  item('artist', 1),
  item('artist', 2),
  item('release', 3),
  item('release', 4),
  item('recording', 5),
  item('recording', 6),
  item('credit', 7),
  item('credit', 8),
  item('label', 10),
  item('playlist', 9),
]

describe('search results, for the palette and the phone alike', () => {
  it('groups artists, albums, tracks, producers, labels, then playlists, on both', () => {
    expect(GROUP_ORDER).toEqual(['artist', 'release', 'recording', 'credit', 'label', 'playlist'])
  })

  it('takes the first row as the top result and groups the rest, producers apart from the artists', () => {
    const { top, groups } = groupResults(ranked, 'all')
    expect(top).toEqual(ranked[0])
    expect(groups.map((g) => [g.type, g.rows.map((r) => r.id)])).toEqual([
      ['artist', [2]],
      ['release', [3, 4]],
      ['recording', [5, 6]],
      ['credit', [7, 8]],
      ['label', [10]],
      ['playlist', [9]],
    ])
  })

  it('takes an exact match the server put first as the top result, whatever its kind', () => {
    const exact = item('credit', 10)
    const { top, groups } = groupResults([exact, ...ranked], 'all')
    expect(top).toBe(exact)
    expect(groups.find((g) => g.type === 'credit')!.rows.map((r) => r.id)).toEqual([7, 8])
    expect(groups.find((g) => g.type === 'artist')!.rows.map((r) => r.id)).toEqual([1, 2])
  })

  it('keeps each group to its limit', () => {
    const many = Array.from({ length: 20 }, (_, i) => item('recording', i + 1))
    const { top, groups } = groupResults(many, 'all', ['recording'])
    expect(top?.id).toBe(1)
    expect(groups[0].rows).toHaveLength(GROUP_LIMIT.recording)
    expect(groups[0].rows[0].id).toBe(2)
  })

  it('narrows to one kind under a filter, its best match the top result', () => {
    const { top, groups } = groupResults(ranked, 'release')
    expect(top?.id).toBe(3)
    expect(groups).toEqual([{ type: 'release', rows: [ranked[3]] }])
    const producers = groupResults(ranked, 'credit')
    expect(producers.top?.id).toBe(7)
    expect(producers.groups).toEqual([{ type: 'credit', rows: [ranked[7]] }])
  })

  it('finds nothing in nothing', () => {
    expect(groupResults([], 'all', ['artist'])).toEqual({ visible: [], top: null, groups: [{ type: 'artist', rows: [] }] })
  })
})

// Legato v4 (#641): the desktop palette has no filter chips, so a long
// group says how many there are and opens in place.
describe("the palette's groups", () => {
  const tracks: Item[] = Array.from({ length: 9 }, (_, i) => ({ key: `n${i + 1}`, kind: 'recording', id: i + 1, title: `Track ${i + 1}` }))

  it('cuts each group at its limit and says how many came back, the top result apart', () => {
    const [recording] = paletteGroups(tracks, tracks[0]!, new Set(), ['recording'])
    expect(recording!.rows).toHaveLength(GROUP_LIMIT.recording)
    expect(recording!.total).toBe(8)
    expect(recording!.rows).not.toContain(tracks[0])
  })

  it('shows every match of an expanded kind', () => {
    const [recording] = paletteGroups(tracks, tracks[0]!, new Set(['recording']), ['recording'])
    expect(recording!.rows.map((r) => r.id)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('says nothing more for a group under its limit', () => {
    const [artist] = paletteGroups(tracks, null, new Set(), ['artist'])
    expect(artist).toEqual({ type: 'artist', rows: [], total: 0 })
  })
})
