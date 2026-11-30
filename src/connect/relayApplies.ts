import { useEffect, useState } from 'react'
import { readRelaySession } from '../auth/relaySession'
import type { AuthStatus } from '../auth/useAuth'
import { API_BASE, RELAY_SERVER_ID } from '../config/serverHost'
import { neverUseRelay } from './connectionPath'
import { LINK_CHANGED_EVENT } from './legatoLink'

/* Whether "never use the relay" is a setting this device has any use for
 * (#553). The pin keeps a device off its server's route through legato.fm,
 * and there's only such a route once the server is linked to a legato.fm
 * account. To everyone else it was a switch about a relay they don't have.
 *
 * It applies when the pin is already on (so it can be turned off), when
 * this page came through the relay or holds a legato.fm session, or when
 * the server says it's linked. The first three are known as the page
 * loads; the last is one request when Settings opens, and again when a
 * link finishes. */

function knownAtLoad(): boolean {
  try {
    return neverUseRelay() || RELAY_SERVER_ID != null || readRelaySession() != null
  } catch {
    // Storage refused: nothing here says there's a relay.
    return false
  }
}

export function useRelayApplies(): boolean {
  const [applies, setApplies] = useState(knownAtLoad)
  useEffect(() => {
    if (applies) return
    let gone = false
    const ask = () => {
      void fetch(`${API_BASE}/auth/status`)
        .then((r) => (r.ok ? (r.json() as Promise<AuthStatus>) : null))
        .then((status) => {
          if (!gone && status?.legato?.linked === true) setApplies(true)
        })
        .catch(() => undefined)
    }
    ask()
    window.addEventListener(LINK_CHANGED_EVENT, ask)
    return () => {
      gone = true
      window.removeEventListener(LINK_CHANGED_EVENT, ask)
    }
  }, [applies])
  return applies
}
