import type { ReactNode } from 'react'
import { AccountAvatar } from '../auth/AccountAvatar'
import { useAccount } from '../auth/accountContext'
import { RELAY_SERVER_ID, SERVER_ORIGIN } from '../config/serverHost'
import { useAwayFromHome } from '../connect/awayFromHome'
import { placeLabel } from '../connect/describeConnection'
import { readLastSeen } from '../connect/lastSeen'
import type { usePlayback } from '../playback/usePlayback'
import { useStreamQuality } from '../playback/useStreamQuality'
import { ConnectionDetails, PlaceIcon } from '../shell/ConnectionIndicator'
import { Icon, type IconName } from '../ui/Icon'
import { Popover } from '../ui/Popover'
import { StatusDot } from '../ui/StatusDot'
import { useAttention, worstStatus } from './libraryHealth'
import { PageScroller } from './PhonePage'

/* You (Legato v4, #643): what the desktop's rail holds, behind the avatar
 * on every tab. A pushed page on the tab it was opened from.
 *
 * A card with the account (the Account page) and the connection (the
 * desktop indicator's explanation, ConnectionDetails), then a card of
 * places: Library health, with a dot and how many lists need a look, and
 * Settings. The handoff's History, Insights and "Folders and tags" rows come
 * with their pages (#644); Insights is under Settings meanwhile. */

type Playback = ReturnType<typeof usePlayback>

type YouPageProps = {
  playback: Playback
  onOpenAccount: () => void
  onOpenHealth: () => void
  onOpenSettings: () => void
}

export function YouPage({ playback, onOpenAccount, onOpenHealth, onOpenSettings }: YouPageProps) {
  return (
    <PageScroller className="px-[16px]">
      <h1 className="-mt-[10px] text-display text-[var(--color-ink)]">You</h1>
      <div className="mt-[14px] flex flex-col gap-[14px]">
        <Card>
          <AccountRow onOpen={onOpenAccount} />
          <ConnectionRow playback={playback} onOpenSettings={onOpenSettings} />
        </Card>
        <Card>
          <HealthRow onOpen={onOpenHealth} />
          <PlaceRow icon="settings" title="Settings" onClick={onOpenSettings} />
        </Card>
        <p className="text-small [text-wrap:pretty] text-[var(--color-ink-2)]">
          Only what belongs to a computer stays there: the output device, launch at login, keep awake and the tray.
        </p>
      </div>
    </PageScroller>
  )
}

/* Solid, 16px corners, a hairline edge; rows divided by hairlines. */
function Card({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col divide-y divide-[var(--color-line)] overflow-hidden rounded-[16px] border border-[var(--color-line)] bg-[var(--color-solid)]">
      {children}
    </div>
  )
}

const ROW = 'flex min-h-[52px] w-full items-center gap-[12px] px-[14px] text-left'

function Chevron() {
  return <Icon name="chevron-right" size={20} className="shrink-0 text-[var(--color-ink-3)]" />
}

/* 72px: the 44px picture or initials, the name over the role and the
 * server. */
function AccountRow({ onOpen }: { onOpen: () => void }) {
  const user = useAccount()
  const name = user?.displayName ?? user?.email ?? (user?.role === 'owner' ? 'owner' : 'signed in')
  const role = user?.role === 'owner' ? 'owner' : 'signed in'
  const server = readLastSeen(SERVER_ORIGIN)?.name ?? (RELAY_SERVER_ID ? 'legato.fm' : new URL(SERVER_ORIGIN).host)
  return (
    <button type="button" onClick={onOpen} aria-label={`Account: ${name}`} className={`${ROW} min-h-[72px]`}>
      <AccountAvatar user={user} size="row" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[16px] leading-[21px] font-medium text-[var(--color-ink)]">{name}</span>
        <span className="truncate text-secondary text-[var(--color-ink-2)]">
          {role} · {server}
        </span>
      </span>
      <Chevron />
    </button>
  )
}

/* The path's glyph, where it is ("Home network") over the stream's quality
 * in mono, as the rail's indicator names them (#118). It opens the same
 * explanation. */
function ConnectionRow({ playback, onOpenSettings }: { playback: Playback; onOpenSettings: () => void }) {
  const { status } = playback
  const { path, ...quality } = useStreamQuality({ embedded: false, currentFileId: status.currentFileId, streaming: status.streaming })
  const { where } = useAwayFromHome()
  const place = placeLabel(path, where)
  return (
    <Popover
      label="Connection"
      placement="bottom"
      align="start"
      className="w-[min(320px,calc(100vw-32px))] p-[16px]"
      trigger={({ open, ...trigger }) => (
        <button
          type="button"
          {...trigger}
          aria-label={`${place} · ${quality.label}`}
          className={`${ROW} ${open ? 'bg-[var(--color-wash)]' : ''}`}
        >
          <PlaceIcon path={path} where={where} size={22} className="shrink-0 text-[var(--color-ink-2)]" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[16px] leading-[21px] text-[var(--color-ink)]">{place}</span>
            <span className="mono truncate text-mono text-[var(--color-ink-2)]">{quality.label}</span>
          </span>
          <Chevron />
        </button>
      )}
    >
      {(close) => (
        <ConnectionDetails
          path={path}
          where={where}
          sentence={quality.sentence}
          onOpenSettings={() => {
            close()
            onOpenSettings()
          }}
        />
      )}
    </Popover>
  )
}

/* A dot and "3 need a look" while any of health's lists has something in
 * it; nothing when all's clear, or before it's known. */
function HealthRow({ onOpen }: { onOpen: () => void }) {
  const { rows } = useAttention()
  const count = rows?.length ?? 0
  return (
    <PlaceRow
      icon="database"
      title="Library health"
      onClick={onOpen}
      status={
        rows != null &&
        count > 0 && (
          <>
            <StatusDot status={worstStatus(rows)} />
            <span className="truncate text-secondary text-[var(--color-ink-2)]">
              {count === 1 ? '1 needs a look' : `${count} need a look`}
            </span>
          </>
        )
      }
    />
  )
}

/* 52px: a 22px glyph, a 16px title, an optional status, a chevron. */
function PlaceRow({ icon, title, status, onClick }: { icon: IconName; title: string; status?: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={ROW}>
      <Icon name={icon} size={22} className="shrink-0 text-[var(--color-ink-2)]" />
      <span className="min-w-0 flex-1 truncate text-[16px] leading-[21px] text-[var(--color-ink)]">{title}</span>
      {status && <span className="flex min-w-0 shrink items-center gap-[6px]">{status}</span>}
      <Chevron />
    </button>
  )
}
