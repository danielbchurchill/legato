import { useRef } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { useWsEvent } from '../hooks/useWs'
import { formatCount } from '../ui/format'
import { useToast } from '../ui/toastContext'

/* A scan finishes and its map is drawn, but the credits, covers and band
 * members that join one artist to another come from lookups that go on
 * afterwards, about one a second: three hours for a library of 1,300
 * tracks. Nothing said so. The map looked finished and sparse, and Insights
 * had little to show.
 *
 * So the first scan to finish with a long run of lookups ahead says it
 * once. A handful isn't worth a notice, and neither is a second one in the
 * same sitting: Library health keeps the count from then on. */

/** About a minute's worth, at MusicBrainz's one a second. */
export const LOOKUPS_WORTH_SAYING = 60

export function lookupsNotice(left: number): { title: string; description: string } {
  return {
    title: 'still looking things up',
    description: `${formatCount(left)} lookups to go. Credits, covers and band members appear as they finish, and Library health shows how far along it is.`,
  }
}

export function useLookupsNotice(): void {
  const toast = useToast()
  const told = useRef(false)
  useWsEvent(['scan:done'], (payload) => {
    // Removing a folder ends on the same event, with no scan behind it.
    if (told.current || (payload as { jobId?: number | null } | undefined)?.jobId == null) return
    void fetch(`${API}/enrich/status`)
      .then((r) => (r.ok ? (r.json() as Promise<{ left?: unknown }>) : null))
      .then((status) => {
        const left = typeof status?.left === 'number' ? status.left : 0
        if (told.current || left < LOOKUPS_WORTH_SAYING) return
        told.current = true
        toast.show({ ...lookupsNotice(left), duration: 10_000 })
      })
      .catch(() => undefined)
  })
}
