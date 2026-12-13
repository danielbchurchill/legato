// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gateCopy } from './gateCopy'
import { linkLaterHint, OwnerGate } from './OwnerGate'
import type { AuthStatus } from './useAuth'
import type { ClaimView } from './useSetupCode'

/* Issue #237 on /setup: a claim shows whose account it is, and linking it
 * is its own button, never what the form does on Enter. */

const STATUS: AuthStatus = {
  ownerExists: false,
  setupCodeRequired: true,
  user: null,
  oauth: { google: false, github: false },
}

const ROWAN = { id: '7', name: 'Rowan', email: 'r•••@example.com' }
const SESSION = { token: 'session-token', mediaTicket: 'ticket' }

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function serve(claim: ClaimView, owner: (body: Record<string, unknown>) => Response = () => Response.json(SESSION, { status: 201 })) {
  const posted: Record<string, unknown>[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith('/auth/setup')) {
        return Response.json({ code: 'K7QM-4XRD', expiresInMs: 540_000, claimUrl: 'https://legato.fm/claim?code=K7QM-4XRD', claim })
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      posted.push(body)
      return owner(body)
    }),
  )
  return posted
}

async function render(props: { mode?: 'create-owner' | 'sign-in'; status?: AuthStatus; ownApp?: boolean; theme?: 'dark' | 'light' } = {}) {
  const onSession = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(OwnerGate, { mode: 'create-owner', status: STATUS, theme: 'dark', onSession, ...props }))
  })
  return { container, onSession }
}

// React reads an input's value through the native setter.
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function fillPasswords(container: HTMLElement) {
  await act(async () => {
    type(container.querySelector<HTMLInputElement>('[aria-label="Password"]')!, 'correct horse battery')
    type(container.querySelector<HTMLInputElement>('[aria-label="Password again"]')!, 'correct horse battery')
  })
}

function button(container: HTMLElement, label: string) {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  if (!found) throw new Error(`no button "${label}"`)
  return found
}

describe('OwnerGate on /setup, with a claim', () => {
  it('names the account and offers linking as its own button, with no QR', async () => {
    serve({ state: 'claimed', account: ROWAN, expiresInMs: 540_000 })
    const { container } = await render()
    expect(container.textContent).toContain('Claimed on legato.fm by Rowan (r•••@example.com).')
    expect(button(container, 'create owner').type).toBe('submit')
    expect(button(container, 'create owner and link Rowan (r•••@example.com)').type).toBe('button')
    expect(container.querySelector('svg[aria-label^="QR code"]')).toBeNull()
  })

  it("doesn't link on Enter", async () => {
    const posted = serve({ state: 'claimed', account: ROWAN, expiresInMs: 540_000 })
    const { container, onSession } = await render()
    await fillPasswords(container)
    await act(async () => {
      container.querySelector('form')!.requestSubmit()
    })
    expect(posted).toHaveLength(1)
    expect(posted[0]).not.toHaveProperty('linkAccountId')
    expect(onSession).toHaveBeenCalled()
  })

  it('sends the account it showed when linking is chosen', async () => {
    const posted = serve({ state: 'claimed', account: ROWAN, expiresInMs: 540_000 }, () =>
      Response.json({ ...SESSION, legato: { linked: { accountId: '7', name: 'Rowan' } } }, { status: 201 }),
    )
    const { container, onSession } = await render()
    await fillPasswords(container)
    await act(async () => button(container, 'create owner and link Rowan (r•••@example.com)').click())
    expect(posted[0]).toMatchObject({ linkAccountId: '7', setupCode: 'K7QM-4XRD' })
    expect(onSession).toHaveBeenCalledWith(expect.objectContaining({ token: 'session-token' }))
  })

  it('says why when the owner was created but the account not linked, before going on', async () => {
    serve({ state: 'claimed', account: ROWAN, expiresInMs: 540_000 }, () =>
      Response.json({ ...SESSION, legato: { linked: null, error: "Couldn't reach legato.fm to record the link." } }, { status: 201 }),
    )
    const { container, onSession } = await render()
    await fillPasswords(container)
    await act(async () => button(container, 'create owner and link Rowan (r•••@example.com)').click())
    expect(container.textContent).toContain("Couldn't reach legato.fm to record the link.")
    // Issue #325: and where to link it from instead, which since #470 is
    // Account, not Settings.
    expect(container.textContent).toContain(linkLaterHint(false, false))
    expect(container.textContent).not.toContain('open Settings')
    expect(onSession).not.toHaveBeenCalled()
    await act(async () => button(container, 'continue').click())
    expect(onSession).toHaveBeenCalled()
  })

  it("points a phone at Settings' account row, where the phone keeps Account", async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    serve({ state: 'claimed', account: ROWAN, expiresInMs: 540_000 }, () =>
      Response.json({ ...SESSION, legato: { linked: null, error: "Couldn't reach legato.fm to record the link." } }, { status: 201 }),
    )
    const { container } = await render()
    await fillPasswords(container)
    await act(async () => button(container, 'create owner and link Rowan (r•••@example.com)').click())
    expect(container.textContent).toContain(linkLaterHint(true, false))
  })
})

