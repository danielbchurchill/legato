import { useState, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { SectionLabel } from '../ui/SectionLabel'
import { StatusDot } from '../ui/StatusDot'
import { TextField } from '../ui/TextField'
import { useTouchLayout } from '../ui/touchLayout'
import { API_BASE as API } from '../config/serverHost'
import { recordingSearch } from './gapLinks'

/* A link out to MusicBrainz in Library health's link style (the gaps list's
 * "look it up"), opening in the browser. On a touch screen it takes taps
 * across 44px. */
export function OutLink({
  href,
  label,
  children,
  className = '',
  compact = false,
}: {
  href: string
  label?: string
  children: ReactNode
  className?: string
  /** Drawn at its own height, its 44px taps taken by `touch-target` instead. */
  compact?: boolean
}) {
  const touch = useTouchLayout()
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className={`text-[length:var(--text-secondary)] font-medium text-[var(--color-ink-2)] transition-colors duration-[var(--motion-fast)] hover:text-[var(--color-ink)] ${
        touch && !compact ? 'inline-flex min-h-[44px] items-center' : ''
      } ${className}`}
    >
      {children}
    </a>
  )
}

/** Where a match by hand left the track: its own recording, or the one that
 * already had the ID, which it was folded into (#667). */
export type Matched = { nodeId: number; merged: boolean }

/* A track's MusicBrainz recording, pasted (#272): its link or its ID. The
 * server looks it up once and keeps it as a match made by hand (#594), and
 * its error says what to paste instead, so it's shown as it comes. Lookups
 * to confirm has it for a track with nothing to pick from, the gaps list for
 * an unmatched track, and a track's details tab for any track (#667). The
 * match writes nothing to the file.
 *
 * `inline` is the details tab's: the field with Match beside it, as an
 * album's release has. Otherwise the field is over Match and `dismiss`. */
export function ManualMatch({
  nodeId,
  intro,
  search,
  inline = false,
  autoFocus = false,
  dismiss,
  onMatched,
}: {
  nodeId: number
  intro?: ReactNode
  /** Where to look the recording up, beside the field. */
  search?: string
  inline?: boolean
  autoFocus?: boolean
  /** The second button: Skip, Back or Cancel. */
  dismiss?: { label: string; onClick: () => void }
  onMatched: (matched: Matched) => void
}) {
  const touch = useTouchLayout()
  const [reference, setReference] = useState('')
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const submit = async () => {
    const value = reference.trim()
    if (!value || pending) return
    setPending(true)
    setProblem(null)
    try {
      const res = await fetch(`${API}/hygiene/manual-match/${nodeId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference: value }),
      })
      if (res.ok) {
        // A server from before #667 answers 204, with nothing to say where
        // the track went: it stayed, as far as this can tell.
        const body = res.status === 204 ? null : ((await res.json().catch(() => null)) as Partial<Matched> | null)
        setReference('')
        onMatched({ nodeId: typeof body?.nodeId === 'number' ? body.nodeId : nodeId, merged: body?.merged === true })
        return
      }
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      setProblem(body?.error ?? "That didn't match. Try the link again.")
    } catch {
      setProblem("Couldn't reach the Legato server.")
    } finally {
      setPending(false)
    }
  }
  const field = (
    <TextField
      size={touch ? 'lg' : 'md'}
      className={inline ? 'flex-1' : ''}
      label="MusicBrainz recording link or ID"
      placeholder="musicbrainz.org/recording/…"
      value={reference}
      onChange={setReference}
      autoFocus={autoFocus}
      onEscape={dismiss?.onClick}
    />
  )
  const match = (
    <Button variant={inline ? 'secondary' : 'primary'} size={touch ? 'sheet' : 'md'} type="submit" disabled={!reference.trim() || pending}>
      {pending ? 'Matching…' : 'Match'}
    </Button>
  )
  return (
    <form
      className="flex flex-col gap-[8px]"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {intro && <span className="text-small text-[var(--color-ink-2)]">{intro}</span>}
      {search && !inline && (
        <OutLink href={search} className="-mt-[4px] self-start">
          Search MusicBrainz
        </OutLink>
      )}
      {inline ? (
        <div className="flex items-center gap-[8px]">
          {field}
          {match}
        </div>
      ) : (
        field
      )}
      {problem && <p className="text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">{problem}</p>}
      {search && inline && (
        <OutLink href={search} className="self-start">
          Search MusicBrainz
        </OutLink>
      )}
      {!inline && (
        <div className="flex flex-wrap items-center gap-[8px]">
          {match}
          {dismiss && (
            <Button variant="secondary" size={touch ? 'sheet' : 'md'} onClick={dismiss.onClick}>
              {dismiss.label}
            </Button>
          )}
        </div>
      )}
    </form>
  )
}

/* A track's MusicBrainz recording, set by hand from its details tab (#667),
 * matched or not, as an album's release is (AlbumReleaseMatch). One
 * MusicBrainz request on Match, through the same by-hand match Lookups to
 * confirm makes. A match that folds the track into a recording that already
 * had the ID lands on that one, and `onMatched` says which, so the panel can
 * follow it. Nothing is written to the file: the match is kept in Legato
 * (match/byHand.ts), as the paste box in Lookups to confirm keeps it. */
export function RecordingMatch({
  nodeId,
  title,
  artist,
  matched,
  onMatched,
}: {
  nodeId: number
  title: string
  artist: string | null
  /** Whether the track has a recording ID now. */
  matched: boolean
  onMatched: (matched: Matched) => void
}) {
  const [done, setDone] = useState(false)
  return (
    <section className="mt-[20px] flex flex-col gap-[8px]">
      <SectionLabel>musicbrainz recording</SectionLabel>
      <ManualMatch
        nodeId={nodeId}
        inline
        intro={`${
          matched ? "If this isn't the right recording, paste the MusicBrainz link or ID of the one it is." : 'Paste the MusicBrainz link or ID of the recording this is.'
        } Names stay as tagged, and nothing is written to the file.`}
        search={recordingSearch({ title, artist })}
        onMatched={(m) => {
          setDone(!m.merged)
          onMatched(m)
        }}
      />
      {done && (
        <p role="status" className="flex items-start gap-[8px] text-small text-[var(--color-ink)]">
          <StatusDot status="ok" size={6} className="mt-[5px]" />
          <span>Matched by hand. Legato keeps the ID; the file is as it was.</span>
        </p>
      )}
    </section>
  )
}
