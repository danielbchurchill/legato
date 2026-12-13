import { describe, expect, it } from 'vitest'
import { TYPE_WORD, creditKindLine, creditRoles } from './nodeDetailsData'

/* #668: a credited node's kind line names what they did, most tracks first,
 * and says "credit" where nothing does. */
describe("a credit's kind line", () => {
  it('names their roles in the Words table nouns, most tracks first', () => {
    const lines = [
      { type: 'performed_credit', other: 1 },
      { type: 'performed_credit', other: 2 },
      { type: 'produced_by', other: 1 },
      // A track counts once for a role, however many lines say it.
      { type: 'produced_by', other: 1 },
    ]
    expect(creditRoles(lines)).toEqual(['player', 'producer'])
    expect(creditKindLine(creditRoles(lines))).toBe('player · producer')
  })

  it("breaks a tie in the Words table's order", () => {
    const lines = [
      { type: 'mixed_by', other: 1 },
      { type: 'engineered_by', other: 1 },
      { type: 'produced_by', other: 1 },
    ]
    expect(creditKindLine(creditRoles(lines))).toBe('producer · engineer · mixer')
  })

  it('reads only the lines that credit a role', () => {
    expect(
      creditRoles([
        { type: 'performed_by', other: 1 },
        { type: 'appears_on', other: 2 },
        { type: 'mastered_by', other: 3 },
      ]),
    ).toEqual(['mastering engineer'])
  })

  it('says "credit" where no role is known, and never "producer" or "person"', () => {
    expect(creditKindLine(creditRoles([]))).toBe('credit')
    expect(TYPE_WORD.credit).toBe('credit')
  })
})
