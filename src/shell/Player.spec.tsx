// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IdlePlayer, Player } from './Player'
import { ShellLayoutContext, computeShellLayout, type ShellLayout } from './layout'
import * as geometry from './playerGeometry'
import * as controls from './controlGeometry'
import type { PlaybackProblem } from '../playback/playbackError'

const roots: Root[] = []

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => ({ peaks: [] }) }) as unknown as Response),
  )
  // jsdom has no matchMedia; the volume Popover asks it about reduced motion.
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
  // Nor ResizeObserver, which a tooltip places itself with.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

type PlayerProps = Parameters<typeof Player>[0]

function renderPlayer(
  problem: PlaybackProblem | null,
  onResolveProblem = () => undefined,
  layout?: ShellLayout,
  streaming = false,
  overrides: Partial<PlayerProps> = {},
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const noop = () => undefined
  const root = createRoot(container)
  roots.push(root)
  act(() => {
    root.render(
      createElement(
        ShellLayoutContext.Provider,
        { value: layout ?? computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: false }) },
        createElement(Player, {
          title: 'Song',
          artist: 'Someone',
          artistId: null,
          detailsOpen: false,
          onToggleDetails: noop,
          onFocusNode: noop,
          status: {
            playing: false,
            positionMs: 0,
            currentRecordingNodeId: null,
            currentFileId: null,
            currentDurationMs: null,
            streaming,
            volume: 1,
          },
          shuffled: false,
          queueBusy: false,
          repeatMode: 'off',
          problem,
          onResolveProblem,
          onPause: noop,
          onResume: noop,
          onSeek: noop,
          onSetVolume: noop,
          onNext: noop,
          onPrevious: noop,
          onStop: noop,
          onToggleShuffle: noop,
          onCycleRepeat: noop,
          ...overrides,
        }),
      ),
    )
  })
  return container
}

describe('Player playback problem (#184)', () => {
  it('replaces the waveform with the message and its one action', () => {
    const onResolveProblem = vi.fn()
    const container = renderPlayer(
      {
        headline: 'The library drive looks disconnected on this machine',
        detail: 'Nothing is at /mnt/music, where “Song” should be. Reconnect or mount the drive, then try again.',
        action: 'retry',
      },
      onResolveProblem,
    )

    const alert = container.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('The library drive looks disconnected on this machine')
    expect(alert.textContent).toContain('/mnt/music')
    expect(container.querySelector('[aria-label="Seek"]')).toBeNull()
    // Paused-looking, not playing.
    expect(container.querySelector('[aria-label="Play"]')).not.toBeNull()

    const action = [...alert.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!
    act(() => action.click())
    expect(onResolveProblem).toHaveBeenCalledOnce()
  })

  it('labels the action Skip track for a file that is simply gone', () => {
    const container = renderPlayer({ headline: "Can't open “Song”", detail: 'missing', action: 'skip' })
    expect(container.querySelector('[role="alert"] button')?.textContent).toBe('Skip track')
  })

  it('shows the waveform scrubber when nothing is wrong', () => {
    const container = renderPlayer(null)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('[aria-label="Seek"]')).not.toBeNull()
  })
})

describe('Player streaming label (#185)', () => {
  it('says quietly that a track is streaming from the server', () => {
    const container = renderPlayer(null, undefined, undefined, true)
    // The innermost match: the tooltip's wrapper holds the same text.
    const label = [...container.querySelectorAll('span')].findLast((s) => s.textContent === ' · streaming')
    expect(label).toBeDefined()
    expect(label!.className).toContain('--color-ink-3')
  })

  it('says nothing for a track playing from this computer', () => {
    const container = renderPlayer(null)
    expect(container.textContent).not.toContain('streaming')
  })
})

// #293: what the player draws follows the parts layout.ts picks for its width.
describe('Player in a narrow bar', () => {
  const buttons = (container: HTMLElement) => [...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))

  // #670: stop goes before the cover, so this window is as it was before it.
  it('keeps the cover, the transport but stop, and the scrubber at the narrowest desktop window', () => {
    const container = renderPlayer(null, undefined, computeShellLayout(1100, 700, { leftOpen: true, rightOpen: true }))
    expect(buttons(container)).toEqual([
      "Show the playing track's details",
      'Shuffle off',
      'Previous track',
      'Play',
      'Next track',
      'Repeat off',
    ])
    expect(container.querySelector('[aria-label="Seek"]')?.children).toHaveLength(24)
    // The title column has given way on screen, but still names the track.
    expect(container.querySelector('.sr-only')?.textContent).toBe('SongSomeone')
  })

  it('comes down to previous, play/pause and next, and still says why a track failed', () => {
    const layout = computeShellLayout(900, 700, { leftOpen: true, rightOpen: true })
    expect(buttons(renderPlayer(null, undefined, layout))).toEqual(['Previous track', 'Play', 'Next track'])
    document.body.innerHTML = ''

    const container = renderPlayer({ headline: "Can't open “Song”", detail: 'missing', action: 'skip' }, undefined, layout)
    expect(container.querySelector('[role="alert"] button')?.textContent).toBe('Skip track')
  })
})

