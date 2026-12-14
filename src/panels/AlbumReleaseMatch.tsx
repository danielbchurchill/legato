import { useRef, useState, type ReactNode, type Ref } from 'react'
import { Button } from '../ui/Button'
import { Icon } from '../ui/Icon'
import { SectionLabel } from '../ui/SectionLabel'
import { StatusDot } from '../ui/StatusDot'
import { TextField } from '../ui/TextField'
import { formatDuration, plural } from '../ui/format'
import { API } from './useNodeDetail'
import { appliedLine, trackNumber, type Applied, type ReleaseReview } from './releaseMatchWords'
import { focusedElement, useFocusNext } from './useFocusNext'

/* An album's MusicBrainz release, set by hand (#594), on its metadata tab,
 * on the desktop and in the phone's sheet. The owner pastes the release's
 * link or ID, Legato looks it up once and shows how the album's files pair
 * with its tracks, and nothing changes until they apply it. Applying gives
 * each placed track its recording and writes the IDs into the files, each
 * write revertable from Library health. The album keeps its names.
 *
 * The server does the pairing and words every reason a file wasn't placed
 * (server/src/enrich/manualMatch.ts, releasePairing.ts).
 *
 * The review takes the place of the field, so focus moves with it (#616):
 * to the review's heading as it opens, and back to the field, or the Look up
 * button if that's what asked, when it's cancelled or applied. */

type Phase = { kind: 'enter' } | { kind: 'review'; review: ReleaseReview } | { kind: 'done'; applied: Applied; title: string }

async function post<T>(path: string, body: unknown): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const value = (await res.json().catch(() => null)) as (T & { error?: string }) | null
    if (res.ok && value) return { ok: true, value }
    return { ok: false, error: value?.error ?? 'Something went wrong. Try again.' }
  } catch {
    return { ok: false, error: "Couldn't reach the Legato server." }
  }
}

function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

export function AlbumReleaseMatch({
  albumId,
  sheet = false,
  flush = false,
  onApplied,
}: {
  albumId: number
  sheet?: boolean
  /** No space above it: the gaps list's album (#667) spaces its own parts. */
  flush?: boolean
  onApplied: () => void
}) {
  const [reference, setReference] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'enter' })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const fieldRef = useRef<HTMLInputElement>(null)
  const lookUpRef = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  // Return in the field, or the Look up button by keyboard.
  const askedFromButton = useRef(false)
  const focusNext = useFocusNext()
  const opener = () => {
    const button = lookUpRef.current
    return askedFromButton.current && button && !button.disabled ? button : fieldRef.current
  }

  const lookUp = async () => {
    const value = reference.trim()
    if (!value || busy) return
    askedFromButton.current = document.activeElement === lookUpRef.current
    setBusy(true)
    setProblem(null)
    const result = await post<ReleaseReview>(`/hygiene/release-match/${albumId}`, { reference: value })
    setBusy(false)
    if (result.ok) {
      focusNext(() => headingRef.current)
      setPhase({ kind: 'review', review: result.value })
    } else {
      // The button was disabled while it looked, which drops its focus.
      focusNext(opener)
      setProblem(result.error)
    }
  }

  const apply = async (review: ReleaseReview) => {
    if (busy) return
    const from = focusedElement()
    setBusy(true)
    setProblem(null)
    const result = await post<Applied>(`/hygiene/release-match/${albumId}/apply`, { token: review.token })
    setBusy(false)
    if (!result.ok) {
      focusNext(() => from)
      setProblem(result.error)
      return
    }
    // The note saying what it did is a status, read out where focus lands.
    focusNext(() => fieldRef.current)
    setReference('')
    setPhase({ kind: 'done', applied: result.value, title: review.release.title ?? 'the release' })
    onApplied()
  }

  const cancel = () => {
    focusNext(opener)
    setPhase({ kind: 'enter' })
    setProblem(null)
  }

  if (phase.kind === 'review') {
    return (
      <Review
        review={phase.review}
        sheet={sheet}
        flush={flush}
        busy={busy}
        problem={problem}
        headingRef={headingRef}
        onApply={() => void apply(phase.review)}
        onCancel={cancel}
      />
    )
  }

  return (
    <section className={`${flush ? '' : 'mt-[20px]'} flex flex-col gap-[8px]`}>
      <SectionLabel>musicbrainz release</SectionLabel>
      <p className="text-small text-[var(--color-ink-2)]">
        Paste the MusicBrainz link of the release you have, and every track on this album is matched from it. Names stay as tagged.
      </p>
      <form
        className="flex items-center gap-[8px]"
        onSubmit={(e) => {
          e.preventDefault()
          void lookUp()
        }}
      >
        <TextField
          size={sheet ? 'lg' : 'md'}
          className="flex-1"
          label="MusicBrainz release link or ID"
          ref={fieldRef}
          placeholder="musicbrainz.org/release/…"
          value={reference}
          onChange={(value) => {
            setReference(value)
            if (phase.kind === 'done') setPhase({ kind: 'enter' })
          }}
          onEnter={() => void lookUp()}
        />
        <Button ref={lookUpRef} variant="secondary" size={sheet ? 'sheet' : 'md'} type="submit" disabled={!reference.trim() || busy}>
          {busy ? 'Looking up…' : 'Look up'}
        </Button>
      </form>
      {problem && <p className="text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">{problem}</p>}
      {phase.kind === 'done' && <AppliedNote applied={phase.applied} title={phase.title} />}
    </section>
  )
}

