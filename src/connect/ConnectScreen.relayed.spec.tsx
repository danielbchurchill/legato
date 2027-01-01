// @vitest-environment jsdom
//
// The connect screen on a page a server served, on its route through
// legato.fm, once its legato.fm sign-in has ended. It offered the desktop
// app's Google and GitHub buttons, which threw in a browser, and opening the
// server's own address reloaded onto the saved route, so there was no way
// back in short of reinstalling the app.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SERVER_ID = 'a'.repeat(32)
const OWN_ORIGIN = window.location.origin

vi.mock('../config/serverHost', async () => {
  const { relayBase } = await import('./serverPath')
  const base = relayBase('a'.repeat(32))
  return {
    API_BASE: `${base}/api/v1`,
    DEFAULT_SERVER_ORIGIN: window.location.origin,
    RELAY_SERVER_ID: 'a'.repeat(32),
    SERVED_BY_SERVER: true,
    SERVER_ORIGIN: base,
  }
})

import { ConnectScreen } from './ConnectScreen'
import { readServerChoice, storeServerChoice } from './serverChoice'
import { relayBase } from './serverPath'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLElement

beforeEach(() => {
  localStorage.clear()
  storeServerChoice(relayBase(SERVER_ID))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  act(() => root!.render(createElement(ConnectScreen, { theme: 'dark', reason: 'unreachable', onClose: null })))
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)

describe('the connect screen on a relayed page whose legato.fm sign-in ended', () => {
  it("doesn't offer the desktop app's sign-in", () => {
    expect(button('sign in with Google')).toBeUndefined()
    expect(button('sign in with GitHub')).toBeUndefined()
  })

  it("names the server's own address and goes back to it, leaving the saved route", () => {
    expect(container.textContent).toContain(new URL(OWN_ORIGIN).host)
    expect(readServerChoice()).toBe(relayBase(SERVER_ID))
    // jsdom can't reload, and says so on the console.
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    act(() => button('open the server directly')!.click())
    expect(readServerChoice()).toBeNull()
  })
})
