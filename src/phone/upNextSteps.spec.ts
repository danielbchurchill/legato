import { describe, expect, it } from 'vitest'
import type { OutwardStep } from '../canvas/outward'
import { slotShift, stepHeads, targetAt } from './upNextSteps'

const step = (n: number): OutwardStep => ({ step: n, words: `step ${n}` }) as OutwardStep

describe("play outward's step headers", () => {
  it("heads each step at its first track, and a track queued by hand doesn't start one", () => {
    const stepOf = new Map([
      [1, step(1)],
      [2, step(1)],
      [3, step(2)],
      [5, step(2)],
    ])
    const heads = stepHeads([1, 2, 3, 4, 5].map((id) => ({ recordingNodeId: id })), stepOf)
    expect(heads.map((h) => h?.step ?? null)).toEqual([1, null, 2, null, null])
    expect(stepHeads([{ recordingNodeId: 1 }], null)).toEqual([null])
  })
})

describe('moving a held row among rows a header sits between', () => {
  // Rows 52px apart, with a 30px header before rows 2 and 4.
  const tops = [0, 52, 134, 186, 268]

  it('lands where its top is nearest a row', () => {
    expect(targetAt(tops, 0, 0)).toBe(0)
    expect(targetAt(tops, 0, 60)).toBe(1)
    expect(targetAt(tops, 0, 120)).toBe(2)
    expect(targetAt(tops, 4, -100)).toBe(3)
    expect(targetAt(tops, 4, -900)).toBe(0)
    expect(targetAt(tops, 0, 900)).toBe(4)
  })

  it("moves each row between into its neighbour's place, across a header", () => {
    // Held from 0 over 2: rows 1 and 2 step up into rows 0's and 1's places.
    expect([0, 1, 2, 3, 4].map((i) => slotShift(tops, i, 0, 2))).toEqual([0, -52, -82, 0, 0])
    // Held from 4 over 2: rows 2 and 3 step down.
    expect([0, 1, 2, 3, 4].map((i) => slotShift(tops, i, 4, 2))).toEqual([0, 0, 52, 82, 0])
  })

  it('matches even spacing when no header sits between rows', () => {
    const even = [0, 52, 104, 156]
    expect(targetAt(even, 1, 52 * 2)).toBe(3)
    expect([0, 1, 2, 3].map((i) => slotShift(even, i, 1, 3))).toEqual([0, 0, -52, -52])
  })
})
