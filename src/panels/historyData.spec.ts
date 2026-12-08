import { describe, expect, it } from 'vitest'
import {
  formatPlayClock,
  formatPlayTime,
  lowerName,
  mergeNewest,
  replayOrder,
  sessionIsLive,
  sessionName,
  sessionSummary,
  type HistorySession,
} from './historyData'

// Times in the device's own zone, as the names are. Anything written in a
// locale names one, so it reads the same on every machine whatever its LANG:
// en-US for a 12-hour clock, en-GB for a 24-hour one. ICU puts a narrow
// no-break space (U+202F) between a time and its day period.
const NNBSP = '\u202f'
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute)
const iso = (day: number, hour: number, minute = 0) => at(day, hour, minute).toISOString()

function session(id: string, plays: [recordingNodeId: number, title: string][], endedAt = id, durationMs = 0): HistorySession {
  return {
    id,
    startedAt: id,
    endedAt,
    durationMs,
    plays: plays.map(([recordingNodeId, title], i) => ({
      id: i + 1,
      recordingNodeId,
      fileId: recordingNodeId,
      title,
      artistTitle: null,
      releaseNodeId: null,
      coverHash: null,
      startedAt: id,
      playCount: 1,
    })),
  }
}

describe("a session's name, by when it started", () => {
  const evening = at(8, 21, 30)

  it('today: this morning, this afternoon, tonight', () => {
    expect(sessionName(iso(8, 9), evening)).toBe('This morning')
    expect(sessionName(iso(8, 12), evening)).toBe('This afternoon')
    expect(sessionName(iso(8, 16, 59), evening)).toBe('This afternoon')
    expect(sessionName(iso(8, 17), evening)).toBe('Tonight')
  })

  it("tonight runs on past midnight, and is yesterday evening's by the morning", () => {
    expect(sessionName(iso(9, 1), at(9, 1, 30))).toBe('Tonight')
    expect(sessionName(iso(8, 22), at(9, 1, 30))).toBe('Tonight')
    expect(sessionName(iso(9, 1), at(9, 10))).toBe('Yesterday evening')
    expect(sessionName(iso(9, 5), at(9, 10))).toBe('This morning')
  })

  it('yesterday by its part of the day, then the date, in the locale given', () => {
    expect(sessionName(iso(7, 19), evening)).toBe('Yesterday evening')
    expect(sessionName(iso(7, 10), evening)).toBe('Yesterday morning')
    expect(sessionName(iso(7, 14), evening)).toBe('Yesterday afternoon')
    expect(sessionName(iso(2, 19), evening, 'en-US')).toBe('Wednesday, Dec 2')
    expect(sessionName(iso(2, 19), evening, 'en-GB')).toBe('Wednesday 2 Dec')
    // Another year's date says its year.
    expect(sessionName(new Date(2025, 5, 1, 12).toISOString(), evening, 'en-US')).toBe('Sunday, Jun 1, 2025')
    expect(sessionName(new Date(2025, 5, 1, 12).toISOString(), evening, 'en-GB')).toBe('Sunday, 1 Jun 2025')
  })

  it('lowercase as a label, keeping a date as it is', () => {
    expect(lowerName('Tonight')).toBe('tonight')
    expect(lowerName('Yesterday evening')).toBe('yesterday evening')
    expect(lowerName('Wednesday, Dec 2')).toBe('Wednesday, Dec 2')
  })
})

describe('times, in the locale given', () => {
  it("a row's time leaves out the day period", () => {
    expect(formatPlayTime(iso(8, 21, 42), 'en-US')).toBe('9:42')
    expect(formatPlayTime(iso(8, 21, 42), 'en-GB')).toBe('21:42')
    expect(formatPlayTime('not a time', 'en-US')).toBe('')
  })

  it("a summary's keeps it, lowercased, in the locale's own form", () => {
    expect(formatPlayClock(iso(8, 20, 58), 'en-US')).toBe(`8:58${NNBSP}pm`)
    expect(formatPlayClock(iso(8, 20, 58), 'en-GB')).toBe('20:58')
    // Canadian English writes the period with dots, already lowercase, and
    // keeps them.
    expect(formatPlayClock(iso(8, 20, 58), 'en-CA')).toBe(`8:58${NNBSP}p.m.`)
    expect(formatPlayClock('not a time', 'en-US')).toBe('')
  })

  it('"10 tracks · 44:18 · since 8:58 pm" while it can still grow, "from" after', () => {
    const plays = Array.from({ length: 10 }, (_, i): [number, string] => [i + 1, `Track ${i + 1}`])
    const tonight = session(iso(8, 20, 58), plays, iso(8, 21, 46), 44 * 60_000 + 18_000)
    expect(sessionSummary(tonight)).toBe('10 tracks · 44:18')
    expect(sessionSummary(tonight, { when: true, now: at(8, 22), locale: 'en-US' })).toBe(`10 tracks · 44:18 · since 8:58${NNBSP}pm`)
    expect(sessionSummary(tonight, { when: true, now: at(8, 22), locale: 'en-GB' })).toBe('10 tracks · 44:18 · since 20:58')
    expect(sessionSummary(tonight, { when: true, now: at(8, 23), locale: 'en-US' })).toBe(`10 tracks · 44:18 · from 8:58${NNBSP}pm`)
    expect(sessionIsLive(tonight, at(8, 22, 15))).toBe(true)
    expect(sessionIsLive(tonight, at(8, 22, 16))).toBe(false)
  })
})

describe('replay', () => {
  it('queues the plays in the order they were heard, a track heard twice twice', () => {
    // Newest first, as the server sends them.
    const s = session(iso(8, 21), [
      [3, 'Idiot Wind'],
      [1, 'Tombstone Blues'],
      [2, 'Like a Rolling Stone'],
      [1, 'Tombstone Blues'],
    ])
    expect(replayOrder(s)).toEqual([
      { id: 1, title: 'Tombstone Blues' },
      { id: 2, title: 'Like a Rolling Stone' },
      { id: 1, title: 'Tombstone Blues' },
      { id: 3, title: 'Idiot Wind' },
    ])
  })
})

describe('a play landing', () => {
  const older = session(iso(7, 19), [[1, 'a']])
  const tonight = session(iso(8, 21), [[2, 'b']])

  it('replaces the newest session when the play joined it', () => {
    const grown = session(iso(8, 21), [
      [3, 'c'],
      [2, 'b'],
    ])
    expect(mergeNewest([tonight, older], grown)).toEqual([grown, older])
  })

  it('goes first when it started a session of its own', () => {
    expect(mergeNewest([older], tonight)).toEqual([tonight, older])
    expect(mergeNewest(null, tonight)).toEqual([tonight])
  })
})
