import { useState } from 'react'
import { AccountAvatar } from '../auth/AccountAvatar'
import { useAccount } from '../auth/accountContext'
import { useMapModes, type TrailScope } from '../canvas/mapModes'
import { RELAY_SERVER_ID, SERVER_ORIGIN } from '../config/serverHost'
import { neverUseRelay, setNeverUseRelay } from '../connect/connectionPath'
import { AWAY_QUALITY_OPTIONS, awayApplies, awayFromHome, useAwayFromHome } from '../connect/awayFromHome'
import { useRelayApplies } from '../connect/relayApplies'
import { serverWords } from '../connect/awayNotice'
import { readLastSeen } from '../connect/lastSeen'
import { openConnectScreen } from '../connect/openConnect'
import type { Settings } from '../hooks/useSettings'
import type { ThemePreference } from '../hooks/useTheme'
import { useLibraryChanges, useLibraryStats } from '../library/useLibraryChanges'
import { useRebuildMap } from '../panels/useRebuildMap'
import { QUALITY_OPTIONS, readQualityPreference, storeQualityPreference } from '../playback/quality'
import { UpdateWording } from '../shell/ServerUpdateNotice'
import { dismissUpdate, useUpdateOffer } from '../shell/serverUpdate'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { SectionLabel } from '../ui/SectionLabel'
import { Shimmer } from '../ui/Skeleton'
import { StatusDot } from '../ui/StatusDot'
import { Switch } from '../ui/Switch'
import { Tabs } from '../ui/Tabs'
import { plural } from '../ui/format'
import { useAttention, worstStatus } from './libraryHealth'
import { pushPhonePage } from './navigation'
import { PageGroup, PageRow, RowValue } from './PageGroup'
import { TrashSettingsRow } from './TrashPage'

/* Settings on the phone (#389, Legato Mobile v2's screen 9): a pushed page
 * of grouped cards, under a row for the account (#470) that pushes the
 * Account page. Appearance, library and playback are the handoff's; the rest
 * are the desktop Settings panel's groups that mean something on a phone. Left out: the output device, launch at login, keep awake and the
 * tray (the desktop app's own), shortcuts (no keyboard), focus on hover (no
 * hover) and volume levelling (only the native player applies ReplayGain).
 * The library's folders are You's "Folders and tags" (FoldersPage.tsx), and
 * Insights is in You too (#644). Map & motion leads with the map's modes
 * (#639), the device's, as the desktop's map group does: follow along when
 * playback starts, the queue as a route and the listening trail, and while
 * the trail shows, which stretch of it, since a phone has no trail pill to
 * choose it on. The mini-map stays on the desktop. The handoff's gapless,
 * crossfade, lyrics and "download over cellular" switches have nothing
 * behind them yet, and DESIGN.md rules out a switch that does nothing. */

// The themes' own canvases, as the desktop's theme tiles draw them: a
// preview of paper has to stay paper while the app is in ink.
// The trail pill's words on the desktop (MapChrome.tsx).
const TRAIL_OPTIONS = [
  { value: 'session', label: 'this session' },
  { value: 'today', label: 'today' },
  { value: 'week', label: '7 days' },
] as const satisfies readonly { value: TrailScope; label: string }[]

const THEME_OPTIONS = [
  { value: 'dark', label: 'ink', swatch: '#0f1214' },
  { value: 'light', label: 'paper', swatch: '#ebe6dc' },
  { value: 'system', label: 'system' },
] as const satisfies readonly { value: ThemePreference; label: string; swatch?: string }[]

type SettingsPageProps = {
  settings: Settings
  updateSettings: (partial: Settings) => Promise<void>
  themePreference: ThemePreference
  onSetThemePreference: (preference: ThemePreference) => void
}

