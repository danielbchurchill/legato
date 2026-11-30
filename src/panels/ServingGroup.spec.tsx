// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { invokeMock, fetchMock, view } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  fetchMock: vi.fn(),
  view: { ownApp: true, theme: 'dark' as 'dark' | 'light' },
}))

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: invokeMock,
}))

// The app on its own server, or pointed at another one, per test.
vi.mock('../auth/gateCopy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth/gateCopy')>()),
  get OWN_APP() {
    return view.ownApp
  },
}))

vi.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ preference: view.theme, resolvedTheme: view.theme, setPreference: () => {} }),
}))

import { PhoneAddressRow, ServingGroup } from './ServingGroup'

const roots: Root[] = []

async function render(component: () => ReturnType<typeof createElement> | null = ServingGroup) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(createElement(component))
  })
  return container
}

// What GET /phone-address answers, as the server would.
function answer(urls: string[]) {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ urls }), { status: 200 }))
}

function phoneAddressCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/phone-address')).length
}

function switchNamed(container: HTMLElement, name: string) {
  const found = container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`)
  if (!found) throw new Error(`no switch named "${name}"`)
  return found
}

beforeEach(() => {
  invokeMock.mockReset()
  invokeMock.mockResolvedValue({ launchAtLogin: false, keepAwake: false, keepAwakeAvailable: true })
  // Never the real network: an unstubbed fetch would reach 127.0.0.1:8899.
  fetchMock.mockReset()
  answer(['http://192.168.1.20:8899'])
  vi.stubGlobal('fetch', fetchMock)
  view.ownApp = true
  view.theme = 'dark'
})

afterEach(() => {
  // Unmounted, so a row's online listener goes with its test.
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('ServingGroup', () => {
  it('shows what the shell reports and saves a change through it', async () => {
    invokeMock.mockImplementation(async (command: string) =>
      command === 'serving_settings' ? { launchAtLogin: false, keepAwake: false, keepAwakeAvailable: true } : undefined,
    )
    const container = await render()
    const awake = switchNamed(container, 'keep this computer awake while serving')
    expect(awake.getAttribute('aria-checked')).toBe('false')
    expect(container.textContent).toContain('costs battery')

    await act(async () => awake.click())
    expect(invokeMock).toHaveBeenCalledWith('set_keep_awake', { enabled: true })
    expect(awake.getAttribute('aria-checked')).toBe('true')
  })

  it("leaves a switch off and says why when the shell refuses the change", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'serving_settings') return { launchAtLogin: false, keepAwake: false, keepAwakeAvailable: true }
      throw 'login items are disabled by policy'
    })
    const container = await render()
    const login = switchNamed(container, 'open Legato when you log in')

    await act(async () => login.click())
    expect(login.getAttribute('aria-checked')).toBe('false')
    expect(container.textContent).toContain('login items are disabled by policy')
  })

  it('disables keep-awake where the machine has no way to hold it', async () => {
    invokeMock.mockResolvedValue({ launchAtLogin: true, keepAwake: false, keepAwakeAvailable: false })
    const container = await render()
    expect(switchNamed(container, 'keep this computer awake while serving').disabled).toBe(true)
    expect(container.textContent).toContain('systemd-inhibit')
  })
})

describe('the phone row', () => {
  it('shows the one address a phone opens, as text and as a QR code, and what the phone asks next', async () => {
    const container = await render()
    expect(container.textContent).toContain('On a phone on the same Wi-Fi as this computer, open this address')
    expect(container.textContent).toContain('http://192.168.1.20:8899')
    expect(container.querySelector('svg[aria-label="QR code for http://192.168.1.20:8899"]')).not.toBeNull()
    expect(container.textContent).toContain('the password you chose when you first opened Legato')
    expect(container.textContent).not.toContain("if that one doesn't open")
    expect(container.querySelectorAll('svg[role="img"]')).toHaveLength(1)
  })

  it('leads with the first of several and lists the others under it', async () => {
    answer(['http://192.168.1.20:8899', 'http://192.168.1.21:8899', 'http://10.0.0.20:8899'])
    const container = await render()
    // One QR, for the first.
    const codes = container.querySelectorAll('svg[role="img"]')
    expect(codes).toHaveLength(1)
    expect(codes[0]!.getAttribute('aria-label')).toBe('QR code for http://192.168.1.20:8899')
    expect(container.textContent).toContain("Or, if that one doesn't open:")
    expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'http://192.168.1.21:8899',
      'http://10.0.0.20:8899',
    ])
  })

  it('says there is no network in place of an address, and never shows loopback', async () => {
    answer([])
    const container = await render()
    expect(container.textContent).toContain(
      "This computer isn't on a network right now, so there's no address for a phone to open.",
    )
    expect(container.querySelector('svg[role="img"]')).toBeNull()
    expect(container.textContent).not.toContain('127.0.0.1')
    expect(container.textContent).not.toContain('password')
  })

  it('asks again when the network comes back', async () => {
    answer([])
    const container = await render()
    expect(container.textContent).toContain("isn't on a network")
    answer(['http://192.168.1.20:8899'])
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    expect(phoneAddressCalls()).toBe(2)
    expect(container.textContent).toContain('http://192.168.1.20:8899')
  })

  it("isn't there when the app uses another server, and doesn't ask", async () => {
    view.ownApp = false
    const container = await render()
    expect(container.textContent).toContain('Closing the window keeps your library playing')
    expect(container.textContent).not.toContain('Wi-Fi')
    expect(phoneAddressCalls()).toBe(0)
    // The row on its own, told outright.
    view.ownApp = true
    const alone = await render(() => createElement(PhoneAddressRow, { ownApp: false }))
    expect(alone.innerHTML).toBe('')
  })

  it("draws the code dark on light in either theme", async () => {
    const plate = async (theme: 'dark' | 'light') => {
      view.theme = theme
      const container = await render()
      const fill = container.querySelector('svg[role="img"] rect')!.getAttribute('fill')
      container.remove()
      return fill
    }
    // The plate is the light one of each theme's pair (QrCode.tsx).
    expect(await plate('dark')).toBe('var(--color-ink)')
    expect(await plate('light')).toBe('var(--color-canvas)')
  })

  it('shows nothing it could not read', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 403 }))
    const container = await render()
    expect(container.textContent).not.toContain('Wi-Fi')
    expect(container.textContent).not.toContain("isn't on a network")
  })
})
