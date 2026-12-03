// @vitest-environment jsdom
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../ui/Toast'
import { TracksTable } from './TracksTable'
import type { TrackRow } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The library's tracks table against a fake GET /library/tracks. jsdom lays
 * nothing out, so every element gets a desktop table's size, wide enough for
 * all eight columns, and --library-track-row is answered here. */

const TRACKS: TrackRow[] = [
  {
    id: 200,
    title: 'Like a Rolling Stone',
    artistId: 1,
    artistName: 'Bob Dylan',
    albumId: 100,
    albumTitle: 'Highway 61 Revisited',
    durationMs: 373_000,
    format: 'flac',
    dateAdded: '2026-10-01 00:00:00',
  },
  {
    id: 201,
    title: 'Untagged',
    artistId: null,
    artistName: null,
    albumId: null,
    albumTitle: null,
    durationMs: 60_000,
    format: 'mp3',
    dateAdded: '2026-10-01 00:00:00',
  },
]

let root: Root | null = null

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const route = new URL(input).pathname.replace(/^.*\/api\/v1/, '')
      if (route === '/library/tracks') return Response.json({ items: TRACKS, total: TRACKS.length })
      if (route === '/playlists') return Response.json([{ id: 7, name: 'Road trip', track_count: 0 }])
      return Response.json({})
    }),
  )
  // The playlist picker's popover asks about reduced motion.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 1000,
    bottom: 800,
    width: 1000,
    height: 800,
    toJSON: () => ({}),
  })
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element) => {
    const style = computed(element)
    return new Proxy(style, {
      get(target, key) {
        if (key === 'getPropertyValue') return (name: string) => (name === '--library-track-row' ? '48px' : target.getPropertyValue(name))
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  })
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function render() {
  const onOpen = vi.fn()
  const onPlay = vi.fn()
  const queueTracks = vi.fn(async (tracks: readonly { id: number }[], where: 'next' | 'end') => ({ placed: where, count: tracks.length }))
  const container = document.createElement('div')
  document.body.appendChild(container)
  const scrollRef = createRef<HTMLDivElement>()
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(
        ToastProvider,
        null,
        createElement(
          'div',
          { ref: scrollRef },
          createElement(TracksTable, {
            scrollRef,
            sort: 'title',
            dir: 'asc',
            onSort: () => undefined,
            playingId: null,
            playing: false,
            onOpen,
            onPlay,
            queueTracks,
          }),
        ),
      ),
    )
  })
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  return { container, onOpen, onPlay, queueTracks }
}

const row = (container: HTMLElement, title: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="row"]')].find((r) => r.textContent?.includes(title))!
const cellButton = (row: HTMLElement, name: string) =>
  [...row.querySelectorAll<HTMLButtonElement>('[role="cell"] button')].find((b) => b.textContent === name)

