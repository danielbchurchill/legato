import { describe, expect, it } from 'vitest'
import { sourceLabel, sourceLine } from './queueSource'

describe('"Playing from …"', () => {
  it("names an artist's queue for the artist (#357)", () => {
    expect(sourceLabel({ kind: 'artist', nodeId: 1, name: 'Dylan Moss' }, 'Dylan Moss Live', new Map())).toBe('Dylan Moss')
  })

  it('names the rest as before: the album, the playlist, the shuffled library, or nothing', () => {
    expect(sourceLabel({ kind: 'release', nodeId: 2 }, 'Dylan Moss Live', new Map())).toBe('Dylan Moss Live')
    expect(sourceLabel({ kind: 'playlist', playlistId: 7 }, null, new Map([[7, 'Road trip']]))).toBe('Road trip')
    expect(sourceLabel({ kind: 'library' }, null, new Map())).toBe('your library, shuffled')
    expect(sourceLabel(null, 'Dylan Moss Live', new Map())).toBeNull()
  })
})

describe('a replayed session (#642)', () => {
  // 9 pm on Tuesday 8 December, in the device's own zone.
  const now = new Date(2026, 11, 8, 21, 30)
  const at = (days: number, hour: number) => new Date(2026, 11, 8 - days, hour, 5).toISOString()

  it('reads after "Playing from" as the session, by when it was', () => {
    expect(sourceLabel({ kind: 'session', sessionId: at(0, 20) }, null, new Map(), now)).toBe("tonight's session")
    expect(sourceLabel({ kind: 'session', sessionId: at(1, 19) }, null, new Map(), now)).toBe("yesterday evening's session")
    // An older one by its date, in the locale given.
    expect(sourceLabel({ kind: 'session', sessionId: at(6, 10) }, null, new Map(), now, 'en-US')).toBe('the session on Wednesday, Dec 2')
    expect(sourceLabel({ kind: 'session', sessionId: at(6, 10) }, null, new Map(), now, 'en-GB')).toBe('the session on Wednesday 2 Dec')
  })

  it('is up next\'s whole line as "replaying …", and every other source "playing from …"', () => {
    expect(sourceLine({ kind: 'session', sessionId: at(0, 20) }, null, new Map(), now)).toBe('replaying tonight')
    expect(sourceLine({ kind: 'session', sessionId: at(0, 14) }, null, new Map(), now)).toBe('replaying this afternoon')
    expect(sourceLine({ kind: 'session', sessionId: at(1, 9) }, null, new Map(), now)).toBe('replaying yesterday morning')
    expect(sourceLine({ kind: 'session', sessionId: at(6, 10) }, null, new Map(), now, 'en-US')).toBe('replaying Wednesday, Dec 2')
    expect(sourceLine({ kind: 'release', nodeId: 2 }, 'Highway 61 Revisited', new Map(), now)).toBe('playing from Highway 61 Revisited')
    expect(sourceLine({ kind: 'library' }, null, new Map(), now)).toBe('playing from your library, shuffled')
    expect(sourceLine(null, 'Highway 61 Revisited', new Map(), now)).toBeNull()
  })
})

describe("the map's own queues (#640)", () => {
  const outward = { kind: 'outward', nodeId: 3, name: 'Highway 61 Revisited', reach: 'links' } as const
  const path = { kind: 'path', from: 3, to: 4, fromName: 'Highway 61 Revisited', toName: 'Full Moon Fever' } as const

  it('reads after "Playing from" as what they are', () => {
    expect(sourceLabel(outward, 'Blonde on Blonde', new Map())).toBe('Highway 61 Revisited and outward')
    expect(sourceLabel(path, null, new Map())).toBe('the path from Highway 61 Revisited to Full Moon Fever')
    expect(sourceLabel({ kind: 'selection', count: 21 }, null, new Map())).toBe('a selection of 21')
  })

  it("is up next's whole line, outward as the board writes it", () => {
    expect(sourceLine(outward, 'Blonde on Blonde', new Map())).toBe('outward from Highway 61 Revisited')
    expect(sourceLine(path, null, new Map())).toBe('playing the path from Highway 61 Revisited to Full Moon Fever')
    expect(sourceLine({ kind: 'selection', count: 21 }, null, new Map())).toBe('playing from a selection of 21')
  })
})
