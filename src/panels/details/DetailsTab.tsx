import { useEffect, type ReactNode } from 'react'
import { Button } from '../../ui/Button'
import { formatClock, formatCount, formatDuration, NO_VALUE } from '../../ui/format'
import { AlbumReleaseMatch } from '../AlbumReleaseMatch'
import { RecordingMatch } from '../ManualMatch'
import { ArtistLineActions } from '../ArtistLineActions'
import { formatBitrate, formatFormat } from '../format'
import { useJson, type NodeDetailsData } from '../nodeDetailsData'
import { EDITABLE, labelFor, useTagEdit, type EditableKey } from '../useTagEdit'
import { CopyMbidButton, TagEditForm, TagReview } from './MetadataTab'
import { metadataValue, type NodeMetadata, type NodeTags } from './metadataValue'
import { fromSqlite, playDay, playTime, tileDay } from './playTimes'
import { Section, Stat } from './Section'

/* The details tab (Legato v4, #635): what v2's overview counted and its
 * metadata tab listed, in one place. Three stat tiles, then label and value
 * rows (an 84px label column, the value in mono, truncated), a track's three
 * most recent plays, and "edit tags", which turns the rows into the tag
 * editor, its review and its write, exactly as the metadata tab did (#464).
 * An album adds "change cover", and keeps matching by hand (#594), and a
 * track can be matched to a recording by hand (#667); an artist keeps
 * splitting a joined line (#595). What's written about it follows.
 *
 * The tag values the header already says (a track's title, artist and
 * album; an album's title and artist; an artist's name) aren't repeated, and
 * an optional tag that's empty isn't listed: the editor shows every field. */

type DetailsTabProps = {
  data: NodeDetailsData
  /** "edit tags" from the header's more: open the editor once the tags it
   * starts from have come, then say so. */
  editAsked: boolean
  onEditStarted: () => void
  /** Opens a node: the one an edit merged this into (#464). */
  onOpenNode: (id: number) => void
  onChangeCover: () => void
  /** "all history" beside a track's recent plays: History, in the left
   * panel (#642). */
  onOpenHistory?: () => void
}

const SAID_ABOVE: Record<string, EditableKey[]> = {
  recording: ['title', 'artist', 'album'],
  release: ['album', 'albumArtist'],
  artist: ['name'],
}

export type Row = { label: string; value: ReactNode; title?: string; action?: ReactNode }

/** The label and value rows, also a person's (PersonDetails.tsx). */
export function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="flex flex-col p-[8px]">
      {rows.map((row) => (
        <div key={row.label} className="flex min-h-[32px] items-center gap-[12px]">
          <dt className="w-[84px] shrink-0 text-[length:var(--text-secondary)] text-[var(--color-ink-2)]">{row.label}</dt>
          <dd
            data-selectable
            title={row.title}
            className="mono min-w-0 flex-1 truncate text-[length:var(--text-mono)] text-[var(--color-ink)]"
          >
            {row.value}
          </dd>
          {row.action && <span className="flex shrink-0">{row.action}</span>}
        </div>
      ))}
    </dl>
  )
}

function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

/** The three tiles. Plays and when they were last played, where the server
 * counts them (W09); until then a track shows its length and an album or an
 * artist when it was added, as v2's overview did. */
function statsFor({ node, summary, tracklist }: NodeDetailsData): [string, string][] {
  const added =
    summary && 'addedAt' in summary && summary.addedAt !== undefined ? tileDay(summary.addedAt) : tileDay(fromSqlite(node.created_at))
  const plays = summary && summary.kind !== 'other' ? summary.plays : undefined
  if (node.type === 'recording') {
    return plays
      ? [
          [formatCount(plays.count), 'plays'],
          [plays.lastPlayedAt ? tileDay(plays.lastPlayedAt) : NO_VALUE, 'last played'],
          [added, 'added'],
        ]
      : [
          [formatCount(node.playCount ?? 0), 'plays'],
          [formatDuration(node.recording?.canonical_duration_ms), 'length'],
          [added, 'added'],
        ]
  }
  if (summary?.kind === 'release') {
    return [
      [formatCount(summary.tracks), 'tracks'],
      [formatClock(summary.totalDurationMs), 'length'],
      plays ? [formatCount(plays.count), 'plays'] : [added, 'added'],
    ]
  }
  if (summary?.kind === 'artist') {
    return [
      [formatCount(summary.releases), 'albums'],
      [formatCount(summary.tracks), 'tracks'],
      plays ? [formatCount(plays.count), 'plays'] : [added, 'added'],
    ]
  }
  if (node.type === 'credit' && tracklist) {
    return [
      [formatCount(tracklist.length), 'tracks'],
      [formatClock(tracklist.reduce((n, t) => n + (t.canonical_duration_ms ?? 0), 0)), 'length'],
      [added, 'added'],
    ]
  }
  return []
}

