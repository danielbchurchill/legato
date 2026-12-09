// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NodeDetailsData, TracklistEntry } from '../panels/nodeDetailsData'
import type { NodeDetail } from '../panels/useNodeDetail'
import type { usePlayback } from '../playback/usePlayback'
import { PlayingHeader } from './NowPlayingScreen'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Playback = ReturnType<typeof usePlayback>

const roots: Root[] = []

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })),
  )
  HTMLElement.prototype.setPointerCapture = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(844)
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const DATA = {
  node: { id: 7, type: 'recording', title: 'Tidewater part 1', is_favourite: false, edges: [] } as unknown as NodeDetail,
  artistName: 'Harbour Lights',
  artistId: 1,
  albumName: 'Tidewater',
  albumId: 2,
} as NodeDetailsData

const ALBUM: TracklistEntry[] = [
  { id: 6, title: 'Overture', track_no: 1, canonical_duration_ms: 60_000 },
  { id: 7, title: 'Tidewater part 1', track_no: 2, canonical_duration_ms: 120_000 },
  { id: 8, title: 'Tidewater part 2', track_no: 3, canonical_duration_ms: 90_000 },
]

function fakePlayback(): Playback {
  return {
    currentTitle: 'Tidewater part 1',
    status: { playing: true, positionMs: 30_000, currentRecordingNodeId: 7, currentFileId: 70, currentDurationMs: 120_000, streaming: false },
    shuffled: false,
    queueBusy: false,
    problem: null,
    seek: vi.fn(),
    toggleShuffle: vi.fn(),
    previous: vi.fn(),
    next: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    resolveProblem: vi.fn(),
  } as unknown as Playback
}

function render() {
  const handlers = { onVisit: vi.fn(), onDismiss: vi.fn(), onPeek: vi.fn(), onCycleRepeat: vi.fn() }
  const container = document.createElement('div')
  document.body.appendChild(container)
  // The page the header sits in, which the swipe moves.
  const page = document.createElement('section')
  container.appendChild(page)
  const root = createRoot(page)
  roots.push(root)
  act(() =>
    root.render(createElement(PlayingHeader, { data: DATA, albumTracks: ALBUM, coverId: 2, playback: fakePlayback(), repeatMode: 'off', ...handlers })),
  )
  const button = (name: string) =>
    [...page.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)!
  const cover = page.querySelector<HTMLElement>('img')!.parentElement!
  return { page, cover, button, handlers }
}

function pointer(el: Element, type: string, clientX: number, clientY: number, timeStamp: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  Object.defineProperty(event, 'pointerType', { value: 'touch' })
  Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  act(() => el.dispatchEvent(event))
}

describe("the playing track's header", () => {
  it('says where in the album the track is, its title and byline, the readouts and the transport', () => {
    const { page, button, handlers } = render()
    expect(page.textContent).toContain('playing · track 2 of 3')
    expect(page.querySelector('h1')!.textContent).toBe('Tidewater part 1')
    // Elapsed, the stream's quality and remaining, under the scrubber.
    expect(page.querySelector('[role="slider"][aria-label="Seek"]')).not.toBeNull()
    expect(page.textContent).toMatch(/0:30.*[-−]1:30/)
    for (const name of ['Shuffle off', 'Previous track', 'Pause', 'Next track', 'Repeat off']) expect(button(name)).toBeDefined()
    // The play circle is ink, as PhonePlaying draws it, at 64px.
    expect(button('Pause').style.width).toBe('64px')
    // The byline moves the page in place.
    act(() => button('Tidewater').click())
    expect(handlers.onVisit).toHaveBeenCalledWith(2)
  })

  it('closes the page on a swipe down from the cover, showing what is under it as it goes', () => {
    vi.useFakeTimers()
    const { page, cover, handlers } = render()
    pointer(cover, 'pointerdown', 200, 300, 2000)
    pointer(cover, 'pointermove', 200, 340, 2016)
    expect(handlers.onPeek).toHaveBeenLastCalledWith(true)
    pointer(cover, 'pointermove', 200, 420, 2032)
    expect(page.style.transform).toMatch(/translate3d\(0(px)?, 80px, 0(px)?\)/)
    pointer(cover, 'pointerup', 200, 420, 2040)
    expect(handlers.onDismiss).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(400))
    expect(handlers.onDismiss).toHaveBeenCalledOnce()
    expect(handlers.onPeek).toHaveBeenLastCalledWith(false)
  })

  it('leaves a sideways swipe to the page, and springs back from a short slow pull', () => {
    vi.useFakeTimers()
    const { page, cover, handlers } = render()
    pointer(cover, 'pointerdown', 200, 300, 1000)
    pointer(cover, 'pointermove', 260, 304, 1010)
    pointer(cover, 'pointerup', 320, 306, 1030)
    expect(handlers.onPeek).not.toHaveBeenCalled()

    pointer(cover, 'pointerdown', 200, 300, 2000)
    pointer(cover, 'pointermove', 200, 320, 2100)
    pointer(cover, 'pointermove', 200, 340, 2300)
    pointer(cover, 'pointerup', 200, 340, 2500)
    act(() => vi.advanceTimersByTime(400))
    expect(handlers.onDismiss).not.toHaveBeenCalled()
    expect(page.style.transform).toBe('')
    expect(handlers.onPeek).toHaveBeenLastCalledWith(false)
  })
})
