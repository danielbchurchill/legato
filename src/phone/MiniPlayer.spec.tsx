// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NodeDetail } from '../panels/useNodeDetail'
import type { usePlayback } from '../playback/usePlayback'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The track's details, as the server would send them: performed by Harbour
// Lights, on Tidewater. Null until a test says it has arrived.
const detail = vi.hoisted(() => ({ node: null as NodeDetail | null, asked: [] as (number | null)[] }))

vi.mock('../panels/useNodeDetail', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../panels/useNodeDetail')>()
  return {
    ...actual,
    useNodeDetail: (id: number | null) => {
      detail.asked.push(id)
      return { node: detail.node, reload: () => undefined }
    },
  }
})

import { MiniPlayer } from './MiniPlayer'

type Playback = ReturnType<typeof usePlayback>

const roots: Root[] = []

beforeEach(() => {
  detail.node = null
  detail.asked = []
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function fakePlayback(patch: Partial<Playback> = {}, status: Partial<Playback['status']> = {}): Playback {
  return {
    currentTitle: 'Tidewater part 1',
    status: {
      playing: true,
      positionMs: 30_000,
      currentRecordingNodeId: 7,
      currentFileId: 70,
      currentDurationMs: 120_000,
      streaming: false,
      volume: 1,
      ...status,
    },
    queueBusy: false,
    problem: null,
    pause: vi.fn(),
    resume: vi.fn(),
    next: vi.fn(),
    resolveProblem: vi.fn(),
    ...patch,
  } as unknown as Playback
}

function render(
  playback: Playback,
  props: { canShuffle?: boolean; onShuffleLibrary?: () => void; onOpenNowPlaying?: () => void; onOpenUpNext?: () => void } = {},
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() =>
    root.render(
      createElement(MiniPlayer, {
        playback,
        artist: 'Harbour Lights',
        canShuffle: props.canShuffle ?? true,
        onShuffleLibrary: props.onShuffleLibrary ?? (() => undefined),
        onOpenNowPlaying: props.onOpenNowPlaying ?? (() => undefined),
        onOpenUpNext: props.onOpenUpNext ?? (() => undefined),
      }),
    ),
  )
  const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
  return {
    container,
    button,
    rerender: (next: Playback) =>
      act(() =>
        root.render(
          createElement(MiniPlayer, {
            playback: next,
            artist: 'Harbour Lights',
            canShuffle: true,
            onShuffleLibrary: () => undefined,
            onOpenNowPlaying: () => undefined,
            onOpenUpNext: () => undefined,
          }),
        ),
      ),
  }
}

const TIDEWATER = {
  id: 7,
  edges: [
    { direction: 'out', type: 'performed_by', other_id: 1, other_title: 'Harbour Lights' },
    { direction: 'out', type: 'appears_on', other_id: 2, other_title: 'Tidewater' },
  ],
} as unknown as NodeDetail

describe('MiniPlayer', () => {
  it("says nothing is playing, with the idle pill's one way in", () => {
    const onShuffleLibrary = vi.fn()
    const { container } = render(fakePlayback({ currentTitle: null }, { playing: false, currentRecordingNodeId: null }), {
      onShuffleLibrary,
    })
    expect(container.textContent).toContain('Nothing playing')
    const shuffle = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Shuffle library'))!
    act(() => shuffle.click())
    expect(onShuffleLibrary).toHaveBeenCalledOnce()
    // Nothing to look up while nothing plays.
    expect(detail.asked.every((id) => id == null)).toBe(true)
  })

  it("can't shuffle when there's nothing to shuffle", () => {
    const { container } = render(fakePlayback({ currentTitle: null }, { currentRecordingNodeId: null }), { canShuffle: false })
    const shuffle = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Shuffle library'))!
    expect(shuffle.disabled).toBe(true)
  })

  it("shows the title over the artist, the map's until the track's details arrive", () => {
    const playback = fakePlayback()
    const { container, rerender } = render(playback)
    expect(container.textContent).toContain('Tidewater part 1')
    expect(container.textContent).toContain('Harbour Lights')
    detail.node = TIDEWATER
    rerender(fakePlayback())
    // Legato v4 (#643): the artist alone, as the dock's row draws it.
    expect(container.textContent).toContain('Harbour Lights')
    expect(container.textContent).not.toContain('· Tidewater')
  })

  it('pauses, plays and skips from its own buttons', () => {
    const playing = fakePlayback()
    const { button } = render(playing)
    act(() => button('Pause')!.click())
    expect(playing.pause).toHaveBeenCalledOnce()
    act(() => button('Next track')!.click())
    expect(playing.next).toHaveBeenCalledOnce()

    const paused = fakePlayback({}, { playing: false })
    const second = render(paused)
    act(() => second.button('Play')!.click())
    expect(paused.resume).toHaveBeenCalledOnce()
  })

  it('shows where the track is, stepping rather than easing', () => {
    const { container } = render(fakePlayback())
    const bar = container.querySelector<HTMLElement>('[role="progressbar"]')!
    expect(bar.getAttribute('aria-valuetext')).toBe('0:30 of 2:00')
    const fill = bar.firstElementChild as HTMLElement
    expect(fill.style.width).toBe('25%')
    expect(fill.className).not.toContain('transition')
  })

  it("draws the handoff's 56px row over a 2px line, with a 40px cover and a 36px ink play circle", () => {
    const { container, button } = render(fakePlayback())
    const row = container.querySelector<HTMLElement>('[role="region"] > div')!
    expect(row.style.height).toBe('56px')
    expect(container.querySelector<HTMLElement>('[role="progressbar"]')!.style.height).toBe('2px')
    const cover = button('Open now playing')!.querySelector<HTMLElement>('[style]')!
    expect([cover.style.width, cover.style.height]).toEqual(['40px', '40px'])
    const play = button('Pause')!
    expect(play.style.width).toBe('36px')
    expect(play.className).toContain('bg-[var(--color-ink)]')
  })

  it('opens up next from its words, and from a swipe up the row', () => {
    const onOpenUpNext = vi.fn()
    const { container, button } = render(fakePlayback(), { onOpenUpNext })
    act(() => button('Open up next: Tidewater part 1')!.click())
    expect(onOpenUpNext).toHaveBeenCalledTimes(1)
    const row = container.querySelector<HTMLElement>('[role="region"] > div')!
    for (const [type, y] of [
      ['pointerdown', 800],
      ['pointermove', 790],
      ['pointermove', 760],
      ['pointerup', 760],
    ] as const) {
      const event = new MouseEvent(type, { bubbles: true, clientX: 195, clientY: y })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      Object.defineProperty(event, 'pointerType', { value: 'touch' })
      act(() => row.dispatchEvent(event))
    }
    expect(onOpenUpNext).toHaveBeenCalledTimes(2)
  })

  it('turns play into the fix for a track that would not start', () => {
    const playback = fakePlayback(
      { problem: { headline: "Can't find this file", detail: 'The drive is unplugged', action: 'skip' } as Playback['problem'] },
      { playing: false },
    )
    const { container, button } = render(playback)
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Can't find this file")
    act(() => button('Skip track')!.click())
    expect(playback.resolveProblem).toHaveBeenCalledOnce()
  })

  it('opens Now playing from its cover', () => {
    const onOpenNowPlaying = vi.fn()
    const { button } = render(fakePlayback(), { onOpenNowPlaying })
    act(() => button('Open now playing')!.click())
    expect(onOpenNowPlaying).toHaveBeenCalledOnce()
  })

  it('makes every control a 44px target', () => {
    const { button } = render(fakePlayback())
    const next = button('Next track')!
    expect([next.style.width, next.style.height]).toEqual(['44px', '44px'])
    // The cover and the 36px play circle take taps across 44px through the
    // centred touch-target box (index.css).
    expect(button('Open now playing')!.className).toContain('touch-target')
    expect(button('Pause')!.className).toContain('touch-target')
  })
})
