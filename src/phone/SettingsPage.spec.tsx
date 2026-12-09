// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountContext } from '../auth/accountContext'
import { OPEN_CONNECT_EVENT } from '../connect/openConnect'
import { neverUseRelay } from '../connect/connectionPath'
import { awayFromHome } from '../connect/awayFromHome'
import type { ServerVersion } from '../hooks/useServerReady'
import { readQualityPreference } from '../playback/quality'
import { getMapModes, resetMapModesForTest } from '../canvas/mapModes'
import { UpdateOfferProvider } from '../shell/ServerUpdateNotice'
import { ToastProvider } from '../ui/Toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { SettingsPage } from './SettingsPage'
import { topPhoneEntry } from './navigation'

const roots: Root[] = []
const requests: { method: string; path: string }[] = []
// Whether the server says it's linked to a legato.fm account.
let linked = false

beforeEach(() => {
  localStorage.clear()
  resetMapModesForTest()
  linked = false
  // The store is one per page: back to a device the server never placed.
  awayFromHome.reload()
  history.replaceState(null, '')
  requests.length = 0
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
    vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname, search } = new URL(url)
      const path = pathname.replace('/api/v1', '') + search
      requests.push({ method: init?.method ?? 'GET', path })
      const body =
        path === '/stats'
          ? { artists: 3, albums: 4, tracks: 20, totalBytes: 0, totalDurationMs: 0 }
          : path === '/hygiene/worklist'
            ? [{ type: 'missing_file', fileId: 1, filePath: '/a.flac', nodeId: 2, nodeTitle: 'A', missingSince: '' }]
            : path === '/tag-manager/counts'
              ? { unmatched: 1, label: 0, release_date: 0, release_type: 0, bpm: 0 }
              : path === '/auth/status'
                ? { legato: { serverId: 'abc', linked } }
                : []
      return { ok: true, status: 200, json: async () => body } as Response
    }),
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function render(settings: Record<string, string> = {}, server: ServerVersion | null = null) {
  const updateSettings = vi.fn(async () => undefined)
  const onSetThemePreference = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(
          UpdateOfferProvider,
          { server, name: 'raspberrypi' },
          createElement(
            AccountContext.Provider,
            { value: { id: 1, role: 'owner', provider: 'local', displayName: 'Sam Rivera', email: null, picture: null } },
            createElement(SettingsPage, { settings, updateSettings, themePreference: 'dark', onSetThemePreference }),
          ),
        ),
      ),
    ),
  )
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  return { container, updateSettings, onSetThemePreference }
}