export function SettingsPage({ settings, updateSettings, themePreference, onSetThemePreference }: SettingsPageProps) {
  const rebuildMap = useRebuildMap()
  const mapModes = useMapModes()
  const { mode } = mapModes
  // Missing means on, as the server reads it (server/src/enrich/queue.ts).
  const enrichmentEnabled = settings.enrichmentEnabled !== 'false'
  const reducedMotionForced = settings.reducedMotionForced === 'true'

  return (
    <div className="flex flex-col">
      <AccountRow />

      <section className="flex flex-col">
        <SectionLabel className="px-[4px] pt-[20px] pb-[8px]">appearance</SectionLabel>
        <div className="flex flex-col gap-[14px] rounded-[16px] border border-[var(--color-line)] bg-[var(--color-solid)] p-[16px]">
          <Tabs label="Theme" size="xl" options={THEME_OPTIONS} value={themePreference} onChange={onSetThemePreference} />
          <p className="text-[13px] leading-[18px] text-[var(--color-ink-2)]">
            Stored on this device only, so your phone and laptop can differ.
          </p>
        </div>
      </section>

      <PageGroup label="library">
        <SourceRow />
        <UpdateRow />
        <PageRow label="Change server" onClick={() => openConnectScreen()} chevron />
        <HealthRow />
        <TrashSettingsRow />
      </PageGroup>

      <PlaybackGroup />

      <PageGroup label="map & motion">
        <PageRow
          label="Follow along when playback starts"
          trailing={
            <Switch
              size="xl"
              checked={mapModes.prefs.followAlong}
              onChange={mapModes.setFollowAlongAtStart}
              accessibilityLabel="Follow along when playback starts: the map keeps the playing track in frame"
            />
          }
        />
        <PageRow
          label="Show the queue as a route"
          trailing={
            <Switch
              size="xl"
              checked={mode.route}
              onChange={(on) => mapModes.setMode({ ...mode, route: on })}
              accessibilityLabel="Show the queue as a route on the map"
            />
          }
        />
        <PageRow
          label="Show the listening trail"
          trailing={
            <Switch
              size="xl"
              checked={mode.trail != null}
              onChange={(on) => mapModes.setMode({ ...mode, trail: on ? (mode.trail ?? 'session') : null })}
              accessibilityLabel="Show the listening trail on the map"
            />
          }
        />
        {mode.trail != null && (
          <div className="py-[12px]">
            <Tabs
              label="The trail shows"
              size="xl"
              options={TRAIL_OPTIONS}
              value={mode.trail}
              onChange={(trail) => mapModes.setMode({ ...mode, trail })}
            />
          </div>
        )}
        <PageRow
          label="Reduce motion"
          trailing={
            <Switch
              size="xl"
              checked={reducedMotionForced}
              onChange={(v) => void updateSettings({ reducedMotionForced: v ? 'true' : 'false' })}
              accessibilityLabel="Reduce motion, whatever the system setting"
            />
          }
        />
        <PageRow
          label="Look up metadata online"
          trailing={
            <Switch
              size="xl"
              checked={enrichmentEnabled}
              onChange={(v) => void updateSettings({ enrichmentEnabled: v ? 'true' : 'false' })}
              accessibilityLabel="Look up MusicBrainz metadata and cover art automatically"
            />
          }
        />
        <PageRow
          label={rebuildMap.rebuilding ? <Shimmer>Rebuilding…</Shimmer> : 'Rebuild map layout'}
          onClick={rebuildMap.rebuilding ? undefined : rebuildMap.ask}
          chevron={!rebuildMap.rebuilding}
        />
        {rebuildMap.dialog}
      </PageGroup>
    </div>
  )
}

/* Who this device is signed in as, first on the page as a phone's own
 * account row is (#470): the picture or initials, the name, and the Account
 * page behind it, which holds the account and legato.fm cards the desktop's
 * Account panel does. */
function AccountRow() {
  const user = useAccount()
  const name = user?.displayName ?? user?.email ?? (user?.role === 'owner' ? 'owner' : 'signed in')
  const detail = user?.role === 'owner' ? "this server's owner" : `signed in with ${user?.provider ?? 'unknown'}`
  return (
    <section className="flex flex-col pt-[8px]">
      <button
        type="button"
        onClick={() => pushPhonePage('account')}
        aria-label={`Account: ${name}`}
        className="flex min-h-[72px] w-full items-center gap-[12px] rounded-[16px] border border-[var(--color-line)] bg-[var(--color-solid)] px-[16px] py-[12px] text-left"
      >
        <AccountAvatar user={user} size="row" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[17px] leading-[22px] font-medium text-[var(--color-ink)]">{name}</span>
          <span className="truncate text-[13px] leading-[18px] text-[var(--color-ink-2)]">{detail}</span>
        </span>
        <span className="inline-flex shrink-0 -rotate-90 text-[var(--color-ink-3)]">
          <Icon name="chevron-down" size={18} />
        </span>
      </button>
    </section>
  )
}

/* The server this device uses: what it calls itself, else its address, and
 * how many tracks it holds. */
function SourceRow() {
  const stats = useLibraryStats(useLibraryChanges())
  const name = readLastSeen(SERVER_ORIGIN)?.name ?? (RELAY_SERVER_ID ? 'legato.fm' : new URL(SERVER_ORIGIN).host)
  return (
    <PageRow
      label="Source"
      trailing={
        <RowValue mono>
          <span className="truncate">{name}</span>
          {stats && <span className="shrink-0">· {plural(stats.tracks, 'track')}</span>}
        </RowValue>
      }
    />
  )
}

/* A newer legato-server release, under the server it's for (#405): the
 * desktop's update pill, which the phone doesn't draw over the map. The
 * same words and dismissal, without the install command, which the phone
 * can't run; the app on the phone updates itself once the server has. */
