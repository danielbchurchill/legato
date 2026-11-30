// @vitest-environment jsdom
// #552: the first close of the desktop app's window says that Legato keeps
// running, where its icon is, and offers to quit. The shell decides when to
// ask (close_notice.rs); this page acknowledges, shows it, and answers.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IconPlace } from './closeNotice'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const shell = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  // What close_notice_shown answers: false once the shell's wait ran out.
  wanted: true,
}))

vi.mock('../config/runtime', () => ({ IS_TAURI: true }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn((command: string) => {
    if (command === 'close_notice_shown') return Promise.resolve(shell.wanted)
    if (command === 'close_notice_answer') return Promise.resolve()
    return Promise.reject(new Error(`unexpected command ${command}`))
  }),
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    shell.handlers.set(event, handler)
    return Promise.resolve(() => shell.handlers.delete(event))
  }),
}))

import { invoke } from '@tauri-apps/api/core'
import { CloseNotice } from './CloseNoticeDialog'
import { closeNoticeBody } from './closeNotice'

const roots: Root[] = []

beforeEach(() => {
  shell.handlers.clear()
  shell.wanted = true
  vi.mocked(invoke).mockClear()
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

async function render() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(createElement(CloseNotice)))
}

async function shellSends(event: 'close-notice://ask' | 'close-notice://dismiss', payload: unknown = null) {
  await act(async () => {
    shell.handlers.get(event)?.({ payload })
    // The acknowledgement, then the dialog's first frame.
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

const ask = (id: number, place: IconPlace = 'menu-bar') => shellSends('close-notice://ask', { id, place })
const notice = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 200)))
const answers = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === 'close_notice_answer')
    .map(([, args]) => args)

describe('closeNoticeBody', () => {
  it('says closing keeps the music playing, then names the place each platform keeps the icon', () => {
    const lines = (place: IconPlace) => closeNoticeBody(place).join(' ')
    for (const place of ['menu-bar', 'notification-area', 'tray', 'tray-unconfirmed'] as const) {
      expect(closeNoticeBody(place)[0]).toBe('Closing the window keeps your library playing on your phone and other devices.')
      expect(lines(place)).toContain('Click it to open the window again or to quit, or quit right here.')
    }
    expect(lines('menu-bar')).toContain('in the menu bar at the top of your screen')
    expect(lines('notification-area')).toContain('in the notification area, by the clock on the taskbar')
    expect(lines('notification-area')).toContain('the ^ arrow')
    expect(lines('tray')).toContain("in your desktop's tray")
    expect(lines('tray')).not.toContain('open Legato again')
  })

  it('tells a Linux desktop it can’t vouch for how to get back without a tray', () => {
    expect(closeNoticeBody('tray-unconfirmed').at(-1)).toBe('If your desktop has no tray, open Legato again to get the window back.')
  })

  it('never says server', () => {
    for (const place of ['menu-bar', 'notification-area', 'tray', 'tray-unconfirmed'] as const) {
      expect(closeNoticeBody(place).join(' ')).not.toMatch(/server/i)
    }
  })
})

describe('CloseNotice', () => {
  it('shows nothing until the shell asks', async () => {
    await render()
    expect(notice()).toBeNull()
  })

  it('acknowledges the ask, then shows the notice for this platform with keep running focused', async () => {
    await render()
    await ask(1, 'notification-area')
    expect(invoke).toHaveBeenCalledWith('close_notice_shown', { id: 1 })
    expect(notice()).not.toBeNull()
    expect(document.getElementById(notice()!.getAttribute('aria-labelledby')!)!.textContent).toBe('Legato is still running')
    expect(notice()!.textContent).toContain('by the clock on the taskbar')
    expect(document.activeElement).toBe(button('keep running'))
    const order = [...notice()!.querySelectorAll('button')].map((b) => b.textContent?.trim())
    expect(order).toEqual(['quit Legato', 'keep running'])
  })

  it('shows nothing when the shell has already hidden the window', async () => {
    shell.wanted = false
    await render()
    await ask(1)
    expect(invoke).toHaveBeenCalledWith('close_notice_shown', { id: 1 })
    expect(notice()).toBeNull()
  })

  it('keep running answers and goes', async () => {
    await render()
    await ask(1)
    act(() => button('keep running').click())
    expect(answers()).toEqual([{ quit: false }])
    await settle()
    expect(notice()).toBeNull()
  })

  it('Escape answers keep running', async () => {
    await render()
    await ask(1)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(answers()).toEqual([{ quit: false }])
  })

  it('quit answers quit', async () => {
    await render()
    await ask(1)
    act(() => button('quit Legato').click())
    expect(answers()).toEqual([{ quit: true }])
  })

  it('a press on the wash answers nothing', async () => {
    await render()
    await ask(1)
    act(() => {
      notice()!.parentElement!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(answers()).toEqual([])
    expect(notice()).not.toBeNull()
  })

  it('goes when a second close answered it, without answering again', async () => {
    await render()
    await ask(1)
    await shellSends('close-notice://dismiss')
    await settle()
    expect(notice()).toBeNull()
    expect(answers()).toEqual([])
  })
})
