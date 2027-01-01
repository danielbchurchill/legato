import { useEffect, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import whiteLogoSrc from '../assets/brand/white-logo.png'
import blackLogoSrc from '../assets/brand/black-logo.png'
import { storeRelayTicket, type StoredRelayTicket } from '../auth/relayTicket'
import { storeSession, type StoredSession } from '../auth/session'
import {
  clearRelaySession,
  fetchRelayMe,
  readRelaySession,
  RelaySignInError,
  signInWithRelay,
  type RelayProvider,
} from '../auth/relaySession'
import { IS_TAURI } from '../config/runtime'
import { DEFAULT_SERVER_ORIGIN, RELAY_SERVER_ID, SERVED_BY_SERVER, SERVER_ORIGIN } from '../config/serverHost'
import type { ResolvedTheme } from '../hooks/useTheme'
import { Button } from '../ui/Button'
import { SectionLabel } from '../ui/SectionLabel'
import { Spinner } from '../ui/Spinner'
import { StatusDot, type Status } from '../ui/StatusDot'
import { TextField } from '../ui/TextField'
import { originFor } from './address'
import { useDiscoveredServers, useYourServers, type Discovery, type YourServers } from './hooks'
import { verifyServerIdentity } from './identity'
import { readKnownServers, rememberServer } from './knownServers'
import { formatSince } from './lastSeen'
import { connectFailure, startBrowserConnect } from './legatoConnect'
import { describeLegatoFailure, signInWithLegato } from './legatoSignIn'
import type { ConnectReason } from './openConnect'
import { probeAddress, type NativeProbe } from './probe'
import { clearServerChoice, storeServerChoice } from './serverChoice'
import { relayBase, relayedServerId } from './serverPath'
import type { FoundServer, Reach } from './yourServers'

/* The connect screen (issue #117, plan 03's "Connecting a client"): which
 * Legato server this client talks to. Three ways to pick one, top to
 * bottom from least typing to most:
 *   1. on this network: servers advertising _legato._tcp, which the desktop
 *      app browses natively (src-tauri/src/discovery.rs). A browser can't,
 *      and says so rather than showing an empty list;
 *   2. your servers: the legato.fm account's linked servers, each marked at
 *      home, through legato.fm, or offline since … (yourServers.ts).
 *      legato.fm sign-in lives in the desktop app, so a browser without a
 *      legato.fm session says that too;
 *   3. an address: anything typed, checked first, with an error that says
 *      what's wrong (probe.ts).
 *
 * It takes over the window like the sign-in screens (OwnerGate.tsx), on the
 * bare canvas, from src/ui's controls. Connecting stores the choice and
 * reloads (serverChoice.ts); a page a server served opens the other
 * server's own page instead. Before a legato.fm access token goes to any
 * server, the server proves it holds its id's key (identity.ts). */

type Row = {
  key: string
  name: string
  detail: ReactNode
  status: Status
  action?: { label: string; onClick: () => void; busy?: boolean; disabled?: boolean }
  error?: string | null
}

export type RelayAccount =
  | { kind: 'unsupported' }
  | { kind: 'checking' }
  | { kind: 'signed-out'; configured: Record<RelayProvider, boolean> | null; waiting: RelayProvider | null; error?: string | null }
  | { kind: 'signed-in'; name: string }

export type ConnectScreenViewProps = {
  theme: ResolvedTheme
  reason: ConnectReason
  currentLabel: string
  network: Discovery
  networkRows: Row[]
  account: RelayAccount
  yours: YourServers
  yourRows: Row[]
  address: string
  addressBusy: boolean
  addressError: string | null
  onAddressChange: (value: string) => void
  onConnectAddress: () => void
  onRelaySignIn: (provider: RelayProvider) => void
  onRelayCancel: () => void
  /** A page a server served signs in through legato.fm's own page (#365),
   * one button, rather than the desktop app's provider buttons. */
  onBrowserSignIn?: (() => void) | null
  /** A page a server served, on its route through legato.fm, can't sign in
   * from there: only the server's own address can vouch for it
   * (legatoConnect.ts). This goes back to that address, named by host. */
  signInDirect?: { host: string; onOpen: () => void } | null
  /** Said under "your servers" where switching to legato.fm has a limit. */
  relayNote?: string | null
  onRetryYours: () => void
  onUseDefault: (() => void) | null
  onClose: (() => void) | null
}

const PROVIDER_LABELS: Record<RelayProvider, string> = { google: 'Google', github: 'GitHub' }

function ServerRow({ row }: { row: Row }) {
  return (
    <li className="flex flex-col gap-[6px] rounded-[var(--radius-card)] bg-[var(--color-wash)] px-[14px] py-[10px]">
      <div className="flex items-center gap-[12px]">
        <StatusDot status={row.status} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[length:var(--text-body)] text-[var(--color-ink)]" title={row.name}>
            {row.name}
          </p>
          <p className="truncate text-small text-[var(--color-ink-2)]">{row.detail}</p>
        </div>
        {row.action && (
          <Button variant="secondary" size="sm" onClick={row.action.onClick} disabled={row.action.disabled || row.action.busy}>
            {row.action.busy ? 'connecting…' : row.action.label}
          </Button>
        )}
      </div>
      {row.error && (
        <p role="alert" className="pl-[20px] text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">
          {row.error}
        </p>
      )}
    </li>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-[length:var(--text-secondary)] [text-wrap:pretty] text-[var(--color-ink-2)]">{children}</p>
}

const MAC = typeof navigator !== 'undefined' && /Macintosh/.test(navigator.userAgent)

function NetworkSection({ network, rows }: { network: Discovery; rows: Row[] }) {
  let body: ReactNode
  if (!network.supported) {
    body = (
      <Note>
        A browser can't look for servers on the network. The Legato desktop app finds them by itself; here, type the
        server's address below.
      </Note>
    )
  } else if (network.error) {
    body = <Note>{network.error}</Note>
  } else if (rows.length > 0) {
    body = (
      <ul className="flex flex-col gap-[8px]">
        {rows.map((row) => (
          <ServerRow key={row.key} row={row} />
        ))}
      </ul>
    )
  } else if (network.servers === null) {
    body = (
      <div className="flex items-center gap-[8px] text-[length:var(--text-secondary)] text-[var(--color-ink-2)]">
        <Spinner size={14} />
        Looking for Legato servers on this network…
      </div>
    )
  } else {
    body = (
      <Note>
        No Legato server has answered on this network yet. A server appears here once it's running on the same network
        as this computer.
        {MAC && ' If you turned down Legato’s request to find devices, allow it in System Settings → Privacy & Security → Local Network.'}
      </Note>
    )
  }
  return (
    <section className="flex flex-col gap-[12px]">
      <SectionLabel>on this network</SectionLabel>
      {body}
    </section>
  )
}

function YoursSection(props: {
  account: RelayAccount
  yours: YourServers
  rows: Row[]
  onRelaySignIn: (provider: RelayProvider) => void
  onRelayCancel: () => void
  onBrowserSignIn?: (() => void) | null
  signInDirect?: { host: string; onOpen: () => void } | null
  relayNote?: string | null
  onRetry: () => void
}) {
  const { account, yours, rows } = props
  let body: ReactNode
  if (account.kind === 'unsupported' || yours.kind === 'unsupported') {
    body = (
      <Note>
        Signing in to legato.fm is in the Legato desktop app for now, so a browser can't list your account's servers. Type
        a server's address below instead.
      </Note>
    )
  } else if (account.kind === 'checking' || (account.kind === 'signed-in' && yours.kind === 'loading')) {
    body = (
      <div className="flex items-center gap-[8px] text-[length:var(--text-secondary)] text-[var(--color-ink-2)]">
        <Spinner size={14} />
        Asking legato.fm for your servers…
      </div>
    )
  } else if (account.kind === 'signed-out' || yours.kind === 'signed-out') {
    const configured = account.kind === 'signed-out' ? account.configured : null
    const waiting = account.kind === 'signed-out' ? account.waiting : null
    const error = account.kind === 'signed-out' ? account.error : null
    body = (
      <>
        {props.onBrowserSignIn ? (
          <>
            <Note>Sign in to legato.fm so this page can reach this server through legato.fm when you're away from home.</Note>
            <div className="flex items-center gap-[var(--spacing-lg)]">
              <Button onClick={props.onBrowserSignIn}>sign in to legato.fm</Button>
            </div>
          </>
        ) : props.signInDirect ? (
          <>
            <Note>
              This app needs to sign in to legato.fm again, and that starts from the server's own address,{' '}
              <span className="mono">{props.signInDirect.host}</span>. Connect to your home network first, then open it.
            </Note>
            <div className="flex items-center gap-[var(--spacing-lg)]">
              <Button onClick={props.signInDirect.onOpen}>open the server directly</Button>
            </div>
          </>
        ) : waiting ? (
          <div className="flex items-center justify-between gap-[12px]">
            <Note>Finish signing in with {PROVIDER_LABELS[waiting]} in your browser.</Note>
            <Button onClick={props.onRelayCancel}>cancel</Button>
          </div>
        ) : (
          <Note>Sign in to legato.fm to see the servers linked to your account, and open them without a password.</Note>
        )}
        {!waiting && !props.onBrowserSignIn && !props.signInDirect && (
          <div className="flex items-center gap-[var(--spacing-lg)]">
            {(['google', 'github'] as const).map((provider) => (
              <Button key={provider} disabled={configured?.[provider] === false} onClick={() => props.onRelaySignIn(provider)}>
                sign in with {PROVIDER_LABELS[provider]}
              </Button>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">
            {error}
          </p>
        )}
      </>
    )
  } else if (yours.kind === 'error') {
    body = (
      <div className="flex items-center justify-between gap-[12px]">
        <Note>{yours.message}</Note>
        <Button onClick={props.onRetry}>try again</Button>
      </div>
    )
  } else if (rows.length === 0) {
    body = (
      <Note>
        No servers are linked to your legato.fm account yet. A server's owner links it in Legato, from Account, under
        legato.fm account.
      </Note>
    )
  } else {
    body = (
      <>
        <ul className="flex flex-col gap-[8px]">
          {rows.map((row) => (
            <ServerRow key={row.key} row={row} />
          ))}
        </ul>
        {props.relayNote && <Note>{props.relayNote}</Note>}
      </>
    )
  }
  return (
    <section className="flex flex-col gap-[12px]">
      <SectionLabel action={account.kind === 'signed-in' ? <span className="text-small text-[var(--color-ink-3)]">{account.name}</span> : undefined}>
        your servers
      </SectionLabel>
      {body}
    </section>
  )
}

export function ConnectScreenView(props: ConnectScreenViewProps) {
  const heading =
    props.reason === 'unreachable'
      ? `Can't reach ${props.currentLabel}`
      : props.reason === 'signed-out'
        ? 'Connect to a different server'
        : 'Connect to a server'
  return (
    <div className="fixed inset-0 overflow-y-auto bg-[var(--color-canvas)] text-[var(--color-ink)]">
      <div className="mx-auto flex min-h-full max-w-[480px] flex-col gap-[28px] px-[24px] py-[56px]">
        <div className="flex flex-col items-center gap-[14px] text-center">
          {/* #668: the L mark, as the rail has it, where the wordmark was. */}
          <img
            src={props.theme === 'light' ? blackLogoSrc : whiteLogoSrc}
            alt="legato"
            draggable={false}
            className="size-[64px] select-none"
          />
          <h1 className="text-title text-[var(--color-ink)]">{heading}</h1>
          <p className="text-[15px] leading-[22px] [text-wrap:pretty] text-[var(--color-ink-2)]">
            {props.reason === 'unreachable'
              ? 'Pick another server, or check that this one is running and on your network.'
              : `Now using ${props.currentLabel}. Pick a server on this network, one of yours, or type its address.`}
          </p>
        </div>

        <NetworkSection network={props.network} rows={props.networkRows} />
        <YoursSection
          account={props.account}
          yours={props.yours}
          rows={props.yourRows}
          onRelaySignIn={props.onRelaySignIn}
          onRelayCancel={props.onRelayCancel}
          onBrowserSignIn={props.onBrowserSignIn}
          signInDirect={props.signInDirect}
          relayNote={props.relayNote}
          onRetry={props.onRetryYours}
        />

        <section className="flex flex-col gap-[12px]">
          <SectionLabel>an address</SectionLabel>
          <form
            className="flex items-center gap-[10px]"
            onSubmit={(e) => {
              e.preventDefault()
              props.onConnectAddress()
            }}
          >
            <TextField
              value={props.address}
              onChange={props.onAddressChange}
              label="Server address"
              placeholder="192.168.1.20, musicbox.local or https://…"
              className="flex-1"
            />
            <Button type="submit" variant="primary" disabled={props.addressBusy || !props.address.trim()}>
              {props.addressBusy ? 'checking…' : 'connect'}
            </Button>
          </form>
          {props.addressError ? (
            <p role="alert" className="text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">
              {props.addressError}
            </p>
          ) : (
            <span className="text-small text-[var(--color-ink-3)]">
              An IP address, a name on your network, or your own domain. Without a port, Legato tries 8899.
            </span>
          )}
        </section>

        {(props.onUseDefault || props.onClose) && (
          <div className="flex items-center justify-center gap-[var(--spacing-lg)] pt-[4px]">
            {props.onUseDefault && <Button onClick={props.onUseDefault}>use this computer's server</Button>}
            {props.onClose && <Button onClick={props.onClose}>back</Button>}
          </div>
        )}
      </div>
    </div>
  )
}

function hostOf(origin: string): string {
  return new URL(origin).host
}

function reachRow(reach: Reach): { status: Status; detail: ReactNode } {
  switch (reach.kind) {
    case 'checking':
      return { status: 'idle', detail: 'checking…' }
    case 'home':
      return {
        status: 'ok',
        detail: (
          <>
            at home · <span className="mono">{hostOf(reach.origin)}</span>
          </>
        ),
      }
    case 'relay':
      return { status: 'ok', detail: 'through legato.fm' }
    case 'offline':
      return {
        status: 'idle',
        detail: reach.since ? `offline since ${formatSince(reach.since)}` : 'offline · not reached from this device yet',
      }
  }
}

/** What the screen calls the server in use: through the relay, its name
 * rather than legato.fm's host. */
function currentServerLabel(): string {
  if (!RELAY_SERVER_ID) return hostOf(SERVER_ORIGIN)
  return `${readKnownServers()[RELAY_SERVER_ID]?.name ?? 'your server'} through legato.fm`
}

/** Where connecting goes: the chosen server is stored and the page reloads
 * onto it, with a legato.fm session already in place when there is one,
 * and the relay ticket when it's reached through legato.fm. A page a server
 * served opens another server's own page instead, except through the
 * relay, whose pages run no script. Its own address is a reload too, with
 * the saved choice cleared: opened with a route through legato.fm still
 * saved, the page would go straight back to that route. */
function goTo(origin: string, session?: StoredSession, relayTicket?: StoredRelayTicket): void {
  if (session) storeSession(session, localStorage, origin)
  if (relayTicket) storeRelayTicket(relayTicket, localStorage, origin)
  if (SERVED_BY_SERVER && !relayedServerId(origin) && origin !== DEFAULT_SERVER_ORIGIN) {
    window.location.assign(`${origin}/`)
    return
  }
  if (origin === DEFAULT_SERVER_ORIGIN) clearServerChoice()
  else storeServerChoice(origin)
  window.location.reload()
}

const nativeProbe = IS_TAURI ? (origin: string) => invoke<NativeProbe>('probe_server', { origin }) : null

// Where this client can hold a legato.fm session: the desktop app, a page
// a server served (which signs in through legato.fm's own page, #365), and
// any page that already holds one.
const ACCOUNT_SUPPORTED = IS_TAURI || SERVED_BY_SERVER || readRelaySession() !== null
// A page a server served signs in with its server's say-so, which only the
// server's own address gives (legatoConnect.ts), so not on the relay path.
const BROWSER_SIGN_IN = !IS_TAURI && SERVED_BY_SERVER && !RELAY_SERVER_ID
const SIGN_IN_DIRECT = !IS_TAURI && SERVED_BY_SERVER && RELAY_SERVER_ID !== null

// Switching to legato.fm reloads the page (serverHost.ts resolves the
// server as it loads). Away from home a page a server served loads only
// from an installed app's shell worker (#128), so a tab that has none says
// so where the switch is offered.
function relayNote(): string | null {
  if (!SERVED_BY_SERVER || IS_TAURI) return null
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) return null
  return `Switching to legato.fm reloads this page, which only loads from ${hostOf(window.location.origin)} while you're at home. To use Legato away from home, install it from this server over https.`
}

export function ConnectScreen({ theme, reason, onClose }: { theme: ResolvedTheme; reason: ConnectReason; onClose: (() => void) | null }) {
  const network = useDiscoveredServers()
  const [account, setAccount] = useState<RelayAccount>(() =>
    !ACCOUNT_SUPPORTED
      ? { kind: 'unsupported' }
      : readRelaySession()
        ? { kind: 'checking' }
        : { kind: 'signed-out', configured: null, waiting: null, error: connectFailure() },
  )
  const { state: yours, reload: reloadYours } = useYourServers(network, account.kind === 'signed-in', ACCOUNT_SUPPORTED)
  const [address, setAddress] = useState('')
  const [addressBusy, setAddressBusy] = useState(false)
  const [addressError, setAddressError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!ACCOUNT_SUPPORTED) return
    let cancelled = false
    const token = readRelaySession()?.token ?? null
    // A page with no session has nothing to ask legato.fm, whose CORS
    // answers a web client's page only once it holds one (#365).
    if (!token && !IS_TAURI) return
    fetchRelayMe(token)
      .then((me) => {
        if (cancelled) return
        if (me.user) setAccount({ kind: 'signed-in', name: me.user.displayName ?? me.user.email ?? 'legato.fm' })
        else {
          if (token) clearRelaySession()
          setAccount({ kind: 'signed-out', configured: me.configured, waiting: null })
        }
      })
      .catch((err: unknown) => {
        // Said, because this isn't a sign-in that ended: legato.fm couldn't
        // be asked, and the session is still here for the next try.
        const error = err instanceof Error ? err.message : String(err)
        if (!cancelled) setAccount({ kind: 'signed-out', configured: null, waiting: null, error })
      })
    return () => {
      cancelled = true
    }
  }, [])

  const linkedIds = new Set(yours.kind === 'listed' ? yours.servers.map((s) => s.serverId) : [])
  const signedIn = account.kind === 'signed-in'

  // Connect to a server that just proved its id: with legato.fm when it's
  // one of the account's, otherwise straight to its own sign-in screen.
  const connectVerified = async (key: string, origin: string, serverId: string, name: string) => {
    rememberServer(serverId, { origin, name })
    if (!signedIn || !linkedIds.has(serverId)) return goTo(origin)
    const result = await signInWithLegato(origin, serverId)
    if (result.ok) return goTo(origin, result.session)
    setRowErrors((e) => ({ ...e, [key]: describeLegatoFailure(result.failure, name) }))
  }

  const connectFound = async (server: FoundServer) => {
    setBusyKey(server.instance)
    setRowErrors((e) => ({ ...e, [server.instance]: '' }))
    try {
      const origins = server.addresses.map((a) => originFor(a, server.port))
      if (!server.id) {
        // A server too old to advertise its id: nothing to check it against,
        // and nothing but its own sign-in screen to send it.
        if (origins[0]) goTo(origins[0])
        return
      }
      for (const origin of origins) {
        if ((await verifyServerIdentity(origin, server.id)).ok) return await connectVerified(server.instance, origin, server.id, server.name)
      }
      setRowErrors((e) => ({
        ...e,
        [server.instance]: `${server.name} didn't prove it's the server it advertises, at any of its addresses, so Legato didn't connect.`,
      }))
    } finally {
      setBusyKey(null)
    }
  }

  const connectYours = async (serverId: string, name: string, origin: string) => {
    setBusyKey(serverId)
    setRowErrors((e) => ({ ...e, [serverId]: '' }))
    try {
      const result = await signInWithLegato(origin, serverId)
      if (result.ok) return goTo(origin, result.session)
      setRowErrors((e) => ({ ...e, [serverId]: describeLegatoFailure(result.failure, name) }))
    } finally {
      setBusyKey(null)
    }
  }

  // Through legato.fm's relay (#365): the same legato.fm sign-in, against
  // the server's base on the relay.
  const connectRelay = async (serverId: string, name: string) => {
    setBusyKey(serverId)
    setRowErrors((e) => ({ ...e, [serverId]: '' }))
    try {
      const base = relayBase(serverId)
      const result = await signInWithLegato(base, serverId)
      if (result.ok) return goTo(base, result.session, result.relayTicket)
      setRowErrors((e) => ({ ...e, [serverId]: describeLegatoFailure(result.failure, name) }))
    } finally {
      setBusyKey(null)
    }
  }

  const connectAddress = async () => {
    setAddressBusy(true)
    setAddressError(null)
    try {
      const outcome = await probeAddress(address, { native: nativeProbe })
      if (!outcome.ok) return setAddressError(outcome.message)
      const status = (await fetch(`${outcome.origin}/api/v1/auth/status`, { credentials: 'omit' })
        .then((r) => r.json())
        .catch(() => null)) as { legato?: { serverId?: string } } | null
      const serverId = status?.legato?.serverId
      if (!serverId) return goTo(outcome.origin)
      const identity = await verifyServerIdentity(outcome.origin, serverId)
      if (!identity.ok) {
        return setAddressError(
          `${hostOf(outcome.origin)} answered as a Legato server but couldn't prove which one, so Legato didn't connect.`,
        )
      }
      rememberServer(serverId, { origin: outcome.origin, name: outcome.name })
      if (!signedIn || !linkedIds.has(serverId)) return goTo(outcome.origin)
      const result = await signInWithLegato(outcome.origin, serverId)
      if (result.ok) return goTo(outcome.origin, result.session)
      setAddressError(describeLegatoFailure(result.failure, outcome.name ?? hostOf(outcome.origin)))
    } finally {
      setAddressBusy(false)
    }
  }

  const browserSignIn = async () => {
    setAccount({ kind: 'signed-out', configured: null, waiting: null })
    const problem = await startBrowserConnect()
    if (problem) setAccount({ kind: 'signed-out', configured: null, waiting: null, error: problem })
  }

  const relaySignIn = async (provider: RelayProvider) => {
    const configured = account.kind === 'signed-out' ? account.configured : null
    setAccount({ kind: 'signed-out', configured, waiting: provider })
    try {
      const user = await signInWithRelay(provider, { invoke })
      setAccount({ kind: 'signed-in', name: user.displayName ?? user.email ?? 'legato.fm' })
      reloadYours()
    } catch (err) {
      // Cancelling is the user's own choice, not an error.
      const cancelled = err instanceof RelaySignInError && err.kind === 'cancelled'
      setAccount({ kind: 'signed-out', configured, waiting: null, error: cancelled ? null : err instanceof Error ? err.message : String(err) })
    }
  }

  const found = network.supported ? (network.servers ?? []) : []
  const networkRows: Row[] = found.map((server) => {
    const here = server.addresses.some((a) => originFor(a, server.port) === SERVER_ORIGIN)
    return {
      key: server.instance,
      name: server.name,
      status: here ? 'accent' : 'ok',
      detail: (
        <>
          <span className="mono">{server.addresses[0] ? hostOf(originFor(server.addresses[0], server.port)) : server.instance}</span>
          {server.version && (
            <>
              {' · '}
              <span className="mono">{server.version}</span>
            </>
          )}
          {here && ' · in use'}
        </>
      ),
      action: here ? undefined : { label: 'connect', onClick: () => void connectFound(server), busy: busyKey === server.instance },
      error: rowErrors[server.instance] || null,
    }
  })

  const yourRows: Row[] =
    yours.kind === 'listed'
      ? yours.servers.map(({ serverId, name, reach }) => {
          const { status, detail } = reachRow(reach)
          const here =
            (reach.kind === 'home' && reach.origin === SERVER_ORIGIN) || (reach.kind === 'relay' && RELAY_SERVER_ID === serverId)
          const busy = busyKey === serverId
          return {
            key: serverId,
            name,
            status: here ? 'accent' : status,
            detail: here ? <>{detail} · in use</> : detail,
            action: here
              ? undefined
              : reach.kind === 'home'
                ? { label: 'connect', onClick: () => void connectYours(serverId, name, reach.origin), busy }
                : reach.kind === 'relay'
                  ? { label: 'connect', onClick: () => void connectRelay(serverId, name), busy }
                  : undefined,
            error: rowErrors[serverId] || null,
          }
        })
      : []

  const usingDefault = SERVER_ORIGIN === DEFAULT_SERVER_ORIGIN
  return (
    <ConnectScreenView
      theme={theme}
      reason={reason}
      currentLabel={IS_TAURI && usingDefault ? "this computer's server" : currentServerLabel()}
      network={network}
      networkRows={networkRows}
      account={account}
      yours={yours}
      yourRows={yourRows}
      address={address}
      addressBusy={addressBusy}
      addressError={addressError}
      onAddressChange={setAddress}
      onConnectAddress={() => void connectAddress()}
      onRelaySignIn={(provider) => void relaySignIn(provider)}
      onRelayCancel={() => void invoke('relay_sign_in_cancel')}
      onBrowserSignIn={BROWSER_SIGN_IN ? () => void browserSignIn() : null}
      signInDirect={
        SIGN_IN_DIRECT ? { host: hostOf(DEFAULT_SERVER_ORIGIN), onOpen: () => goTo(DEFAULT_SERVER_ORIGIN) } : null
      }
      relayNote={relayNote()}
      onRetryYours={reloadYours}
      onUseDefault={!SERVED_BY_SERVER && !usingDefault ? () => goTo(DEFAULT_SERVER_ORIGIN) : null}
      onClose={onClose}
    />
  )
}
