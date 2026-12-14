import type { ReactNode } from 'react'
import { Button } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { IconButton } from '../../ui/IconButton'
import { SectionLabel } from '../../ui/SectionLabel'
import { StatusDot } from '../../ui/StatusDot'
import { useToast } from '../../ui/toastContext'
import { TextField } from '../../ui/TextField'
import { formatDuration, NO_VALUE, plural } from '../../ui/format'
import { AlbumReleaseMatch } from '../AlbumReleaseMatch'
import { ArtistLineActions } from '../ArtistLineActions'
import { DetailRows, type DetailRow } from '../DetailRows'
import { formatBitrate, formatFormat } from '../format'
import { copyMbidAndSay } from '../musicActions'
import type { NodeDetail } from '../useNodeDetail'
import { useJson, type Summary } from '../nodeDetailsData'
import { EDITABLE, labelFor, useTagEdit, type EditableKey, type SkippedFile } from '../useTagEdit'
import { formatWhen } from '../healthData'
import { metadataValue, type NodeMetadata, type NodeTags } from './metadataValue'
import { Section } from './Section'

/* A node's tags, and editing them (#464). The phone's metadata tab (#389,
 * phone/PhoneNode.tsx) is the whole of it with `sheet` set; the desktop's
 * details tab (DetailsTab.tsx, Legato v4) shows the values its own way and
 * edits them with the same form and review, exported here. */

export type TagEdit = ReturnType<typeof useTagEdit>

const PLACEHOLDER: Partial<Record<EditableKey, string>> = {
  releaseDate: 'YYYY-MM-DD',
  trackNo: '1',
  discNo: '1',
  genre: 'Rock; Pop',
  bpm: '120',
}

function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

const SKIPPED_SHOWN = 8

/* The files an edit leaves out (#464), by why: each reason once, the files
 * it covers under it by name. */
export function SkippedFiles({ files }: { files: SkippedFile[] }) {
  if (files.length === 0) return null
  const byReason = new Map<string, SkippedFile[]>()
  for (const file of files) byReason.set(file.reason, [...(byReason.get(file.reason) ?? []), file])
  return (
    <div className="flex flex-col gap-[8px] rounded-[var(--radius-card)] border border-[var(--color-line)] p-[12px]">
      <span className="flex items-center gap-[8px] text-[length:var(--text-secondary)] text-[var(--color-ink)]">
        <StatusDot status="warn" size={6} />
        Leaves out {plural(files.length, 'file')}
      </span>
      {[...byReason].map(([reason, list]) => (
        <div key={reason} className="flex flex-col gap-[2px]">
          <p className="text-small text-[var(--color-ink-2)]">{reason}.</p>
          <ul className="mono flex flex-col text-[11px] leading-[16px] text-[var(--color-ink-3)]">
            {list.slice(0, SKIPPED_SHOWN).map((file) => (
              <li key={file.fileId} data-selectable title={file.path} className="truncate">
                {fileName(file.path)}
              </li>
            ))}
            {list.length > SKIPPED_SHOWN && <li>and {plural(list.length - SKIPPED_SHOWN, 'more file')}</li>}
          </ul>
        </div>
      ))}
    </div>
  )
}

const KIND: Record<string, string> = { artist: 'artist', release: 'album', label: 'label' }

/* Copies the MusicBrainz row's ID (#589): a track's recording, an album's
 * release, an artist's own, whichever the row shows. In the phone's sheet
 * it takes taps across 44px, inside the row's 36px. */
export function CopyMbidButton({ mbid, sheet }: { mbid: string; sheet: boolean }) {
  const toast = useToast()
  return (
    <IconButton
      icon="copy"
      label="Copy MusicBrainz ID"
      size={sheet ? 32 : 26}
      tooltip={!sheet}
      className={sheet ? 'touch-target' : ''}
      onClick={() => void copyMbidAndSay(mbid, toast)}
    />
  )
}

