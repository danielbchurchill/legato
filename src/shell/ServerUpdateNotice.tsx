import { useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { RELAY_SERVER_ID, SERVED_SERVER_ID, SERVER_HOST } from '../config/serverHost'
import type { ServerVersion } from '../hooks/useServerReady'
import { IconButton } from '../ui/IconButton'
import { dismissUpdate, OutOfDateContext, UpdateOfferContext, useUpdateOffer, type UpdateOffer } from './serverUpdate'

const PILL = 'rounded-full glass px-[16px] py-[6px] text-[length:var(--text-base)] text-[var(--color-muted)]'

/* The line that says this client needs a newer server (issue #193).
 *
 * A client newer than its server calls routes and reads fields that aren't
 * there yet, which otherwise just looks like a bug somewhere in the app. So
 * this names the server, says what it's running, and says what to do —
 * H9's recognise/diagnose/recover in one sentence — then stays out of the
 * way: muted Rubik (it's the app talking, not library data), a small glass
 * pill, and pointer-events off so it never sits on top of a click meant for
 * the graph. It stays up for as long as the heartbeat keeps reporting an
 * old server, and goes away by itself once the server is updated. It can't
 * be dismissed, since the app misbehaves against a server that old.
 *
 * App.tsx mounts this one over every layout, at the top of the window. On
 * the desktop shell the capsule sits there, so the notice hangs under the
 * capsule instead (OutOfDatePill, #424) and this one steps aside. */
export function ServerUpdateNotice() {
  const { server, underCapsule } = useContext(OutOfDateContext)
  if (!server || underCapsule) return null
  return (
    <div
      role="status"
      className={`pointer-events-none fixed top-[var(--spacing-panel)] left-1/2 z-20 -translate-x-1/2 whitespace-nowrap ${PILL}`}
    >
      <OutOfDateWording server={server} />
    </div>
  )
}

/* The same notice under the capsule (#424), first in what hangs there
 * (UnderCapsule.tsx), so it covers neither the map/library switch nor
 * search. Still no ×, and still no pointer events. It fades with the
 * capsule while search is open, since the palette opens over this spot,
 * and comes back when search closes. It wraps, centred, rather than run
 * under a panel, as the release pill under it does. */
export function OutOfDatePill({ hidden }: { hidden: boolean }) {
  const { server } = useContext(OutOfDateContext)
  if (!server) return null
  return (
    <div
      role="status"
      className={`pointer-events-none w-max max-w-full text-center transition-opacity duration-[var(--motion-fast)] ${PILL} ${hidden ? 'opacity-0' : ''}`}
    >
      <OutOfDateWording server={server} />
    </div>
  )
}

function OutOfDateWording({ server }: { server: ServerVersion }) {
  // A pre-#193 server reports no version at all; leaving the parenthetical
  // out is more honest than a placeholder, and still points at the same fix.
  const running = server.version ? ` (${server.version}${server.gitSha ? `, ${server.gitSha}` : ''})` : ''
  return (
    <>
      legato-server on {SERVER_HOST}
      {running} is out of date — update the server
    </>
  )
}

/* That a newer release is out (issue #110), on the desktop shell: a pill
 * hanging under the capsule (UnderCapsule.tsx renders it through UpdatePill,
 * which gives the desktop app's own update the place first), on its axis, so it
 * covers neither the map/library switch nor search (#405). It floats over
 * the stage and takes no room, so the library's header keeps its inset; at
 * most it covers part of the header until it's dismissed. It's no wider
 * than the palette, and wraps rather than leave the window.
 *
 * It names the server it's for, and dismissing it hides that release on
 * this device until the server offers a newer one. It takes pointer events,
 * unlike the out-of-date line, because its command is there to be selected
 * and copied, and its link to be clicked. The phone shell has no capsule;
 * a row in its Settings says the same (src/phone/SettingsPage.tsx). Out of
 * date wins over update available: there's no offer while the server is too
 * old for this client (serverUpdate.tsx). */
export function ServerUpdatePill({ hidden }: { hidden: boolean }) {
  const offer = useUpdateOffer()
  if (!offer) return null

  return (
    <UpdatePillFrame hidden={hidden}>
      <span className="min-w-0 select-text">
        <UpdateWording offer={offer} /> —{' '}
        {offer.action.kind === 'command' ? (
          <>
            {/* Rubik, not <code>'s default mono: DESIGN.md keeps Sometype Mono
             * for data off a disk file, and this is the app talking. */}
            run <code className="font-[family-name:var(--font-ui)] text-[var(--color-muted-hi)]">{offer.action.command}</code>
          </>
        ) : (
          <a href={offer.action.url} target="_blank" rel="noreferrer" className={PILL_ACTION}>
            download the latest release
          </a>
        )}
      </span>
      <IconButton
        icon="cancel"
        label="Dismiss until a newer release"
        size={24}
        tone="ink-3"
        round
        className="-my-[2px]"
        onClick={() => dismissUpdate(offer.latestVersion)}
      />
    </UpdatePillFrame>
  )
}

/** An update pill, with its × at the end. It hangs under the capsule
 * (UnderCapsule.tsx), which sets where and how wide; the desktop app's own
 * update (DesktopUpdatePill.tsx) is drawn the same way. */
export function UpdatePillFrame({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return (
    <div
      role="status"
      className={`flex w-max max-w-full items-center gap-[8px] pr-[6px] transition-opacity duration-[var(--motion-fast)] ${PILL} ${
        hidden ? 'pointer-events-none opacity-0' : 'pointer-events-auto'
      }`}
    >
      {children}
    </div>
  )
}

/** The pill's link-styled action: its words in the brighter muted ink,
 * underlined. */
export const PILL_ACTION = 'text-[var(--color-muted-hi)] underline underline-offset-2'

/* What the heartbeat brings (serverUpdate.ts): the offer, for the pill and
 * the phone's Settings row inside the app, and whether the server is out of
 * date, for the notice wherever it shows (#424). */
export function UpdateOfferProvider({
  server,
  name,
  children,
}: {
  server: ServerVersion | null
  name: string | null
  children?: ReactNode
}) {
  // Out of date wins: that notice says to update the server, and why.
  const update = server && !server.outOfDate ? server.update : null
  const offer = useMemo(() => (update ? { ...update, serverName: name } : null), [update, name])

  const outOfDate = server?.outOfDate ? server : null
  const [capsules, setCapsules] = useState(0)
  const claim = useCallback(() => {
    setCapsules((n) => n + 1)
    return () => setCapsules((n) => n - 1)
  }, [])
  const notice = useMemo(() => ({ server: outOfDate, underCapsule: capsules > 0, claim }), [outOfDate, capsules, claim])

  return (
    <UpdateOfferContext.Provider value={offer}>
      <OutOfDateContext.Provider value={notice}>{children}</OutOfDateContext.Provider>
    </UpdateOfferContext.Provider>
  )
}

/** "legato-server 0.1.0 is available for raspberrypi". A server that gave
 * no name goes by its short id, as the account's server list names one, or
 * by its address where this page doesn't know the id. */
export function UpdateWording({ offer }: { offer: UpdateOffer }) {
  const id = SERVED_SERVER_ID ?? RELAY_SERVER_ID
  return (
    <>
      legato-server {offer.latestVersion} is available for{' '}
      {offer.serverName ?? <span className="mono">{id ? `${id.slice(0, 8)}…` : SERVER_HOST}</span>}
    </>
  )
}
