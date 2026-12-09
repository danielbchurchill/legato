// The listening trail (#639): plays oldest to newest with the playing track
// as its head, hidden tracks skipped, alpha in equal steps from 15% to 95%,
// and the pill's name and count for each scope.
import { describe, expect, it } from 'vitest'
import type { HistoryPlay, HistorySession } from '../panels/historyData'
import { TRAIL_NEWEST_ALPHA, TRAIL_OLDEST_ALPHA, segmentAlphas, trailLine, trailName, trailNodes, trailSummary } from './MapTrail'

const play = (id: number, recordingNodeId: number, startedAt: string): HistoryPlay => ({
  id,
  recordingNodeId,
  fileId: id,
  title: `t${recordingNodeId}`,
  artistTitle: null,
  releaseNodeId: null,
  coverHash: null,
  startedAt,
  playCount: 1,
})

// As the server sends them: sessions newest first, each one's plays newest first.
const sessions: HistorySession[] = [
  {
    id: '2026-12-08T02:00:00.000Z',
    startedAt: '2026-12-08T02:00:00.000Z',
    endedAt: '2026-12-08T02:20:00.000Z',
    durationMs: 1_200_000,
    plays: [play(5, 50, '2026-12-08T02:10:00.000Z'), play(4, 40, '2026-12-08T02:00:00.000Z')],
  },
  {
    id: '2026-12-07T20:00:00.000Z',
    startedAt: '2026-12-07T20:00:00.000Z',
    endedAt: '2026-12-07T20:30:00.000Z',
    durationMs: 1_800_000,
    plays: [play(3, 30, '2026-12-07T20:20:00.000Z'), play(2, 20, '2026-12-07T20:10:00.000Z'), play(1, 10, '2026-12-07T20:00:00.000Z')],
  },
]

describe('the tracks it runs through', () => {
  it('goes oldest to newest, across sessions', () => {
    expect(trailNodes(sessions, null)).toEqual([10, 20, 30, 40, 50])
  })

  it('ends at the playing track, which is its head', () => {
    expect(trailNodes(sessions, 60)).toEqual([10, 20, 30, 40, 50, 60])
    // A play counted part way through is already the last.
    expect(trailNodes(sessions, 50)).toEqual([10, 20, 30, 40, 50])
  })

  it('skips a track the map isn’t drawing, and a track heard twice running', () => {
    expect(trailLine([10, 20, 20, 30, 40, 30], (id) => id !== 40)).toEqual([10, 20, 30])
  })
})

describe('its alpha', () => {
  it('runs from 15% to 95% in equal steps', () => {
    const alphas = segmentAlphas(5)
    expect(alphas[0]).toBeCloseTo(TRAIL_OLDEST_ALPHA)
    expect(alphas[4]).toBeCloseTo(TRAIL_NEWEST_ALPHA)
    const steps = alphas.slice(1).map((a, i) => a - alphas[i]!)
    for (const step of steps) expect(step).toBeCloseTo(0.2)
  })

  it('is all newest with one segment, and nothing with none', () => {
    expect(segmentAlphas(1)).toEqual([TRAIL_NEWEST_ALPHA])
    expect(segmentAlphas(0)).toEqual([])
  })
})

describe('its pill', () => {
  // 9:30 pm on Dec 7 in New York is 02:30 UTC on Dec 8.
  const now = new Date('2026-12-08T02:30:00.000Z')

  it('counts every play in the scope and how long they ran', () => {
    expect(trailSummary('week', sessions, now).count).toBe('5 tracks · 50:00')
    expect(trailSummary('session', sessions.slice(0, 1), now).count).toBe('2 tracks · 20:00')
    expect(trailSummary('today', [], now).count).toBe('0 tracks · 0:00')
  })

  it('names today’s and this week’s', () => {
    expect(trailName('today', sessions[0]!, now)).toBe('Today’s trail')
    expect(trailName('week', sessions[0]!, now)).toBe('This week’s trail')
  })

  it('names a session as History does', () => {
    const tonight = { ...sessions[0]!, startedAt: new Date(now.getTime() - 20 * 60_000).toISOString() }
    const name = trailName('session', tonight, now)
    expect(name).toMatch(/^(Tonight|This (morning|afternoon))’s trail$/)
    expect(trailName('session', null, now)).toBe('This session’s trail')
    const old = { ...sessions[0]!, startedAt: '2026-11-20T20:00:00.000Z' }
    expect(trailName('session', old, now, 'en-US')).toMatch(/^The trail of \w+day, Nov 2\d$/)
  })
})