export function MetadataTab({
  node,
  summary,
  reload,
  onOpenNode,
  sheet = false,
}: {
  node: NodeDetail
  summary: Summary | null
  reload: () => void
  /** Opens the node an edit merged this one into (#464). */
  onOpenNode?: (id: number) => void
  sheet?: boolean
}) {
  // What the files' tags say now, as the edit form starts from them
  // (server/src/routes/tag-writes.ts). Release date, type and label come as
  // GET /nodes/:id/metadata resolves them (server/src/nodeMetadata.ts): the
  // tags, falling back to what MusicBrainz matched where a tag is empty.
  // Both are fetched again after a write, when the node reloads.
  const tags = useJson<NodeTags>(`/tag-writes/node/${node.id}`, node)
  const metadata = useJson<NodeMetadata>(`/nodes/${node.id}/metadata`, node)
  const edit = useTagEdit(node, tags?.values ?? null, reload, onOpenNode)
  const file = node.files[0]
  const values = tags?.values ?? {}

  const resolved = (key: EditableKey): ReactNode => {
    if (key === 'releaseDate' || key === 'releaseType' || key === 'label') return metadataValue(metadata?.[key] ?? null)
    return values[key] || NO_VALUE
  }
  const fixed: DetailRow[] = [
    ...(node.type === 'release' && summary?.kind === 'release' ? [{ label: 'tracks', value: summary.tracks }] : []),
    ...(node.type === 'recording' ? [{ label: 'length', value: formatDuration(node.recording?.canonical_duration_ms) }] : []),
    {
      label: 'mbid',
      value: metadataValue(metadata?.mbid ?? null),
      action: metadata?.mbid ? <CopyMbidButton mbid={metadata.mbid.value} sheet={sheet} /> : undefined,
    },
  ]

  if (edit.phase === 'review' && edit.review) return <TagReview node={node} edit={edit} />
  if (edit.phase === 'edit') return <TagEditForm node={node} edit={edit} metadata={metadata} sheet={sheet} />

  const rows = [...(EDITABLE[node.type] ?? []).map((key) => ({ label: labelFor(node.type, key), value: resolved(key) })), ...fixed]
  const folder = file?.file_path ? file.file_path.slice(0, file.file_path.lastIndexOf('/') + 1) : null
  return (
    <div className="mt-[8px] flex flex-col">
      <DetailRows rows={rows} />
      {edit.keys.length > 0 && (
        <Button variant="secondary" icon="pencil" className="mt-[12px] self-start" disabled={edit.busy || !tags} onClick={edit.start}>
          Edit
        </Button>
      )}
      {edit.problem && <p className="mt-[8px] text-small text-[var(--color-warn)]">{edit.problem}</p>}
      {node.type === 'release' && <AlbumReleaseMatch albumId={node.id} sheet={sheet} onApplied={reload} />}
      {node.type === 'artist' && <ArtistLineActions artistId={node.id} sheet={sheet} onOpenNode={onOpenNode} onChanged={reload} />}
      {node.files.length > 0 && (
        <Section
          label="files"
          action={
            <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
              {[node.files.length, formatFormat(file?.format)].filter(Boolean).join(' · ')}
            </span>
          }
        >
          {folder && (
            <p data-selectable title={file!.file_path} className="mono mt-[4px] truncate text-[11px] text-[var(--color-ink-3)]">
              {folder}
            </p>
          )}
          <p className="text-small text-[var(--color-ink-2)]">
            {[formatFormat(file?.format), formatBitrate(file?.bitrate)].filter(Boolean).join(' · ') || NO_VALUE}
          </p>
          {node.created_at && <p className="text-small text-[var(--color-ink-3)]">added {formatWhen(node.created_at)}</p>}
        </Section>
      )}
    </div>
  )
}

/** Every change, old struck through beside new, a merge it would make, the
 * files it leaves out and why, then write or discard. */
