// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../ui/Toast'
import type { HistorySession } from '../panels/historyData'
import type { usePlayback } from '../playback/usePlayback'
import { getMapModes, resetMapModesForTest } from '../canvas/mapModes'
import { HistoryPage } from './HistoryPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Playback = ReturnType<typeof usePlayback>

const at = (h: number, m: number) => new Date(2026, 11, 8, h, m).toISOString()
const play = (id: number, title: string, startedAt: string, playCount = 1) => ({
  id: id * 10,
  recordingNodeId: id,
  fileId: id,
  title,
  artistTitle: 'Harbour Lights',
  releaseNodeId: 2,
  coverHash: null,
  startedAt,
  playCount,
})
const TONIGHT: HistorySession = {
  id: at(20, 58),
  startedAt: at(20, 58),
  endedAt: at(21, 50),
  durationMs: 2_658_000,
  plays: [play(3, 'Idle Wind', at(21, 42), 31), play(4, 'Tangled Rope', at(21, 36), 58), play(5, 'Shelter', at(20, 58), 12)],
}
const YESTERDAY: HistorySession = {
  id: at(-4, 0),
  startedAt: new Date(2026, 11, 7, 19, 0).toISOString(),
  endedAt: new Date(2026, 11, 7, 19, 30).toISOString(),
  durationMs: 600_000,
  plays: [play(6, 'Salt Road', new Date(2026, 11, 7, 19, 0).toISOString())],
}

const roots: Root[] = []
// #672: what /plays/top adds to its tracks: artists, albums and on repeat.
let topMore: Record<string, unknown> = {}

beforeEach(() => {
  localStorage.clear()
  topMore = {}
  resetMapModesForTest()
  vi.useFakeTimers({ now: new Date(2026, 11, 8, 22, 0), toFake: ['Date'] })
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
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url, 'http://test')
      const body = u.pathname.endsWith('/plays/top')
        ? {
            tracks: [{ recordingNodeId: 4, title: 'Tangled Rope', artistTitle: 'Harbour Lights', releaseNodeId: 2, coverHash: null, playCount: 58, lastPlayedAt: null }],
            ...topMore,
          }
        : { sessions: u.searchParams.get('before') ? [] : [TONIGHT, YESTERDAY] }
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

function fakePlayback(playingId: number | null = null): Playback {
  return {
    queueBusy: false,
    status: { currentRecordingNodeId: playingId },
    playNode: vi.fn(async () => undefined),
    playAlbum: vi.fn(async () => undefined),
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async () => ({ placed: 'next', count: 1 })),
  } as unknown as Playback
}

async function render(playback = fakePlayback(), onOpenNode = vi.fn(), onShowMap = vi.fn()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(ToastProvider, null, createElement(HistoryPage, { playback, onOpenNode, onShowMap, locale: 'en-US' }))))
  await vi.waitFor(() => expect(container.textContent).toContain('Tonight'))
  const button = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)
  return { container, button, onOpenNode, onShowMap }
}

