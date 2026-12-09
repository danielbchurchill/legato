import { useState } from 'react'
import { Chip } from '../../ui/Chip'
import { CoverArt } from '../../ui/CoverArt'
import { Equaliser } from '../../ui/Equaliser'
import { Icon } from '../../ui/Icon'
import { useMenu } from '../../ui/useMenu'
import { formatDuration, NO_VALUE } from '../../ui/format'
import type { TrackToPlay, usePlayback } from '../../playback/usePlayback'
import { holdAttributes, type HoldRef } from '../../phone/trackHold'
import { RowAddToPlaylist } from '../AddToPlaylistButton'
import { MusicMenu } from '../MusicMenu'
import type { QueueTracks } from '../musicActions'
import { narrowed, trackRoleLine, type PersonWorksData, type WorkRelease, type WorkTrack } from './personWorksData'

/* A person's tracks tab (Legato v4, #637; DESIGN.md, "People"): everything
 * they're credited on, by album, each row saying what they did on it.
 *
 *   - Role chips first, "all" with the total, then one per role with its
 *     count; with a single role there are none. A chip narrows the groups
 *     and their counts to that role.
 *   - One group per album, the albums with the most of their tracks first:
 *     a 36px cover, the title as a link, "Tom Petty · 1989" under it, and
 *     "all 12" at the right while it shows fewer than it has. A group shows
 *     five tracks until then. Tracks on no album come last, under a label.
 *   - 46px rows: the number, the title over what they did ("producer ·
 *     guitar, bass, keys") and the length. The number plays everything
 *     listed from that track, as a double click does; the title opens the
 *     track. Hover swaps the length for add and more, and a right-click or
 *     Shift+F10 opens the track's own menu, as an album's tracklist does.
 *
 * `sheet` draws it at the phone's touch sizes, as PhonePerson does: 32px
 * chips, 44px covers, 52px rows with 16px titles; a tap on a row plays it
 * and a hold opens its menu (holdRef, phone/TrackHoldMenu.tsx). */

type Playback = ReturnType<typeof usePlayback>

// How many tracks a group shows before "all N".
export const GROUP_PREVIEW = 5

type PersonTracksProps = {
  works: PersonWorksData
  playback: Playback
  /** A link: an album, a track. In the panel, a visit. */
  onFocusNode: (id: number) => void
  sheet?: boolean
  /** The phone's: a hold on a row opens the track's menu. */
  holdRef?: HoldRef
}

