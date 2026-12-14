import { describe, expect, it } from 'vitest'
import { labelTotals, labelTotalsLine } from './labelTotals'

// #679: what a record label put out, from the graph's lines.

const line = (from: number, to: number, type: string) => ({ from_node: from, to_node: to, type })

describe("a label's totals (#679)", () => {
  // Iron Coast (70) put out tracks 11 and 12 on album 21 and track 13 on
  // album 22. Track 13 is also on a compilation (23), which the map doesn't
  // file it under. Saltmarsh (71) put out track 14, on no album.
  const edges = [
    line(11, 21, 'appears_on'),
    line(12, 21, 'appears_on'),
    line(13, 22, 'appears_on'),
    line(13, 23, 'appears_on'),
    line(11, 70, 'released_on'),
    line(12, 70, 'released_on'),
    line(13, 70, 'released_on'),
    line(14, 71, 'released_on'),
    line(11, 1, 'performed_by'),
  ]

  it('counts its tracks and the albums the map files them under', () => {
    expect(labelTotals(edges, 70)).toEqual({ albums: 2, tracks: 3 })
    expect(labelTotalsLine(labelTotals(edges, 70))).toBe('2 albums · 3 tracks')
  })

  it('leaves out albums when none are known, and says nothing put out for a label with no lines', () => {
    expect(labelTotalsLine(labelTotals(edges, 71))).toBe('1 track')
    expect(labelTotals(edges, 99)).toEqual({ albums: 0, tracks: 0 })
  })

  it('works them out once per fetch of the graph', () => {
    const first = labelTotals(edges, 70)
    expect(labelTotals(edges, 70)).toBe(first)
    expect(labelTotals([...edges], 70)).not.toBe(first)
  })
})
