import { describe, expect, it } from 'vitest'
import { aboutLeft, HOLD_MS, TimeLeft, WARM_UP_MS, WINDOW_MS } from './timeLeft'

// #586: the line under add music's copying bar.

const MB = 1_000_000

describe('TimeLeft', () => {
  it('says nothing until the copy has run long enough to go on', () => {
    const left = new TimeLeft()
    expect(left.sample(0, 100 * MB, 0)).toBeNull()
    expect(left.sample(1 * MB, 100 * MB, 1000)).toBeNull()
    expect(left.sample(5 * MB, 100 * MB, WARM_UP_MS - 1)).toBeNull()
    expect(left.sample(6 * MB, 100 * MB, WARM_UP_MS)).not.toBeNull()
  })

  it("goes by the last several seconds' rate, not the first file's", () => {
    const left = new TimeLeft()
    // A first file at 10 MB/s, then the rest at 1 MB/s.
    let done = 0
    for (let s = 0; s <= 3; s++) left.sample((done = s * 10 * MB), 1000 * MB, s * 1000)
    let line: string | null = null
    for (let s = 4; s <= 30; s++) line = left.sample((done += MB), 1000 * MB, s * 1000)
    // 57 MB sent, 943 MB to go at 1 MB/s: about 16 min, where the whole
    // run's average (1.9 MB/s) would say about 8.
    expect(done).toBe(57 * MB)
    expect(line).toBe('about 16 min left')
  })

  it('holds a line for a few seconds rather than changing it with every event', () => {
    const left = new TimeLeft()
    for (let s = 1; s <= 6; s++) left.sample(s * MB, 300 * MB, s * 1000)
    const first = left.sample(7 * MB, 300 * MB, 7000)
    expect(first).toBe('about 5 min left')
    // Then the rate doubles: the line waits out its hold before following.
    let t = 7000
    let done = 7 * MB
    const seen: (string | null)[] = []
    while (t < 7000 + HOLD_MS + WINDOW_MS) {
      t += 200
      done += 0.4 * MB
      seen.push(left.sample(done, 300 * MB, t))
    }
    const changes = seen.filter((line, i) => line !== (i === 0 ? first : seen[i - 1]))
    expect(seen.slice(0, HOLD_MS / 200 - 1).every((line) => line === first)).toBe(true)
    expect(changes.length).toBeLessThanOrEqual(Math.ceil(WINDOW_MS / HOLD_MS) + 1)
    expect(seen.at(-1)).toBe('about 2 min left')
  })

  it('says nothing once everything is sent', () => {
    const left = new TimeLeft()
    for (let s = 0; s <= 8; s++) left.sample(s * MB, 9 * MB, s * 1000)
    expect(left.sample(9 * MB, 9 * MB, 9000)).toBeNull()
  })
})

describe('aboutLeft', () => {
  it('reads in minutes, and in hours past one', () => {
    const seconds = [20, 90, 4 * 60 + 10, 59 * 60, 80 * 60 + 70, 2 * 3600 + 60]
    expect(seconds.map(aboutLeft)).toEqual([
      'less than a minute left',
      'about 2 min left',
      'about 4 min left',
      'about 59 min left',
      'about 1 hr 20 min left',
      'about 2 hr left',
    ])
  })
})