// #670: stop, after next and before repeat, empties the queue.
describe('Player stop', () => {
  const buttons = (container: HTMLElement) => [...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))
  const stop = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')

  it('sits after next and before repeat', () => {
    expect(buttons(renderPlayer(null))).toEqual([
      "Show the playing track's details",
      'Shuffle off',
      'Previous track',
      'Play',
      'Next track',
      'Stop',
      'Repeat off',
      "The playing track's details",
      'Volume, 100%',
    ])
  })

  it('stops, outlined in the same ink as next', () => {
    const onStop = vi.fn()
    const container = renderPlayer(null, undefined, undefined, false, { onStop })
    const button = stop(container)!
    const rect = button.querySelector('rect')!
    expect(rect.getAttribute('fill')).toBe('none')
    expect(rect.getAttribute('stroke')).toBe('currentColor')
    expect(rect.getAttribute('stroke-width')).toBe('1.5')
    // The same tone and hover as next; only the size differs, in style.
    expect(button.className).toBe(container.querySelector('button[aria-label="Next track"]')!.className)
    act(() => button.click())
    expect(onStop).toHaveBeenCalledOnce()
  })

  it('can be pressed while the queue is busy, when the rest of the transport waits', () => {
    const onStop = vi.fn()
    const container = renderPlayer(null, undefined, undefined, false, { onStop, queueBusy: true })
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Next track"]')!.disabled).toBe(true)
    expect(stop(container)!.disabled).toBe(false)
    act(() => stop(container)!.click())
    expect(onStop).toHaveBeenCalledOnce()
  })

  it('stays once queue and volume have gone, and goes before the cover', () => {
    const withoutQueue = computeShellLayout(1150, 1024, { leftOpen: true, rightOpen: true })
    expect(withoutQueue.playerParts.queueAndVolume).toBe(false)
    expect(stop(renderPlayer(null, undefined, withoutQueue))).not.toBeNull()
    document.body.innerHTML = ''

    const narrowest = computeShellLayout(1100, 700, { leftOpen: true, rightOpen: true })
    expect(narrowest.playerParts.cover).toBe(true)
    expect(stop(renderPlayer(null, undefined, narrowest))).toBeNull()
  })
})