describe('History on the phone (PhoneHistory)', () => {
  it('heads the page in text-display over the xl control, then the newest session as a card', async () => {
    const { container, button } = await render()
    expect(container.querySelector('h1')!.textContent).toBe('History')
    expect(container.querySelector('h1')!.className).toContain('text-display')
    expect([...container.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['recent', 'most played'])
    const card = container.querySelector('h2')!.closest('div.rounded-\\[16px\\]')!
    expect(card.textContent).toContain('Tonight')
    // Ended ten minutes ago, so a play now would still join it.
    expect(card.textContent).toMatch(/3 tracks · 44:18 · since 8:58\spm/)
    expect(button('Replay tonight')!.className).toContain('h-[44px]')
  })

  it("replays the session in the order it was heard, named for it, so up next says it's replaying", async () => {
    const playback = fakePlayback()
    const { button } = await render(playback)
    act(() => button('Replay tonight')!.click())
    expect(playback.playTracks).toHaveBeenCalledWith(
      [
        { id: 5, title: 'Shelter' },
        { id: 4, title: 'Tangled Rope' },
        { id: 3, title: 'Idle Wind' },
      ],
      0,
      { kind: 'session', sessionId: TONIGHT.id },
    )
  })

  it("lists each play as a 52px row of the time, a 40px cover, the title over the artist and the count; a tap plays it", async () => {
    const playback = fakePlayback(3)
    const { button } = await render(playback)
    const row = button('Play Idle Wind')!
    expect(row.className).toContain('min-h-[52px]')
    expect(row.textContent).toBe('9:42Idle WindHarbour Lights31')
    expect(row.querySelector('.size-\\[40px\\]')).not.toBeNull()
    // The playing track's rows sit on wash-2, the title in the accent.
    expect(row.closest('li')!.className).toContain('bg-[var(--color-wash-2)]')
    expect(row.querySelector('.text-\\[var\\(--color-accent\\)\\]')!.textContent).toBe('Idle Wind')
    act(() => row.click())
    expect(playback.playNode).toHaveBeenCalledWith(3, 'Idle Wind')
  })

  it('labels an older session with its summary', async () => {
    const { container } = await render()
    const older = container.querySelector('section[aria-label="Yesterday evening"]')!
    expect(older.querySelector('h3')!.textContent).toBe('yesterday evening')
    expect(older.textContent).toContain('1 track · 10:00')
  })

  it('ranks the most played tracks over a range', async () => {
    const { container, button } = await render()
    act(() => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent === 'most played')!.click())
    await vi.waitFor(() => expect(button('Play Tangled Rope')).toBeDefined())
    expect(button('Play Tangled Rope')!.textContent).toBe('1Tangled RopeHarbour Lights58')
    expect([...container.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toContain('30 days')
  })

  // #672: Insights' Most played and On repeat, moved here.
  it('leads with what is on repeat, then ranks artists, albums and tracks; an album plays and an artist opens', async () => {
    topMore = {
      onRepeat: [{ recordingNodeId: 5, title: 'Low Tide', artistTitle: 'Harbour Lights', releaseNodeId: 2, coverHash: null, playCount: 4, lastPlayedAt: null }],
      artists: [{ nodeId: 7, title: 'Harbour Lights', playCount: 70, lastPlayedAt: null }],
      albums: [{ nodeId: 2, title: 'Ferry Night', artistTitle: 'Harbour Lights', playCount: 60, lastPlayedAt: null }],
    }
    const playback = fakePlayback()
    const onOpenNode = vi.fn()
    const { container, button } = await render(playback, onOpenNode)
    act(() => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent === 'most played')!.click())
    await vi.waitFor(() => expect(button('Play Ferry Night')).toBeDefined())
    const sections = [...container.querySelectorAll('section')]
    expect(sections.map((section) => section.getAttribute('aria-label'))).toEqual(['On repeat', 'Artists', 'Albums', 'Tracks'])
    expect(sections[0]!.querySelector('div')!.textContent).toBe('on repeatlast 30 days')
    expect(button('Play Low Tide')!.textContent).toBe('Low TideHarbour Lights4')
    expect(button('Open Harbour Lights')!.textContent).toBe('1Harbour Lights70')
    expect(button('Play Ferry Night')!.textContent).toBe('1Ferry NightHarbour Lights60')
    // An album's row holds for its menu, as the library's albums do; an
    // artist's has none.
    expect(button('Play Ferry Night')!.closest('li')!.getAttribute('data-hold-release')).toBe('2')
    expect(button('Open Harbour Lights')!.closest('li')!.hasAttribute('data-hold-track')).toBe(false)

    act(() => button('Play Ferry Night')!.click())
    expect(playback.playAlbum).toHaveBeenCalledWith(2)
    act(() => button('Open Harbour Lights')!.click())
    expect(onOpenNode).toHaveBeenCalledWith(7)
  })

  it("shows this session's trail on the map from the card, and switches to the map tab (#639)", async () => {
    const onShowMap = vi.fn()
    const { button } = await render(fakePlayback(), vi.fn(), onShowMap)
    const pill = button('Show tonight’s trail on the map')!
    expect(pill.textContent).toBe('trail on the map')
    expect(pill.className).toContain('h-[44px]')
    expect(getMapModes().mode.trail).toBeNull()
    act(() => pill.click())
    expect(getMapModes().mode.trail).toBe('session')
    expect(localStorage.getItem('legato.listeningTrail')).toBe('session')
    expect(onShowMap).toHaveBeenCalledOnce()
  })
})
