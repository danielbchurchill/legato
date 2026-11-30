import { refusedByRelay } from '../auth/session'
import { RELAY_SERVER_ID, SERVER_ORIGIN } from '../config/serverHost'
import { HEALTH_TIMEOUT_MS } from './unreachable'
import { renewRelayTicket } from './legatoSignIn'

/* Getting back through legato.fm's relay once it turns this device's ticket
 * away (#540). A relay ticket lasts twelve hours (relay/src/signing-keys.ts),
 * and the app renews it on a timer (useRelayTicketRenewal) and when
 * /auth/status is refused (useAuth.ts). Both of those live behind the first
 * health check, though (App.tsx's OwnerGated renders only once the server
 * has answered), and through the relay the health check is the request the
 * relay refuses first. An installed app that opened after its ticket ran out,
 * which on a phone is any morning, asked /health three times a second all
 * day, got a 401 each time, and never asked for a ticket. So the health
 * check renews it itself (useServerReady.ts).
 *
 * One renewal at a time, shared by every request that met the refusal, and
 * none within RENEW_BACKOFF_MS of the last, whatever came of it. A device
 * whose legato.fm sign-in ended can't renew until someone signs in, and a
 * ticket refused straight after it was issued won't be mended by another;
 * without the wait, the health check would ask legato.fm for a ticket on
 * every poll. */

// Long enough that a stuck device asks legato.fm about twice a minute, short
// enough that a ticket refused for a moment (legato.fm restarting) is back
// well inside the minute.
export const RENEW_BACKOFF_MS = 30_000

/** What a refused request should do: send itself again on the fresh ticket,
 * give up because none could be had, or carry on because the refusal wasn't
 * the relay's. */
export type RelayRecovery = 'renewed' | 'refused' | 'not-relay'

export type RelayRecoveryDeps = {
  /** Whether this page reaches its server through the relay at all. */
  relayed: () => boolean
  /** Asks legato.fm for a fresh ticket and stores it. True when it did. */
  renew: () => Promise<boolean>
  now?: () => number
  backoffMs?: number
}

export function createRelayRecovery({ relayed, renew, now = Date.now, backoffMs = RENEW_BACKOFF_MS }: RelayRecoveryDeps) {
  let renewing: Promise<boolean> | null = null
  let triedAt: number | null = null

  /** Called with any response from under the relay base. */
  return async function recover(res: Response): Promise<RelayRecovery> {
    if (res.status !== 401 || !relayed() || !(await refusedByRelay(res))) return 'not-relay'
    if (!renewing) {
      if (triedAt !== null && now() - triedAt < backoffMs) return 'refused'
      triedAt = now()
      renewing = renew()
        .catch(() => false)
        .finally(() => {
          renewing = null
        })
    }
    return (await renewing) ? 'renewed' : 'refused'
  }
}

// The renewal's own limit. The health check's timer doesn't cover it, and a
// hung request to legato.fm would otherwise hold every check after it.
const renewWithin = (input: RequestInfo | URL, init?: RequestInit) =>
  fetch(input, { ...init, signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })

/** This page's: renews the ticket for SERVER_ORIGIN. */
export const recoverRelayTicket = createRelayRecovery({
  relayed: () => RELAY_SERVER_ID !== null,
  renew: () => renewRelayTicket(SERVER_ORIGIN, { fetchImpl: renewWithin }),
})