export function DetailsTab({ data, editAsked, onEditStarted, onOpenNode, onChangeCover, onOpenHistory }: DetailsTabProps) {
  const { node, summary, reload } = data
  // What the files' tags say now, and the release date, type and label as
  // GET /nodes/:id/metadata resolves them, as the metadata tab reads them.
  const tags = useJson<NodeTags>(`/tag-writes/node/${node.id}`, node)
  // #672: and when a reissue first came out, which the release date row
  // says beside its own date.
  const metadata = useJson<NodeMetadata & { firstReleased?: number | null }>(`/nodes/${node.id}/metadata`, node)
  const edit = useTagEdit(node, tags?.values ?? null, reload, onOpenNode)

  const { phase, start, keys } = edit
  useEffect(() => {
    if (!editAsked || !tags) return
    if (phase === 'view' && keys.length > 0) start()
    onEditStarted()
  }, [editAsked, tags, phase, start, keys.length, onEditStarted])

  if (edit.phase === 'review' && edit.review) {
    return (
      <div className="px-[8px]">
        <TagReview node={node} edit={edit} />
      </div>
    )
  }
  if (edit.phase === 'edit') {
    return (
      <div className="px-[8px]">
        <TagEditForm node={node} edit={edit} metadata={metadata} />
      </div>
    )
  }

  const stats = statsFor(data)
  const values = tags?.values ?? {}
  const file = node.files[0]
  const said = SAID_ABOVE[node.type] ?? []
  const tagRows: Row[] = (EDITABLE[node.type] ?? [])
    .filter((key) => !said.includes(key))
    .map((key): Row | null => {
      const resolved = key === 'releaseDate' || key === 'releaseType' || key === 'label' ? (metadata?.[key] ?? null) : null
      const first = key === 'releaseDate' && resolved?.source === 'tags' ? (metadata?.firstReleased ?? null) : null
      if (resolved && first != null) {
        return {
          label: labelFor(node.type, key),
          value: (
            <>
              {resolved.value}
              <span className="text-[var(--color-ink-2)]"> · first released {first}</span>
            </>
          ),
          title: `${resolved.value} · first released ${first}`,
        }
      }
      if (resolved) return { label: labelFor(node.type, key), value: metadataValue(resolved) }
      const value = values[key]
      return value ? { label: labelFor(node.type, key), value } : null
    })
    .filter((row): row is Row => row != null)
  const rows: Row[] = [
    ...(node.type === 'recording'
      ? [
          { label: 'format', value: [formatFormat(file?.format), formatBitrate(file?.bitrate)].filter(Boolean).join(' · ') || NO_VALUE },
          ...(summary?.kind === 'recording' && summary.plays
            ? [{ label: 'length', value: formatDuration(node.recording?.canonical_duration_ms) }]
            : []),
        ]
      : []),
    ...tagRows,
    ...(node.type === 'release' && stats.every(([, label]) => label !== 'added')
      ? [{ label: 'added', value: tileDay(fromSqlite(node.created_at)) }]
      : []),
    {
      label: 'musicbrainz',
      value: metadataValue(metadata?.mbid ?? null),
      action: metadata?.mbid ? <CopyMbidButton mbid={metadata.mbid.value} sheet={false} /> : undefined,
    },
    ...(file ? [{ label: 'file', value: fileName(file.file_path), title: file.file_path }] : []),
  ]
  const recent = summary?.kind === 'recording' ? (summary.plays?.recent ?? []) : []

  return (
    <>
      {stats.length > 0 && (
        <dl className="grid grid-cols-3 gap-[8px] px-[8px] pt-[14px] pb-[6px]">
          {stats.map(([value, label]) => (
            <Stat key={label} value={value} label={label} />
          ))}
        </dl>
      )}
      <Rows rows={rows} />
      {recent.length > 0 && (
        <section aria-label="Recent plays">
          <div className="flex items-center justify-between gap-[12px] px-[8px] pt-[12px] pb-[4px]">
            <h3 className="text-label text-[var(--color-ink-2)]">recent plays</h3>
            {onOpenHistory && (
              <button
                type="button"
                onClick={onOpenHistory}
                className="text-[13px] leading-[18px] font-medium whitespace-nowrap text-[var(--color-ink-2)] hover:text-[var(--color-ink)]"
              >
                all history
              </button>
            )}
          </div>
          <ol className="flex flex-col px-[8px]">
            {recent.map((at) => (
              <li key={at} className="flex min-h-[30px] items-center justify-between gap-[12px]">
                <span className="text-[length:var(--text-secondary)] text-[var(--color-ink)]">{playDay(at)}</span>
                <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{playTime(at)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {(edit.keys.length > 0 || node.type === 'release') && (
        <div className="flex items-center gap-[8px] px-[8px] pt-[16px]">
          {edit.keys.length > 0 && (
            <Button variant="secondary" icon="pencil" disabled={edit.busy || !tags} onClick={edit.start}>
              edit tags
            </Button>
          )}
          {node.type === 'release' && <Button onClick={onChangeCover}>change cover</Button>}
        </div>
      )}
      {edit.problem && <p className="mt-[8px] px-[8px] text-small text-[var(--color-warn)]">{edit.problem}</p>}
      {node.type === 'release' && (
        <div className="px-[8px]">
          <AlbumReleaseMatch albumId={node.id} sheet={false} onApplied={reload} />
        </div>
      )}
      {/* #667: a track's recording, set by hand whether or not it's matched.
       * A match that folds it into a recording that already had the ID
       * moves the panel there. */}
      {node.type === 'recording' && (
        <div className="px-[8px]">
          <RecordingMatch
            nodeId={node.id}
            title={node.title}
            artist={data.artistName}
            matched={metadata?.mbid != null}
            onMatched={(matched) => (matched.nodeId !== node.id ? onOpenNode(matched.nodeId) : reload())}
          />
        </div>
      )}
      {node.type === 'artist' && (
        <div className="px-[8px]">
          <ArtistLineActions artistId={node.id} sheet={false} onOpenNode={onOpenNode} onChanged={reload} />
        </div>
      )}
      {node.description && (
        <Section label="about" className="mt-[18px] px-[8px]">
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
              className="mt-[6px] inline-block text-small text-[var(--color-ink-3)] hover:text-[var(--color-ink)]"
            >
              from {node.description.source}
            </a>
          )}
        </Section>
      )}
    </>
  )
}