const row = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text)) ?? null
const switchNamed = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`)

describe('Settings on the phone', () => {
  it('chooses the theme, for this device', async () => {
    const { container, onSetThemePreference } = await render()
    const tabs = [...container.querySelectorAll('[role="tab"]')]
    expect(tabs.map((t) => t.textContent)).toEqual(['ink', 'paper', 'system'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    act(() => (tabs[1] as HTMLButtonElement).click())
    expect(onSetThemePreference).toHaveBeenCalledWith('light')
  })

  it('names the server it uses and its size, and opens the connect screen to change it', async () => {
    const { container } = await render()
    expect(container.textContent).toContain('20 tracks')
    const opened = vi.fn()
    window.addEventListener(OPEN_CONNECT_EVENT, opened)
    act(() => row(container, 'Change server')!.click())
    window.removeEventListener(OPEN_CONNECT_EVENT, opened)
    expect(opened).toHaveBeenCalledOnce()
  })

  it("shows Library health's state and pushes it", async () => {
    const { container } = await render()
    const health = row(container, 'Library health')!
    // A missing file and an unmatched track: two kinds, the worse one bad.
    expect(health.textContent).toContain('2 issues')
    expect(health.querySelector('.bg-\\[var\\(--color-bad\\)\\]')).not.toBeNull()
    act(() => health.click())
    expect(topPhoneEntry()).toEqual({ kind: 'page', page: 'health' })
  })

  it('picks the stream quality from a native select, stored on this device', async () => {
    const { container } = await render()
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Stream quality"]')!
    expect(select.value).toBe('auto')
    act(() => {
      select.value = 'standard'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(readQualityPreference()).toBe('standard')
    expect(container.textContent).toContain('standard · 160 kbps')
  })

  // #412: Away from home, after the stream quality.
  it('picks Away from home from a native select, and follows the notice choosing it', async () => {
    // A device the server has placed at home: one on its tailnet (#553).
    act(() => awayFromHome.setWhereabouts('home'))
    const { container } = await render()
    const selects = [...container.querySelectorAll<HTMLSelectElement>('select')].map((s) => s.getAttribute('aria-label'))
    expect(selects).toEqual(['Stream quality', 'Away from home'])
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Away from home"]')!
    expect(select.value).toBe('tell')
    expect([...select.options].map((o) => o.textContent)).toEqual(['tell me', 'standard · 160 kbps', 'same as home'])
    act(() => {
      select.value = 'standard'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(localStorage.getItem('legato:away-quality')).toBe('standard')
    expect(select.closest('div')!.textContent).toContain('standard · 160 kbps')
    // The notice's keep original sets it too.
    act(() => awayFromHome.setQuality('same'))
    expect(select.value).toBe('same')
    expect(select.closest('div')!.textContent).toContain('same as home')
    act(() => awayFromHome.setQuality('tell'))
  })

  it("says what away from home means first in the playback card's note", async () => {
    act(() => awayFromHome.setWhereabouts('home'))
    linked = true
    const { container } = await render()
    expect(container.textContent).toContain(
      'Away from home is when your server sees this device reach it over Tailscale from outside your home network. With never use legato.fm on, this device only connects to a server directly. Away from home, a server on your home network is out of reach.',
    )
  })

  // #553: neither row means anything to a device that uses neither.
  it('has only the stream quality, and no note, on a device with no tailnet and no relay', async () => {
    const { container } = await render()
    expect([...container.querySelectorAll('select')].map((s) => s.getAttribute('aria-label'))).toEqual(['Stream quality'])
    expect(switchNamed(container, "Never connect through legato.fm's relay on this device")).toBeNull()
    expect(container.textContent).not.toContain('Tailscale')
    expect(container.textContent).not.toContain('legato.fm on')
  })

  it("explains only the row that's showing", async () => {
    linked = true
    const { container } = await render()
    expect(container.textContent).toContain('With never use legato.fm on, this device only connects to a server directly.')
    expect(container.textContent).not.toContain('Tailscale')
  })

  it("turns this device's never use legato.fm on and off", async () => {
    linked = true
    const { container } = await render()
    const toggle = switchNamed(container, "Never connect through legato.fm's relay on this device")!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    act(() => toggle.click())
    expect(neverUseRelay()).toBe(true)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('saves reduce motion and online lookups to the account, from what they are now', async () => {
    const { container, updateSettings } = await render({ enrichmentEnabled: 'false' })
    const motion = switchNamed(container, 'Reduce motion, whatever the system setting')!
    const lookup = switchNamed(container, 'Look up MusicBrainz metadata and cover art automatically')!
    expect(motion.getAttribute('aria-checked')).toBe('false')
    expect(lookup.getAttribute('aria-checked')).toBe('false')
    act(() => motion.click())
    act(() => lookup.click())
    expect(updateSettings).toHaveBeenCalledWith({ reducedMotionForced: 'true' })
    expect(updateSettings).toHaveBeenCalledWith({ enrichmentEnabled: 'true' })
  })

  it("leads map & motion with the map's modes, for this device, as the desktop's map group does (#639)", async () => {
    const { container } = await render()
    const group = [...container.querySelectorAll('section')].find((s) => s.textContent?.startsWith('map & motion'))!
    const labels = [...group.querySelectorAll('button, [role="switch"]')].map((el) => el.getAttribute('aria-label') ?? el.textContent)
    expect(labels.slice(0, 3)).toEqual([
      'Follow along when playback starts: the map keeps the playing track in frame',
      'Show the queue as a route on the map',
      'Show the listening trail on the map',
    ])
    const follow = switchNamed(container, labels[0]!)!
    const route = switchNamed(container, labels[1]!)!
    const trail = switchNamed(container, labels[2]!)!
    expect([follow, route, trail].map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])

    act(() => follow.click())
    expect(localStorage.getItem('legato.followAlong')).toBe('off')
    expect(getMapModes().mode.follow).toBe('off')
    act(() => route.click())
    expect(localStorage.getItem('legato.queueRoute')).toBe('on')
    // No stretch to choose until the trail shows.
    expect(container.querySelector('[role="tablist"][aria-label="The trail shows"]')).toBeNull()
    act(() => trail.click())
    expect(getMapModes().mode.trail).toBe('session')
  })

  it("chooses the trail's stretch while it shows, since a phone has no trail pill", async () => {
    localStorage.setItem('legato.listeningTrail', 'session')
    resetMapModesForTest()
    const { container } = await render()
    const scope = container.querySelector('[role="tablist"][aria-label="The trail shows"]')!
    expect([...scope.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['this session', 'today', '7 days'])
    act(() => [...scope.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent === '7 days')!.click())
    expect(getMapModes().mode.trail).toBe('week')
    expect(localStorage.getItem('legato.listeningTrail')).toBe('week')
  })

  it('draws its switches at the phone size, each a 44px target', async () => {
    const { container } = await render()
    for (const toggle of container.querySelectorAll('[role="switch"]')) {
      expect(toggle.className).toContain('touch-target')
      expect(toggle.querySelector('.focus-ring-part')?.className).toContain('w-[51px]')
    }
  })

  it('asks before rebuilding the map, then rebuilds it', async () => {
    const { container } = await render()
    act(() => row(container, 'Rebuild map layout')!.click())
    const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Rebuild')!
    expect(confirm).toBeDefined()
    await act(async () => confirm.click())
    expect(requests).toContainEqual({ method: 'POST', path: '/layout/rebuild' })
  })

  it("says the server has a newer release, without the command the phone can't run", async () => {
    const offering = (latestVersion: string): ServerVersion => ({
      version: '0.0.9',
      gitSha: 'e7fb903',
      schemaVersion: 44,
      outOfDate: false,
      update: { latestVersion, action: { kind: 'command', command: 'legato update' } },
    })
    const { container } = await render({}, offering('0.1.0'))
    const library = [...container.querySelectorAll('section')].find((s) => s.querySelector('h3')?.textContent === 'library')!
    expect(library.textContent).toContain('legato-server 0.1.0 is available for raspberrypi')
    expect(container.textContent).not.toContain('legato update')

    const dismiss = container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss until a newer release"]')!
    expect(dismiss.style.width).toBe('44px')
    act(() => dismiss.click())
    expect(container.textContent).not.toContain('is available')

    // Dismissed on this device for 0.1.0 only.
    const again = await render({}, offering('0.1.0'))
    expect(again.container.textContent).not.toContain('is available')
    const newer = await render({}, offering('0.2.0'))
    expect(newer.container.textContent).toContain('legato-server 0.2.0 is available for raspberrypi')
  })

  it('has no update row when the server offers none', async () => {
    const { container } = await render()
    expect(container.textContent).not.toContain('is available')
    expect(container.querySelector('button[aria-label="Dismiss until a newer release"]')).toBeNull()
  })

  // #470: the account and legato.fm cards moved to the Account page; a row
  // at the top names who's signed in and pushes it.
  it('names who is signed in at the top, with their initials, and pushes the Account page', async () => {
    const { container } = await render()
    const account = container.querySelector<HTMLButtonElement>('button[aria-label="Account: Sam Rivera"]')!
    expect(container.querySelector('button')).toBe(account)
    expect(account.textContent).toContain('SR')
    expect(account.textContent).toContain("this server's owner")
    expect(container.textContent).not.toContain('Sign out')
    expect(container.textContent).not.toContain('legato.fm account')
    act(() => account.click())
    // On top of whatever an earlier test pushed: nothing here mounts the
    // shell that would read the history afresh.
    expect(topPhoneEntry()).toEqual({ kind: 'page', page: 'account' })
  })

  it("leaves out what a phone can't use and what has nothing behind it", async () => {
    const { container } = await render()
    for (const absent of [
      'Output',
      'Volume levelling',
      'Focus on hover',
      'mini-map',
      'shortcuts',
      'serving',
      'add folder',
      'Gapless',
      'Crossfade',
      'cellular',
    ]) {
      expect(container.textContent).not.toContain(absent)
    }
  })
})