function UpdateRow() {
  const offer = useUpdateOffer()
  if (!offer) return null
  return (
    <PageRow
      label={<UpdateWording offer={offer} />}
      trailing={
        <IconButton
          icon="cancel"
          label="Dismiss until a newer release"
          size={44}
          iconSize={20}
          tone="ink-3"
          tooltip={false}
          className="-mr-[12px]"
          onClick={() => dismissUpdate(offer.latestVersion)}
        />
      }
    />
  )
}

/* Library health's row: a dot for the worst of what needs attention and how
 * many kinds of it there are, pushing the page that lists them. */
function HealthRow() {
  const { rows } = useAttention()
  return (
    <PageRow
      label="Library health"
      onClick={() => pushPhonePage('health')}
      chevron
      trailing={
        rows && (
          <RowValue>
            <StatusDot status={worstStatus(rows)} />
            {rows.length === 0 ? 'all clear' : plural(rows.length, 'issue')}
          </RowValue>
        )
      }
    />
  )
}

/* The stream quality, as a row naming the choice. The platform's own picker
 * opens from a native select laid over the whole row. Stored per device,
 * so it applies from the next track on this one (playback/quality.ts). */
function QualityRow() {
  const [preference, setPreference] = useState(readQualityPreference)
  const label = QUALITY_OPTIONS.find((option) => option.value === preference)?.label ?? preference
  return (
    <div className="relative has-[select:focus-visible]:outline-3 has-[select:focus-visible]:outline-[color-mix(in_srgb,var(--color-ring)_50%,transparent)]">
      <PageRow
        label="Stream quality"
        chevron
        trailing={
          <RowValue mono>
            <span className="truncate">{label}</span>
          </RowValue>
        }
      />
      <select
        aria-label="Stream quality"
        value={preference}
        onChange={(event) => {
          const value = QUALITY_OPTIONS.find((option) => option.value === event.target.value)?.value
          if (!value) return
          storeQualityPreference(value)
          setPreference(value)
        }}
        // Unseen, but iOS Safari still zooms the page into a select whose
        // text is under 16px when it opens (#411).
        className="absolute inset-0 cursor-pointer appearance-none text-[16px] opacity-0"
      >
        {QUALITY_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )
}

/* The stream quality, and the two rows that only some devices have a use
 * for (#553): Away from home on a device the server has seen on its
 * tailnet, and never use legato.fm where there's a relay to avoid. The
 * card's note explains whichever of them is showing. */
function PlaybackGroup() {
  const away = awayApplies(useAwayFromHome())
  const [pinned] = useState(neverUseRelay)
  const relay = useRelayApplies() || pinned
  const note = [
    away ? `Away from home is when ${serverWords(readLastSeen(SERVER_ORIGIN)?.name)} sees this device reach it over Tailscale from outside your home network.` : null,
    relay ? 'With never use legato.fm on, this device only connects to a server directly. Away from home, a server on your home network is out of reach.' : null,
  ]
    .filter((line) => line != null)
    .join(' ')
  return (
    <PageGroup label="playback" note={note || undefined}>
      <QualityRow />
      {away && <AwayRow />}
      {relay && <NeverRelayRow />}
    </PageGroup>
  )
}

/* #412's Away from home, after the stream quality: tell me, standard while
 * away, or the same as at home, in the platform's own picker as the stream
 * quality's is. The notice's own choices set it too, so it follows the
 * store (connect/awayFromHome.ts). */
function AwayRow() {
  const { quality } = useAwayFromHome()
  const label = AWAY_QUALITY_OPTIONS.find((option) => option.value === quality)?.label ?? quality
  return (
    <div className="relative has-[select:focus-visible]:outline-3 has-[select:focus-visible]:outline-[color-mix(in_srgb,var(--color-ring)_50%,transparent)]">
      <PageRow
        label="Away from home"
        chevron
        trailing={
          <RowValue>
            <span className="truncate">{label}</span>
          </RowValue>
        }
      />
      <select
        aria-label="Away from home"
        value={quality}
        onChange={(event) => {
          const value = AWAY_QUALITY_OPTIONS.find((option) => option.value === event.target.value)?.value
          if (value) awayFromHome.setQuality(value)
        }}
        // 16px, or iOS Safari zooms the page into it (#411).
        className="absolute inset-0 cursor-pointer appearance-none text-[16px] opacity-0"
      >
        {AWAY_QUALITY_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )
}

/* #118's pin, for this device only: since #365 a page a server served can
 * take its route through legato.fm, and the pin is what stops it
 * (serverHost.ts). Shown where there's such a route (PlaybackGroup). */
function NeverRelayRow() {
  const [on, setOn] = useState(neverUseRelay)
  return (
    <PageRow
      label="Never use legato.fm"
      trailing={
        <Switch
          size="xl"
          checked={on}
          onChange={(next) => {
            setNeverUseRelay(next)
            setOn(next)
          }}
          accessibilityLabel="Never connect through legato.fm's relay on this device"
        />
      }
    />
  )
}