export function PersonTracks({ works, playback, onFocusNode, sheet = false, holdRef }: PersonTracksProps) {
  const [role, setRole] = useState<string | null>(null)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const { albums, loose } = narrowed(works, role)
  // A row plays everything listed, in the order it's listed.
  const listed: TrackToPlay[] = [...albums.flatMap((a) => a.tracks), ...loose].map((t) => ({ id: t.id, title: t.title }))
  const at = new Map(listed.map((t, i) => [t.id, i]))
  const play = (id: number) => void playback.playTracks(listed, at.get(id) ?? 0, null)
  const open = (key: string) => setOpened((keys) => new Set(keys).add(key))
  const groups: { key: string; release: WorkRelease | null; tracks: WorkTrack[] }[] = [
    ...albums.map((a) => ({ key: `album-${a.release.id}`, release: a.release, tracks: a.tracks })),
    ...(loose.length > 0 ? [{ key: 'loose', release: null, tracks: loose }] : []),
  ]

  if (works.totals.tracks === 0) {
    return (
      <p className={`mt-[16px] text-[length:var(--text-secondary)] text-[var(--color-ink-2)] ${sheet ? '' : 'px-[8px]'}`}>
        None of the tracks they're credited on are in the library.
      </p>
    )
  }
  return (
    <div ref={sheet ? holdRef : undefined} className={sheet ? '[-webkit-touch-callout:none]' : ''}>
      {works.roles.length > 1 && (
        <div
          role="group"
          aria-label="Roles"
          className={`flex flex-wrap gap-[6px] ${sheet ? 'pt-[12px] pb-[2px]' : 'px-[8px] pt-[12px] pb-[4px]'}`}
        >
          <Chip size={sheet ? 'lg' : 'md'} active={role == null} count={works.totals.tracks} onClick={() => setRole(null)}>
            all
          </Chip>
          {works.roles.map((r) => (
            <Chip key={r.role} size={sheet ? 'lg' : 'md'} active={role === r.role} count={r.count} onClick={() => setRole(r.role)}>
              {r.role}
            </Chip>
          ))}
        </div>
      )}
      {groups.map((group) => {
        const whole = opened.has(group.key) || group.tracks.length <= GROUP_PREVIEW
        const shown = whole ? group.tracks : group.tracks.slice(0, GROUP_PREVIEW)
        return (
          <section key={group.key} aria-label={group.release?.title ?? 'Not on an album'}>
            <GroupHeader
              release={group.release}
              count={group.tracks.length}
              whole={whole}
              sheet={sheet}
              onOpen={() => open(group.key)}
              onFocusNode={onFocusNode}
            />
            <ol className={`flex flex-col ${sheet ? '-mx-[8px]' : ''}`}>
              {shown.map((track, i) =>
                sheet ? (
                  <SheetRow
                    key={track.id}
                    track={track}
                    number={track.trackNo ?? i + 1}
                    albumId={group.release?.id ?? null}
                    playing={track.id === playback.status.currentRecordingNodeId}
                    onPlay={() => play(track.id)}
                  />
                ) : (
                  <PanelRow
                    key={track.id}
                    track={track}
                    number={track.trackNo ?? i + 1}
                    playing={track.id === playback.status.currentRecordingNodeId}
                    audible={track.id === playback.status.currentRecordingNodeId && playback.status.playing}
                    busy={playback.queueBusy}
                    queueTracks={playback.queueTracks}
                    onPlay={() => play(track.id)}
                    onOpen={() => onFocusNode(track.id)}
                  />
                ),
              )}
            </ol>
          </section>
        )
      })}
    </div>
  )
}

/* An album's head: 14px above and 6px below, a 36px cover, the title as a
 * link in 14/500 over the artist and the year, and "all N" at the right
 * while the group shows fewer than it has. Tracks on no album get a label
 * in its place. */
