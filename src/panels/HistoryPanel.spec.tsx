// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { usePlayback } from '../playback/usePlayback'
import { HistoryPanel } from './HistoryPanel'
import { getMapModes, resetMapModesForTest } from '../canvas/mapModes'
import type { HistorySession, TopPlays, TopTrack } from './historyData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Playback = ReturnType<typeof usePlayback>

// Tuesday 8 December 2026, 9:30 pm, in the device's own zone. The panel
// writes its times in US English unless a case names another locale, so the
// spec reads the same on every machine whatever its LANG. ICU puts a narrow
// no-break space (U+202F) between a time and its day period.
const NOW = new Date(2026, 11, 8, 21, 30)
const NNBSP = '\u202f'
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString()

function play(id: number, recordingNodeId: number, title: string, startedAt: string, playCount = 1) {
  return {
    id,
    recordingNodeId,
    fileId: recordingNodeId,
    title,
    artistTitle: 'Bob Dylan',
    releaseNodeId: 50,
    coverHash: null,
    startedAt,
    playCount,
  }
}

const TONIGHT: HistorySession = {
  id: at(8, 20, 58),
  startedAt: at(8, 20, 58),
  endedAt: at(8, 21, 14),
  durationMs: 14 * 60_000,
  // Newest first.
  plays: [
    play(13, 3, 'Idiot Wind', at(8, 21, 8), 12),
    play(12, 2, 'Like a Rolling Stone', at(8, 21, 2), 58),
    play(11, 1, 'Tombstone Blues', at(8, 20, 58), 31),
  ],
}
const YESTERDAY: HistorySession = {
  id: at(7, 19, 0),
  startedAt: at(7, 19, 0),
  endedAt: at(7, 19, 8),
  durationMs: 8 * 60_000,
  plays: [play(9, 4, 'Wildflowers', at(7, 19, 4), 44), play(8, 5, 'No Children', at(7, 19, 0), 39)],
}