function AppliedNote({ applied, title }: { applied: Applied; title: string }) {
  const trouble = [
    ...applied.failed.map((f) => ({ path: f.path, why: f.error })),
    ...applied.notReadBack.map((f) => ({ path: f.path, why: "didn't read back as written" })),
  ]
  return (
    <div className="flex flex-col gap-[4px]" role="status">
      <p className="flex items-start gap-[8px] text-small text-[var(--color-ink)]">
        <StatusDot status={trouble.length > 0 ? 'warn' : 'ok'} size={6} className="mt-[5px]" />
        <span>{appliedLine(applied, title)}</span>
      </p>
      {trouble.length > 0 && (
        <ul className="mono flex flex-col pl-[14px] text-[11px] leading-[16px] text-[var(--color-ink-3)]">
          {trouble.map((t) => (
            <li key={t.path} data-selectable title={t.path} className="truncate">
              {fileName(t.path)}: {t.why}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Review({
  review,
  sheet,
  flush,
  busy,
  problem,
  headingRef,
  onApply,
  onCancel,
}: {
  review: ReleaseReview
  sheet: boolean
  flush: boolean
  busy: boolean
  problem: string | null
  headingRef: Ref<HTMLHeadingElement>
  onApply: () => void
  onCancel: () => void
}) {
  const { release, writes } = review
  const discs = release.discs
  const formats = writes.formats.length === 1 ? `${writes.formats[0]} file` : 'file'
  const facts = [release.artist, release.date, discs > 1 ? `${discs} discs` : null, plural(release.tracks, 'track')].filter(Boolean)
  return (
    <section className={`${flush ? '' : 'mt-[14px]'} flex flex-col gap-[12px]`} aria-label="Review the release">
      <SectionLabel headingRef={headingRef}>review before matching</SectionLabel>

      <div className="flex flex-col gap-[2px] rounded-[var(--radius-card)] bg-[var(--color-wash)] p-[12px]">
        <span className="text-[length:var(--text-body)] leading-[20px] font-medium [overflow-wrap:anywhere] text-[var(--color-ink)]">
          {release.title ?? 'Untitled release'}
        </span>
        <span className="text-[length:var(--text-secondary)] text-[var(--color-ink-2)]">{facts.join(' · ')}</span>
        <span data-selectable className="mono truncate text-[11px] text-[var(--color-ink-3)]" title={release.mbid}>
          {release.mbid}
        </span>
      </div>

      {review.replaces && (
        <p className="flex items-start gap-[8px] text-[length:var(--text-secondary)] text-[var(--color-ink)]">
          <StatusDot status="accent" size={6} className="mt-[6px]" />
          <span>
            Replaces the release {review.replaces.byHand ? 'set by you' : 'MusicBrainz matched'}
            {review.replaces.title ? (
              <>
                , <span className="font-medium">{review.replaces.title}</span>
              </>
            ) : (
              <>
                {' '}
                (<span className="mono text-[length:var(--text-mono)]">{review.replaces.mbid.slice(0, 8)}</span>)
              </>
            )}
            .
          </span>
        </p>
      )}

      <TrackList label="matched" count={review.placed.length}>
        {review.placed.map((p) => (
          <li key={p.fileId} className="grid grid-cols-[36px_minmax(0,1fr)_auto] items-baseline gap-x-[8px] py-[3px]">
            <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-3)]">{trackNumber(p.disc, p.position, discs)}</span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[length:var(--text-secondary)] text-[var(--color-ink)]" title={p.title}>
                {p.title}
              </span>
              {!p.titleAgrees && p.releaseTitle && (
                <span className="truncate text-small text-[var(--color-ink-3)]" title={p.releaseTitle}>
                  as “{p.releaseTitle}” on the release
                </span>
              )}
            </span>
            <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
              {formatDuration(p.durationMs ?? p.fileDurationMs)}
            </span>
          </li>
        ))}
      </TrackList>

      {review.unplaced.length > 0 && (
        <TrackList label="not matched" count={review.unplaced.length} status="warn">
          {review.unplaced.map((u) => (
            <li key={u.fileId} className="flex flex-col py-[3px]">
              <span className="truncate text-[length:var(--text-secondary)] text-[var(--color-ink)]" title={u.title}>
                {u.title}
              </span>
              <span className="text-small text-[var(--color-ink-2)]">{u.reason}.</span>
            </li>
          ))}
        </TrackList>
      )}

      {review.missing.length > 0 && (
        <TrackList label="on the release, no file" count={review.missing.length}>
          {review.missing.map((m) => (
            <li key={`${m.disc}-${m.position}`} className="grid grid-cols-[36px_minmax(0,1fr)_auto] items-baseline gap-x-[8px] py-[3px]">
              <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-3)]">
                {trackNumber(m.disc, m.position, discs)}
              </span>
              <span className="truncate text-[length:var(--text-secondary)] text-[var(--color-ink-3)]">{m.title ?? 'Untitled'}</span>
              <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-3)]">{formatDuration(m.durationMs)}</span>
            </li>
          ))}
        </TrackList>
      )}

      <p className="flex items-start gap-[8px] text-small text-[var(--color-ink-2)]">
        <Icon name="info" size={14} className="mt-[1px] shrink-0" />
        <span>
          {writes.fileCount > 0
            ? `Writes MusicBrainz IDs to ${plural(writes.fileCount, formats)}. You can revert from Library health.`
            : review.placed.length > writes.skipped.length
              ? 'The files already carry these IDs, so nothing is written to them.'
              : 'Writes nothing to the files.'}
        </span>
      </p>
      <KeptInLegato files={writes.skipped} />

      {problem && <p className="text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">{problem}</p>}
      <div className="flex gap-[8px]">
        <Button variant="primary" size={sheet ? 'sheet' : 'md'} disabled={busy || review.placed.length === 0} onClick={onApply}>
          {busy ? 'Matching…' : `Match ${plural(review.placed.length, 'track')}`}
        </Button>
        <Button variant="secondary" size={sheet ? 'sheet' : 'md'} disabled={busy} onClick={onCancel}>
          cancel
        </Button>
      </div>
    </section>
  )
}

function TrackList({ label, count, status, children }: { label: string; count: number; status?: 'warn'; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <SectionLabel count={count}>
        <span className="inline-flex items-center gap-[6px]">
          {status && <StatusDot status={status} size={6} />}
          {label}
        </span>
      </SectionLabel>
      <ul className="mt-[2px] flex flex-col">{children}</ul>
    </div>
  )
}

const KEPT_SHOWN = 8

/* The files the writer can't write (an Ogg, an APE), whose matches are kept
 * in Legato alone, by why. */
function KeptInLegato({ files }: { files: ReleaseReview['writes']['skipped'] }) {
  if (files.length === 0) return null
  const byReason = new Map<string, typeof files>()
  for (const file of files) byReason.set(file.reason, [...(byReason.get(file.reason) ?? []), file])
  return (
    <div className="flex flex-col gap-[8px] rounded-[var(--radius-card)] border border-[var(--color-line)] p-[12px]">
      <span className="flex items-center gap-[8px] text-[length:var(--text-secondary)] text-[var(--color-ink)]">
        <StatusDot status="warn" size={6} />
        Writes nothing to {plural(files.length, 'file')}
      </span>
      {[...byReason].map(([reason, list]) => (
        <div key={reason} className="flex flex-col gap-[2px]">
          <p className="text-small text-[var(--color-ink-2)]">{reason}.</p>
          <ul className="mono flex flex-col text-[11px] leading-[16px] text-[var(--color-ink-3)]">
            {list.slice(0, KEPT_SHOWN).map((file) => (
              <li key={file.fileId} data-selectable title={file.path} className="truncate">
                {fileName(file.path)}
              </li>
            ))}
            {list.length > KEPT_SHOWN && <li>and {plural(list.length - KEPT_SHOWN, 'more file')}</li>}
          </ul>
        </div>
      ))}
    </div>
  )
}
