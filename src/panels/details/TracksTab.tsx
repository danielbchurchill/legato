import type { ReactNode } from 'react'
import { CoverArt } from '../../ui/CoverArt'
import { Equaliser } from '../../ui/Equaliser'
import { Icon } from '../../ui/Icon'
import { useMenu } from '../../ui/useMenu'
import { formatClock, formatDuration, NO_VALUE, plural } from '../../ui/format'
import { useGraph } from '../../canvas/graphContext'
import type { QueueSource, usePlayback } from '../../playback/usePlayback'
import { holdAttributes, type HoldRef } from '../../phone/trackHold'
import { RowAddToPlaylist } from '../AddToPlaylistButton'
import { formatFormat } from '../format'
import { MusicMenu } from '../MusicMenu'
import type { QueueTracks } from '../musicActions'
import type { NodeDetail } from '../useNodeDetail'
import { useJson, type TracklistEntry } from '../nodeDetailsData'

/* The tracks tab: an album's tracklist, an artist's albums and its tracks, a
 * person's tracks. The desktop's details panel (Legato v4, #635) and the
 * phone's details page (phone/PhoneNode.tsx, which sets `sheet`) both draw
 * it. The phone's are the touch sizes (#644): the same summary line, then
 * 48px rows with 16px titles that a tap plays and a hold opens the menu of,
 * and an artist's albums as 52px rows with a 44px cover.
 *
 * In the panel an album's list is a 36px line with the mono summary ("9
 * tracks · 51:32 · FLAC"), then 42px rows: the number, or the equaliser on
 * the playing track, the title, and the length. The playing row sits on
 * wash-2 with its title in the accent. A row's title is a link: it opens
 * the track in the panel, as every link there does. Its number plays the
 * list from it (a play glyph under the pointer or the focus), and so does a
 * double click. Hover and focus swap the length for add to playlist and
 * more, and a right-click or Shift+F10 opens the row's menu (#447, #588).
 * In the wide panel a plays column sits before the length, once the server
 * counts plays (W09); a track never played shows nothing there. */

type Playback = ReturnType<typeof usePlayback>
type Graph = ReturnType<typeof useGraph>

/* In the phone's sheet, a track is the handoff's 44px row: the number in a
 * 20px column, the title at 15px, 12px apart. */
export const SHEET_TRACK_ROW = 'h-[44px] grid-cols-[20px_minmax(0,1fr)] gap-[12px] pl-[4px]'
export const SHEET_TRACK_TITLE = 'text-[15px] leading-[20px]'

/* A track in an album's (or a person's) list: its play button (the
 * number and the title), then its end, the duration. On the desktop, hover
 * or focus swaps the duration for add to playlist and "more" (#447, #588),
 * so the end sits beside the button rather than inside it; more, a
 * right-click on the row or Shift+F10 on its play button opens the track's
 * menu (musicActions.tsx). In the phone's sheet the duration stays, and a hold
 * on the row opens its menu instead (phone/TrackHoldMenu.tsx), which reads
 * the row's data-hold-* attributes. */
export function TrackListRow({
  track,
  sheet,
  height,
  albumId,
  queueTracks,
  children,
}: {
  track: Pick<TracklistEntry, 'id' | 'title' | 'canonical_duration_ms'>
  sheet: boolean
  /** The desktop row's height: the overview's 34px, the tracks tab's 42. */
  height: string
  /** The album a phone row's go to album opens, where the list knows it. */
  albumId: number | null
  queueTracks: QueueTracks
  /** The row's play button. */
  children: ReactNode
}) {
  const menu = useMenu()
  const duration = (
    <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{formatDuration(track.canonical_duration_ms)}</span>
  )
  return (
    <li
      {...(sheet ? holdAttributes({ kind: 'track', id: track.id, albumId, title: track.title }) : menu.rowProps)}
      className={`group grid grid-cols-[minmax(0,1fr)_auto] items-center rounded-[var(--radius-control)] transition-colors duration-[var(--motion-fast)] hover:bg-[var(--color-wash)] data-[held]:bg-[var(--color-wash-2)] ${
        sheet ? 'h-[44px] gap-[12px] pr-[4px]' : `${height} gap-[10px] pr-[6px]`
      }`}
    >
      {children}
      {sheet ? (
        duration
      ) : (
        <>
          <RowAddToPlaylist nodeId={track.id} menu={menu}>
            {duration}
          </RowAddToPlaylist>
          <MusicMenu menu={menu} target={{ kind: 'track', id: track.id, title: track.title }} queueTracks={queueTracks} />
        </>
      )}
    </li>
  )
}