// #449, Legato v4 (#635): the cover opens and closes the playing track's
// details, as info does.
describe('Player cover', () => {
  const cover = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="Show the playing track's details"]`)
  const info = (container: HTMLElement) => container.querySelector<HTMLButtonElement>(`button[aria-label="The playing track's details"]`)

  // A window for each set of parts that still has the cover (DESIGN.md
  // "The player as it narrows"): the whole bar, compact, without the title,
  // without queue and volume, and the desktop app's narrowest window.
  const widths: [string, ShellLayout][] = [
    ['the whole bar', computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: false })],
    ['a compact bar', computeShellLayout(1400, 1024, { leftOpen: true, rightOpen: true })],
    ['a bar without the title', computeShellLayout(1250, 1024, { leftOpen: true, rightOpen: true })],
    ['a bar without queue and volume', computeShellLayout(1150, 1024, { leftOpen: true, rightOpen: true })],
    ['the narrowest desktop window, without stop', computeShellLayout(1100, 700, { leftOpen: true, rightOpen: true })],
  ]

  it.each(widths)("toggles the playing track's details in %s", (_, layout) => {
    expect(layout.playerParts.cover).toBe(true)
    const onToggleDetails = vi.fn()
    const container = renderPlayer(null, undefined, layout, false, { onToggleDetails })
    const button = cover(container)!
    expect(button.getAttribute('aria-pressed')).toBe('false')
    act(() => button.click())
    expect(onToggleDetails).toHaveBeenCalledOnce()
  })

  it('is pressed while the details panel is on the playing track, with info', () => {
    const container = renderPlayer(null, undefined, undefined, false, { detailsOpen: true })
    expect(cover(container)!.getAttribute('aria-pressed')).toBe('true')
    expect(info(container)!.getAttribute('aria-pressed')).toBe('true')
    expect(info(container)!.className).toContain('bg-[var(--color-wash-2)]')
  })

  it('calls the same toggle as info', () => {
    const onToggleDetails = vi.fn()
    const container = renderPlayer(null, undefined, undefined, false, { onToggleDetails })
    act(() => cover(container)!.click())
    act(() => info(container)!.click())
    expect(onToggleDetails).toHaveBeenCalledTimes(2)
  })

  it("has no queue button: up next is the playing track's first tab", () => {
    const container = renderPlayer(null)
    expect(container.querySelector('[aria-label$=" queue"]')).toBeNull()
  })

  it('works from the keyboard: a real button in the tab order', () => {
    const button = cover(renderPlayer(null))!
    expect(button.tagName).toBe('BUTTON')
    expect(button.type).toBe('button')
    expect(button.tabIndex).toBe(0)
    act(() => button.focus())
    expect(document.activeElement).toBe(button)
  })

  it("keeps its look at rest, and takes the wash the bar's controls hover with", () => {
    const container = renderPlayer(null)
    const button = cover(container)!
    expect(button.className).not.toMatch(/\b(border|outline|ring|bg-)/)
    expect(button.className).toContain('hover:shadow-[0_0_0_4px_var(--color-wash)]')
    expect(info(container)!.className).toContain('hover:bg-[var(--color-wash)]')
  })

  it('goes with the cover where the bar is too narrow for it', () => {
    const layout = computeShellLayout(1050, 700, { leftOpen: true, rightOpen: true })
    expect(layout.playerParts.cover).toBe(false)
    expect(cover(renderPlayer(null, undefined, layout))).toBeNull()
  })
})

// #451: from the player bar to the track and its artist.
describe('Player title and artist', () => {
  const playing = {
    playing: true,
    positionMs: 0,
    currentRecordingNodeId: 42,
    currentFileId: 9,
    currentDurationMs: 1000,
    streaming: false,
    volume: 1,
  }
  const link = (container: HTMLElement, name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name)

  it("opens the playing track's details from the title, and the artist from the artist line", () => {
    const onToggleDetails = vi.fn()
    const onFocusNode = vi.fn()
    const container = renderPlayer(null, undefined, undefined, false, { status: playing, artistId: 7, onToggleDetails, onFocusNode })
    act(() => link(container, 'Song')!.click())
    expect(onToggleDetails).toHaveBeenCalledOnce()
    act(() => link(container, 'Someone')!.click())
    expect(onFocusNode).toHaveBeenCalledWith(7)
  })

  it('leaves the artist as text when its node is unknown', () => {
    const container = renderPlayer(null, undefined, undefined, false, { status: playing, artistId: null })
    expect(link(container, 'Song')).toBeDefined()
    expect(link(container, 'Someone')).toBeUndefined()
    expect(container.textContent).toContain('Someone')
  })

  it("doesn't put links nobody can see in the tab order once the title column has gone", () => {
    const layout = computeShellLayout(1100, 700, { leftOpen: true, rightOpen: true })
    const container = renderPlayer(null, undefined, layout, false, { status: playing, artistId: 7 })
    expect(link(container, 'Song')).toBeUndefined()
    expect(link(container, 'Someone')).toBeUndefined()
    expect(container.querySelector('.sr-only')?.textContent).toBe('SongSomeone')
  })
})

// #293: layout.ts picks what fits by adding up playerGeometry.ts's sizes, so
// the player has to be drawn at exactly those sizes. A size typed into
// Player.tsx instead would move the drawing and leave every threshold behind.
describe('Player geometry', () => {
  const px = (n: number) => `${n}px`

  it('draws every button at the size layout.ts adds up', () => {
    const container = renderPlayer(null)
    const width = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.style.width
    expect(width('Shuffle off')).toBe(px(geometry.PLAYER_SHUFFLE_SIZE))
    expect(width('Previous track')).toBe(px(geometry.PLAYER_SKIP_SIZE))
    expect(width('Play')).toBe(px(geometry.PLAYER_PLAY_SIZE))
    expect(width('Next track')).toBe(px(geometry.PLAYER_SKIP_SIZE))
    expect(width('Stop')).toBe(px(geometry.PLAYER_STOP_SIZE))
    expect(width('Repeat off')).toBe(px(geometry.PLAYER_REPEAT_SIZE))
    expect(width("The playing track's details")).toBe(px(geometry.PLAYER_QUEUE_SIZE))
    expect(width('Volume, 100%')).toBe(px(geometry.PLAYER_VOLUME_SIZE))
    // #449: the cover's button is the cover, not a box around it.
    const cover = container.querySelector<HTMLElement>(`[aria-label="Show the playing track's details"]`)!
    expect(cover.style.width).toBe(px(geometry.PLAYER_COVER_SIZE))
    expect(cover.style.height).toBe(px(geometry.PLAYER_COVER_SIZE))
    expect((cover.firstElementChild as HTMLElement).style.width).toBe(px(geometry.PLAYER_COVER_SIZE))
  })

  it('spaces and pads the parts by the same sizes', () => {
    const container = renderPlayer(null)
    const bar = container.querySelector<HTMLElement>('[aria-label="Player"]')!
    expect(bar.style.paddingLeft).toBe(px(geometry.PLAYER_PADDING_LEFT))
    expect(bar.style.paddingRight).toBe(px(geometry.PLAYER_PADDING_RIGHT))
    expect(bar.style.gap).toBe(px(geometry.PLAYER_COLUMN_GAP))
    // The cover, in its tooltip's wrapper, which adds nothing to its size.
    const cover = bar.firstElementChild as HTMLElement
    expect(cover.className).not.toMatch(/\b(p|px|m|mx)-/)
    expect((cover.firstElementChild as HTMLElement).style.width).toBe(px(geometry.PLAYER_COVER_SIZE))

    const transport = container.querySelector('[aria-label="Previous track"]')!.closest('div')!
    expect(transport.style.gap).toBe(px(geometry.PLAYER_TRANSPORT_GAP))
    const queueAndVolume = container.querySelector(`[aria-label="The playing track's details"]`)!.closest('div')!
    expect(queueAndVolume.style.gap).toBe(px(geometry.PLAYER_QUEUE_VOLUME_GAP))

    const seek = container.querySelector<HTMLElement>('[aria-label="Seek"]')!
    expect(seek.style.gap).toBe(px(geometry.PLAYER_BAR_GAP))
    expect((seek.firstElementChild as HTMLElement).style.minWidth).toBe(px(geometry.PLAYER_BAR_MIN_WIDTH))
    expect(seek.parentElement!.style.gap).toBe(px(geometry.PLAYER_SCRUBBER_GAP))
    expect((seek.previousElementSibling as HTMLElement).style.width).toBe(px(geometry.PLAYER_TIME_WIDTH))
    expect((seek.nextElementSibling as HTMLElement).style.width).toBe(px(geometry.PLAYER_TIME_WIDTH))
  })
})

// #308: the idle pill takes the bar's place: its centre, and its width as a
// limit, giving way in its own order.
describe('IdlePlayer as the bar narrows', () => {
  const px = (n: number) => `${n}px`
  // Words on screen, without the icon's markup.
  const words = (el: Element) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const out: string[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent!.trim() && !node.parentElement!.closest('svg')) out.push(node.textContent!.trim())
    }
    return out
  }

  // One root, so a later width re-renders the same pill, as a resize does.
  function renderIdle(windowWidth: number) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    const render = (width: number) => {
      const layout = computeShellLayout(width, 900, { leftOpen: true, rightOpen: true })
      act(() => {
        root.render(
          createElement(
            ShellLayoutContext.Provider,
            { value: layout },
            createElement(IdlePlayer, { onShuffleLibrary: () => undefined, busy: false }),
          ),
        )
      })
      const pill = container.querySelector<HTMLElement>('[aria-label="Player"]')!
      return { layout, pill, text: words(pill), button: container.querySelector('button')! }
    }
    return { ...render(windowWidth), rerender: render }
  }

  // Hovers the button past the tooltip's dwell, and says what the tooltip shows.
  const tooltipOver = (button: HTMLElement) => {
    act(() => button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
    act(() => vi.advanceTimersByTime(400))
    const text = document.querySelector('[role="tooltip"]')?.textContent ?? null
    act(() => button.dispatchEvent(new MouseEvent('pointerout', { bubbles: true })))
    return text
  }

  it('centres on the bar and draws at the sizes layout.ts adds up', () => {
    const { layout, pill } = renderIdle(1440)
    expect(pill.style.left).toBe(px(layout.playerCx))
    expect(pill.style.height).toBe(px(geometry.IDLE_HEIGHT))
    expect(pill.style.minWidth).toBe(px(geometry.IDLE_HEIGHT))
    expect(pill.style.gap).toBe(px(geometry.IDLE_GAP))
    expect(pill.style.paddingLeft).toBe(px(geometry.IDLE_PADDING_TEXT))
    expect(pill.style.paddingRight).toBe(px(geometry.IDLE_PADDING))
  })

  it('hugs its content on one line, never wider than the bar, and clips there', () => {
    const { layout, pill } = renderIdle(1000)
    // Without w-max the browser caps an absolute box at the room right of its left edge, and
    // "Nothing playing" wrapped onto two lines at 769–1045px with only the left panel open.
    expect(pill.classList).toContain('w-max')
    expect(pill.style.maxWidth).toBe(px(layout.playerWidth))
    expect(pill.classList).toContain('overflow-hidden')
    const sentence = renderIdle(1440).pill.firstElementChild!
    expect(sentence.textContent).toBe('Nothing playing')
    expect(sentence.classList).toContain('whitespace-nowrap')
    expect(sentence.classList).toContain('shrink-0')
  })

  // The button and the keycap are Button and Kbd, whose sizes are Tailwind
  // classes there. controlGeometry.ts keeps a second copy for layout.ts, so
  // check one against the other.
  it("draws the button and the keycap at controlGeometry.ts's sizes", () => {
    const { pill, button } = renderIdle(1440)
    expect(button.classList).toContain(`h-[${controls.BUTTON_MD_HEIGHT}px]`)
    expect(button.classList).toContain(`pl-[${controls.BUTTON_PADDING_LEFT}px]`)
    expect(button.classList).toContain(`pr-[${controls.BUTTON_PADDING_RIGHT}px]`)
    expect(button.classList).toContain(`gap-[${controls.BUTTON_ICON_GAP}px]`)
    expect(button.querySelector<HTMLElement>('[aria-hidden="true"]')!.style.width).toBe(px(controls.BUTTON_ICON_SIZE))
    const kbd = pill.querySelector('kbd')!
    expect(kbd.classList).toContain(controls.KBD_BORDER === 1 ? 'border' : `border-[${controls.KBD_BORDER}px]`)
    expect(kbd.classList).toContain(`px-[${controls.KBD_PADDING}px]`)

    // Alone, the icon's button is a circle as wide as it is tall.
    const iconAlone = renderIdle(900).button
    expect(iconAlone.classList).toContain(`h-[${controls.BUTTON_MD_HEIGHT}px]`)
    expect(iconAlone.classList).toContain('aspect-square')
  })

  it('shows everything in a wide bar', () => {
    expect(renderIdle(1440).text).toEqual(['Nothing playing', 'Shuffle library', 'space'])
  })

  it('drops the space keycap at the narrowest desktop window', () => {
    expect(renderIdle(1100).text).toEqual(['Nothing playing', 'Shuffle library'])
  })

  it('comes down to the button, then its icon, named for screen readers', () => {
    const buttonAlone = renderIdle(1000)
    expect(buttonAlone.text).toEqual(['Shuffle library'])
    expect(buttonAlone.pill.style.paddingLeft).toBe(px(geometry.IDLE_PADDING))

    const iconAlone = renderIdle(900)
    expect(iconAlone.text).toEqual([])
    expect(iconAlone.button.getAttribute('aria-label')).toBe('Shuffle library')
  })

  it('keeps one button, and a keyboard user on it, through every width', () => {
    const idle = renderIdle(1440)
    act(() => idle.button.focus())
    for (const width of [1100, 1000, 900, 1000, 1440]) {
      const { button } = idle.rerender(width)
      expect(button, `window ${width}`).toBe(idle.button)
      expect(document.activeElement, `window ${width}`).toBe(idle.button)
    }
  })

  it('says space starts it once the keycap has gone, at every width', () => {
    vi.useFakeTimers()
    // With the keycap showing, a tooltip would only repeat the pill.
    expect(tooltipOver(renderIdle(1440).button)).toBeNull()
    // The labelled button (every window from 980 to 1151px with both panels open), then the icon alone.
    expect(tooltipOver(renderIdle(1100).button)).toBe('Shuffle libraryspace')
    expect(tooltipOver(renderIdle(1000).button)).toBe('Shuffle libraryspace')
    expect(tooltipOver(renderIdle(900).button)).toBe('Shuffle libraryspace')
  })
})