// #451: from a track to its artist and its album.
describe('the tracks table', () => {
  it("opens the track's artist from its artist cell, and nothing else", async () => {
    const { container, onOpen } = await render()
    act(() => cellButton(row(container, 'Like a Rolling Stone'), 'Bob Dylan')!.click())
    expect(onOpen.mock.calls).toEqual([[1]])
  })

  it("opens the track's album from its album cell, and nothing else", async () => {
    const { container, onOpen } = await render()
    act(() => cellButton(row(container, 'Like a Rolling Stone'), 'Highway 61 Revisited')!.click())
    expect(onOpen.mock.calls).toEqual([[100]])
  })

  it('still opens the track from anywhere else in the row', async () => {
    const { container, onOpen } = await render()
    const track = row(container, 'Like a Rolling Stone')
    act(() => track.querySelector<HTMLElement>('[title="Like a Rolling Stone"]')!.click())
    // The artist cell around the link, past the end of the name.
    act(() => cellButton(track, 'Bob Dylan')!.parentElement!.click())
    act(() => track.click())
    expect(onOpen.mock.calls).toEqual([[200], [200], [200]])
  })

  it('still plays the track from its number', async () => {
    const { container, onOpen, onPlay } = await render()
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Play Like a Rolling Stone"]')!.click())
    expect(onPlay).toHaveBeenCalledOnce()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('leaves a track with no artist or album tag as text', async () => {
    const { container } = await render()
    const untagged = row(container, 'Untagged')
    // Its number plays it, and its time cell's + adds it to a playlist
    // (#447) and its more opens its menu (#588).
    expect([...untagged.querySelectorAll('[role="cell"] button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Play Untagged',
      'Add to playlist',
      'More',
    ])
  })
})

// #447: add to playlist where the duration sits.
describe("the tracks table's add to playlist", () => {
  it("swaps the time cell's duration for the + on the row's hover or focus", async () => {
    const { container } = await render()
    const track = row(container, 'Like a Rolling Stone')
    const cells = [...track.querySelectorAll('[role="cell"]')]
    // more.svg's raw source ends in a newline, which is all the text it adds.
    const time = cells.find((c) => c.textContent?.trim() === '6:13')!
    expect(time.querySelector('button[aria-label="Add to playlist"]')).not.toBeNull()
    const [duration, add] = time.querySelectorAll('[class*="grid-area"]')
    expect(duration.className).toContain('group-hover:opacity-0')
    expect(add.className).toContain('group-hover:opacity-100')
    expect(add.className).toContain('group-focus-within:opacity-100')
    expect(track.className.split(' ')).toContain('group')
  })

  it('opens the picker without opening the track, and adds it from there', async () => {
    const { container, onOpen, onPlay } = await render()
    const track = row(container, 'Like a Rolling Stone')
    await act(async () => track.querySelector<HTMLButtonElement>('button[aria-label="Add to playlist"]')!.click())
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
    const picker = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Add to playlist"]')!
    await act(async () => {
      ;[...picker.querySelectorAll('button')].find((b) => b.textContent === 'Road trip')!.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(onOpen).not.toHaveBeenCalled()
    expect(onPlay).not.toHaveBeenCalled()
    const post = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith('/playlists/7/tracks') && init?.method === 'POST')
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ nodeId: 200 })
  })
})

// #588: the row's menu, opened three ways, queueing the track.
describe("the tracks table's row menu", () => {
  const menu = () => document.querySelector<HTMLElement>('[role="menu"]')
  const items = () => [...(menu()?.querySelectorAll('[role="menuitem"]') ?? [])].map((b) => b.textContent)
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
  }

  it("opens at the pointer on a right-click, and keeps the browser's own menu away", async () => {
    const { container, onOpen } = await render()
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 120 })
    act(() => {
      row(container, 'Like a Rolling Stone').querySelector('[title="Like a Rolling Stone"]')!.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(menu()?.getAttribute('aria-label')).toBe('Track')
    expect(items()).toEqual(['play next', 'add to queue', 'add to playlist'])
    expect(onOpen).not.toHaveBeenCalled()
  })

  it("opens from the time cell's more, beside the +, without opening the track", async () => {
    const { container, onOpen } = await render()
    const more = row(container, 'Like a Rolling Stone').querySelector<HTMLButtonElement>('button[aria-label="More"]')!
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    expect(more.closest('[class*="grid-area"]')!.className).toContain('group-hover:opacity-100')
    act(() => more.click())
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement?.textContent).toBe('play next')
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('opens from Shift+F10 on the play control, and gives the focus back on Escape', async () => {
    const { container } = await render()
    const play = container.querySelector<HTMLButtonElement>('[aria-label="Play Like a Rolling Stone"]')!
    play.focus()
    act(() => {
      play.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(items()).toEqual(['play next', 'add to queue', 'add to playlist'])
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(play)
  })

  it('plays the track next, adds it to the queue, and says which', async () => {
    const { container, queueTracks } = await render()
    const more = row(container, 'Like a Rolling Stone').querySelector<HTMLButtonElement>('button[aria-label="More"]')!
    act(() => more.click())
    act(() => [...menu()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === 'play next')!.click())
    await settle()
    expect(queueTracks).toHaveBeenLastCalledWith([{ id: 200, title: 'Like a Rolling Stone' }], 'next')
    expect(document.activeElement).toBe(more)
    act(() => more.click())
    act(() => [...menu()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === 'add to queue')!.click())
    await settle()
    expect(queueTracks).toHaveBeenLastCalledWith([{ id: 200, title: 'Like a Rolling Stone' }], 'end')
    const toasts = [...document.querySelectorAll('[role="status"]')].map((t) => t.textContent)
    // Newest first: the toast's title, then what it was for.
    expect(toasts).toEqual(['added to the queueLike a Rolling Stone', 'playing nextLike a Rolling Stone'])
  })
})