/* An artist's albums. In the panel, 48px rows 8px in, as its other lists
 * are: a 36px cover, the title over the year and the count, the length. On
 * the phone (#644), a record is a two-line touch row: 52px, a 44px cover,
 * the title at 16px over 13px, and a hold opens the album's menu (#588,
 * phone/TrackHoldMenu.tsx). */
export function ReleaseRows({
  releases,
  onFocusNode,
  sheet = false,
  holdRef,
}: {
  releases: NodeDetail['releases']
  onFocusNode: (id: number) => void
  sheet?: boolean
  holdRef?: HoldRef
}) {
  return (
    <ul
      ref={sheet ? holdRef : undefined}
      className={`flex flex-col ${sheet ? 'mt-[4px] -mx-[8px] [-webkit-touch-callout:none]' : 'pt-[6px]'}`}
    >
      {releases.map((release) => (
        <li key={release.id}>
          <button
            type="button"
            onClick={() => onFocusNode(release.id)}
            {...(sheet ? holdAttributes({ kind: 'album', id: release.id, title: release.title }) : {})}
            className={`grid w-full items-center rounded-[var(--radius-control)] text-left transition-colors duration-[var(--motion-fast)] hover:bg-[var(--color-wash)] data-[held]:bg-[var(--color-wash-2)] ${
              sheet
                ? 'min-h-[52px] grid-cols-[44px_minmax(0,1fr)_auto] gap-[12px] px-[8px]'
                : 'h-[48px] grid-cols-[36px_minmax(0,1fr)_auto] gap-[10px] px-[8px]'
            }`}
          >
            <CoverArt nodeId={release.id} size="thumb" radius="sm" className={sheet ? 'size-[44px]' : 'size-[36px]'} />
            <span className="flex min-w-0 flex-col">
              <span
                className={`truncate text-[var(--color-ink)] ${sheet ? 'text-[16px] leading-[22px]' : 'text-[length:var(--text-body)] leading-[20px]'}`}
              >
                {release.title}
              </span>
              <span className={`text-[var(--color-ink-2)] ${sheet ? 'text-secondary' : 'text-small'}`}>
                {[release.yearMin, plural(release.trackCount, 'track')].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{formatClock(release.totalDurationMs)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

type TracksTabProps = {
  node: NodeDetail
  tracklist: TracklistEntry[] | null
  playback: Playback
  /** Opens a node: in the panel, a visit; in the sheet, the phone's own. */
  onFocusNode: (id: number) => void
  sheet?: boolean
  /** The phone's: a hold on a track or an album opens its menu
   * (phone/TrackHoldMenu.tsx). */
  holdRef?: HoldRef
  /** The panel's: an artist has two lists, its albums and its tracks. */
  list?: 'albums' | 'tracks'
  /** The panel's: an artist's tracks, from its credits (nodeDetailsData.ts). */
  artistTracks?: number[]
  /** The panel at 440px and wider: a plays column. */
  wide?: boolean
}

export function TracksTab({ sheet = false, list = 'tracks', artistTracks = [], wide = false, ...props }: TracksTabProps) {
  if (sheet) return <SheetTracks {...props} list={list} artistTracks={artistTracks} />
  if (props.node.type === 'artist' && list === 'albums') {
    return <ReleaseRows releases={props.node.releases} onFocusNode={props.onFocusNode} />
  }
  return <PanelTracks {...props} artistTracks={artistTracks} wide={wide} />
}

/** A node's tracks as the panel lists them. An artist's come from its
 * credits by id, so their titles and lengths come from the map's graph,
 * and playTracks looks up a title it doesn't have (#444). */
function panelTrackList(node: NodeDetail, tracklist: TracklistEntry[] | null, artistTracks: number[], graph: Graph): TracklistEntry[] {
  if (node.type !== 'artist') return tracklist ?? []
  return artistTracks.map((id) => {
    const known = graph.byId.get(id)
    return { id, title: known?.title ?? '', track_no: null, canonical_duration_ms: known?.canonical_duration_ms ?? null }
  })
}

/** What playing from the list names the queue: the record, or the artist
 * whose tracks they are (#357). */
function queueSourceFor(node: NodeDetail): QueueSource | null {
  if (node.type === 'release') return { kind: 'release', nodeId: node.id }
  if (node.type === 'artist') return { kind: 'artist', nodeId: node.id, name: node.title }
  return null
}

function PanelTracks({
  node,
  tracklist,
  playback,
  onFocusNode,
  artistTracks,
  wide,
}: Omit<TracksTabProps, 'sheet' | 'holdRef' | 'list'> & { artistTracks: number[]; wide: boolean }) {
  const graph = useGraph()
  const tracks = panelTrackList(node, tracklist, artistTracks, graph)
  const total = tracks.reduce((n, t) => n + (t.canonical_duration_ms ?? 0), 0)
  // What an album is in: neither the album nor its tracklist says, so its
  // first track's file does, as the map's card reads it.
  const first = node.type === 'release' ? tracks[0]?.id : undefined
  const firstFile = useJson<{ files?: { format: string | null }[] }>(first != null ? `/nodes/${first}` : null)
  const format = formatFormat(firstFile?.files?.[0]?.format ?? null)
  // Counts come from the server once it keeps them (W09): no column until then.
  const plays = wide && tracks.some((t) => t.plays !== undefined)
  const playingId = playback.status.currentRecordingNodeId
  const source = queueSourceFor(node)

  if (tracks.length === 0) return null
  const play = (i: number) => void playback.playTracks(tracks, i, source)
  return (
    <>
      <div className="flex h-[36px] items-center gap-[10px] px-[8px]">
        <span className="mono min-w-0 flex-1 truncate text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
          {[plural(tracks.length, 'track'), formatClock(total), format].filter(Boolean).join(' · ')}
        </span>
        {plays && (
          <>
            <span className="w-[40px] shrink-0 text-right text-[12px] leading-[16px] font-medium tracking-[0.02em] text-[var(--color-ink-2)]">
              plays
            </span>
            {/* As wide as a row's length, which hover swaps for + and more. */}
            <span aria-hidden="true" className="w-[52px] shrink-0" />
          </>
        )}
      </div>
      <ol className="flex flex-col">
        {tracks.map((track, i) => (
          <PanelTrackRow
            key={track.id}
            track={track}
            number={track.track_no ?? i + 1}
            playing={track.id === playingId}
            audible={track.id === playingId && playback.status.playing}
            plays={plays ? (track.plays ?? 0) : null}
            busy={playback.queueBusy}
            queueTracks={playback.queueTracks}
            onPlay={() => play(i)}
            onOpen={() => onFocusNode(track.id)}
          />
        ))}
      </ol>
    </>
  )
}

function PanelTrackRow({
  track,
  number,
  playing,
  audible,
  plays,
  busy,
  queueTracks,
  onPlay,
  onOpen,
}: {
  track: TracklistEntry
  number: number
  /** The playing track: the equaliser, wash-2, the title in the accent. */
  playing: boolean
  /** And sound coming out, so the equaliser moves. */
  audible: boolean
  /** The plays column, or null where there's none. */
  plays: number | null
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
      className={`group flex min-h-[42px] items-center gap-[10px] rounded-[var(--radius-control)] px-[8px] transition-colors duration-[var(--motion-fast)] ${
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
      <button
        type="button"
        onClick={onOpen}
        title={track.title}
        className={`min-w-0 flex-1 truncate text-left text-[length:var(--text-body)] leading-[20px] hover:underline ${
          playing ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-ink)]'
        }`}
      >
        {track.title || NO_VALUE}
      </button>
      {plays != null && (
        <span className="mono w-[40px] shrink-0 text-right text-[length:var(--text-mono)] text-[var(--color-ink-3)]">
          {plays > 0 ? plays : ''}
        </span>
      )}
      <span className="flex w-[52px] shrink-0 justify-end">
        <RowAddToPlaylist nodeId={track.id} menu={menu}>
          <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
            {formatDuration(track.canonical_duration_ms)}
          </span>
        </RowAddToPlaylist>
      </span>
      <MusicMenu menu={menu} target={{ kind: 'track', id: track.id, title: track.title }} queueTracks={queueTracks} />
    </li>
  )
}

/* The phone's tracks (#644): the panel's summary line, then 48px rows of
 * the number (or the equaliser on the playing track), the title at 16px and
 * the length. The playing row sits on wash-2 with its title in the accent,
 * as the panel's does. A tap plays the list from the row, as a phone plays a
 * row everywhere; a hold opens its menu (phone/TrackHoldMenu.tsx), which
 * reads the row's data-hold-* attributes. An artist's albums are
 * ReleaseRows; its tracks are a list like an album's. */
function SheetTracks({
  node,
  tracklist,
  playback,
  onFocusNode,
  holdRef,
  list,
  artistTracks,
}: Omit<TracksTabProps, 'sheet' | 'wide'> & { list: 'albums' | 'tracks'; artistTracks: number[] }) {
  const graph = useGraph()
  const tracks =
    node.type === 'artist' || node.type === 'release' || node.type === 'credit'
      ? panelTrackList(node, tracklist, artistTracks, graph)
      : [
          {
            id: node.id,
            title: node.title,
            track_no: node.files[0]?.track_no ?? null,
            canonical_duration_ms: node.recording?.canonical_duration_ms ?? null,
          },
        ]
  // What an album is in, from its first track's file, as the panel reads it.
  const first = node.type === 'release' ? tracks[0]?.id : undefined
  const firstFile = useJson<{ files?: { format: string | null }[] }>(first != null ? `/nodes/${first}` : null)
  const format = formatFormat(firstFile?.files?.[0]?.format ?? null)
  if (node.type === 'artist' && list === 'albums') {
    return (
      <div className="mt-[8px]">
        <ReleaseRows releases={node.releases} onFocusNode={onFocusNode} sheet holdRef={holdRef} />
      </div>
    )
  }
  if (tracks.length === 0) return null
  const total = tracks.reduce((n, t) => n + (t.canonical_duration_ms ?? 0), 0)
  const playingId = playback.status.currentRecordingNodeId
  const source = queueSourceFor(node)
  const albumId = node.type === 'release' ? node.id : null
  return (
    <>
      {/* A person's page says their totals in its header. */}
      {node.type !== 'credit' && (
        <p className="mono pt-[12px] pb-[4px] text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
          {[plural(tracks.length, 'track'), formatClock(total), format].filter(Boolean).join(' · ')}
        </p>
      )}
      <ol ref={holdRef} className="-mx-[8px] flex flex-col [-webkit-touch-callout:none]">
        {tracks.map((track, i) => {
          const playing = track.id === playingId
          return (
            <li
              key={track.id}
              {...holdAttributes({ kind: 'track', id: track.id, albumId, title: track.title })}
              aria-current={playing ? 'true' : undefined}
              className={`flex min-h-[48px] items-center gap-[12px] rounded-[var(--radius-control)] px-[8px] data-[held]:bg-[var(--color-wash-2)] ${
                playing ? 'bg-[var(--color-wash-2)]' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => void playback.playTracks(tracks, i, source)}
                disabled={playback.queueBusy}
                aria-label={`Play ${track.title || 'this track'}`}
                className="flex min-h-[48px] min-w-0 flex-1 items-center gap-[12px] text-left"
              >
                <span className="flex w-[22px] shrink-0 justify-end text-[var(--color-ink-3)]">
                  {playing ? (
                    <Equaliser playing={playback.status.playing} />
                  ) : (
                    <span className="mono text-[length:var(--text-mono)]">{track.track_no ?? i + 1}</span>
                  )}
                </span>
                <span
                  aria-hidden="true"
                  className={`min-w-0 flex-1 truncate text-[16px] leading-[22px] ${
                    playing ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-ink)]'
                  }`}
                >
                  {track.title || NO_VALUE}
                </span>
              </button>
              <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
                {formatDuration(track.canonical_duration_ms)}
              </span>
            </li>
          )
        })}
      </ol>
    </>
  )
}