describe('linkLaterHint', () => {
  it('names Account and the button, and tells the desktop app to sign in to legato.fm first', () => {
    const desktop = linkLaterHint(false, false)
    const app = linkLaterHint(false, true)
    const phone = linkLaterHint(true, false)
    for (const hint of [desktop, app, phone]) expect(hint).toContain('link to legato.fm')
    expect(desktop).toContain('open Account from the circle at the bottom left')
    expect(desktop).not.toContain('sign in')
    // The desktop app's card shows link to legato.fm only once it's signed in.
    expect(app).toContain('sign in to legato.fm there')
    expect(phone).toContain('in Settings, open your account at the top')
  })
})

describe('OwnerGate on /setup, before a claim', () => {
  it('shows the QR with what scanning it does, and nothing about "coming soon"', async () => {
    serve({ state: 'waiting', unreachable: false })
    const { container } = await render()
    expect(container.querySelector('svg[aria-label="QR code for https://legato.fm/claim?code=K7QM-4XRD"]')).not.toBeNull()
    expect(container.textContent).toContain('claim this server for your legato.fm account')
    expect(container.textContent).not.toContain('coming soon')
    expect(container.textContent).not.toContain('create owner and link')
  })

  it('says legato.fm is busy and the server keeps trying, rather than that it refused', async () => {
    serve({ state: 'waiting', unreachable: false, busy: true })
    const { container } = await render()
    expect(container.querySelector('svg[aria-label^="QR code"]')).not.toBeNull()
    expect(container.textContent).toContain(
      'legato.fm is busy, so a claim may take a minute to show up here. This server keeps trying.',
    )
    expect(container.textContent).not.toContain('refused')
  })

  it.each([
    [{ state: 'lapsed', account: ROWAN } as ClaimView, 'The claim for Rowan (r•••@example.com) lapsed before the owner was created'],
    [{ state: 'used' } as ClaimView, 'A claim of the last code ran out on legato.fm before it reached this server'],
    [{ state: 'expired' } as ClaimView, 'A claim of this code expired on legato.fm'],
  ])('explains a claim that went nowhere (%o)', async (claim, text) => {
    serve(claim)
    const { container } = await render()
    expect(container.textContent).toContain(text)
    expect(container.querySelector('svg[aria-label^="QR code"]')).not.toBeNull()
  })
})

/* The desktop app on the server it carries is where someone who has never
 * heard of a server meets this screen, so it asks for a password in those
 * words. /setup and a remote server keep "owner", which the install guides
 * and the claim's wording name. */
describe("OwnerGate in the desktop app, on the app's own server", () => {
  const OWN: AuthStatus = { ...STATUS, setupCodeRequired: false }

  it('asks for a password, and says what it is for, without "owner" or "server"', async () => {
    const { container } = await render({ status: OWN, ownApp: true })
    const text = container.textContent ?? ''
    expect(text).toContain('Choose a password for Legato.')
    expect(text).toContain("Your phone and your other devices sign in to this computer's music with it.")
    expect(text).not.toMatch(/owner|server/i)
    expect(button(container, 'continue')).toBeTruthy()
  })

  it('still creates the owner, with the name and the password', async () => {
    const posted = serve({ state: 'waiting' } as ClaimView)
    const { container, onSession } = await render({ status: OWN, ownApp: true })
    await act(async () => {
      type(container.querySelector<HTMLInputElement>('[aria-label="Your name"]')!, 'Rowan')
    })
    await fillPasswords(container)
    await act(async () => {
      button(container, 'continue').click()
    })
    expect(posted).toEqual([{ password: 'correct horse battery', displayName: 'Rowan' }])
    expect(onSession).toHaveBeenCalledWith(SESSION)
  })

  it('asks a returning person for their Legato password', async () => {
    const { container } = await render({ mode: 'sign-in', status: { ...OWN, ownerExists: true }, ownApp: true })
    const text = container.textContent ?? ''
    expect(text).toContain('Enter your Legato password, the one you chose when you set Legato up on this computer.')
    expect(text).not.toMatch(/owner|server/i)
  })

  it('keeps "owner" on /setup and on a server somewhere else', async () => {
    serve({ state: 'waiting' } as ClaimView)
    const { container } = await render()
    expect(container.textContent).toContain('Create the owner for this server.')
    expect(button(container, 'create owner')).toBeTruthy()
    expect(gateCopy(false).signIn).toBe("Sign in with this server's owner password.")
  })
})

// #668: sign-in and create-owner come before the shell, and show the L mark
// the rail does, in the theme's colour, where the wordmark was.
describe('OwnerGate, its mark', () => {
  it.each([
    ['dark', 'white-logo'],
    ['light', 'black-logo'],
  ] as const)('shows the L mark in %s, signing in and creating the owner', async (theme, file) => {
    serve({ state: 'waiting', unreachable: false })
    for (const mode of ['sign-in', 'create-owner'] as const) {
      const { container } = await render({ mode, theme })
      const mark = container.querySelector<HTMLImageElement>('img[alt="legato"]')!
      expect(mark.getAttribute('src')).toContain(file)
      expect(mark.className).toContain('size-[64px]')
      expect(container.innerHTML).not.toContain('wordmark')
      act(() => root?.unmount())
      root = null
    }
  })
})