export function TagReview({ node, edit }: { node: NodeDetail; edit: TagEdit }) {
  if (!edit.review) return null
  const { review } = edit
  const formats = review.formats.length === 1 ? `${review.formats[0]} file` : 'file'
  return (
    <div className="mt-[14px] flex flex-col gap-[10px]">
      <SectionLabel>review before writing</SectionLabel>
      {review.fields.map((f) => (
        <div key={f.field} className="flex flex-col gap-[4px] rounded-[var(--radius-card)] bg-[var(--color-wash)] p-[12px]">
          <span className="text-[length:var(--text-secondary)] text-[var(--color-ink-2)]">{f.field}</span>
          <span className="mono flex flex-wrap items-baseline gap-x-[8px] text-[length:var(--text-mono)]">
            <span className="text-[var(--color-ink-3)] line-through">{f.old || NO_VALUE}</span>
            <span aria-hidden="true" className="text-[var(--color-ink-3)]">
              ›
            </span>
            <span className="[overflow-wrap:anywhere] text-[var(--color-ink)]">{f.new}</span>
          </span>
        </div>
      ))}
      {review.merge && (
        <p className="flex items-start gap-[8px] text-[length:var(--text-secondary)] text-[var(--color-ink)]">
          <StatusDot status="accent" size={6} className="mt-[6px]" />
          <span>
            {/^[aeiou]/.test(KIND[node.type] ?? node.type) ? 'An' : 'A'} {KIND[node.type] ?? node.type} called{' '}
            <span className="font-medium">{review.merge.title}</span> already exists, so this
            merges into it, bringing this one's favourite and connections along. Reverting the files won't split them again.
          </span>
        </p>
      )}
      <p className="flex items-center gap-[8px] text-small text-[var(--color-ink-2)]">
        <Icon name="info" size={14} />
        Writes tags to {plural(review.fileCount, formats)}. You can revert from Library health.
      </p>
      <SkippedFiles files={review.skipped} />
      {edit.problem && <p className="text-small text-[var(--color-warn)]">{edit.problem}</p>}
      <div className="flex gap-[8px]">
        <Button variant="primary" disabled={edit.busy} onClick={edit.write}>
          {edit.busy ? 'Writing…' : `Write to ${plural(review.fileCount, 'file')}`}
        </Button>
        <Button variant="secondary" disabled={edit.busy} onClick={edit.discard}>
          discard
        </Button>
      </div>
    </div>
  )
}

/** The fields this kind of node edits, each beside its label, then review
 * or cancel. Nothing is written until the review. */
export function TagEditForm({
  node,
  edit,
  metadata,
  sheet = false,
}: {
  node: NodeDetail
  edit: TagEdit
  metadata: NodeMetadata | null
  sheet?: boolean
}) {
  return (
    <div className="mt-[14px] flex flex-col">
      <p className="mb-[6px] flex items-center gap-[8px] text-small text-[var(--color-ink-2)]">
        {edit.changeCount > 0 && <StatusDot status="accent" size={6} />}
        {edit.changeCount === 0 ? 'Nothing changed yet' : `${plural(edit.changeCount, 'change')}`} · nothing is written until you review it
      </p>
      {edit.keys.map((key) => {
        const fromMusicBrainz =
          (key === 'releaseDate' || key === 'releaseType' || key === 'label') && metadata?.[key]?.source === 'musicbrainz'
        return (
          // The sheet's 44px fields get a 52px row, so they don't touch.
          <div key={key} className={`grid grid-cols-[110px_minmax(0,1fr)] items-center ${sheet ? 'min-h-[52px]' : 'min-h-[44px]'}`}>
            <span className="flex items-center gap-[6px] text-[length:var(--text-secondary)] text-[var(--color-ink-2)]">
              {labelFor(node.type, key)}
              {edit.pending[key] && <StatusDot status="accent" size={6} />}
            </span>
            <TextField
              size={sheet ? 'lg' : 'md'}
              label={labelFor(node.type, key)}
              value={edit.draft[key] ?? ''}
              onChange={(v) => edit.update(key, v)}
              // A value only MusicBrainz has is offered, not filled in:
              // the field shows what the file says, which is nothing.
              placeholder={fromMusicBrainz ? metadata?.[key]?.value : PLACEHOLDER[key]}
              inputMode={key === 'bpm' || key === 'trackNo' || key === 'discNo' ? 'numeric' : undefined}
              onEnter={edit.submit}
              onEscape={edit.cancel}
            />
          </div>
        )
      })}
      {node.type === 'artist' && (
        <p className="mt-[6px] text-small text-[var(--color-ink-2)]">
          Renames them on every file that credits them. In a line like “A; B” or “A feat. B”, only their part changes.
        </p>
      )}
      {edit.problem && <p className="mt-[8px] text-small text-[var(--color-warn)]">{edit.problem}</p>}
      {edit.skipped.length > 0 && (
        <div className="mt-[8px]">
          <SkippedFiles files={edit.skipped} />
        </div>
      )}
      <div className="mt-[14px] flex gap-[8px]">
        <Button variant="primary" disabled={edit.changeCount === 0 || edit.busy} onClick={edit.submit}>
          {edit.changeCount > 1 ? 'Review changes' : 'Review change'}
        </Button>
        <Button variant="secondary" onClick={edit.cancel}>
          cancel
        </Button>
      </div>
    </div>
  )
}
