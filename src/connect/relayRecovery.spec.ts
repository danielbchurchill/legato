// Issue #540: getting back through legato.fm's relay once it turns this
// device's ticket away.
import { describe, expect, it, vi } from 'vitest'
import { createRelayRecovery, RENEW_BACKOFF_MS } from './relayRecovery'

// What relay/src/routes/relay.ts answers a request whose ticket it refused.
const relayRefusal = () =>
  new Response(
    JSON.stringify({ error: 'Sign in to legato.fm first, or get a fresh relay ticket for this server.', reason: 'relay_signed_out' }),
    {
      status: 401,
      headers: { 'content-type': 'application/json' },
    },
  )

function setup({ relayed = true, renews = true }: { relayed?: boolean; renews?: boolean } = {}) {
  let clock = Date.parse('2026-11-29T12:00:00Z')
  const renew = vi.fn(async () => renews)
  const recover = createRelayRecovery({ relayed: () => relayed, renew, now: () => clock })
  return { recover, renew, tick: (ms: number) => (clock += ms) }
}

describe('createRelayRecovery', () => {
  it("leaves alone anything that isn't the relay refusing this device's ticket", async () => {
    const { recover, renew } = setup()
    expect(await recover(new Response('{}', { status: 200 }))).toBe('not-relay')
    // A 401 from the server itself: a session it no longer holds.
    expect(await recover(new Response(JSON.stringify({ error: 'sign in' }), { status: 401 }))).toBe('not-relay')
    expect(await recover(new Response('not json', { status: 401 }))).toBe('not-relay')
    expect(renew).not.toHaveBeenCalled()
  })

  it('does nothing on a page that reaches its server directly', async () => {
    const { recover, renew } = setup({ relayed: false })
    expect(await recover(relayRefusal())).toBe('not-relay')
    expect(renew).not.toHaveBeenCalled()
  })

  it('renews the ticket when the relay refuses it, so the request can go again', async () => {
    const { recover, renew } = setup()
    expect(await recover(relayRefusal())).toBe('renewed')
    expect(renew).toHaveBeenCalledTimes(1)
  })

  it('shares one renewal between every request the relay refused at once', async () => {
    const { recover, renew } = setup()
    expect(await Promise.all([recover(relayRefusal()), recover(relayRefusal()), recover(relayRefusal())])).toEqual([
      'renewed',
      'renewed',
      'renewed',
    ])
    expect(renew).toHaveBeenCalledTimes(1)
  })

  // A device whose legato.fm sign-in ended: the health check polls every
  // 300 ms, and mustn't ask legato.fm for a ticket on each.
  it("says refused when no ticket can be had, and doesn't ask again for a while", async () => {
    const { recover, renew, tick } = setup({ renews: false })
    expect(await recover(relayRefusal())).toBe('refused')
    tick(RENEW_BACKOFF_MS - 1)
    expect(await recover(relayRefusal())).toBe('refused')
    expect(renew).toHaveBeenCalledTimes(1)
    tick(1)
    expect(await recover(relayRefusal())).toBe('refused')
    expect(renew).toHaveBeenCalledTimes(2)
  })

  // A ticket legato.fm issued and its relay still refuses: another won't
  // mend it, so a renewal that worked holds the next one off too.
  it("doesn't renew again straight after a renewal that worked", async () => {
    const { recover, renew, tick } = setup()
    expect(await recover(relayRefusal())).toBe('renewed')
    tick(1000)
    expect(await recover(relayRefusal())).toBe('refused')
    expect(renew).toHaveBeenCalledTimes(1)
    tick(RENEW_BACKOFF_MS)
    expect(await recover(relayRefusal())).toBe('renewed')
    expect(renew).toHaveBeenCalledTimes(2)
  })

  it('reads a renewal that threw as one that failed', async () => {
    let clock = 0
    const renew = vi.fn(async (): Promise<boolean> => {
      throw new TypeError('Failed to fetch')
    })
    const recover = createRelayRecovery({ relayed: () => true, renew, now: () => clock })
    expect(await recover(relayRefusal())).toBe('refused')
    clock += RENEW_BACKOFF_MS
    expect(await recover(relayRefusal())).toBe('refused')
    expect(renew).toHaveBeenCalledTimes(2)
  })
})
