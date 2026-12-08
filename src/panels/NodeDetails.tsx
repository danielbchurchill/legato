import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { formatClock, formatCount, formatDuration, NO_VALUE } from '../ui/format'
import type { usePlayback } from '../playback/usePlayback'
import type { HoldRef } from '../phone/trackHold'
import type { NodeDetail } from './useNodeDetail'
import type { CreditedPerson, Summary, TracklistEntry } from './nodeDetailsData'
import { Section, Stat } from './details/Section'
import { ReleaseRows, SHEET_TRACK_ROW, SHEET_TRACK_TITLE, TrackListRow } from './details/TracksTab'

/* What the phone's node detail (#389, src/phone/PhoneNode.tsx) draws in its
 * sheet: v2's tabs, overview, tracks, credits and metadata, with `sheet`
 * set, inside the phone's touch layout (ui/touchLayout.ts). There every
 * button and chip takes taps across 44px; `sheet` makes the rows the
 * handoff's 44 and 60px, the few controls the touch layout doesn't reach
 * 44px, and every field 16px, where iOS doesn't zoom to type in it.
 *
 * The desktop's details panel moved to Legato v4's in #635
 * (details/DetailsPanel.tsx), where overview and metadata became its
 * details tab. The tabs both draw live in details/; the overview, which
 * only the phone has now, stays here until the phone's own v4 pass (W11). */

export { CreditsTab } from './details/CreditsTab'
export { FavouriteButton } from './details/FavouriteButton'
export { MetadataTab } from './details/MetadataTab'
export { TracksTab } from './details/TracksTab'

type Playback = ReturnType<typeof usePlayback>
const OVERVIEW_TRACKS = 5