let sessions: HistorySession[]
let top: Record<string, TopTrack[]>
// #672: what /plays/top adds to every range's tracks.
let topMore: Partial<Omit<TopPlays, 'tracks'>>
let requests: string[]
const roots: Root[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  sessions = [TONIGHT, YESTERDAY]
  top = {}
  topMore = {}
  requests = []
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      static CLOSED = 3
      readyState = 0
      close() {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const { pathname, searchParams } = new URL(url)
      requests.push(`${pathname.replace(/^.*\/api\/v1/, '')}?${searchParams}`)
      let body: unknown = {}
      if (pathname.endsWith('/plays/history')) body = { sessions: searchParams.get('before') ? [] : sessions }
      else if (pathname.endsWith('/plays/top')) body = { tracks: top[searchParams.get('range') ?? ''] ?? [], ...topMore }
      else if (pathname.endsWith('/credits')) body = { tracks: [2, 3], people: [] }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

function fakePlayback(playing: number | null = null): Playback {
  return {
    queueBusy: false,
    status: { currentRecordingNodeId: playing },
    playNode: vi.fn(async () => undefined),
    playAlbum: vi.fn(async () => undefined),
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async () => undefined),
  } as unknown as Playback
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

async function render(playback = fakePlayback(), locale = 'en-US') {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  const onOpenNode = vi.fn()
  const onClose = vi.fn()
  act(() => root.render(createElement(HistoryPanel, { playback, onOpenNode, onClose, locale })))
  await settle()
  await settle()
  return { container, playback, onOpenNode, onClose }
}

const buttons = (scope: HTMLElement) => [...scope.querySelectorAll('button')]
const byText = (scope: HTMLElement, text: string) => buttons(scope).find((b) => b.textContent?.trim() === text)
const byLabel = (scope: HTMLElement, label: string) => buttons(scope).find((b) => b.getAttribute('aria-label') === label)

describe('History', () => {
  it('names the newest session by the time of day, with its plays newest first', async () => {
    const { container } = await render()
    const card = container.querySelector('h3')!
    expect(card.textContent).toBe('Tonight')
    expect(container.textContent).toContain(`3 tracks · 14:00 · since 8:58${NNBSP}pm`)
    const titles = [...container.querySelectorAll('li')].map((li) => li.querySelector('button[title]')?.textContent)
    expect(titles).toEqual(['Idiot Wind', 'Like a Rolling Stone', 'Tombstone Blues', 'Wildflowers', 'No Children'])
    // An older session is a lowercase label with its summary.
    const older = container.querySelector('section[aria-label="Yesterday evening"]')!
    expect(older.querySelector('h3')!.textContent).toBe('yesterday evening')
    expect(older.textContent).toContain('2 tracks · 8:00')
    // Each row's time and its play count.
    expect(container.querySelector('li')!.textContent!.trim()).toBe('9:08Idiot WindBob Dylan12')
  })

  it('writes its times in the locale it is given: a 24-hour clock in British English', async () => {
    const { container } = await render(fakePlayback(), 'en-GB')
    expect(container.textContent).toContain('3 tracks · 14:00 · since 20:58')
    expect(container.querySelector('li')!.textContent!.trim()).toBe('21:08Idiot WindBob Dylan12')
  })

  it('names the session by when it was, so this afternoon is not tonight', async () => {
    sessions = [{ ...TONIGHT, id: at(8, 14), startedAt: at(8, 14) }]
    const { container } = await render()
    expect(container.querySelector('h3')!.textContent).toBe('This afternoon')
  })

  it('replay queues the session in the order it was heard, from a session source', async () => {
    const { container, playback } = await render()
    await act(async () => byLabel(container, 'Replay tonight')!.click())
    expect(playback.playTracks).toHaveBeenCalledWith(
      [
        { id: 1, title: 'Tombstone Blues' },
        { id: 2, title: 'Like a Rolling Stone' },
        { id: 3, title: 'Idiot Wind' },
      ],
      0,
      { kind: 'session', sessionId: TONIGHT.id },
    )
  })

  it('a row plays its track, and its title opens the details', async () => {
    const { container, playback, onOpenNode } = await render()
    await act(async () => byLabel(container, 'Play Like a Rolling Stone')!.click())
    expect(playback.playNode).toHaveBeenCalledWith(2, 'Like a Rolling Stone')
    await act(async () => byText(container, 'Wildflowers')!.click())
    expect(onOpenNode).toHaveBeenCalledWith(4)
  })

  it("marks the playing track's row, its title in the accent", async () => {
    const { container } = await render(fakePlayback(2))
    const rows = [...container.querySelectorAll('li')]
    expect(rows[1]!.className).toContain('bg-[var(--color-wash-2)]')
    expect(rows[1]!.querySelector('button[title]')!.className).toContain('text-[var(--color-accent)]')
    expect(rows[0]!.className).not.toContain('bg-[var(--color-wash-2)]')
  })

  it('says nothing has been played, with no illustration, when nothing has', async () => {
    sessions = []
    const { container } = await render()
    expect(container.textContent).toContain('Nothing played yet')
    expect(container.textContent).toContain('Tracks you play collect here, with how often.')
    expect(container.querySelector('img, svg[aria-hidden="true"] + svg')).toBeNull()
    expect(container.querySelector('li')).toBeNull()
  })

  it('most played ranks tracks over 30 days, and over all time when asked', async () => {
    top = {
      '30d': [
        {
          recordingNodeId: 2,
          title: 'Like a Rolling Stone',
          artistTitle: 'Bob Dylan',
          releaseNodeId: 50,
          coverHash: null,
          playCount: 9,
          lastPlayedAt: null,
        },
      ],
      all: [
        {
          recordingNodeId: 2,
          title: 'Like a Rolling Stone',
          artistTitle: 'Bob Dylan',
          releaseNodeId: 50,
          coverHash: null,
          playCount: 58,
          lastPlayedAt: null,
        },
        {
          recordingNodeId: 4,
          title: 'Wildflowers',
          artistTitle: 'Tom Petty',
          releaseNodeId: 51,
          coverHash: null,
          playCount: 44,
          lastPlayedAt: null,
        },
      ],
    }
    const { container } = await render()
    await act(async () => byText(container, 'most played')!.click())
    await settle()
    expect(requests).toContain('/plays/top?range=30d&limit=50')
    expect([...container.querySelectorAll('li')].map((li) => li.textContent!.trim())).toEqual([
      expect.stringMatching(/^1.*Like a Rolling Stone.*9$/),
    ])
    await act(async () => byText(container, 'all time')!.click())
    await settle()
    expect([...container.querySelectorAll('li')].map((li) => li.textContent!.trim())).toEqual([
      expect.stringMatching(/^1.*Like a Rolling Stone.*58$/),
      expect.stringMatching(/^2.*Wildflowers.*44$/),
    ])
  })

  // #672: Insights' Most played and On repeat, moved here.
  it('leads with what is on repeat, then ranks artists, albums and tracks, each playing what it is', async () => {
    const track = (recordingNodeId: number, title: string, playCount: number): TopTrack => ({
      recordingNodeId,
      title,
      artistTitle: 'Bob Dylan',
      releaseNodeId: 50,
      coverHash: null,
      playCount,
      lastPlayedAt: null,
    })
    top = { '30d': [track(2, 'Like a Rolling Stone', 9)] }
    topMore = {
      onRepeat: [track(3, 'Idiot Wind', 4)],
      artists: [{ nodeId: 7, title: 'Bob Dylan', playCount: 12, lastPlayedAt: null }],
      albums: [{ nodeId: 50, title: 'Highway 61 Revisited', artistTitle: 'Bob Dylan', playCount: 11, lastPlayedAt: null }],
    }
    const { container, playback, onOpenNode } = await render()
    await act(async () => byText(container, 'most played')!.click())
    await settle()
    const sections = [...container.querySelectorAll('section')]
    expect(sections.map((section) => section.getAttribute('aria-label'))).toEqual(['On repeat', 'Artists', 'Albums', 'Tracks'])
    expect(sections.map((section) => section.querySelector('div')!.textContent)).toEqual([
      'on repeatlast 30 days',
      'artists',
      'albums',
      'tracks',
    ])
    // On repeat comes before the range it doesn't follow.
    expect(sections[0]!.compareDocumentPosition(byText(container, '30 days')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(sections.map((section) => [...section.querySelectorAll('li')].map((li) => li.textContent!.trim()))).toEqual([
      [expect.stringMatching(/^Idiot Wind.*4$/)],
      [expect.stringMatching(/^1Bob Dylan12$/)],
      [expect.stringMatching(/^1Highway 61 Revisited.*Bob Dylan.*11$/)],
      [expect.stringMatching(/^1.*Like a Rolling Stone.*9$/)],
    ])

    await act(async () => byLabel(sections[2]!, 'Play Highway 61 Revisited')!.click())
    expect(playback.playAlbum).toHaveBeenCalledWith(50)
    await act(async () => byLabel(sections[1]!, 'Play Bob Dylan')!.click())
    await settle()
    expect(playback.playTracks).toHaveBeenCalledWith(
      [
        { id: 2, title: '' },
        { id: 3, title: '' },
      ],
      0,
      { kind: 'artist', nodeId: 7, name: 'Bob Dylan' },
    )
    await act(async () => byText(sections[1]!, 'Bob Dylan')!.click())
    expect(onOpenNode).toHaveBeenCalledWith(7)
  })

  it('leaves on repeat out while nothing has three plays in the last 30 days', async () => {
    top = { '30d': [] }
    topMore = { onRepeat: [], artists: [], albums: [] }
    const { container } = await render()
    await act(async () => byText(container, 'most played')!.click())
    await settle()
    expect(container.querySelector('section[aria-label="On repeat"]')).toBeNull()
  })

  it('says a range had nothing played, and nothing at all as the empty state', async () => {
    sessions = []
    const { container } = await render()
    await act(async () => byText(container, 'most played')!.click())
    await settle()
    expect(container.textContent).toContain('Nothing played in the last 30 days.')
    await act(async () => byText(container, 'all time')!.click())
    await settle()
    expect(container.textContent).toContain('Nothing played yet')
  })

  it('closes from its header', async () => {
    const { container, onClose } = await render()
    await act(async () => byLabel(container, 'Close the panel')!.click())
    expect(onClose).toHaveBeenCalled()
  })
})

describe('the listening trail’s switch (#639)', () => {
  beforeEach(() => {
    localStorage.clear()
    resetMapModesForTest()
  })

  it('shows the newest session’s trail on the map, and hides it, as the toolbar’s T does', async () => {
    const { container } = await render()
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show tonight’s trail on the map"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    act(() => toggle.click())
    expect(getMapModes().mode.trail).toBe('session')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    act(() => toggle.click())
    expect(getMapModes().mode.trail).toBeNull()
  })
})