function GroupHeader({
  release,
  count,
  whole,
  sheet,
  onOpen,
  onFocusNode,
}: {
  release: WorkRelease | null
  count: number
  whole: boolean
  sheet: boolean
  onOpen: () => void
  onFocusNode: (id: number) => void
}) {
  const all = !whole && (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Show all ${count} tracks${release ? ` on ${release.title}` : ''}`}
      className={`shrink-0 text-[13px] leading-[18px] font-medium whitespace-nowrap text-[var(--color-ink-2)] hover:text-[var(--color-ink)] ${
        sheet ? 'min-h-[44px]' : ''
      }`}
    >
      all {count}
    </button>
  )
  if (!release) {
    return (
      <div
        className={`flex items-center gap-[10px] ${sheet ? 'min-h-[56px] pt-[12px] pb-[4px]' : 'min-h-[36px] px-[8px] pt-[14px] pb-[6px]'}`}
      >
        <h3 className="min-w-0 flex-1 text-label text-[var(--color-ink-2)]">not on an album</h3>
        {all}
      </div>
    )
  }
  const sub = [release.artistTitle, release.year].filter((part) => part != null && part !== '').join(' · ')
  return (
    <div className={`flex items-center ${sheet ? 'gap-[12px] pt-[12px] pb-[4px]' : 'gap-[10px] px-[8px] pt-[14px] pb-[6px]'}`}>
      <CoverArt
        nodeId={release.id}
        size="thumb"
        radius="sm"
        alt={`Cover art for ${release.title}`}
        className={sheet ? 'size-[44px]' : 'size-[36px]'}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          onClick={() => onFocusNode(release.id)}
          title={release.title}
          className={`min-w-0 truncate text-left font-medium text-[var(--color-ink)] hover:underline ${
            sheet ? 'text-[16px] leading-[22px]' : 'text-[length:var(--text-body)] leading-[20px]'
          }`}
        >
          {release.title}
        </button>
        {sub && (
          <span
            className={`truncate text-[var(--color-ink-2)] ${sheet ? 'text-[length:var(--text-secondary)] leading-[18px]' : 'text-small'}`}
          >
            {sub}
          </span>
        )}
      </div>
      {all}
    </div>
  )
}

/* The panel's 46px row: an album tracklist's row (TracksTab.tsx) with what
 * they did on the track under its title. */
function PanelRow({
  track,
  number,
  playing,
  audible,
  busy,
  queueTracks,
  onPlay,
  onOpen,
}: {
  track: WorkTrack
  number: number
  playing: boolean
  audible: boolean
  busy: boolean
  queueTracks: QueueTracks
  onPlay: () => void
  onOpen: () => void
}) {
  const menu = useMenu()
  return (
    <li
      {...menu.rowProps}
      onDoubleClick={busy ? undefined : onPlay}
      aria-current={playing ? 'true' : undefined}
      className={`group flex min-h-[46px] items-center gap-[10px] rounded-[var(--radius-control)] px-[8px] transition-colors duration-[var(--motion-fast)] ${
        playing ? 'bg-[var(--color-wash-2)]' : 'hover:bg-[var(--color-wash)]'
      }`}
    >
      <button
        type="button"
        onClick={onPlay}
        disabled={busy}
        aria-label={`Play ${track.title || 'this track'}`}
        className="flex w-[22px] shrink-0 justify-end text-[var(--color-ink-3)] disabled:pointer-events-none"
      >
        {playing ? (
          <Equaliser playing={audible} />
        ) : (
          <>
            <span className="mono text-[length:var(--text-mono)] group-focus-within:hidden group-hover:hidden">{number}</span>
            <span className="hidden text-[var(--color-ink)] group-focus-within:inline-flex group-hover:inline-flex">
              <Icon name="play" size={14} filled />
            </span>
          </>
        )}
      </button>
      <span className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          onClick={onOpen}
          title={track.title}
          className={`min-w-0 truncate text-left text-[length:var(--text-body)] leading-[20px] hover:underline ${
            playing ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-ink)]'
          }`}
        >
          {track.title || NO_VALUE}
        </button>
        <span className="truncate text-small text-[var(--color-ink-2)]">{trackRoleLine(track)}</span>
      </span>
      <span className="flex w-[52px] shrink-0 justify-end">
        <RowAddToPlaylist nodeId={track.id} menu={menu}>
          <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{formatDuration(track.durationMs)}</span>
        </RowAddToPlaylist>
      </span>
      <MusicMenu menu={menu} target={{ kind: 'track', id: track.id, title: track.title }} queueTracks={queueTracks} />
    </li>
  )
}

/* The phone's 52px row, as PhonePerson draws it: a tap plays, a hold opens
 * the track's menu. */
function SheetRow({
  track,
  number,
  albumId,
  playing,
  onPlay,
}: {
  track: WorkTrack
  number: number
  albumId: number | null
  playing: boolean
  onPlay: () => void
}) {
  return (
    <li
      {...holdAttributes({ kind: 'track', id: track.id, albumId, title: track.title })}
      aria-current={playing ? 'true' : undefined}
      className={`rounded-[var(--radius-control)] data-[held]:bg-[var(--color-wash-2)] ${playing ? 'bg-[var(--color-wash-2)]' : ''}`}
    >
      <button type="button" onClick={onPlay} className="flex min-h-[52px] w-full items-center gap-[12px] px-[8px] text-left">
        <span className="mono w-[22px] shrink-0 text-right text-[length:var(--text-mono)] text-[var(--color-ink-3)]">{number}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={`truncate text-[16px] leading-[22px] ${playing ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-ink)]'}`}
          >
            {track.title || NO_VALUE}
          </span>
          <span className="truncate text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">
            {trackRoleLine(track)}
          </span>
        </span>
        <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{formatDuration(track.durationMs)}</span>
      </button>
    </li>
  )
}