function formatAdded(value: string | undefined): string {
  if (!value) return NO_VALUE
  const date = new Date(`${value.replace(' ', 'T')}Z`)
  return Number.isNaN(date.getTime()) ? NO_VALUE : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function Overview({
  node,
  summary,
  tracklist,
  people,
  onShowTracks,
  playback,
  onFocusNode,
  sheet = false,
  holdRef,
}: {
  node: NodeDetail
  summary: Summary | null
  tracklist: TracklistEntry[] | null
  people: CreditedPerson[]
  onShowTracks: () => void
  playback: Playback
  onFocusNode: (id: number) => void
  sheet?: boolean
  /** The phone's: a hold on a track or an album opens its menu
   * (phone/TrackHoldMenu.tsx). */
  holdRef?: HoldRef
}) {
  // The phone's sheet lists a producer's or engineer's tracks, as it does a
  // record's (nodeDetailsData.ts).
  const listsTracks = node.type === 'release' || (sheet && node.type === 'credit')
  // Plays are counted per track; a record or an artist shows its size instead.
  const stats: [string, string][] =
    node.type === 'recording'
      ? [
          [formatCount(node.playCount ?? 0), 'plays'],
          [formatDuration(node.recording?.canonical_duration_ms), 'length'],
          [formatAdded(node.created_at), 'added'],
        ]
      : summary?.kind === 'release'
        ? [
            [formatCount(summary.tracks), 'tracks'],
            [formatClock(summary.totalDurationMs), 'length'],
            [formatAdded(node.created_at), 'added'],
          ]
        : summary?.kind === 'artist'
          ? [
              [formatCount(summary.releases), 'albums'],
              [formatCount(summary.tracks), 'tracks'],
              [formatAdded(node.created_at), 'added'],
            ]
          : listsTracks && tracklist
            ? [
                [formatCount(tracklist.length), 'tracks'],
                [formatClock(tracklist.reduce((n, t) => n + (t.canonical_duration_ms ?? 0), 0)), 'length'],
                [formatAdded(node.created_at), 'added'],
              ]
            : []

  // Connection chips: who made it and what it's part of, from the graph's
  // own edges. A person on most of a record's tracks leads. An artist who
  // produced their own tracks (one node since #273) isn't a connection to
  // themselves; the credits tab lists that role.
  const chips = [
    ...people.filter((p) => p.role !== 'artist' && p.id !== node.id).map((p) => ({ id: p.id, label: `${p.title} · ${p.role}` })),
    ...node.edges
      .filter((e) => e.type === 'released_on' || e.type === 'member_of' || (node.type === 'recording' && e.type === 'appears_on'))
      .map((e) => ({
        id: e.other_id,
        label: `${e.other_title} · ${e.type === 'released_on' ? 'label' : e.type === 'member_of' ? 'member' : 'album'}`,
      })),
  ].slice(0, 8)

  return (
    <>
      {stats.length > 0 && (
        <dl className={`grid grid-cols-3 ${sheet ? 'mt-[14px] gap-[12px]' : 'mt-[16px] gap-[10px]'}`}>
          {stats.map(([value, label]) => (
            <Stat key={label} value={value} label={label} />
          ))}
        </dl>
      )}

      {listsTracks && tracklist && tracklist.length > 0 && (
        <Section
          label="tracks"
          action={tracklist.length > OVERVIEW_TRACKS ? <Button onClick={onShowTracks}>all {tracklist.length}</Button> : undefined}
        >
          <ol ref={holdRef} className={`mt-[4px] flex flex-col ${sheet ? '-mx-[4px] [-webkit-touch-callout:none]' : '-mx-[6px]'}`}>
            {tracklist.slice(0, OVERVIEW_TRACKS).map((track, i) => (
              <TrackListRow
                key={track.id}
                track={track}
                sheet={sheet}
                height="h-[34px]"
                albumId={node.type === 'release' ? node.id : null}
                queueTracks={playback.queueTracks}
              >
                <button
                  type="button"
                  onClick={() =>
                    void playback.playTracks(tracklist, i, node.type === 'release' ? { kind: 'release', nodeId: node.id } : null)
                  }
                  className={`grid h-full items-center text-left ${
                    sheet ? SHEET_TRACK_ROW : 'grid-cols-[18px_minmax(0,1fr)] gap-[10px] pl-[6px]'
                  }`}
                >
                  <span className="mono text-right text-[length:var(--text-mono)] text-[var(--color-ink-3)]">
                    {track.track_no ?? i + 1}
                  </span>
                  <span
                    className={`truncate text-[var(--color-ink)] ${sheet ? SHEET_TRACK_TITLE : 'text-[length:var(--text-body)] leading-[20px]'}`}
                  >
                    {track.title}
                  </span>
                </button>
              </TrackListRow>
            ))}
          </ol>
        </Section>
      )}

      {node.type === 'artist' && node.releases.length > 0 && (
        <Section
          label="albums"
          action={node.releases.length > OVERVIEW_TRACKS ? <Button onClick={onShowTracks}>all {node.releases.length}</Button> : undefined}
        >
          <ReleaseRows releases={node.releases.slice(0, OVERVIEW_TRACKS)} onFocusNode={onFocusNode} sheet={sheet} holdRef={holdRef} />
        </Section>
      )}

      {chips.length > 0 && (
        <Section label="connections">
          <div className="mt-[6px] flex flex-wrap gap-[6px]">
            {chips.map((chip) => (
              <Chip key={chip.label} onClick={() => onFocusNode(chip.id)} title={chip.label}>
                {chip.label}
              </Chip>
            ))}
          </div>
        </Section>
      )}

      {node.description && (
        <Section label="about">
          <p
            data-selectable
            className="mt-[6px] text-[length:var(--text-body)] leading-[20px] [text-wrap:pretty] text-[var(--color-ink-2)]"
          >
            {node.description.body}
          </p>
          {node.description.source_url && (
            <a
              href={node.description.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className={`text-small text-[var(--color-ink-3)] hover:text-[var(--color-ink)] ${
                sheet ? 'inline-flex h-[44px] items-center' : 'mt-[6px] inline-block'
              }`}
            >
              from {node.description.source}
            </a>
          )}
        </Section>
      )}
    </>
  )
}
