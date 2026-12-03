// @vitest-environment jsdom
import { act, createElement, type KeyboardEvent } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Menu, MoreButton } from './Menu'
import { useMenu, type MenuAction } from './useMenu'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The row menu (#588): a row with a play button and a more button, as the
 * library's rows have, and the menu they open. */

let root: Root | null = null
const picked: string[] = []
const rowClicks = vi.fn()
const rowKeys = vi.fn()

const ITEMS: MenuAction[] = [
  { label: 'play next', onSelect: () => picked.push('play next') },
  { label: 'add to queue', onSelect: () => picked.push('add to queue') },
  { label: 'copy', disabled: true, onSelect: () => picked.push('copy') },
  { label: 'add to playlist', view: (close) => createElement(Picker, { close }) },
]

function Picker({ close }: { close: () => void }) {
  return createElement(
    'div',
    null,
    createElement('input', { 'aria-label': 'New playlist name' }),
    createElement('button', { type: 'button', onClick: close }, 'Road trip'),
  )
}

function Row() {
  const menu = useMenu()
  return createElement(
    'div',
    {
      role: 'row',
      onClick: rowClicks,
      onContextMenu: menu.rowProps.onContextMenu,
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        menu.rowProps.onKeyDown(e)
        rowKeys(e.key)
      },
    },
    createElement('button', { type: 'button', 'aria-label': 'Play' }, '1'),
    createElement('span', null, 'Tombstone Blues'),
    createElement(MoreButton, { menu }),
    createElement(Menu, { menu, label: 'Track', items: ITEMS }),
  )
}

beforeEach(() => {
  picked.length = 0
  rowClicks.mockReset()
  rowKeys.mockReset()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(createElement(Row)))
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const row = () => document.querySelector<HTMLElement>('[role="row"]')!
const play = () => document.querySelector<HTMLButtonElement>('button[aria-label="Play"]')!
const more = () => document.querySelector<HTMLButtonElement>('button[aria-label="More"]')!
const menu = () => document.querySelector<HTMLElement>('[role="menu"]')
const item = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === label)!
const press = (target: Element, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}
const rightClick = (target: Element, x = 120, y = 80) => {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

describe('opening the row menu', () => {
  it('opens at the pointer on a right-click anywhere on the row, instead of the browser menu', () => {
    const event = rightClick(row().querySelector('span')!, 120, 80)
    expect(event.defaultPrevented).toBe(true)
    expect(menu()?.getAttribute('aria-label')).toBe('Track')
    expect([...menu()!.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual([
      'play next',
      'add to queue',
      'copy',
      'add to playlist',
    ])
    // A pointer's menu takes the focus itself, with no item highlighted.
    expect(document.activeElement).toBe(menu())
    // Its corner is at the pointer, 2px in.
    expect(menu()!.style.top).toBe('82px')
    expect(menu()!.style.left).toBe('120px')
    // ↓ from there goes to the first item.
    press(menu()!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('play next'))
  })

  it('opens from the more button on the first item, and toggles shut from it, without the row hearing the click', () => {
    expect(more().getAttribute('aria-haspopup')).toBe('menu')
    expect(more().getAttribute('aria-expanded')).toBe('false')
    act(() => more().click())
    expect(more().getAttribute('aria-expanded')).toBe('true')
    expect(more().getAttribute('aria-controls')).toBe(menu()!.id)
    expect(document.activeElement).toBe(item('play next'))
    act(() => more().click())
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(more())
    expect(rowClicks).not.toHaveBeenCalled()
  })

  it('opens from ↓ and ↑ on the more button, on the first and the last item', () => {
    more().focus()
    press(more(), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('play next'))
    press(document.activeElement!, { key: 'Escape' })
    press(more(), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(item('add to playlist'))
  })

  it.each([
    ['Shift+F10', { key: 'F10', shiftKey: true }],
    ['the Menu key', { key: 'ContextMenu' }],
  ])('opens from %s on anything focused in the row, and gives that the focus back', (_, init) => {
    play().focus()
    const event = press(play(), init)
    expect(event.defaultPrevented).toBe(true)
    expect(menu()).not.toBeNull()
    expect(document.activeElement).toBe(item('play next'))
    press(document.activeElement!, { key: 'Escape' })
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(play())
  })

  it('leaves F10 alone without Shift', () => {
    play().focus()
    press(play(), { key: 'F10' })
    expect(menu()).toBeNull()
  })
})

describe('the row menu from the keyboard', () => {
  beforeEach(() => {
    play().focus()
    press(play(), { key: 'F10', shiftKey: true })
  })

  it('moves with ↓ and ↑, wrapping, and skips a disabled item', () => {
    press(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('add to queue'))
    press(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('add to playlist'))
    press(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('play next'))
    press(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(item('add to playlist'))
    expect(item('copy').disabled).toBe(true)
  })

  it('goes to the ends with Home and End, and to the next item by its first letter', () => {
    press(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toBe(item('add to playlist'))
    press(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toBe(item('play next'))
    press(document.activeElement!, { key: 'a' })
    expect(document.activeElement).toBe(item('add to queue'))
    press(document.activeElement!, { key: 'a' })
    expect(document.activeElement).toBe(item('add to playlist'))
  })

  it('keeps its keys from the row and the app behind it', () => {
    // The row heard the Shift+F10 that opened it, and nothing since.
    expect(rowKeys.mock.calls).toEqual([['F10']])
    press(document.activeElement!, { key: 'ArrowDown' })
    const space = press(document.activeElement!, { key: ' ' })
    const escape = press(document.activeElement!, { key: 'Escape' })
    expect(rowKeys.mock.calls).toEqual([['F10']])
    // The app's own Escape (App.tsx) skips a key something already took.
    expect(escape.defaultPrevented).toBe(true)
    expect(space.defaultPrevented).toBe(false)
  })

  it('runs the item after closing, and gives the focus back where the menu was opened from', () => {
    act(() => item('add to queue').click())
    expect(picked).toEqual(['add to queue'])
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(play())
    expect(rowClicks).not.toHaveBeenCalled()
  })

  it('closes on Tab, back on the element it was opened from', () => {
    const tab = press(document.activeElement!, { key: 'Tab' })
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(play())
    // The Tab itself goes on from there.
    expect(tab.defaultPrevented).toBe(false)
  })
})

describe('the row menu', () => {
  it('closes on a press anywhere else, leaving the focus where the press put it', () => {
    act(() => more().click())
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(menu()).toBeNull()
    expect(more().getAttribute('aria-expanded')).toBe('false')
  })

  it('turns into an item’s view, named for it, with the focus inside, and closes from it', () => {
    act(() => more().click())
    act(() => item('add to playlist').click())
    const view = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(view.getAttribute('aria-label')).toBe('Add to playlist')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(view.querySelector('input'))
    // Tab stays inside a view, for its fields and rows.
    press(document.activeElement!, { key: 'Tab' })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    act(() => [...view.querySelectorAll('button')].find((b) => b.textContent === 'Road trip')!.click())
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(more())
  })

  it('opens fresh each time, not on the view it closed on', () => {
    act(() => more().click())
    act(() => item('add to playlist').click())
    press(document.activeElement!, { key: 'Escape' })
    act(() => more().click())
    expect(menu()).not.toBeNull()
  })

  it('takes a right-click inside itself, so the row underneath doesn’t open a second one', () => {
    act(() => more().click())
    const event = rightClick(item('play next'))
    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(item('play next'))
  })
})
